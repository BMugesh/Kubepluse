export type IncidentStatus =
  | 'DETECTED'
  | 'INVESTIGATING'
  | 'RECOVERING'
  | 'RECOVERED'
  | 'FAILED'
  | 'TIMED_OUT';

export type IncidentType =
  | 'POD_DELETED'
  | 'POD_UNAVAILABLE'
  | 'CONTAINER_RESTART_DISRUPTION';

export type IncidentSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface IncidentTimelineEntry {
  status: IncidentStatus;
  timestamp: string;
  note: string;
}

export interface IncidentRecord {
  incidentId: string;
  incidentType: IncidentType;
  namespace: string;
  deploymentName: string;
  replicaSetName: string | null;
  originalPodName: string;
  originalPodUid: string;
  replacementPodName: string | null;
  replacementPodUid: string | null;
  status: IncidentStatus;
  severity: IncidentSeverity;
  description: string;
  detectionTimestamp: Date;
  sourceEventTimestamp: Date | null;
  observationTimestamp: Date;
  recoveryTimestamp: Date | null;
  observedRecoveryTimeMs: number | null;
  relatedExperimentId: string | null;
  relatedKubernetesEventIds: string[];
  timeline: IncidentTimelineEntry[];
  createdAt?: Date;
  updatedAt?: Date;
}

export interface TelemetryMetrics {
  totalIncidents: number;
  activeIncidents: number;
  recoveredIncidents: number;
  failedIncidents: number;
  timedOutIncidents: number;
  averageObservedRecoveryTimeMs: number | null;
  minObservedRecoveryTimeMs: number | null;
  maxObservedRecoveryTimeMs: number | null;
  mttrMs: number | null;
  recoverySuccessRate: number | null;
  currentPodCount: number;
  readyPodCount: number;
  desiredReplicaCount: number;
  currentReadyReplicaCount: number;
  containerRestartTotal: number;
  computedAt: string;
}
