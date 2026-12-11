import { randomUUID } from 'node:crypto';
import { config } from '../config/environment.js';
import type {
  FailureCategory,
  FailureRecord,
  IncidentRecord,
  IncidentSeverity
} from '../types/incident.types.js';
import type {
  MonitoredDeployment,
  MonitoredPod,
  NormalizedK8sEvent,
  ResourceMetricsSnapshot
} from '../types/kubernetes.types.js';
import { computeNonNegativeDurationMs, nowUtc, parseUtcDate } from '../utils/date.utils.js';
import { createChildLogger } from '../utils/logger.js';
import type { IncidentPersistenceService } from './incident-persistence.service.js';

const log = createChildLogger('FailureClassifier');

export interface FailureListener {
  onFailureDetected(failure: FailureRecord): void;
  onFailureUpdated(failure: FailureRecord): void;
  onFailureResolved(failure: FailureRecord): void;
}

export class FailureClassifierService {
  private readonly activeByDedupKey = new Map<string, FailureRecord>();
  private readonly failuresById = new Map<string, FailureRecord>();
  private readonly recentResolved: FailureRecord[] = [];
  private readonly observedReplicaBaselines = new Map<string, number>();
  private readonly healthyDeployments = new Set<string>();
  private readonly deploymentFirstUnreadyMs = new Map<string, number>();
  private readonly knownPodsByNsName = new Map<string, MonitoredPod>();
  private readonly listeners: FailureListener[] = [];

  constructor(
    private readonly persistenceService: IncidentPersistenceService,
    private readonly cpuThresholdPercent = config.cpuAlertThresholdPercent,
    private readonly memoryThresholdPercent = config.memoryAlertThresholdPercent,
    private readonly restartDeltaThreshold = config.incidentRestartDeltaThreshold,
    private readonly maxRecentResolved = 100,
    private readonly podStartupGraceMs = 60_000
  ) {}

  addListener(listener: FailureListener): void {
    this.listeners.push(listener);
  }

  async rehydrateActiveFailures(): Promise<void> {
    try {
      const openFailures = await this.persistenceService.getActiveFailuresFromDb();
      for (const f of openFailures) {
        if (!this.failuresById.has(f.failureId)) {
          this.failuresById.set(f.failureId, f);
          this.activeByDedupKey.set(f.dedupKey, f);
        }
      }
    } catch (err) {
      log.debug(
        { err: err instanceof Error ? err.message : String(err) },
        'Could not rehydrate failures from MongoDB on startup'
      );
    }
  }

