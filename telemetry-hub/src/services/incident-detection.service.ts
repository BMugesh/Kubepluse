import { randomUUID } from 'node:crypto';
import { config } from '../config/environment.js';
import type {
  IncidentRecord,
  IncidentSeverity,
  IncidentStatus,
  IncidentType
} from '../types/incident.types.js';
import type {
  MonitoredDeployment,
  MonitoredPod,
  NormalizedK8sEvent
} from '../types/kubernetes.types.js';
import { nowUtc, parseUtcDate } from '../utils/date.utils.js';
import { createChildLogger } from '../utils/logger.js';
import type { IncidentCorrelationService } from './incident-correlation.service.js';
import type { IncidentPersistenceService } from './incident-persistence.service.js';
import type { PodDiscoveryService } from './pod-discovery.service.js';
import type { RecoveryCalculatorService } from './recovery-calculator.service.js';

const log = createChildLogger('IncidentDetection');

export interface IncidentListener {
  onIncidentCreated(incident: IncidentRecord): void;
  onIncidentUpdated(incident: IncidentRecord): void;
  onIncidentRecovered(incident: IncidentRecord): void;
  onIncidentFailed(incident: IncidentRecord): void;
}

export class IncidentDetectionService {
  private readonly activeIncidents = new Map<string, IncidentRecord>();
  private readonly podToActiveIncidentId = new Map<string, string>();
  private readonly baselinePodUidsByIncident = new Map<string, Set<string>>();
  private readonly evaluatingIncidentIds = new Set<string>();
  private readonly recentCompletedIncidents: IncidentRecord[] = [];
  private readonly observedRestartsByUid = new Map<string, number>();
  private readonly listeners: IncidentListener[] = [];
  private timeoutTimer: NodeJS.Timeout | null = null;
  private baselineSeeded = false;

  constructor(
    private readonly podDiscovery: PodDiscoveryService,
    private readonly correlationService: IncidentCorrelationService,
    private readonly recoveryCalculator: RecoveryCalculatorService,
    private readonly persistenceService: IncidentPersistenceService,
    private readonly recoveryTimeoutMs = config.incidentRecoveryTimeoutMs,
    private readonly restartDeltaThreshold = config.incidentRestartDeltaThreshold,
    private readonly maxRecentCache = 100
  ) {}

  addListener(listener: IncidentListener): void {
    this.listeners.push(listener);
  }

  markBaselineSeeded(): void {
    this.baselineSeeded = true;
    for (const pod of this.podDiscovery.getPods()) {
      this.observedRestartsByUid.set(pod.podUid, pod.restartCount);
    }
  }

  startTimeoutMonitor(intervalMs = 5000): void {
    if (this.timeoutTimer !== null) {
      return;
    }
    this.timeoutTimer = setInterval(() => {
      void this.checkTimeouts();
    }, intervalMs);
    this.timeoutTimer.unref();
  }

  stopTimeoutMonitor(): void {
    if (this.timeoutTimer !== null) {
      clearInterval(this.timeoutTimer);
      this.timeoutTimer = null;
    }
  }

