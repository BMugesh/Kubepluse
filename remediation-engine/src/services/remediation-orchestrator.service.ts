import { randomUUID } from 'node:crypto';
import { io as createSocketClient, type Socket } from 'socket.io-client';
import type { DatabaseManager } from '../config/database.js';
import { config } from '../config/environment.js';
import { RemediationModel } from '../models/remediation.model.js';
import type {
  FailureEventInput,
  RemediationExecutionRecord,
  RemediationStrategy
} from '../types/remediation.types.js';
import { createChildLogger } from '../utils/logger.js';
import type { KubernetesRemediatorService } from './kubernetes-remediator.service.js';
import type { PolicyEngineService } from './policy-engine.service.js';
import type { RecoveryVerifierService } from './recovery-verifier.service.js';

const log = createChildLogger('RemediationOrchestrator');

export class RemediationOrchestratorService {
  private socket: Socket | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private telemetryConnected = false;
  private readonly history: RemediationExecutionRecord[] = [];
  private readonly handledFailureIds = new Set<string>();
  private readonly maxHistory = 100;

  constructor(
    private readonly policyEngine: PolicyEngineService,
    private readonly remediator: KubernetesRemediatorService,
    private readonly verifier: RecoveryVerifierService,
    private readonly databaseManager: DatabaseManager,
    private readonly telemetryHubUrl = config.telemetryHubUrl,
    private readonly reconcileIntervalMs = config.reconcileIntervalMs
  ) {}

  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;

    this.socket = createSocketClient(this.telemetryHubUrl, {
      transports: ['websocket', 'polling'],
      reconnectionDelay: 2000,
      reconnectionDelayMax: 15000
    });

    this.socket.on('connect', () => {
      this.telemetryConnected = true;
      log.info({ url: this.telemetryHubUrl }, 'Connected to Telemetry Hub socket');
    });

    this.socket.on('disconnect', () => {
      this.telemetryConnected = false;
    });

    this.socket.on('cluster:snapshot', (envelope: { data?: { activeFailures?: FailureEventInput[] } }) => {
      const failures = envelope?.data?.activeFailures ?? [];
      for (const f of failures) {
        void this.handleFailureSignal(f, 'AUTONOMOUS');
      }
    });

    this.socket.on('failure:detected', (envelope: { data?: FailureEventInput }) => {
      if (envelope?.data) {
        void this.handleFailureSignal(envelope.data, 'AUTONOMOUS');
      }
    });

    this.socket.on('failure:updated', (envelope: { data?: FailureEventInput }) => {
      if (envelope?.data && ['OPEN', 'REMEDIATING'].includes(envelope.data.status)) {
        void this.handleFailureSignal(envelope.data, 'AUTONOMOUS');
      }
    });

    this.socket.on('failure:resolved', (envelope: { data?: FailureEventInput }) => {
      if (envelope?.data) {
        this.policyEngine.resetHistory(
          envelope.data.namespace,
          envelope.data.resourceKind,
          envelope.data.resourceName,
          envelope.data.deploymentName ?? null
        );
      }
    });

