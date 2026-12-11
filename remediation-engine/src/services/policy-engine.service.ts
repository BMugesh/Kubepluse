import { config } from '../config/environment.js';
import type {
  FailureEventInput,
  PolicyConfigView,
  PolicyEvaluationResult,
  RemediationStrategy
} from '../types/remediation.types.js';

const SYSTEM_NAMESPACES = new Set(['kube-system', 'kube-public', 'kube-node-lease', 'default']);

export class PolicyEngineService {
  private readonly activeTargetLocks = new Set<string>();
  private readonly attemptTimestamps = new Map<string, number[]>();
  private readonly lastActionTimestamp = new Map<string, number>();

  private autoHealEnabled: boolean;
  private autoRollbackEnabled: boolean;
  private readonly allowedNamespaces: Set<string>;
  private readonly protectedDeployments: Set<string>;
  private readonly expectedReplicaFloors: Record<string, number>;
  private readonly cooldownMs: number;
  private readonly maxRetriesPerResource: number;
  private readonly retryWindowMs: number;

  constructor(options?: Partial<PolicyConfigView>) {
    this.autoHealEnabled = options?.autoHealEnabled ?? config.autoHealEnabled;
    this.autoRollbackEnabled = options?.autoRollbackEnabled ?? config.autoRollbackEnabled;
    this.allowedNamespaces = new Set(options?.allowedNamespaces ?? config.allowedNamespaces);
    this.protectedDeployments = new Set(options?.protectedDeployments ?? config.protectedDeployments);
    this.expectedReplicaFloors = { ...(options?.expectedReplicaFloors ?? config.expectedReplicaFloors) };
    this.cooldownMs = options?.cooldownMs ?? config.cooldownMs;
    this.maxRetriesPerResource = options?.maxRetriesPerResource ?? config.maxRetriesPerResource;
    this.retryWindowMs = options?.retryWindowMs ?? config.retryWindowMs;
  }

  getPolicyConfig(): PolicyConfigView {
    return {
      autoHealEnabled: this.autoHealEnabled,
      autoRollbackEnabled: this.autoRollbackEnabled,
      allowedNamespaces: Array.from(this.allowedNamespaces),
      protectedDeployments: Array.from(this.protectedDeployments),
      expectedReplicaFloors: { ...this.expectedReplicaFloors },
      cooldownMs: this.cooldownMs,
      maxRetriesPerResource: this.maxRetriesPerResource,
      retryWindowMs: this.retryWindowMs,
      verificationTimeoutMs: config.verificationTimeoutMs,
      verificationPollMs: config.verificationPollMs
    };
  }

  updateToggles(patch: { autoHealEnabled?: boolean; autoRollbackEnabled?: boolean }): PolicyConfigView {
    if (patch.autoHealEnabled !== undefined) {
      this.autoHealEnabled = patch.autoHealEnabled;
    }
    if (patch.autoRollbackEnabled !== undefined) {
      this.autoRollbackEnabled = patch.autoRollbackEnabled;
    }
    return this.getPolicyConfig();
  }