  async rehydrateActiveIncidents(): Promise<void> {
    try {
      const persistedActive = await this.persistenceService.getActiveIncidentsFromDb();
      for (const incident of persistedActive) {
        if (!this.activeIncidents.has(incident.incidentId)) {
          this.activeIncidents.set(incident.incidentId, incident);
          this.podToActiveIncidentId.set(incident.originalPodUid, incident.incidentId);
          log.info(
            { incidentId: incident.incidentId, status: incident.status },
            'Rehydrated active incident from MongoDB'
          );
        }
      }
    } catch (err) {
      log.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Could not rehydrate active incidents from MongoDB on startup'
      );
    }
  }

  async handlePodAdded(pod: MonitoredPod): Promise<void> {
    this.observedRestartsByUid.set(pod.podUid, pod.restartCount);
    await this.persistenceService.persistPodSnapshotIfChanged(pod);

    if (!this.baselineSeeded) {
      return;
    }

    if (pod.workloadRole !== 'victim') {
      return;
    }

    const activeList = this.getActiveIncidents();
    const matchedIncident = this.correlationService.findMatchingActiveIncidentForReplacement(
      pod,
      activeList,
      this.baselinePodUidsByIncident
    );

    if (matchedIncident) {
      this.bindReplacementPod(matchedIncident, pod);
      await this.evaluateIncidentRecovery(matchedIncident);
      return;
    }

    if (pod.state === 'Failed' || pod.state === 'Unknown') {
      await this.openIncident(
        pod,
        'POD_UNAVAILABLE',
        'HIGH',
        `Victim pod ${pod.name} entered ${pod.state} state`,
        null
      );
    }
  }

  async handlePodModified(previous: MonitoredPod | undefined, current: MonitoredPod): Promise<void> {
    const previousRestarts = previous?.restartCount ?? this.observedRestartsByUid.get(current.podUid) ?? current.restartCount;
    this.observedRestartsByUid.set(current.podUid, current.restartCount);
    await this.persistenceService.persistPodSnapshotIfChanged(current);

    if (current.workloadRole !== 'victim') {
      return;
    }

    if (current.state === 'Terminating' && previous?.state !== 'Terminating') {
      const existingId = this.podToActiveIncidentId.get(current.podUid);
      if (!existingId) {
        await this.openIncident(
          current,
          'POD_DELETED',
          'HIGH',
          `Victim pod ${current.name} is terminating`,
          parseUtcDate(current.deletionTimestamp)
        );
      }
      await this.evaluateAllActiveIncidents();
      return;
    }

    const restartDelta = current.restartCount - previousRestarts;
    const meaningfulNonZeroExit =
      current.lastTerminationExitCode !== null && current.lastTerminationExitCode !== 0;

    if (restartDelta >= this.restartDeltaThreshold && (!current.ready || meaningfulNonZeroExit)) {
      const existingId = this.podToActiveIncidentId.get(current.podUid);
      if (!existingId) {
        await this.openIncident(
          current,
          'CONTAINER_RESTART_DISRUPTION',
          meaningfulNonZeroExit ? 'HIGH' : 'MEDIUM',
          `Container restart disruption detected in pod ${current.name} (restarts: ${previousRestarts} -> ${current.restartCount}, reason: ${current.lastTerminationReason ?? 'Unknown'})`,
          null
        );
      }
    } else if (
      previous?.ready === true &&
      !current.ready &&
      (current.state === 'Not Ready' || current.state === 'Failed' || current.state === 'Unknown')
    ) {
      const existingId = this.podToActiveIncidentId.get(current.podUid);
      if (!existingId) {
        await this.openIncident(
          current,
          'POD_UNAVAILABLE',
          'HIGH',
          `Victim pod ${current.name} transitioned from Ready to ${current.state}`,
          null
        );
      }
    }

    // Check if this pod is already correlated as a replacement or can be correlated now
    const correlatedTo = Array.from(this.activeIncidents.values()).find(
      (inc) => inc.replacementPodUid === current.podUid
    );
    if (!correlatedTo) {
      const match = this.correlationService.findMatchingActiveIncidentForReplacement(
        current,
        this.getActiveIncidents(),
        this.baselinePodUidsByIncident
      );
      if (match) {
        this.bindReplacementPod(match, current);
      }
    }

    await this.evaluateAllActiveIncidents();
  }

  async handlePodDeleted(previous: MonitoredPod | undefined, deleted: MonitoredPod): Promise<void> {
    this.observedRestartsByUid.delete(deleted.podUid);
    await this.persistenceService.persistPodSnapshotIfChanged(deleted);

    const role = previous?.workloadRole ?? deleted.workloadRole;
    if (role !== 'victim') {
      return;
    }

    const existingId = this.podToActiveIncidentId.get(deleted.podUid);
    if (existingId) {
      const existing = this.activeIncidents.get(existingId);
      if (existing) {
        this.appendTimeline(
          existing,
          existing.status === 'DETECTED' ? 'INVESTIGATING' : existing.status,
          `Original pod ${deleted.name} removed from Kubernetes API`
        );
        existing.observationTimestamp = nowUtc();
        await this.persistenceService.persistIncident(existing);
        this.emitUpdated(existing);
      }
    } else {
      await this.openIncident(
        previous ?? deleted,
        'POD_DELETED',
        'HIGH',
        `Victim pod ${deleted.name} deleted`,
        parseUtcDate(deleted.deletionTimestamp)
      );
    }

    await this.evaluateAllActiveIncidents();
  }

  async handleDeploymentModified(_deployment: MonitoredDeployment): Promise<void> {
    await this.evaluateAllActiveIncidents();
  }

  async handleKubernetesEvent(event: NormalizedK8sEvent): Promise<void> {
    const candidates = [...this.getActiveIncidents(), ...this.recentCompletedIncidents];
    const matched = this.correlationService.findMatchingIncidentForEvent(event, candidates);
    if (matched) {
      event.relatedIncidentId = matched.incidentId;
      if (!matched.relatedKubernetesEventIds.includes(event.eventId)) {
        matched.relatedKubernetesEventIds.push(event.eventId);
        if (!matched.sourceEventTimestamp && event.sourceTimestamp) {
          matched.sourceEventTimestamp = event.sourceTimestamp;
        }
        await this.persistenceService.persistIncident(matched);
      }
    }
    await this.persistenceService.persistKubernetesEvent(event);
  }

  async checkTimeouts(now = nowUtc()): Promise<void> {
    for (const incident of this.getActiveIncidents()) {
      const elapsedMs = now.getTime() - incident.detectionTimestamp.getTime();
      if (elapsedMs >= this.recoveryTimeoutMs) {
        incident.status = 'TIMED_OUT';
        incident.observationTimestamp = now;
        this.appendTimeline(
          incident,
          'TIMED_OUT',
          `Incident recovery timed out after ${elapsedMs}ms without restored Deployment readiness`
        );
        log.warn(
          { incidentId: incident.incidentId, elapsedMs, originalPod: incident.originalPodName },
          'Incident recovery timed out'
        );
        await this.persistenceService.persistIncident(incident);
        this.moveToCompleted(incident);
        this.emitFailed(incident);
      }
    }
  }

  getActiveIncidents(): IncidentRecord[] {
    return Array.from(this.activeIncidents.values()).sort(
      (a, b) => b.detectionTimestamp.getTime() - a.detectionTimestamp.getTime()
    );
  }

  getRecentIncidents(): IncidentRecord[] {
    return [...this.getActiveIncidents(), ...this.recentCompletedIncidents];
  }

  private async openIncident(
    pod: MonitoredPod,
    incidentType: IncidentType,
    severity: IncidentSeverity,
    description: string,
    sourceEventTimestamp: Date | null
  ): Promise<IncidentRecord> {
    const now = nowUtc();
    const incidentId = `inc-${randomUUID()}`;
    const incident: IncidentRecord = {
      incidentId,
      incidentType,
      namespace: pod.namespace,
      deploymentName: pod.deploymentName,
      replicaSetName: pod.replicaSetName,
      originalPodName: pod.name,
      originalPodUid: pod.podUid,
      replacementPodName: null,
      replacementPodUid: null,
      status: 'DETECTED',
      severity,
      description,
      detectionTimestamp: now,
      sourceEventTimestamp,
      observationTimestamp: now,
      recoveryTimestamp: null,
      observedRecoveryTimeMs: null,
      relatedExperimentId: null,
      relatedKubernetesEventIds: [],
      timeline: [
        {
          status: 'DETECTED',
          timestamp: now.toISOString(),
          note: description
        }
      ]
    };

    this.activeIncidents.set(incidentId, incident);
    this.podToActiveIncidentId.set(pod.podUid, incidentId);
    const anchorMs = (sourceEventTimestamp ?? now).getTime();
    const baselineUids = new Set<string>([pod.podUid]);
    for (const existing of this.podDiscovery.getPods({
      namespace: pod.namespace,
      deployment: pod.deploymentName
    })) {
      const existingCreated = parseUtcDate(existing.creationTimestamp);
      // Only treat Ready or older pods as pre-existing baseline replicas; a brand-new Pending pod near anchorMs may be the replacement
      if (existing.ready || !existingCreated || existingCreated.getTime() < anchorMs - 2000) {
        baselineUids.add(existing.podUid);
      }
    }
    this.baselinePodUidsByIncident.set(incidentId, baselineUids);
    log.warn(
      {
        incidentId,
        incidentType,
        originalPod: pod.name,
        podUid: pod.podUid,
        deployment: pod.deploymentName
      },
      'Incident detected'
    );

    // Emit incident:created synchronously before async I/O so replacement Watch events never overtake it
    this.emitCreated(incident);
    await this.persistenceService.persistIncident(incident);

    // Optional read-only Chaos Engine correlation (never blocks or fails monitoring)
    const correlation = await this.correlationService.correlateChaosExperiment(incident);
    if (correlation) {
      incident.relatedExperimentId = correlation.experimentId;
      const nextStatus = incident.status === 'DETECTED' ? 'INVESTIGATING' : incident.status;
      this.appendTimeline(
        incident,
        nextStatus,
        `Correlated with Chaos Engine experiment ${correlation.experimentId}`
      );
      await this.persistenceService.persistIncident(incident);
      if (incident.status !== 'RECOVERED') {
        this.emitUpdated(incident);
      }
    }

    return incident;
  }

  private bindReplacementPod(incident: IncidentRecord, replacement: MonitoredPod): void {
    const isNewReplacement = incident.replacementPodUid !== replacement.podUid;
    incident.replacementPodName = replacement.name;
    incident.replacementPodUid = replacement.podUid;
    incident.observationTimestamp = nowUtc();

    if (isNewReplacement) {
      this.appendTimeline(
        incident,
        'RECOVERING',
        `Identified replacement Pod ${replacement.name} (state: ${replacement.state})`
      );
      log.info(
        {
          incidentId: incident.incidentId,
          originalPod: incident.originalPodName,
          replacementPod: replacement.name,
          state: replacement.state
        },
        'Replacement pod correlated to active incident'
      );
      void this.persistenceService.persistIncident(incident);
      this.emitUpdated(incident);
    }
  }

  private async evaluateAllActiveIncidents(): Promise<void> {
    for (const incident of this.getActiveIncidents()) {
      await this.evaluateIncidentRecovery(incident);
    }
  }

  private async evaluateIncidentRecovery(incident: IncidentRecord): Promise<void> {
    if (
      !['DETECTED', 'INVESTIGATING', 'RECOVERING'].includes(incident.status) ||
      this.evaluatingIncidentIds.has(incident.incidentId)
    ) {
      return;
    }

    this.evaluatingIncidentIds.add(incident.incidentId);
    try {
      const livePods = this.podDiscovery.getPods({
        namespace: incident.namespace,
        deployment: incident.deploymentName
      });
      const deployment = this.podDiscovery.getDeployment(incident.deploymentName);

      let replacementPod = incident.replacementPodUid
        ? this.podDiscovery.getPodByUid(incident.replacementPodUid) ?? null
        : null;

      if (!replacementPod && incident.incidentType !== 'CONTAINER_RESTART_DISRUPTION') {
        replacementPod =
          livePods.find(
            (candidate) =>
              this.correlationService.findMatchingActiveIncidentForReplacement(
                candidate,
                [incident],
                this.baselinePodUidsByIncident
              ) !== null
          ) ?? null;
        if (replacementPod) {
          this.bindReplacementPod(incident, replacementPod);
        }
      }

      const evaluation = this.recoveryCalculator.evaluateRecovery(
        incident,
        replacementPod,
        deployment,
        livePods
      );

      if (!evaluation.recovered) {
        return;
      }

      // Re-check optional Chaos Engine correlation on recovery if missing
      if (!incident.relatedExperimentId) {
        const correlation = await this.correlationService.correlateChaosExperiment(incident);
        if (correlation) {
          incident.relatedExperimentId = correlation.experimentId;
        }
      }

      incident.status = 'RECOVERED';
      incident.recoveryTimestamp = evaluation.recoveryTimestamp;
      incident.observedRecoveryTimeMs = evaluation.observedRecoveryTimeMs;
      incident.observationTimestamp = evaluation.recoveryTimestamp ?? nowUtc();
      this.appendTimeline(incident, 'RECOVERED', evaluation.reason);

      log.info(
        {
          incidentId: incident.incidentId,
          originalPod: incident.originalPodName,
          replacementPod: incident.replacementPodName,
          observedRecoveryTimeMs: incident.observedRecoveryTimeMs,
          relatedExperimentId: incident.relatedExperimentId
        },
        'Incident recovered'
      );

      await this.persistenceService.persistIncident(incident);
      this.moveToCompleted(incident);
      this.emitRecovered(incident);
    } finally {
      this.evaluatingIncidentIds.delete(incident.incidentId);
    }
  }

  private appendTimeline(incident: IncidentRecord, status: IncidentStatus, note: string): void {
    incident.status = status;
    incident.timeline.push({
      status,
      timestamp: nowUtc().toISOString(),
      note
    });
  }

  private moveToCompleted(incident: IncidentRecord): void {
    this.activeIncidents.delete(incident.incidentId);
    this.baselinePodUidsByIncident.delete(incident.incidentId);
    if (this.podToActiveIncidentId.get(incident.originalPodUid) === incident.incidentId) {
      this.podToActiveIncidentId.delete(incident.originalPodUid);
    }
    this.recentCompletedIncidents.unshift(incident);
    if (this.recentCompletedIncidents.length > this.maxRecentCache) {
      this.recentCompletedIncidents.pop();
    }
  }

  private emitCreated(incident: IncidentRecord): void {
    for (const listener of this.listeners) listener.onIncidentCreated(incident);
  }

  private emitUpdated(incident: IncidentRecord): void {
    for (const listener of this.listeners) listener.onIncidentUpdated(incident);
  }

  private emitRecovered(incident: IncidentRecord): void {
    for (const listener of this.listeners) listener.onIncidentRecovered(incident);
  }

  private emitFailed(incident: IncidentRecord): void {
    for (const listener of this.listeners) listener.onIncidentFailed(incident);
  }
}