  async evaluatePod(previous: MonitoredPod | undefined, current: MonitoredPod, experimentId: string | null = null): Promise<void> {
    this.knownPodsByNsName.set(`${current.namespace}/${current.name}`, current);
    const expId = experimentId ?? current.labels?.['kubepulse.io/chaos-experiment'] ?? null;

    if (current.state === 'Deleted') {
      return;
    }

    if (current.state === 'Terminating') {
      await this.raiseOrUpdate({
        category: 'POD_DELETED',
        severity: 'HIGH',
        resourceKind: 'Pod',
        resourceName: current.name,
        resourceUid: current.podUid,
        namespace: current.namespace,
        deploymentName: current.deploymentName,
        message: `Pod ${current.name} is terminating in namespace ${current.namespace}`,
        sourceTimestamp: parseUtcDate(current.deletionTimestamp),
        relatedExperimentId: expId,
        telemetry: { phase: current.phase, deletionTimestamp: current.deletionTimestamp }
      });
      return;
    }

    const waitingCrash = current.containerStates.find((cs) => cs.reason === 'CrashLoopBackOff');
    if (waitingCrash) {
      await this.raiseOrUpdate({
        category: 'CRASH_LOOP_BACKOFF',
        severity: 'CRITICAL',
        resourceKind: 'Pod',
        resourceName: current.name,
        resourceUid: current.podUid,
        namespace: current.namespace,
        deploymentName: current.deploymentName,
        message: `Container ${waitingCrash.name} in Pod ${current.name} is in CrashLoopBackOff (restarts=${current.restartCount})`,
        sourceTimestamp: null,
        relatedExperimentId: expId,
        telemetry: {
          container: waitingCrash.name,
          restartCount: current.restartCount,
          lastTerminationExitCode: current.lastTerminationExitCode,
          lastTerminationReason: current.lastTerminationReason
        }
      });
    } else {
      await this.resolveByKey(dedupKey('CRASH_LOOP_BACKOFF', current.namespace, 'Pod', current.name), 'Container exited CrashLoopBackOff');
    }

    const waitingImagePull = current.containerStates.find(
      (cs) => cs.reason === 'ImagePullBackOff' || cs.reason === 'ErrImagePull' || cs.reason === 'ErrImageNeverPull'
    );
    if (waitingImagePull) {
      await this.raiseOrUpdate({
        category: 'IMAGE_PULL_BACKOFF',
        severity: 'CRITICAL',
        resourceKind: 'Pod',
        resourceName: current.name,
        resourceUid: current.podUid,
        namespace: current.namespace,
        deploymentName: current.deploymentName,
        message: `Container ${waitingImagePull.name} in Pod ${current.name} failed image pull (${waitingImagePull.reason})`,
        sourceTimestamp: null,
        relatedExperimentId: expId,
        telemetry: { container: waitingImagePull.name, reason: waitingImagePull.reason }
      });
    } else {
      await this.resolveByKey(dedupKey('IMAGE_PULL_BACKOFF', current.namespace, 'Pod', current.name), 'Image pull succeeded');
    }

    const oom =
      current.lastTerminationReason === 'OOMKilled' ||
      current.lastTerminationExitCode === 137 ||
      current.containerStates.some((cs) => cs.reason === 'OOMKilled' || cs.lastTerminationReason === 'OOMKilled');
    if (oom && (!current.ready || (previous && current.restartCount > previous.restartCount))) {
      await this.raiseOrUpdate({
        category: 'OOM_KILLED',
        severity: 'CRITICAL',
        resourceKind: 'Pod',
        resourceName: current.name,
        resourceUid: current.podUid,
        namespace: current.namespace,
        deploymentName: current.deploymentName,
        message: `Container in Pod ${current.name} terminated with OOMKilled (exitCode=${current.lastTerminationExitCode ?? 137})`,
        sourceTimestamp: null,
        relatedExperimentId: expId,
        telemetry: {
          restartCount: current.restartCount,
          exitCode: current.lastTerminationExitCode ?? 137,
          reason: current.lastTerminationReason ?? 'OOMKilled'
        }
      });
    } else if (current.ready) {
      await this.resolveByKey(dedupKey('OOM_KILLED', current.namespace, 'Pod', current.name), 'Pod recovered Ready after OOMKilled');
    }

    if (previous && current.restartCount - previous.restartCount >= this.restartDeltaThreshold) {
      await this.raiseOrUpdate({
        category: 'RESTART_SPIKE',
        severity: 'MEDIUM',
        resourceKind: 'Pod',
        resourceName: current.name,
        resourceUid: current.podUid,
        namespace: current.namespace,
        deploymentName: current.deploymentName,
        message: `Container restarts jumped from ${previous.restartCount} to ${current.restartCount} in Pod ${current.name}`,
        sourceTimestamp: null,
        relatedExperimentId: expId,
        telemetry: {
          previousRestarts: previous.restartCount,
          currentRestarts: current.restartCount,
          lastTerminationExitCode: current.lastTerminationExitCode
        }
      });
    } else if (current.ready) {
      await this.resolveByKey(dedupKey('RESTART_SPIKE', current.namespace, 'Pod', current.name), 'Pod stabilized Ready');
    }

    const hasSpecificRootCause = Boolean(waitingCrash || waitingImagePull);
    const startedAt = parseUtcDate(current.startTimestamp) ?? parseUtcDate(current.creationTimestamp);
    const podAgeMs = startedAt ? Date.now() - startedAt.getTime() : this.podStartupGraceMs + 1;
    const pastStartupGrace = podAgeMs >= this.podStartupGraceMs;
    const regressedFromReady = previous?.ready === true;

    if (
      !hasSpecificRootCause &&
      current.state === 'Not Ready' &&
      (regressedFromReady || (previous?.state === 'Not Ready' && pastStartupGrace))
    ) {
      await this.raiseOrUpdate({
        category: 'POD_READINESS_FAILURE',
        severity: 'HIGH',
        resourceKind: 'Pod',
        resourceName: current.name,
        resourceUid: current.podUid,
        namespace: current.namespace,
        deploymentName: current.deploymentName,
        message: `Pod ${current.name} is Running but failing Kubernetes Readiness probes`,
        sourceTimestamp: null,
        relatedExperimentId: expId,
        telemetry: { phase: current.phase, ready: current.ready, restartCount: current.restartCount }
      });
    } else if (current.ready) {
      await this.resolveByKey(
        dedupKey('POD_READINESS_FAILURE', current.namespace, 'Pod', current.name),
        `Pod ${current.name} readiness restored`
      );
    }
  }

