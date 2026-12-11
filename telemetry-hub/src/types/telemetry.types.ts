import type { FailureRecord, IncidentRecord, RemediationSummaryRecord, TelemetryMetrics } from './incident.types.js';
import type {
  ClusterNodeInfo,
  MonitoredDeployment,
  MonitoredPod,
  NamespaceSummary
} from './kubernetes.types.js';

export type WatchStatus = 'INITIALIZING' | 'ACTIVE' | 'RECONNECTING' | 'DEGRADED' | 'STOPPED';

export interface MonitoringStatus {
  kubernetesConnected: boolean;
  watchStatus: WatchStatus;
  activeWatches: string[];
  lastReconciledAt: string | null;
  reconnectAttempts: number;
  lastError: string | null;
}

export interface PersistenceStatus {
  mongoConnected: boolean;
  state: 'connected' | 'connecting' | 'disconnected' | 'disconnecting';
  bufferedWrites: number;
  droppedWrites: number;
  lastError: string | null;
  degradedMode: boolean;
}

export interface ChaosEngineIntegrationStatus {
  configured: boolean;
  available: boolean;
  status: 'UP' | 'DEGRADED' | 'DISABLED';
  url: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
}

export interface RemediationEngineIntegrationStatus {
  configured: boolean;
  available: boolean;
  status: 'UP' | 'DEGRADED' | 'DISABLED';
  url: string | null;
  autoHealEnabled: boolean | null;
  lastCheckedAt: string | null;
  lastError: string | null;
}

export interface ChaosExperimentCorrelation {
  experimentId: string;
  status: string;
  terminatedPod: string | null;
  replacementPod: string | null;
  recoveryTimeMs: number | null;
  recoverySuccessful: boolean;
  startTime: string | null;
  endTime: string | null;
}

export interface ClusterSnapshotPayload {
  victimPods: MonitoredPod[];
  chaosEnginePods: MonitoredPod[];
  allPods: MonitoredPod[];
  victimDeployment: MonitoredDeployment | null;
  chaosEngineDeployment: MonitoredDeployment | null;
  deployments: MonitoredDeployment[];
  nodes: ClusterNodeInfo[];
  namespaces: NamespaceSummary[];
  desiredReplicaCount: number;
  readyReplicaCount: number;
  activeIncidents: IncidentRecord[];
  activeFailures: FailureRecord[];
  recentRemediations: RemediationSummaryRecord[];
  metrics: TelemetryMetrics;
  monitoring: MonitoringStatus;
  persistence: PersistenceStatus;
}

export interface SocketEventEnvelope<T = unknown> {
  eventId: string;
  timestamp: string;
  resourceId: string | null;
  data: T;
}

export interface ApiSuccessResponse<T> {
  success: true;
  data: T;
  timestamp: string;
  meta?: Record<string, unknown>;
}

export interface ApiErrorResponse {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
  timestamp: string;
}
