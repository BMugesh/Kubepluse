export type PodTrackedState =
  | 'Pending'
  | 'Running'
  | 'Ready'
  | 'Not Ready'
  | 'Failed'
  | 'Unknown'
  | 'Terminating'
  | 'Deleted';

export type WorkloadRole = 'victim' | 'chaos-engine' | 'other';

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
  replicaSetName: string | null;
  workloadRole: WorkloadRole;
  podIP: string | null;
  nodeName: string | null;
  ownerReferences: OwnerReferenceInfo[];
  labels: Record<string, string>;
  creationTimestamp: string | null;
  startTimestamp: string | null;
  phase: string;
  ready: boolean;
  state: PodTrackedState;
  restartCount: number;
  containerStates: ContainerStateSummary[];
  lastTerminationReason: string | null;
  lastTerminationExitCode: number | null;
  cpuLimitMillicores?: number | null;
  memoryLimitBytes?: number | null;
  deletionTimestamp: string | null;
  lastObservedTimestamp: string;
}

export interface MonitoredDeployment {
  name: string;
  namespace: string;
  uid: string | null;
  desiredReplicas: number;
  readyReplicas: number;
  availableReplicas: number;
  updatedReplicas: number;
  paused: boolean;
  lastObservedTimestamp: string;
}

export interface MonitoredReplicaSet {
  name: string;
  namespace: string;
  uid: string | null;
  deploymentName: string | null;
  desiredReplicas: number;
  readyReplicas: number;
  availableReplicas: number;
  lastObservedTimestamp: string;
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
  sourceTimestamp: Date | null;
  observedTimestamp: Date;
  relatedIncidentId: string | null;
  rawMetadata: Record<string, unknown>;
}

export interface ClusterNodeInfo {
  name: string;
  uid: string | null;
  ready: boolean;
  status: 'Ready' | 'NotReady' | 'Unknown';
  memoryPressure: boolean;
  diskPressure: boolean;
  pidPressure: boolean;
  kubeletVersion: string | null;
  osImage: string | null;
  cpuCapacityMillicores: number | null;
  memoryCapacityBytes: number | null;
  cpuAllocatableMillicores: number | null;
  memoryAllocatableBytes: number | null;
  cpuUsageMillicores: number | null;
  memoryUsageBytes: number | null;
  cpuUsagePercent: number | null;
  memoryUsagePercent: number | null;
  lastObservedTimestamp: string;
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
  cpuLimitMillicores: number | null;
  memoryLimitBytes: number | null;
  cpuUtilizationPercent: number | null;
  memoryUtilizationPercent: number | null;
  timestamp: string;
}

export interface ResourceMetricsSnapshot {
  metricsServerAvailable: boolean;
  lastError: string | null;
  collectedAt: string;
  nodes: ClusterNodeInfo[];
  pods: PodResourceUsage[];
}