  async handlePodRemoved(pod: MonitoredPod): Promise<void> {
    this.knownPodsByNsName.delete(`${pod.namespace}/${pod.name}`);
    // Clean up stale container-level failure entries when a Pod has been deleted & replaced cleanly
    for (const cat of [
      'CRASH_LOOP_BACKOFF',
      'IMAGE_PULL_BACKOFF',
      'OOM_KILLED',
      'POD_READINESS_FAILURE',
      'RESTART_SPIKE',
      'HIGH_CPU_UTILIZATION',
      'HIGH_MEMORY_UTILIZATION',
      ...(pod.workloadRole !== 'victim' ? (['POD_DELETED'] as FailureCategory[]) : [])
    ] as FailureCategory[]) {
      await this.resolveByKey(
        dedupKey(cat, pod.namespace, 'Pod', pod.name),
        `Pod ${pod.name} removed from Kubernetes API`
      );
    }
  }

  async resolveFromRecoveredIncident(incident: IncidentRecord): Promise<void> {
    await this.resolveByKey(
      dedupKey('POD_DELETED', incident.namespace, 'Pod', incident.originalPodName),
      `Incident ${incident.incidentId} verified RECOVERED via replacement ${incident.replacementPodName ?? 'workload'}`
    );
  }

  async evaluateDeployment(deployment: MonitoredDeployment): Promise<void> {
    const baseKey = `${deployment.namespace}/${deployment.name}`;
    const existingBaseline = this.observedReplicaBaselines.get(baseKey);
    if (deployment.desiredReplicas > 0 && deployment.readyReplicas >= deployment.desiredReplicas) {
      this.healthyDeployments.add(baseKey);
      this.deploymentFirstUnreadyMs.delete(baseKey);
      if (existingBaseline === undefined || deployment.desiredReplicas > existingBaseline) {
        this.observedReplicaBaselines.set(baseKey, deployment.desiredReplicas);
      }
    }

    const expectedBaseline = this.observedReplicaBaselines.get(baseKey) ?? deployment.desiredReplicas;
    const key = dedupKey('DEPLOYMENT_REPLICA_MISMATCH', deployment.namespace, 'Deployment', deployment.name);
    const hasMismatch =
      (deployment.desiredReplicas > 0 &&
        (deployment.readyReplicas < deployment.desiredReplicas || deployment.availableReplicas < deployment.desiredReplicas)) ||
      (expectedBaseline > 0 && deployment.desiredReplicas < expectedBaseline);

    if (hasMismatch) {
      // Allow brand-new Deployments a normal Pod startup window before raising 0/N rollout alarm,
      // unless they were previously healthy or scaled down below baseline.
      if (
        deployment.readyReplicas === 0 &&
        !this.healthyDeployments.has(baseKey) &&
        deployment.desiredReplicas >= expectedBaseline
      ) {
        const firstSeen = this.deploymentFirstUnreadyMs.get(baseKey) ?? Date.now();
        this.deploymentFirstUnreadyMs.set(baseKey, firstSeen);
        if (Date.now() - firstSeen < this.podStartupGraceMs) {
          return;
        }
      }

      await this.raiseOrUpdate({
        category: 'DEPLOYMENT_REPLICA_MISMATCH',
        severity: deployment.readyReplicas === 0 ? 'CRITICAL' : 'HIGH',
        resourceKind: 'Deployment',
        resourceName: deployment.name,
        resourceUid: deployment.uid,
        namespace: deployment.namespace,
        deploymentName: deployment.name,
        message:
          deployment.desiredReplicas < expectedBaseline
            ? `Deployment ${deployment.name} scaled down to ${deployment.desiredReplicas} replicas (expected baseline ${expectedBaseline})`
            : `Deployment ${deployment.name} has ${deployment.readyReplicas}/${deployment.desiredReplicas} ready replicas`,
        sourceTimestamp: null,
        relatedExperimentId: null,
        telemetry: {
          desiredReplicas: deployment.desiredReplicas,
          expectedReplicas: expectedBaseline,
          readyReplicas: deployment.readyReplicas,
          availableReplicas: deployment.availableReplicas
        }
      });
    } else {
      await this.resolveByKey(key, `Deployment ${deployment.name} restored ${deployment.readyReplicas}/${deployment.desiredReplicas} replicas`);
    }
  }

