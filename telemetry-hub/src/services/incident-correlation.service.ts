import { config } from '../config/environment.js';
import type { IncidentRecord } from '../types/incident.types.js';
import type { MonitoredPod, NormalizedK8sEvent } from '../types/kubernetes.types.js';
import type { ChaosExperimentCorrelation } from '../types/telemetry.types.js';
import { parseUtcDate } from '../utils/date.utils.js';
import type { ChaosEngineIntegrationService } from './chaos-engine-integration.service.js';

export class IncidentCorrelationService {
  constructor(
    private readonly chaosIntegration: ChaosEngineIntegrationService,
    private readonly detectionWindowMs = config.incidentDetectionWindowMs
  ) {}

  /**
   * Matches a newly observed Pod to an active incident using Kubernetes ownership
   * metadata (namespace, deployment, ReplicaSet, labels, distinct UID, and timestamps),
   * never solely by pod name prefix similarity.
   */
  findMatchingActiveIncidentForReplacement(
    candidatePod: MonitoredPod,
    activeIncidents: IncidentRecord[],
    preExistingPodUidsByIncident?: ReadonlyMap<string, ReadonlySet<string>>
  ): IncidentRecord | null {
    if (candidatePod.state === 'Deleted' || candidatePod.state === 'Terminating') {
      return null;
    }

    const candidateCreatedAt = parseUtcDate(candidatePod.creationTimestamp);

    for (const incident of activeIncidents) {
      if (incident.incidentType === 'CONTAINER_RESTART_DISRUPTION') {
        continue;
      }
      if (incident.namespace !== candidatePod.namespace) {
        continue;
      }
      if (incident.deploymentName !== candidatePod.deploymentName) {
        continue;
      }
      if (incident.originalPodUid === candidatePod.podUid) {
        continue;
      }
      const baseline = preExistingPodUidsByIncident?.get(incident.incidentId);
      if (baseline?.has(candidatePod.podUid)) {
        continue;
      }
      if (incident.replacementPodUid && incident.replacementPodUid !== candidatePod.podUid) {
        continue;
      }
      if (
        incident.replicaSetName &&
        candidatePod.replicaSetName &&
        incident.replicaSetName !== candidatePod.replicaSetName
      ) {
        continue;
      }

      if (candidateCreatedAt) {
        const earliestAllowed = incident.detectionTimestamp.getTime() - 5000;
        if (candidateCreatedAt.getTime() < earliestAllowed) {
          continue;
        }
      }

      return incident;
    }

    return null;
  }

  /**
   * Matches a Kubernetes Event to an active or recent incident by UID, owner ReplicaSet,
   * or pod name reference within the configured detection window.
   */
  findMatchingIncidentForEvent(
    event: NormalizedK8sEvent,
    candidates: IncidentRecord[]
  ): IncidentRecord | null {
    const eventTimeMs = (event.sourceTimestamp ?? event.observedTimestamp).getTime();

    for (const incident of candidates) {
      if (event.namespace !== incident.namespace) {
        continue;
      }

      if (
        event.involvedObjectUid &&
        (event.involvedObjectUid === incident.originalPodUid ||
          event.involvedObjectUid === incident.replacementPodUid)
      ) {
        return incident;
      }

      const deltaMs = Math.abs(eventTimeMs - incident.detectionTimestamp.getTime());
      if (deltaMs > this.detectionWindowMs) {
        continue;
      }

      if (
        event.involvedObjectName === incident.originalPodName ||
        (incident.replacementPodName && event.involvedObjectName === incident.replacementPodName)
      ) {
        return incident;
      }

      if (
        event.involvedObjectKind === 'ReplicaSet' &&
        incident.replicaSetName &&
        event.involvedObjectName === incident.replicaSetName &&
        (event.message.includes(incident.originalPodName) ||
          (incident.replacementPodName !== null && event.message.includes(incident.replacementPodName)))
      ) {
        return incident;
      }
    }

    return null;
  }

  async correlateChaosExperiment(incident: IncidentRecord): Promise<ChaosExperimentCorrelation | null> {
    return this.chaosIntegration.findExperimentForPod(
      incident.originalPodName,
      incident.detectionTimestamp,
      this.detectionWindowMs
    );
  }
}
