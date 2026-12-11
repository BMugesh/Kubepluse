export type NavPageId =
  | 'overview'
  | 'cluster'
  | 'chaos'
  | 'incidents'
  | 'self-healing'
  | 'recovery-history'
  | 'telemetry'
  | 'workloads'
  | 'settings'
  | 'docs';

export interface OwnerReferenceInfo {
  kind: string;
  name: string;
  uid: string;
}

export interface ContainerStateSummary {
  name: string;
  ready: boolean;
  restartCount: number;
  state: 'running' | 'waiting' | 'terminated' | 'unknown';
  reason: string | null;
  lastTerminationReason: string | null;
  lastTerminationExitCode: number | null;
  lastTerminationFinishedAt: string | null;
}

export interface MonitoredPod {
  podUid: string;
  name: string;
  namespace: string;
  deploymentName: string;
  replicaSetName?: string | null;
  workloadRole: string;
  podIP: string | null;
  nodeName: string | null;
  ownerReferences?: OwnerReferenceInfo[];
  labels?: Record<string, string>;
  creationTimestamp?: string | null;
  startTimestamp?: string | null;
  phase: string;
  ready: boolean;
  state: string;
  restartCount: number;
  containerStates?: ContainerStateSummary[];
  lastTerminationReason: string | null;
  lastTerminationExitCode: number | null;
  cpuLimitMillicores?: number | null;
  memoryLimitBytes?: number | null;
  deletionTimestamp?: string | null;
  lastObservedTimestamp: string;
}

export interface MonitoredDeployment {
  name: string;
  namespace: string;
  uid?: string | null;
  desiredReplicas: number;
  readyReplicas: number;
  availableReplicas: number;
  updatedReplicas: number;
  paused: boolean;
  lastObservedTimestamp?: string;
}

export interface ClusterNodeInfo {
  name: string;
  uid?: string | null;
  ready: boolean;
  status: 'Ready' | 'NotReady' | 'Unknown';
  memoryPressure: boolean;
  diskPressure: boolean;
  pidPressure: boolean;
  kubeletVersion: string | null;
  osImage?: string | null;
  cpuCapacityMillicores?: number | null;
  memoryCapacityBytes?: number | null;
  cpuAllocatableMillicores: number | null;
  memoryAllocatableBytes: number | null;
  cpuUsageMillicores: number | null;
  memoryUsageBytes: number | null;
  cpuUsagePercent: number | null;
  memoryUsagePercent: number | null;
  lastObservedTimestamp?: string;
}

export interface NamespaceSummary {
  name: string;
  status: string;
  monitored: boolean;
  totalPods: number;
  readyPods: number;
  unhealthyPods: number;
}

export interface PodResourceUsage {
  podName: string;
  namespace: string;
  cpuUsageMillicores: number;
  memoryUsageBytes: number;
  cpuLimitMillicores?: number | null;
  memoryLimitBytes?: number | null;
  cpuUtilizationPercent: number | null;
  memoryUtilizationPercent: number | null;
  timestamp?: string;
}

export interface AppHealthStatus {
  url: string;
  healthy: boolean;
  statusCode: number | null;
  detail: string;
  checkedAt: string;
}

export interface ResourceSnapshotInfo {
  metricsServerAvailable: boolean;
  lastError: string | null;
  collectedAt?: string;
  pods: PodResourceUsage[];
  nodes: ClusterNodeInfo[];
  appHealth?: AppHealthStatus | null;
}

export interface FailureRecord {
  failureId: string;
  dedupKey?: string;
  category: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  resourceKind: string;
  resourceName: string;
  resourceUid: string | null;
  namespace: string;
  deploymentName: string | null;
  status: 'OPEN' | 'REMEDIATING' | 'RESOLVED' | 'ESCALATED';
  message: string;
  occurrenceCount: number;
  firstObservedAt: string;
  lastObservedAt: string;
  resolvedAt: string | null;
  detectionLatencyMs: number | null;
  relatedExperimentId: string | null;
  relatedIncidentId?: string | null;
  relatedRemediationId: string | null;
  telemetry?: Record<string, unknown>;
}

export interface IncidentTimelineEntry {
  status: string;
  timestamp: string;
  note: string;
}

export interface IncidentRecord {
  incidentId: string;
  incidentType: string;
  namespace: string;
  deploymentName: string;
  replicaSetName?: string | null;
  originalPodName: string;
  originalPodUid?: string;
  replacementPodName: string | null;
  replacementPodUid?: string | null;
  status: string;
  severity: string;
  description?: string;
  detectionTimestamp: string;
  sourceEventTimestamp?: string | null;
  observationTimestamp?: string;
  recoveryTimestamp: string | null;
  observedRecoveryTimeMs: number | null;
  relatedExperimentId: string | null;
  relatedKubernetesEventIds?: string[];
  timeline?: IncidentTimelineEntry[];
}

export interface NormalizedK8sEvent {
  eventId: string;
  namespace: string;
  involvedObjectKind: string;
  involvedObjectName: string;
  involvedObjectUid: string | null;
  reason: string;
  message: string;
  eventType: string;
  sourceTimestamp: string | null;
  observedTimestamp: string;
  relatedIncidentId: string | null;
  rawMetadata?: Record<string, unknown>;
}