  async evaluateKubernetesEvent(event: NormalizedK8sEvent): Promise<void> {
    if (event.reason === 'Unhealthy' && event.involvedObjectKind === 'Pod') {
      const tracked = this.knownPodsByNsName.get(`${event.namespace}/${event.involvedObjectName}`);
      const isLiveness = event.message.toLowerCase().includes('liveness');
      if (!isLiveness) {
        if (!tracked) {
          return;
        }
        const startedAt = parseUtcDate(tracked.startTimestamp) ?? parseUtcDate(tracked.creationTimestamp);
        const ageMs = startedAt ? Date.now() - startedAt.getTime() : this.podStartupGraceMs + 1;
        if (!tracked.ready && ageMs < this.podStartupGraceMs) {
          return;
        }
      }
      await this.raiseOrUpdate({
        category: 'POD_READINESS_FAILURE',
        severity: 'HIGH',
        resourceKind: 'Pod',
        resourceName: event.involvedObjectName,
        resourceUid: event.involvedObjectUid,
        namespace: event.namespace,
        deploymentName: tracked?.deploymentName ?? null,
        message: event.message || `Pod ${event.involvedObjectName} reported Unhealthy probe event`,
        sourceTimestamp: event.sourceTimestamp,
        relatedExperimentId: null,
        telemetry: { reason: event.reason, eventId: event.eventId }
      });
    }
  }