  evaluateFailure(
    failure: FailureEventInput,
    options: { manual?: boolean; nowMs?: number; overrideStrategy?: RemediationStrategy } = {}
  ): PolicyEvaluationResult {
    const manual = Boolean(options.manual);
    const nowMs = options.nowMs ?? Date.now();
    const depName = failure.deploymentName ?? null;
    const baseTargetKind =
      failure.resourceKind === 'Service'
        ? 'Deployment'
        : (failure.resourceKind as 'Pod' | 'Deployment' | 'Node');
    const baseTargetName =
      failure.resourceKind === 'Service' ? depName ?? failure.resourceName : failure.resourceName;
    const lockKey = `${failure.namespace}:${baseTargetKind}:${baseTargetName}`;
    const workloadKey = depName ? `${failure.namespace}:Deployment:${depName}` : lockKey;

    if (!manual && !this.autoHealEnabled) {
      return this.deny('MONITOR_ONLY', baseTargetKind, baseTargetName, depName, null, false,
        'Autonomous remediation is disabled by policy');
    }

    if (failure.resourceKind === 'Node' || SYSTEM_NAMESPACES.has(failure.namespace.toLowerCase())) {
      return this.deny('ESCALATE_UNRECOVERABLE', baseTargetKind, baseTargetName, depName, null, false,
        `System resource or namespace '${failure.namespace}' requires operator intervention`);
    }

    if (!this.allowedNamespaces.has(failure.namespace)) {
      return this.deny('MONITOR_ONLY', baseTargetKind, baseTargetName, depName, null, false,
        `Namespace '${failure.namespace}' is outside remediation allowlist`);
    }

    if (depName && this.protectedDeployments.has(depName)) {
      return this.deny('ESCALATE_UNRECOVERABLE', baseTargetKind, baseTargetName, depName, null, false,
        `Protected platform component '${depName}' requires manual review before self-healing`);
    }

    if (this.activeTargetLocks.has(lockKey) || this.activeTargetLocks.has(workloadKey)) {
      return this.deny('MONITOR_ONLY', baseTargetKind, baseTargetName, depName, null, true,
        `Remediation already executing for ${workloadKey}`);
    }

    if (!manual) {
      const lastMs = this.lastActionTimestamp.get(lockKey) ?? this.lastActionTimestamp.get(workloadKey);
      if (lastMs !== undefined && nowMs - lastMs < this.cooldownMs) {
        return this.deny('MONITOR_ONLY', baseTargetKind, baseTargetName, depName, null, true,
          `Cooldown active for ${workloadKey} (${this.cooldownMs}ms anti-loop window)`);
      }
    }

    const recentTargetAttempts = this.getRecentAttempts(lockKey, nowMs);
    const recentWorkloadAttempts = workloadKey !== lockKey ? this.getRecentAttempts(workloadKey, nowMs) : recentTargetAttempts;
    const recentCount = Math.max(recentTargetAttempts.length, recentWorkloadAttempts.length);
    if (!manual && recentCount >= this.maxRetriesPerResource) {
      return this.deny('ESCALATE_UNRECOVERABLE', baseTargetKind, baseTargetName, depName, null, true,
        `Bounded retry limit exhausted (${recentCount}/${this.maxRetriesPerResource} attempts within ${Math.round(this.retryWindowMs / 1000)}s); escalating to prevent infinite restart loop`);
    }

    if (options.overrideStrategy) {
      return {
        allowed: options.overrideStrategy !== 'MONITOR_ONLY',
        strategy: options.overrideStrategy,
        targetKind: baseTargetKind,
        targetName: baseTargetName,
        deploymentName: depName,
        desiredReplicas: depName ? (this.expectedReplicaFloors[depName] ?? null) : null,
        reason: `Explicit strategy ${options.overrideStrategy} selected`,
        loopPrevented: false
      };
    }

    switch (failure.category) {
      case 'IMAGE_PULL_BACKOFF':
      case 'NODE_NOT_READY':
        return this.deny('ESCALATE_UNRECOVERABLE', baseTargetKind, baseTargetName, depName, null, false,
          `${failure.category} cannot be cured automatically by pod deletion; escalating`);

      case 'DEPLOYMENT_REPLICA_MISMATCH': {
        const floorFromPolicy = depName ? (this.expectedReplicaFloors[depName] ?? null) : null;
        const baselineFromTelemetry =
          typeof failure.telemetry?.expectedReplicas === 'number'
            ? (failure.telemetry.expectedReplicas as number)
            : null;
        const expected =
          floorFromPolicy !== null && baselineFromTelemetry !== null
            ? Math.max(floorFromPolicy, baselineFromTelemetry)
            : (floorFromPolicy ?? baselineFromTelemetry);
        const observedDesired =
          typeof failure.telemetry?.desiredReplicas === 'number'
            ? (failure.telemetry.desiredReplicas as number)
            : null;

        // If Kubernetes Deployment spec itself was scaled below expected floor, restore replicas
        if (expected !== null && observedDesired !== null && observedDesired < expected) {
          return {
            allowed: true,
            strategy: 'RESTORE_DEPLOYMENT_REPLICAS',
            targetKind: 'Deployment',
            targetName: baseTargetName,
            deploymentName: depName,
            desiredReplicas: expected,
            reason: `Deployment ${baseTargetName} scaled to ${observedDesired} below policy floor ${expected}; restoring replicas`,
            loopPrevented: false
          };
        }

        // If all replicas stay unready persistently and rollback is explicitly enabled, try rollback
        if (this.autoRollbackEnabled && failure.telemetry?.readyReplicas === 0 && failure.occurrenceCount >= 4) {
          return {
            allowed: true,
            strategy: 'ROLLBACK_DEPLOYMENT',
            targetKind: 'Deployment',
            targetName: baseTargetName,
            deploymentName: depName,
            desiredReplicas: observedDesired ?? expected,
            reason: `Deployment ${baseTargetName} has 0 ready replicas across repeated checks; initiating Deployment rollback`,
            loopPrevented: false
          };
        }

        return this.deny('MONITOR_ONLY', 'Deployment', baseTargetName, depName, observedDesired, false,
          `Deployment ${baseTargetName} replica count (${observedDesired}) matches desired baseline; monitoring controller recovery`);
      }

      case 'POD_DELETED':
        return this.deny('MONITOR_ONLY', 'Pod', baseTargetName, depName, null, false,
          'Pod termination detected; Kubernetes ReplicaSet manages controller replacement unless stalled');

      case 'CRASH_LOOP_BACKOFF':
      case 'OOM_KILLED':
      case 'RESTART_SPIKE':
        return {
          allowed: true,
          strategy: 'RECREATE_UNHEALTHY_POD',
          targetKind: 'Pod',
          targetName: baseTargetName,
          deploymentName: depName,
          desiredReplicas: null,
          reason: `Unhealthy Pod ${baseTargetName} (${failure.category}) scheduled for controller-managed recreation`,
          loopPrevented: false
        };

      case 'POD_READINESS_FAILURE':
        if (this.autoRollbackEnabled && failure.occurrenceCount >= 3 && depName) {
          return {
            allowed: true,
            strategy: 'ROLLBACK_DEPLOYMENT',
            targetKind: 'Deployment',
            targetName: depName,
            deploymentName: depName,
            desiredReplicas: this.expectedReplicaFloors[depName] ?? null,
            reason: `Persistent readiness failures (${failure.occurrenceCount} observations) on ${depName}; executing Deployment rollback`,
            loopPrevented: false
          };
        }
        return {
          allowed: true,
          strategy: 'RECREATE_UNHEALTHY_POD',
          targetKind: 'Pod',
          targetName: baseTargetName,
          deploymentName: depName,
          desiredReplicas: null,
          reason: `Readiness failure on Pod ${baseTargetName}; recreating via parent controller`,
          loopPrevented: false
        };

      case 'APP_HEALTH_CHECK_FAILURE':
        if (!depName) {
          return this.deny('ESCALATE_UNRECOVERABLE', baseTargetKind, baseTargetName, null, null, false,
            'Application health failure without mapped Deployment target');
        }
        return {
          allowed: true,
          strategy: 'ROLLOUT_RESTART_DEPLOYMENT',
          targetKind: 'Deployment',
          targetName: depName,
          deploymentName: depName,
          desiredReplicas: this.expectedReplicaFloors[depName] ?? null,
          reason: `Health endpoint failed for ${depName}; initiating controlled Deployment rollout restart`,
          loopPrevented: false
        };

      case 'HIGH_CPU_UTILIZATION':
      case 'HIGH_MEMORY_UTILIZATION':
        return this.deny('ESCALATE_UNRECOVERABLE', baseTargetKind, baseTargetName, depName, null, false,
          `Resource threshold alert (${failure.category}) logged and escalated for capacity inspection`);

      default:
        return this.deny('MONITOR_ONLY', baseTargetKind, baseTargetName, depName, null, false,
          `No automated strategy registered for category '${failure.category}'`);
    }
  }