    // Periodic fallback poll in case socket missed an event or hub restarted
    this.pollTimer = setInterval(() => {
      void this.pollActiveFailures();
    }, this.reconcileIntervalMs);
    this.pollTimer.unref();
    void this.pollActiveFailures();
  }

  async stop(): Promise<void> {
    this.isRunning = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }
    this.telemetryConnected = false;
  }

  getIntegrationStatus() {
    return {
      telemetryHubUrl: this.telemetryHubUrl,
      telemetryConnected: this.telemetryConnected
    };
  }

  async pollActiveFailures(): Promise<void> {
    if (!this.isRunning) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await fetch(`${this.telemetryHubUrl}/api/telemetry/failures/active`, {
        signal: controller.signal
      });
      if (!res.ok) return;
      const body = (await res.json()) as { data?: FailureEventInput[] };
      for (const f of body.data ?? []) {
        await this.handleFailureSignal(f, 'AUTONOMOUS');
      }
    } catch {
      // Telemetry Hub may be restarting transients; retry next interval
    } finally {
      clearTimeout(timer);
    }
  }

  async handleFailureSignal(
    failure: FailureEventInput,
    triggeredBy: 'AUTONOMOUS' | 'MANUAL',
    overrideStrategy?: RemediationStrategy
  ): Promise<RemediationExecutionRecord | null> {
    if (triggeredBy === 'AUTONOMOUS' && this.handledFailureIds.has(failure.failureId)) {
      return null;
    }

    const evaluation = this.policyEngine.evaluateFailure(failure, {
      manual: triggeredBy === 'MANUAL',
      overrideStrategy
    });

    if (triggeredBy === 'AUTONOMOUS' && evaluation.strategy === 'MONITOR_ONLY') {
      return null;
    }

    const remediationId = `rem-${randomUUID().substring(0, 12)}`;
    const maxAttempts = this.policyEngine.getPolicyConfig().maxRetriesPerResource;

    if (!evaluation.allowed) {
      if (triggeredBy === 'AUTONOMOUS') {
        this.handledFailureIds.add(failure.failureId);
      }

      const escalated = evaluation.strategy === 'ESCALATE_UNRECOVERABLE';
      const beforeState = await this.remediator.captureBeforeState(
        failure.namespace,
        evaluation.targetKind,
        evaluation.targetName,
        evaluation.deploymentName
      );

      const now = new Date();
      const rec: RemediationExecutionRecord = {
        remediationId,
        failureId: failure.failureId,
        failureCategory: failure.category,
        namespace: failure.namespace,
        targetKind: evaluation.targetKind,
        targetName: evaluation.targetName,
        deploymentName: evaluation.deploymentName,
        strategy: evaluation.strategy,
        status: escalated ? 'ESCALATED' : 'SKIPPED',
        attemptNumber: 1,
        maxAttempts,
        triggeredBy,
        loopPrevented: evaluation.loopPrevented,
        beforeState,
        afterState: beforeState,
        startedAt: now,
        completedAt: now,
        durationMs: 0,
        message: evaluation.reason,
        verificationSummary: escalated
          ? 'Escalated safely without mutating unrecoverable or protected resource'
          : 'Skipped by remediation policy'
      };

      await this.saveRecord(rec);
      return rec;
    }

    if (!this.policyEngine.acquireLock(failure.namespace, evaluation.targetKind, evaluation.targetName, evaluation.deploymentName)) {
      return null;
    }

    const startedAt = new Date();
    const attemptNumber = this.policyEngine.recordAttempt(
      failure.namespace,
      evaluation.targetKind,
      evaluation.targetName,
      startedAt.getTime(),
      evaluation.deploymentName
    );
    if (triggeredBy === 'AUTONOMOUS') {
      this.handledFailureIds.add(failure.failureId);
    }

    const record: RemediationExecutionRecord = {
      remediationId,
      failureId: failure.failureId,
      failureCategory: failure.category,
      namespace: failure.namespace,
      targetKind: evaluation.targetKind,
      targetName: evaluation.targetName,
      deploymentName: evaluation.deploymentName,
      strategy: evaluation.strategy,
      status: 'EXECUTING',
      attemptNumber,
      maxAttempts,
      triggeredBy,
      loopPrevented: false,
      beforeState: null,
      afterState: null,
      startedAt,
      completedAt: null,
      durationMs: null,
      message: evaluation.reason,
      verificationSummary: null
    };

    try {
      record.beforeState = await this.remediator.captureBeforeState(
        failure.namespace,
        evaluation.targetKind,
        evaluation.targetName,
        evaluation.deploymentName
      );
      await this.saveRecord(record);

      let actionResult: { executed: boolean; summary: string; originalPodUid?: string | null };
      switch (evaluation.strategy) {
        case 'RECREATE_UNHEALTHY_POD':
          actionResult = await this.remediator.recreateUnhealthyPod(failure.namespace, evaluation.targetName);
          break;
        case 'RESTORE_DEPLOYMENT_REPLICAS':
          actionResult = await this.remediator.restoreDeploymentReplicas(
            failure.namespace,
            evaluation.targetName,
            evaluation.desiredReplicas ?? 1
          );
          break;
        case 'ROLLOUT_RESTART_DEPLOYMENT':
          actionResult = await this.remediator.rolloutRestartDeployment(
            failure.namespace,
            evaluation.deploymentName ?? evaluation.targetName
          );
          break;
        case 'ROLLBACK_DEPLOYMENT':
          actionResult = await this.remediator.rollbackDeployment(
            failure.namespace,
            evaluation.deploymentName ?? evaluation.targetName
          );
          break;
        default:
          actionResult = { executed: false, summary: evaluation.reason };
      }

      if (!actionResult.executed) {
        record.status = actionResult.summary.includes('already') ? 'SKIPPED' : 'ESCALATED';
        record.completedAt = new Date();
        record.durationMs = Math.max(0, record.completedAt.getTime() - startedAt.getTime());
        record.afterState = await this.remediator.captureBeforeState(
          failure.namespace,
          evaluation.targetKind,
          evaluation.targetName,
          evaluation.deploymentName
        );
        record.verificationSummary = actionResult.summary;
        record.message = actionResult.summary;
        await this.saveRecord(record);
        return record;
      }

      record.status = 'VERIFYING';
      record.message = actionResult.summary;
      await this.saveRecord(record);

      const verify =
        evaluation.strategy === 'RECREATE_UNHEALTHY_POD'
          ? await this.verifier.verifyPodReplacementAndReadiness(
              failure.namespace,
              evaluation.targetName,
              actionResult.originalPodUid ?? failure.resourceUid,
              evaluation.deploymentName
            )
          : await this.verifier.verifyDeploymentHealthy(
              failure.namespace,
              evaluation.deploymentName ?? evaluation.targetName,
              evaluation.desiredReplicas
            );

      record.afterState = verify.afterState;
      record.verificationSummary = verify.summary;
      record.completedAt = new Date();
      record.durationMs = Math.max(0, record.completedAt.getTime() - startedAt.getTime());

      if (verify.verified) {
        record.status = 'SUCCEEDED';
        this.policyEngine.resetHistory(failure.namespace, evaluation.targetKind, evaluation.targetName, evaluation.deploymentName);
      } else {
        record.status = attemptNumber >= maxAttempts ? 'ESCALATED' : 'FAILED';
      }

      await this.saveRecord(record);
      return record;
    } catch (err) {
      record.status = 'FAILED';
      record.completedAt = new Date();
      record.durationMs = Math.max(0, record.completedAt.getTime() - startedAt.getTime());
      record.message = `Remediation execution failed: ${err instanceof Error ? err.message : String(err)}`;
      record.verificationSummary = 'Kubernetes operation failed; workload NOT marked recovered';
      await this.saveRecord(record);
      return record;
    } finally {
      this.policyEngine.releaseLock(failure.namespace, evaluation.targetKind, evaluation.targetName, evaluation.deploymentName);
    }
  }

  async listExecutions(limit = 30): Promise<RemediationExecutionRecord[]> {
    if (this.databaseManager.isConnected()) {
      try {
        const docs = await RemediationModel.find({}).sort({ startedAt: -1 }).limit(limit).lean();
        return docs.map((d: any) => ({
          remediationId: d.remediationId,
          failureId: d.failureId,
          failureCategory: d.failureCategory,
          namespace: d.namespace,
          targetKind: d.targetKind,
          targetName: d.targetName,
          deploymentName: d.deploymentName ?? null,
          strategy: d.strategy,
          status: d.status,
          attemptNumber: d.attemptNumber,
          maxAttempts: d.maxAttempts,
          triggeredBy: d.triggeredBy,
          loopPrevented: Boolean(d.loopPrevented),
          beforeState: d.beforeState ?? null,
          afterState: d.afterState ?? null,
          startedAt: new Date(d.startedAt),
          completedAt: d.completedAt ? new Date(d.completedAt) : null,
          durationMs: d.durationMs ?? null,
          message: d.message,
          verificationSummary: d.verificationSummary ?? null
        }));
      } catch {
        // Fallback to in-memory cache
      }
    }
    return this.history.slice(0, limit);
  }

  async getExecutionById(remediationId: string): Promise<RemediationExecutionRecord | null> {
    if (this.databaseManager.isConnected()) {
      try {
        const d: any = await RemediationModel.findOne({ remediationId }).lean();
        if (d) {
          return {
            remediationId: d.remediationId,
            failureId: d.failureId,
            failureCategory: d.failureCategory,
            namespace: d.namespace,
            targetKind: d.targetKind,
            targetName: d.targetName,
            deploymentName: d.deploymentName ?? null,
            strategy: d.strategy,
            status: d.status,
            attemptNumber: d.attemptNumber,
            maxAttempts: d.maxAttempts,
            triggeredBy: d.triggeredBy,
            loopPrevented: Boolean(d.loopPrevented),
            beforeState: d.beforeState ?? null,
            afterState: d.afterState ?? null,
            startedAt: new Date(d.startedAt),
            completedAt: d.completedAt ? new Date(d.completedAt) : null,
            durationMs: d.durationMs ?? null,
            message: d.message,
            verificationSummary: d.verificationSummary ?? null
          };
        }
      } catch {
        // Ignore transient DB read
      }
    }
    return this.history.find((h) => h.remediationId === remediationId) ?? null;
  }

  private async saveRecord(rec: RemediationExecutionRecord): Promise<void> {
    const idx = this.history.findIndex((item) => item.remediationId === rec.remediationId);
    const snapshot = structuredClone(rec);
    if (idx >= 0) {
      this.history[idx] = snapshot;
    } else {
      this.history.unshift(snapshot);
      if (this.history.length > this.maxHistory) {
        this.history.pop();
      }
    }

    if (this.databaseManager.isConnected()) {
      try {
        await RemediationModel.findOneAndUpdate(
          { remediationId: rec.remediationId },
          { $set: rec },
          { upsert: true, returnDocument: 'after', runValidators: true }
        );
      } catch (err) {
        log.warn(
          { remediationId: rec.remediationId, err: err instanceof Error ? err.message : String(err) },
          'Failed persisting remediation record to MongoDB'
        );
      }
    }
  }
}