  async evaluateResources(snapshot: ResourceMetricsSnapshot): Promise<void> {
    for (const node of snapshot.nodes) {
      const nodeKey = dedupKey('NODE_NOT_READY', '_cluster', 'Node', node.name);
      if (!node.ready || node.memoryPressure || node.diskPressure || node.pidPressure) {
        await this.raiseOrUpdate({
          category: 'NODE_NOT_READY',
          severity: 'CRITICAL',
          resourceKind: 'Node',
          resourceName: node.name,
          resourceUid: node.uid,
          namespace: '_cluster',
          deploymentName: null,
          message: `Node ${node.name} status=${node.status} (memoryPressure=${node.memoryPressure}, diskPressure=${node.diskPressure}, pidPressure=${node.pidPressure})`,
          sourceTimestamp: null,
          relatedExperimentId: null,
          telemetry: { ...node }
        });
      } else {
        await this.resolveByKey(nodeKey, `Node ${node.name} is Ready with no resource pressure`);
      }
    }

    if (!snapshot.metricsServerAvailable) {
      return;
    }

    for (const podMetric of snapshot.pods) {
      const cpuKey = dedupKey('HIGH_CPU_UTILIZATION', podMetric.namespace, 'Pod', podMetric.podName);
      if (
        podMetric.cpuUtilizationPercent !== null &&
        podMetric.cpuUtilizationPercent >= this.cpuThresholdPercent
      ) {
        await this.raiseOrUpdate({
          category: 'HIGH_CPU_UTILIZATION',
          severity: 'MEDIUM',
          resourceKind: 'Pod',
          resourceName: podMetric.podName,
          resourceUid: null,
          namespace: podMetric.namespace,
          deploymentName: null,
          message: `Pod ${podMetric.podName} CPU utilization at ${podMetric.cpuUtilizationPercent}% (threshold ${this.cpuThresholdPercent}%)`,
          sourceTimestamp: parseUtcDate(podMetric.timestamp),
          relatedExperimentId: null,
          telemetry: { ...podMetric }
        });
      } else {
        await this.resolveByKey(cpuKey, 'Pod CPU utilization returned below alert threshold');
      }

      const memKey = dedupKey('HIGH_MEMORY_UTILIZATION', podMetric.namespace, 'Pod', podMetric.podName);
      if (
        podMetric.memoryUtilizationPercent !== null &&
        podMetric.memoryUtilizationPercent >= this.memoryThresholdPercent
      ) {
        await this.raiseOrUpdate({
          category: 'HIGH_MEMORY_UTILIZATION',
          severity: 'HIGH',
          resourceKind: 'Pod',
          resourceName: podMetric.podName,
          resourceUid: null,
          namespace: podMetric.namespace,
          deploymentName: null,
          message: `Pod ${podMetric.podName} memory utilization at ${podMetric.memoryUtilizationPercent}% (threshold ${this.memoryThresholdPercent}%)`,
          sourceTimestamp: parseUtcDate(podMetric.timestamp),
          relatedExperimentId: null,
          telemetry: { ...podMetric }
        });
      } else {
        await this.resolveByKey(memKey, 'Pod memory utilization returned below alert threshold');
      }
    }
  }

  async evaluateAppHealth(result: { url: string; healthy: boolean; statusCode: number | null; detail: string }): Promise<void> {
    const key = dedupKey('APP_HEALTH_CHECK_FAILURE', config.kubernetesNamespace, 'Service', config.victimDeploymentName);
    if (!result.healthy) {
      await this.raiseOrUpdate({
        category: 'APP_HEALTH_CHECK_FAILURE',
        severity: 'CRITICAL',
        resourceKind: 'Service',
        resourceName: config.victimDeploymentName,
        resourceUid: null,
        namespace: config.kubernetesNamespace,
        deploymentName: config.victimDeploymentName,
        message: `Application health check failed (${result.url}): ${result.detail}`,
        sourceTimestamp: null,
        relatedExperimentId: null,
        telemetry: result
      });
    } else {
      await this.resolveByKey(key, `Application health endpoint ${result.url} recovered`);
    }
  }

  async markRemediationStatus(
    failureId: string,
    status: FailureRecord['status'],
    remediationId: string
  ): Promise<FailureRecord | null> {
    const existing = this.failuresById.get(failureId);
    if (!existing) return null;

    existing.status = status;
    existing.relatedRemediationId = remediationId;
    existing.lastObservedAt = nowUtc();
    if (status === 'RESOLVED') {
      existing.resolvedAt = existing.lastObservedAt;
      this.activeByDedupKey.delete(existing.dedupKey);
    }
    await this.persistenceService.persistFailure(existing);
    for (const listener of this.listeners) {
      if (status === 'RESOLVED') {
        listener.onFailureResolved(existing);
      } else {
        listener.onFailureUpdated(existing);
      }
    }
    return existing;
  }

