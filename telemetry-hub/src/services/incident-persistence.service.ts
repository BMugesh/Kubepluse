import { config } from '../config/environment.js';
import type { DatabaseManager } from '../config/database.js';
import { FailureModel } from '../models/failure.model.js';
import { IncidentModel } from '../models/incident.model.js';
import { KubernetesEventModel } from '../models/kubernetes-event.model.js';
import { PodSnapshotModel } from '../models/pod-snapshot.model.js';
import { RemediationReadModel } from '../models/remediation.model.js';
import type {
  FailureCategory,
  FailureRecord,
  FailureStatus,
  IncidentRecord,
  IncidentSeverity,
  IncidentStatus,
  RemediationSummaryRecord
} from '../types/incident.types.js';
import type { MonitoredPod, NormalizedK8sEvent } from '../types/kubernetes.types.js';
import { createChildLogger } from '../utils/logger.js';

const log = createChildLogger('IncidentPersistence');

export interface IncidentQueryOptions {
  page: number;
  limit: number;
  status?: IncidentStatus;
  severity?: IncidentSeverity;
  namespace?: string;
  deployment?: string;
  from?: Date;
  to?: Date;
}

export interface EventQueryOptions {
  page: number;
  limit: number;
  namespace?: string;
  reason?: string;
  eventType?: string;
  involvedObjectUid?: string;
  relatedIncidentId?: string;
}

type PendingOperation =
  | { kind: 'incident'; payload: IncidentRecord }
  | { kind: 'event'; payload: NormalizedK8sEvent }
  | { kind: 'snapshot'; payload: MonitoredPod }
  | { kind: 'failure'; payload: FailureRecord };

export interface FailureQueryOptions {
  page: number;
  limit: number;
  status?: FailureStatus;
  category?: FailureCategory;
  severity?: IncidentSeverity;
  namespace?: string;
}

export interface RemediationAggregateStats {
  total: number;
  succeeded: number;
  failed: number;
  escalated: number;
  averageDurationMs: number | null;
  averageDetectionLatencyMs: number | null;
}

export interface IncidentAggregateStats {
  totalIncidents: number;
  activeIncidents: number;
  recoveredIncidents: number;
  failedIncidents: number;
  timedOutIncidents: number;
  averageObservedRecoveryTimeMs: number | null;
  minObservedRecoveryTimeMs: number | null;
  maxObservedRecoveryTimeMs: number | null;
}

export class IncidentPersistenceService {
  private readonly pendingQueue: PendingOperation[] = [];
  private readonly lastSnapshotSignatures = new Map<string, string>();
  private droppedWrites = 0;
  private isFlushing = false;

  constructor(
    private readonly databaseManager: DatabaseManager,
    private readonly maxBufferSize = config.mongoBufferMaxSize
  ) {
    this.databaseManager.setBufferStatsProvider(() => ({
      bufferedWrites: this.pendingQueue.length,
      droppedWrites: this.droppedWrites
    }));

    this.databaseManager.onConnected(async () => {
      await this.flushPendingWrites();
    });
  }

  async persistIncident(incident: IncidentRecord): Promise<boolean> {
    if (!this.databaseManager.isConnected()) {
      this.enqueue({ kind: 'incident', payload: cloneIncident(incident) });
      return false;
    }

    try {
      await this.writeIncidentToMongo(incident);
      return true;
    } catch (err) {
      log.error(
        { incidentId: incident.incidentId, err: err instanceof Error ? err.message : String(err) },
        'Failed to persist incident; buffering in memory'
      );
      this.enqueue({ kind: 'incident', payload: cloneIncident(incident) });
      return false;
    }
  }

  async persistKubernetesEvent(event: NormalizedK8sEvent): Promise<boolean> {
    if (!this.databaseManager.isConnected()) {
      this.enqueue({ kind: 'event', payload: { ...event } });
      return false;
    }

    try {
      await this.writeEventToMongo(event);
      return true;
    } catch (err) {
      log.error(
        { eventId: event.eventId, err: err instanceof Error ? err.message : String(err) },
        'Failed to persist Kubernetes event; buffering in memory'
      );
      this.enqueue({ kind: 'event', payload: { ...event } });
      return false;
    }
  }