  acquireLock(namespace: string, targetKind: string, targetName: string, deploymentName?: string | null): boolean {
    const key = `${namespace}:${targetKind}:${targetName}`;
    const workloadKey = deploymentName ? `${namespace}:Deployment:${deploymentName}` : null;
    if (this.activeTargetLocks.has(key) || (workloadKey && this.activeTargetLocks.has(workloadKey))) return false;
    this.activeTargetLocks.add(key);
    if (workloadKey) this.activeTargetLocks.add(workloadKey);
    return true;
  }

  releaseLock(namespace: string, targetKind: string, targetName: string, deploymentName?: string | null): void {
    this.activeTargetLocks.delete(`${namespace}:${targetKind}:${targetName}`);
    if (deploymentName) this.activeTargetLocks.delete(`${namespace}:Deployment:${deploymentName}`);
  }

  recordAttempt(
    namespace: string,
    targetKind: string,
    targetName: string,
    nowMs = Date.now(),
    deploymentName?: string | null
  ): number {
    const key = `${namespace}:${targetKind}:${targetName}`;
    const list = this.getRecentAttempts(key, nowMs);
    list.push(nowMs);
    this.attemptTimestamps.set(key, list);
    this.lastActionTimestamp.set(key, nowMs);

    const workloadKey = deploymentName ? `${namespace}:Deployment:${deploymentName}` : null;
    if (workloadKey && workloadKey !== key) {
      const wList = this.getRecentAttempts(workloadKey, nowMs);
      wList.push(nowMs);
      this.attemptTimestamps.set(workloadKey, wList);
      this.lastActionTimestamp.set(workloadKey, nowMs);
      return Math.max(list.length, wList.length);
    }
    return list.length;
  }

  resetHistory(namespace: string, targetKind: string, targetName: string, deploymentName?: string | null): void {
    this.attemptTimestamps.delete(`${namespace}:${targetKind}:${targetName}`);
    this.lastActionTimestamp.delete(`${namespace}:${targetKind}:${targetName}`);
    if (deploymentName) {
      this.attemptTimestamps.delete(`${namespace}:Deployment:${deploymentName}`);
      this.lastActionTimestamp.delete(`${namespace}:Deployment:${deploymentName}`);
    }
  }

  private getRecentAttempts(key: string, nowMs: number): number[] {
    const existing = this.attemptTimestamps.get(key) ?? [];
    const filtered = existing.filter((ts) => nowMs - ts <= this.retryWindowMs);
    if (filtered.length !== existing.length) {
      this.attemptTimestamps.set(key, filtered);
    }
    return [...filtered];
  }

  private deny(
    strategy: RemediationStrategy,
    targetKind: 'Pod' | 'Deployment' | 'Node',
    targetName: string,
    deploymentName: string | null,
    desiredReplicas: number | null,
    loopPrevented: boolean,
    reason: string
  ): PolicyEvaluationResult {
    return {
      allowed: false,
      strategy,
      targetKind,
      targetName,
      deploymentName,
      desiredReplicas,
      reason,
      loopPrevented
    };
  }
}