export interface WorkloadStateSnapshot {
  capturedAt: string;
  exists: boolean;
  ready: boolean;
  phase?: string;
  desiredReplicas?: number | null;
  readyReplicas?: number | null;
  availableReplicas?: number | null;
  restartCount?: number | null;
  detail: string;
}

export interface RemediationExecution {
  remediationId: string;
  failureId: string;
  failureCategory: string;
  namespace: string;
  targetKind: string;
  targetName: string;
  deploymentName: string | null;
  strategy: string;
  status: string;
  attemptNumber: number;
  maxAttempts: number;
  triggeredBy: string;
  loopPrevented: boolean;
  beforeState: WorkloadStateSnapshot | null;
  afterState: WorkloadStateSnapshot | null;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  message: string;
  verificationSummary: string | null;
}

export interface PolicyConfigView {
  autoHealEnabled: boolean;
  autoRollbackEnabled: boolean;
  allowedNamespaces: string[];
  protectedDeployments: string[];
  expectedReplicaFloors?: Record<string, number>;
  cooldownMs: number;
  maxRetriesPerResource: number;
  retryWindowMs?: number;
  verificationTimeoutMs: number;
  verificationPollMs?: number;
}

export interface TelemetryMetrics {
  totalIncidents: number;
  activeIncidents: number;
  recoveredIncidents: number;
  failedIncidents: number;
  timedOutIncidents: number;
  averageObservedRecoveryTimeMs: number | null;
  minObservedRecoveryTimeMs?: number | null;
  maxObservedRecoveryTimeMs?: number | null;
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

export interface TelemetryHealthData {
  status: string;
  uptimeSeconds: number;
  kubernetesConnected: boolean;
  mongoConnected: boolean;
  watchStatus: string;
  activeWatches: string[];
  namespace: string;
  monitoring?: {
    kubernetesConnected: boolean;
    watchStatus: string;
    activeWatches: string[];
    lastReconciledAt: string | null;
    reconnectAttempts: number;
    lastError: string | null;
  };
  persistence: {
    mongoConnected: boolean;
    bufferedWrites: number;
    droppedWrites: number;
    degradedMode: boolean;
    lastError?: string | null;
  };
  chaosEngineIntegration: {
    status: string;
    available: boolean;
    url?: string | null;
    lastError?: string | null;
  };
}

export interface ChaosHealthData {
  status: string;
  kubernetesConnected: boolean;
  targetNamespace?: string;
  targetDeployment?: string;
  deploymentAvailable: boolean;
  desiredReplicas?: number | null;
  readyReplicas?: number | null;
  activeExperimentId?: string | null;
  message: string;
}

export interface RemediationHealthData {
  status: string;
  uptimeSeconds?: number;
  mongoConnected: boolean;
  telemetryConnected: boolean;
  telemetryHubUrl?: string;
}

export interface ChaosCapability {
  type: string;
  supported: boolean;
  description: string;
  constraintNote: string;
}

export interface ChaosScenarioRecord {
  scenarioId: string;
  type: string;
  status: string;
  targetNamespace: string;
  targetDeployment: string;
  targetResourceName: string | null;
  reason: string;
  parameters?: Record<string, unknown>;
  observedImpact: string;
  succeeded: boolean;
  startTime: string;
  endTime: string | null;
  durationMs: number | null;
  cleanupCompleted: boolean;
  message: string;
}

export interface Phase2ExperimentResult {
  experimentId: string;
  status: string;
  targetNamespace: string;
  targetDeployment: string;
  terminatedPod: string | null;
  replacementPod: string | null;
  startTime: string;
  endTime: string | null;
  recoveryTimeMs: number | null;
  recoverySuccessful: boolean;
  message: string;
}

export interface TelemetrySample {
  timestamp: string;
  tsMs: number;
  cpuPercent: number | null;
  memoryPercent: number | null;
  readyPods: number;
  totalPods: number;
  openFailures: number;
  activeIncidents: number;
  restarts: number;
  metricsServerAvailable: boolean;
}

export type HealingStageKey = 'detect' | 'understand' | 'decide' | 'fix' | 'verify' | 'learn';

export type HealingStageState =
  | 'pending'
  | 'in_progress'
  | 'awaiting_verification'
  | 'completed'
  | 'failed'
  | 'skipped';

export interface HealingStageInfo {
  key: HealingStageKey;
  title: string;
  subtitle: string;
  state: HealingStageState;
  summary: string;
  timestamp: string | null;
}

export interface SelfHealingCase {
  caseId: string;
  title: string;
  category: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  namespace: string;
  resourceKind: string;
  resourceName: string;
  deploymentName: string | null;
  overallStatus: 'ACTIVE' | 'VERIFYING' | 'RECOVERED' | 'ESCALATED' | 'FAILED';
  detectedAt: string;
  resolvedAt: string | null;
  durationMs: number | null;
  failure: FailureRecord | null;
  incident: IncidentRecord | null;
  remediation: RemediationExecution | null;
  relatedScenario: ChaosScenarioRecord | null;
  relatedExperiment: Phase2ExperimentResult | null;
  stages: Record<HealingStageKey, HealingStageInfo>;
  activeStage: HealingStageKey;
}

export interface ActivityItem {
  id: string;
  timestamp: string;
  kind: 'failure' | 'incident' | 'remediation' | 'chaos' | 'k8s-event';
  tone: 'ok' | 'warn' | 'err' | 'info';
  title: string;
  detail: string;
  namespace: string;
  targetPage: NavPageId;
  targetCaseId?: string;
}