  async persistPodSnapshotIfChanged(pod: MonitoredPod): Promise<boolean> {
    const signature = `${pod.phase}|${pod.ready}|${pod.state}|${pod.restartCount}|${pod.podIP ?? ''}|${pod.nodeName ?? ''}`;
    if (this.lastSnapshotSignatures.get(pod.podUid) === signature) {
      return false;
    }
    this.lastSnapshotSignatures.set(pod.podUid, signature);
    if (pod.state === 'Deleted') {
      this.lastSnapshotSignatures.delete(pod.podUid);
    }

    if (!this.databaseManager.isConnected()) {
      this.enqueue({ kind: 'snapshot', payload: { ...pod } });
      return false;
    }

    try {
      await this.writeSnapshotToMongo(pod);
      return true;
    } catch (err) {
      log.error(
        { podUid: pod.podUid, err: err instanceof Error ? err.message : String(err) },
        'Failed to persist pod snapshot; buffering in memory'
      );
      this.enqueue({ kind: 'snapshot', payload: { ...pod } });
      return false;
    }
  }

  async persistFailure(failure: FailureRecord): Promise<boolean> {
    if (!this.databaseManager.isConnected()) {
      this.enqueue({ kind: 'failure', payload: cloneFailure(failure) });
      return false;
    }

    try {
      await this.writeFailureToMongo(failure);
      return true;
    } catch (err) {
      log.error(
        { failureId: failure.failureId, err: err instanceof Error ? err.message : String(err) },
        'Failed to persist failure record; buffering in memory'
      );
      this.enqueue({ kind: 'failure', payload: cloneFailure(failure) });
      return false;
    }
  }

  async flushPendingWrites(): Promise<number> {
    if (this.isFlushing || !this.databaseManager.isConnected() || this.pendingQueue.length === 0) {
      return 0;
    }

    this.isFlushing = true;
    let flushed = 0;
    try {
      while (this.pendingQueue.length > 0 && this.databaseManager.isConnected()) {
        const next = this.pendingQueue[0];
        if (!next) {
          break;
        }
        try {
          if (next.kind === 'incident') {
            await this.writeIncidentToMongo(next.payload);
          } else if (next.kind === 'event') {
            await this.writeEventToMongo(next.payload);
          } else if (next.kind === 'failure') {
            await this.writeFailureToMongo(next.payload);
          } else {
            await this.writeSnapshotToMongo(next.payload);
          }
          this.pendingQueue.shift();
          flushed++;
        } catch (err) {
          log.warn(
            { remaining: this.pendingQueue.length, err: err instanceof Error ? err.message : String(err) },
            'Deferred flush stopped due to MongoDB write error'
          );
          break;
        }
      }

      if (flushed > 0) {
        log.info({ flushed, remaining: this.pendingQueue.length }, 'Flushed buffered MongoDB writes');
      }
      return flushed;
    } finally {
      this.isFlushing = false;
    }
  }

  async queryIncidents(options: IncidentQueryOptions): Promise<{
    items: IncidentRecord[];
    total: number;
    page: number;
    limit: number;
  }> {
    const query: Record<string, unknown> = {};
    if (options.status) query.status = options.status;
    if (options.severity) query.severity = options.severity;
    if (options.namespace) query.namespace = options.namespace;
    if (options.deployment) query.deploymentName = options.deployment;
    if (options.from || options.to) {
      const dateRange: Record<string, Date> = {};
      if (options.from) dateRange.$gte = options.from;
      if (options.to) dateRange.$lte = options.to;
      query.detectionTimestamp = dateRange;
    }

    const skip = (options.page - 1) * options.limit;
    const [docs, total] = await Promise.all([
      IncidentModel.find(query)
        .sort({ detectionTimestamp: -1 })
        .skip(skip)
        .limit(options.limit)
        .lean(),
      IncidentModel.countDocuments(query)
    ]);

    return {
      items: docs.map(toIncidentRecord),
      total,
      page: options.page,
      limit: options.limit
    };
  }

  async getIncidentById(incidentId: string): Promise<IncidentRecord | null> {
    const doc = await IncidentModel.findOne({ incidentId }).lean();
    return doc ? toIncidentRecord(doc) : null;
  }

