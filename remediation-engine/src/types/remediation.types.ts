export type RemediationStrategy =
  | 'RECREATE_UNHEALTHY_POD'
  | 'RESTORE_DEPLOYMENT_REPLICAS'
  | 'ROLLOUT_RESTART_DEPLOYMENT'
  | 'ROLLBACK_DEPLOYMENT'
  | 'ESCALATE_UNRECOVERABLE'
  | 'MONITOR_ONLY';

export type RemediationStatus =
  | 'PENDING'
  | 'EXECUTING'
  | 'VERIFYING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'ESCALATED'
  | 'SKIPPED';

export interface FailureEventInput {
  failureId: string;
  dedupKey: string;
  category: string;
  severity: string;
  resourceKind: 'Pod' | 'Deployment' | 'Node' | 'Service';
  resourceName: string;
  resourceUid: string | null;
  namespace: string;
  deploymentName: string | null;
  status: string;
  message: string;
  occurrenceCount: number;
  firstObservedAt?: string | Date;
  lastObservedAt?: string | Date;
  telemetry?: Record<string, unknown>;
}

export interface PolicyEvaluationResult {
  allowed: boolean;
  strategy: RemediationStrategy;
  targetKind: 'Pod' | 'Deployment' | 'Node';
  targetName: string;
  deploymentName: string | null;
  desiredReplicas: number | null;
  reason: string;
  loopPrevented: boolean;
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

export interface RemediationExecutionRecord {
  remediationId: string;
  failureId: string;
  failureCategory: string;
  namespace: string;
  targetKind: 'Pod' | 'Deployment' | 'Node';
  targetName: string;
  deploymentName: string | null;
  strategy: RemediationStrategy;
  status: RemediationStatus;
  attemptNumber: number;
  maxAttempts: number;
  triggeredBy: 'AUTONOMOUS' | 'MANUAL';
  loopPrevented: boolean;
  beforeState: WorkloadStateSnapshot | null;
  afterState: WorkloadStateSnapshot | null;
  startedAt: Date;
  completedAt: Date | null;
  durationMs: number | null;
  message: string;
  verificationSummary: string | null;
}

export interface PolicyConfigView {
  autoHealEnabled: boolean;
  autoRollbackEnabled: boolean;
  allowedNamespaces: string[];
  protectedDeployments: string[];
  expectedReplicaFloors: Record<string, number>;
  cooldownMs: number;
  maxRetriesPerResource: number;
  retryWindowMs: number;
  verificationTimeoutMs: number;
  verificationPollMs: number;
}
