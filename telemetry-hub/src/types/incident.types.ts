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

export type FailureCategory =
  | 'CRASH_LOOP_BACKOFF'
  | 'IMAGE_PULL_BACKOFF'
  | 'OOM_KILLED'
  | 'POD_READINESS_FAILURE'
  | 'RESTART_SPIKE'
  | 'POD_DELETED'
  | 'DEPLOYMENT_REPLICA_MISMATCH'
  | 'NODE_NOT_READY'
  | 'HIGH_CPU_UTILIZATION'
  | 'HIGH_MEMORY_UTILIZATION'
  | 'APP_HEALTH_CHECK_FAILURE';

export type FailureStatus = 'OPEN' | 'REMEDIATING' | 'RESOLVED' | 'ESCALATED';

export interface FailureRecord {
  failureId: string;
  dedupKey: string;
  category: FailureCategory;
  severity: IncidentSeverity;
  resourceKind: 'Pod' | 'Deployment' | 'Node' | 'Service';
  resourceName: string;
  resourceUid: string | null;
  namespace: string;
  deploymentName: string | null;
  status: FailureStatus;
  message: string;
  occurrenceCount: number;
  firstObservedAt: Date;
  lastObservedAt: Date;
  resolvedAt: Date | null;
  detectionLatencyMs: number | null;
  relatedExperimentId: string | null;
  relatedIncidentId: string | null;
  relatedRemediationId: string | null;
  telemetry: Record<string, unknown>;
}

export interface RemediationSummaryRecord {
  remediationId: string;
  failureId: string;
  failureCategory: FailureCategory;
  namespace: string;
  targetKind: string;
  targetName: string;
  deploymentName: string | null;
  strategy: string;
  status: 'PENDING' | 'EXECUTING' | 'VERIFYING' | 'SUCCEEDED' | 'FAILED' | 'ESCALATED' | 'SKIPPED';
  attemptNumber: number;
  maxAttempts: number;
  triggeredBy: 'AUTONOMOUS' | 'MANUAL';
  startedAt: Date;
  completedAt: Date | null;
  durationMs: number | null;
  message: string;
  verificationSummary: string | null;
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
  averageDetectionLatencyMs: number | null;
  remediationTotal: number;
  remediationSucceeded: number;
  remediationFailed: number;
  remediationEscalated: number;
  remediationSuccessRate: number | null;
  averageRemediationDurationMs: number | null;
  openFailureCount: number;
  nodeCount: number;
  readyNodeCount: number;
  metricsServerAvailable: boolean;
  clusterCpuUsagePercent: number | null;
  clusterMemoryUsagePercent: number | null;
  currentPodCount: number;
  readyPodCount: number;
  desiredReplicaCount: number;
  currentReadyReplicaCount: number;
  containerRestartTotal: number;
  computedAt: string;
}