  async getActiveIncidentsFromDb(): Promise<IncidentRecord[]> {
    if (!this.databaseManager.isConnected()) {
      return [];
    }
    const docs = await IncidentModel.find({
      status: { $in: ['DETECTED', 'INVESTIGATING', 'RECOVERING'] }
    })
      .sort({ detectionTimestamp: -1 })
      .lean();
    return docs.map(toIncidentRecord);
  }

  async getActiveFailuresFromDb(): Promise<FailureRecord[]> {
    if (!this.databaseManager.isConnected()) {
      return [];
    }
    const docs = await FailureModel.find({
      status: { $in: ['OPEN', 'REMEDIATING', 'ESCALATED'] }
    })
      .sort({ firstObservedAt: -1 })
      .lean();
    return docs.map(toFailureRecord);
  }

  async queryFailures(options: FailureQueryOptions): Promise<{
    items: FailureRecord[];
    total: number;
    page: number;
    limit: number;
  }> {
    const query: Record<string, unknown> = {};
    if (options.status) query.status = options.status;
    if (options.category) query.category = options.category;
    if (options.severity) query.severity = options.severity;
    if (options.namespace) query.namespace = options.namespace;

    const skip = (options.page - 1) * options.limit;
    const [docs, total] = await Promise.all([
      FailureModel.find(query).sort({ lastObservedAt: -1 }).skip(skip).limit(options.limit).lean(),
      FailureModel.countDocuments(query)
    ]);
    return {
      items: docs.map(toFailureRecord),
      total,
      page: options.page,
      limit: options.limit
    };
  }

  async getFailureById(failureId: string): Promise<FailureRecord | null> {
    if (!this.databaseManager.isConnected()) return null;
    const doc = await FailureModel.findOne({ failureId }).lean();
    return doc ? toFailureRecord(doc) : null;
  }

  async queryRemediations(limit = 50): Promise<RemediationSummaryRecord[]> {
    if (!this.databaseManager.isConnected()) return [];
    const docs = await RemediationReadModel.find({})
      .sort({ startedAt: -1 })
      .limit(limit)
      .lean();
    return docs.map(toRemediationSummaryRecord);
  }

  async getRemediationAggregateStats(): Promise<RemediationAggregateStats> {
    if (!this.databaseManager.isConnected()) {
      return {
        total: 0,
        succeeded: 0,
        failed: 0,
        escalated: 0,
        averageDurationMs: null,
        averageDetectionLatencyMs: null
      };
    }

    const [remStatuses, remTiming, detectTiming] = await Promise.all([
      RemediationReadModel.aggregate<{ _id: string; count: number }>([
        { $group: { _id: '$status', count: { $sum: 1 } } }
      ]),
      RemediationReadModel.aggregate<{ _id: null; avgMs: number }>([
        { $match: { status: 'SUCCEEDED', durationMs: { $ne: null, $gte: 0 } } },
        { $group: { _id: null, avgMs: { $avg: '$durationMs' } } }
      ]),
      FailureModel.aggregate<{ _id: null; avgMs: number }>([
        { $match: { detectionLatencyMs: { $ne: null, $gte: 0 } } },
        { $group: { _id: null, avgMs: { $avg: '$detectionLatencyMs' } } }
      ])
    ]);

    const map = new Map<string, number>();
    let total = 0;
    for (const s of remStatuses) {
      map.set(s._id, s.count);
      total += s.count;
    }

    return {
      total,
      succeeded: map.get('SUCCEEDED') ?? 0,
      failed: map.get('FAILED') ?? 0,
      escalated: map.get('ESCALATED') ?? 0,
      averageDurationMs: remTiming[0] ? Math.round(remTiming[0].avgMs) : null,
      averageDetectionLatencyMs: detectTiming[0] ? Math.round(detectTiming[0].avgMs) : null
    };
  }