  getActiveFailures(): FailureRecord[] {
    return Array.from(this.activeByDedupKey.values()).sort(
      (a, b) => b.firstObservedAt.getTime() - a.firstObservedAt.getTime()
    );
  }

  getRecentFailures(): FailureRecord[] {
    const active = this.getActiveFailures();
    const activeIds = new Set(active.map((f) => f.failureId));
    return [...active, ...this.recentResolved.filter((r) => !activeIds.has(r.failureId))];
  }

  getFailureById(failureId: string): FailureRecord | undefined {
    return this.failuresById.get(failureId);
  }

  private async raiseOrUpdate(input: {
    category: FailureCategory;
    severity: IncidentSeverity;
    resourceKind: 'Pod' | 'Deployment' | 'Node' | 'Service';
    resourceName: string;
    resourceUid: string | null;
    namespace: string;
    deploymentName: string | null;
    message: string;
    sourceTimestamp: Date | null;
    relatedExperimentId: string | null;
    telemetry: Record<string, unknown>;
  }): Promise<FailureRecord> {
    const key = dedupKey(input.category, input.namespace, input.resourceKind, input.resourceName);
    const now = nowUtc();
    const existing = this.activeByDedupKey.get(key);

    if (existing) {
      existing.occurrenceCount += 1;
      existing.lastObservedAt = now;
      existing.message = input.message;
      existing.severity = input.severity;
      existing.telemetry = input.telemetry;
      if (!existing.relatedExperimentId && input.relatedExperimentId) {
        existing.relatedExperimentId = input.relatedExperimentId;
      }
      await this.persistenceService.persistFailure(existing);
      for (const listener of this.listeners) {
        listener.onFailureUpdated(existing);
      }
      return existing;
    }

    const failureId = `fail-${randomUUID()}`;
    const detectionLatencyMs = input.sourceTimestamp
      ? computeNonNegativeDurationMs(input.sourceTimestamp, now)
      : null;

    const record: FailureRecord = {
      failureId,
      dedupKey: key,
      category: input.category,
      severity: input.severity,
      resourceKind: input.resourceKind,
      resourceName: input.resourceName,
      resourceUid: input.resourceUid,
      namespace: input.namespace,
      deploymentName: input.deploymentName,
      status: 'OPEN',
      message: input.message,
      occurrenceCount: 1,
      firstObservedAt: now,
      lastObservedAt: now,
      resolvedAt: null,
      detectionLatencyMs,
      relatedExperimentId: input.relatedExperimentId,
      relatedIncidentId: null,
      relatedRemediationId: null,
      telemetry: input.telemetry
    };

    this.activeByDedupKey.set(key, record);
    this.failuresById.set(failureId, record);

    log.warn(
      {
        failureId,
        category: record.category,
        resource: `${record.resourceKind}/${record.resourceName}`,
        namespace: record.namespace
      },
      'Failure condition classified'
    );

    await this.persistenceService.persistFailure(record);
    for (const listener of this.listeners) {
      listener.onFailureDetected(record);
    }
    return record;
  }

  private async resolveByKey(key: string, resolutionMessage: string): Promise<void> {
    const existing = this.activeByDedupKey.get(key);
    if (!existing) return;

    this.activeByDedupKey.delete(key);
    existing.status = 'RESOLVED';
    existing.resolvedAt = nowUtc();
    existing.lastObservedAt = existing.resolvedAt;
    existing.message = resolutionMessage;

    this.recentResolved.unshift(existing);
    if (this.recentResolved.length > this.maxRecentResolved) {
      this.recentResolved.pop();
    }

    await this.persistenceService.persistFailure(existing);
    for (const listener of this.listeners) {
      listener.onFailureResolved(existing);
    }
  }
}

export function dedupKey(
  category: FailureCategory,
  namespace: string,
  resourceKind: string,
  resourceName: string
): string {
  return `${category}:${namespace}:${resourceKind}:${resourceName}`;
}
