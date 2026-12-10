import type { IncidentRecord, TelemetryMetrics } from './incident.types.js';
import type { MonitoredDeployment, MonitoredPod } from './kubernetes.types.js';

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
  victimDeployment: MonitoredDeployment | null;
  chaosEngineDeployment: MonitoredDeployment | null;
  desiredReplicaCount: number;
  readyReplicaCount: number;
  activeIncidents: IncidentRecord[];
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