  async queryEvents(options: EventQueryOptions): Promise<{
    items: NormalizedK8sEvent[];
    total: number;
    page: number;
    limit: number;
  }> {
    const query: Record<string, unknown> = {};
    if (options.namespace) query.namespace = options.namespace;
    if (options.reason) query.reason = options.reason;
    if (options.eventType) query.eventType = options.eventType;
    if (options.involvedObjectUid) query.involvedObjectUid = options.involvedObjectUid;
    if (options.relatedIncidentId) query.relatedIncidentId = options.relatedIncidentId;

    const skip = (options.page - 1) * options.limit;
    const [docs, total] = await Promise.all([
      KubernetesEventModel.find(query)
        .sort({ observedTimestamp: -1 })
        .skip(skip)
        .limit(options.limit)
        .lean(),
      KubernetesEventModel.countDocuments(query)
    ]);

    return {
      items: docs.map(toNormalizedEvent),
      total,
      page: options.page,
      limit: options.limit
    };
  }

  async getEventsByIncidentId(incidentId: string): Promise<NormalizedK8sEvent[]> {
    const incident = await this.getIncidentById(incidentId);
    const eventIds = incident?.relatedKubernetesEventIds ?? [];
    const docs = await KubernetesEventModel.find({
      $or: [
        { relatedIncidentId: incidentId },
        ...(eventIds.length > 0 ? [{ eventId: { $in: eventIds } }] : [])
      ]
    })
      .sort({ observedTimestamp: 1 })
      .lean();
    return docs.map(toNormalizedEvent);
  }

  async getIncidentAggregateStats(): Promise<IncidentAggregateStats> {
    const [statusCounts, recoveryStats] = await Promise.all([
      IncidentModel.aggregate<{ _id: IncidentStatus; count: number }>([
        { $group: { _id: '$status', count: { $sum: 1 } } }
      ]),
      IncidentModel.aggregate<{
        _id: null;
        avgMs: number;
        minMs: number;
        maxMs: number;
      }>([
        {
          $match: {
            status: 'RECOVERED',
            recoveryTimestamp: { $ne: null },
            observedRecoveryTimeMs: { $ne: null, $gte: 0 }
          }
        },
        {
          $group: {
            _id: null,
            avgMs: { $avg: '$observedRecoveryTimeMs' },
            minMs: { $min: '$observedRecoveryTimeMs' },
            maxMs: { $max: '$observedRecoveryTimeMs' }
          }
        }
      ])
    ]);

    const counts = new Map<IncidentStatus, number>();
    let total = 0;
    for (const entry of statusCounts) {
      counts.set(entry._id, entry.count);
      total += entry.count;
    }

    const active =
      (counts.get('DETECTED') ?? 0) +
      (counts.get('INVESTIGATING') ?? 0) +
      (counts.get('RECOVERING') ?? 0);
    const recovered = counts.get('RECOVERED') ?? 0;
    const failed = counts.get('FAILED') ?? 0;
    const timedOut = counts.get('TIMED_OUT') ?? 0;

    const timing = recoveryStats[0];
    return {
      totalIncidents: total,
      activeIncidents: active,
      recoveredIncidents: recovered,
      failedIncidents: failed,
      timedOutIncidents: timedOut,
      averageObservedRecoveryTimeMs: timing ? Math.round(timing.avgMs) : null,
      minObservedRecoveryTimeMs: timing ? timing.minMs : null,
      maxObservedRecoveryTimeMs: timing ? timing.maxMs : null
    };
  }

  getBufferStats(): { bufferedWrites: number; droppedWrites: number } {
    return {
      bufferedWrites: this.pendingQueue.length,
      droppedWrites: this.droppedWrites
    };
  }

  private enqueue(op: PendingOperation): void {
    if (this.pendingQueue.length >= this.maxBufferSize) {
      this.pendingQueue.shift();
      this.droppedWrites++;
    }
    this.pendingQueue.push(op);
  }

  private async writeIncidentToMongo(incident: IncidentRecord): Promise<void> {
    await IncidentModel.findOneAndUpdate(
      { incidentId: incident.incidentId },
      {
        $set: {
          incidentType: incident.incidentType,
          namespace: incident.namespace,
          deploymentName: incident.deploymentName,
          replicaSetName: incident.replicaSetName,
          originalPodName: incident.originalPodName,
          originalPodUid: incident.originalPodUid,
          replacementPodName: incident.replacementPodName,
          replacementPodUid: incident.replacementPodUid,
          status: incident.status,
          severity: incident.severity,
          description: incident.description,
          detectionTimestamp: incident.detectionTimestamp,
          sourceEventTimestamp: incident.sourceEventTimestamp,
          observationTimestamp: incident.observationTimestamp,
          recoveryTimestamp: incident.recoveryTimestamp,
          observedRecoveryTimeMs: incident.observedRecoveryTimeMs,
          relatedExperimentId: incident.relatedExperimentId,
          relatedKubernetesEventIds: incident.relatedKubernetesEventIds,
          timeline: incident.timeline
        }
      },
      { upsert: true, returnDocument: 'after', runValidators: true }
    );
  }

  private async writeEventToMongo(event: NormalizedK8sEvent): Promise<void> {
    await KubernetesEventModel.updateOne(
      { eventId: event.eventId },
      {
        $setOnInsert: {
          eventId: event.eventId,
          namespace: event.namespace,
          involvedObjectKind: event.involvedObjectKind,
          involvedObjectName: event.involvedObjectName,
          involvedObjectUid: event.involvedObjectUid,
          reason: event.reason,
          message: event.message,
          eventType: event.eventType,
          sourceTimestamp: event.sourceTimestamp,
          observedTimestamp: event.observedTimestamp,
          rawMetadata: event.rawMetadata
        },
        ...(event.relatedIncidentId ? { $set: { relatedIncidentId: event.relatedIncidentId } } : {})
      },
      { upsert: true }
    );
  }

  private async writeSnapshotToMongo(pod: MonitoredPod): Promise<void> {
    await PodSnapshotModel.create({
      podUid: pod.podUid,
      podName: pod.name,
      namespace: pod.namespace,
      deploymentName: pod.deploymentName,
      phase: pod.phase,
      ready: pod.ready,
      state: pod.state,
      restartCount: pod.restartCount,
      observedAt: new Date(pod.lastObservedTimestamp)
    });
  }

  private async writeFailureToMongo(failure: FailureRecord): Promise<void> {
    await FailureModel.findOneAndUpdate(
      { failureId: failure.failureId },
      {
        $set: {
          dedupKey: failure.dedupKey,
          category: failure.category,
          severity: failure.severity,
          resourceKind: failure.resourceKind,
          resourceName: failure.resourceName,
          resourceUid: failure.resourceUid,
          namespace: failure.namespace,
          deploymentName: failure.deploymentName,
          status: failure.status,
          message: failure.message,
          occurrenceCount: failure.occurrenceCount,
          firstObservedAt: failure.firstObservedAt,
          lastObservedAt: failure.lastObservedAt,
          resolvedAt: failure.resolvedAt,
          detectionLatencyMs: failure.detectionLatencyMs,
          relatedExperimentId: failure.relatedExperimentId,
          relatedIncidentId: failure.relatedIncidentId,
          relatedRemediationId: failure.relatedRemediationId,
          telemetry: failure.telemetry
        }
      },
      { upsert: true, returnDocument: 'after', runValidators: true }
    );
  }
}

function cloneFailure(failure: FailureRecord): FailureRecord {
  return {
    ...failure,
    firstObservedAt: new Date(failure.firstObservedAt),
    lastObservedAt: new Date(failure.lastObservedAt),
    resolvedAt: failure.resolvedAt ? new Date(failure.resolvedAt) : null,
    telemetry: { ...failure.telemetry }
  };
}

function toFailureRecord(doc: Record<string, any>): FailureRecord {
  return {
    failureId: doc.failureId,
    dedupKey: doc.dedupKey,
    category: doc.category,
    severity: doc.severity,
    resourceKind: doc.resourceKind,
    resourceName: doc.resourceName,
    resourceUid: doc.resourceUid ?? null,
    namespace: doc.namespace,
    deploymentName: doc.deploymentName ?? null,
    status: doc.status,
    message: doc.message,
    occurrenceCount: doc.occurrenceCount ?? 1,
    firstObservedAt: new Date(doc.firstObservedAt),
    lastObservedAt: new Date(doc.lastObservedAt),
    resolvedAt: doc.resolvedAt ? new Date(doc.resolvedAt) : null,
    detectionLatencyMs: doc.detectionLatencyMs ?? null,
    relatedExperimentId: doc.relatedExperimentId ?? null,
    relatedIncidentId: doc.relatedIncidentId ?? null,
    relatedRemediationId: doc.relatedRemediationId ?? null,
    telemetry: doc.telemetry ?? {}
  };
}

function toRemediationSummaryRecord(doc: Record<string, any>): RemediationSummaryRecord {
  return {
    remediationId: doc.remediationId,
    failureId: doc.failureId,
    failureCategory: doc.failureCategory,
    namespace: doc.namespace,
    targetKind: doc.targetKind,
    targetName: doc.targetName,
    deploymentName: doc.deploymentName ?? null,
    strategy: doc.strategy,
    status: doc.status,
    attemptNumber: doc.attemptNumber ?? 1,
    maxAttempts: doc.maxAttempts ?? 2,
    triggeredBy: doc.triggeredBy ?? 'AUTONOMOUS',
    startedAt: new Date(doc.startedAt),
    completedAt: doc.completedAt ? new Date(doc.completedAt) : null,
    durationMs: doc.durationMs ?? null,
    message: doc.message,
    verificationSummary: doc.verificationSummary ?? null
  };
}

function cloneIncident(incident: IncidentRecord): IncidentRecord {
  return {
    ...incident,
    detectionTimestamp: new Date(incident.detectionTimestamp),
    sourceEventTimestamp: incident.sourceEventTimestamp ? new Date(incident.sourceEventTimestamp) : null,
    observationTimestamp: new Date(incident.observationTimestamp),
    recoveryTimestamp: incident.recoveryTimestamp ? new Date(incident.recoveryTimestamp) : null,
    relatedKubernetesEventIds: [...incident.relatedKubernetesEventIds],
    timeline: incident.timeline.map((t) => ({ ...t }))
  };
}

function toIncidentRecord(doc: Record<string, any>): IncidentRecord {
  return {
    incidentId: doc.incidentId,
    incidentType: doc.incidentType,
    namespace: doc.namespace,
    deploymentName: doc.deploymentName,
    replicaSetName: doc.replicaSetName ?? null,
    originalPodName: doc.originalPodName,
    originalPodUid: doc.originalPodUid,
    replacementPodName: doc.replacementPodName ?? null,
    replacementPodUid: doc.replacementPodUid ?? null,
    status: doc.status,
    severity: doc.severity,
    description: doc.description,
    detectionTimestamp: new Date(doc.detectionTimestamp),
    sourceEventTimestamp: doc.sourceEventTimestamp ? new Date(doc.sourceEventTimestamp) : null,
    observationTimestamp: new Date(doc.observationTimestamp),
    recoveryTimestamp: doc.recoveryTimestamp ? new Date(doc.recoveryTimestamp) : null,
    observedRecoveryTimeMs: doc.observedRecoveryTimeMs ?? null,
    relatedExperimentId: doc.relatedExperimentId ?? null,
    relatedKubernetesEventIds: Array.isArray(doc.relatedKubernetesEventIds)
      ? doc.relatedKubernetesEventIds
      : [],
    timeline: Array.isArray(doc.timeline)
      ? doc.timeline.map((t: any) => ({
          status: t.status,
          timestamp: t.timestamp,
          note: t.note
        }))
      : [],
    createdAt: doc.createdAt ? new Date(doc.createdAt) : undefined,
    updatedAt: doc.updatedAt ? new Date(doc.updatedAt) : undefined
  };
}

function toNormalizedEvent(doc: Record<string, any>): NormalizedK8sEvent {
  return {
    eventId: doc.eventId,
    namespace: doc.namespace,
    involvedObjectKind: doc.involvedObjectKind,
    involvedObjectName: doc.involvedObjectName,
    involvedObjectUid: doc.involvedObjectUid ?? null,
    reason: doc.reason,
    message: doc.message,
    eventType: doc.eventType,
    sourceTimestamp: doc.sourceTimestamp ? new Date(doc.sourceTimestamp) : null,
    observedTimestamp: new Date(doc.observedTimestamp),
    relatedIncidentId: doc.relatedIncidentId ?? null,
    rawMetadata: doc.rawMetadata ?? {}
  };
}
