import type { Request, Response } from 'express';
import { z } from 'zod';
import type { DatabaseManager } from '../config/database.js';
import { config } from '../config/environment.js';
import type { PolicyEngineService } from '../services/policy-engine.service.js';
import type { RemediationOrchestratorService } from '../services/remediation-orchestrator.service.js';
import type { FailureEventInput, RemediationStrategy } from '../types/remediation.types.js';

const toggleSchema = z.object({
  autoHealEnabled: z.boolean().optional(),
  autoRollbackEnabled: z.boolean().optional()
});

const triggerSchema = z.object({
  failureId: z.string().min(1),
  category: z.string().min(1).default('POD_READINESS_FAILURE'),
  severity: z.string().default('HIGH'),
  resourceKind: z.enum(['Pod', 'Deployment', 'Node', 'Service']).default('Pod'),
  resourceName: z.string().min(1),
  resourceUid: z.string().nullable().optional(),
  namespace: z.string().min(1).default('kubepulse'),
  deploymentName: z.string().nullable().optional(),
  message: z.string().default('Manual remediation triggered'),
  strategy: z
    .enum([
      'RECREATE_UNHEALTHY_POD',
      'RESTORE_DEPLOYMENT_REPLICAS',
      'ROLLOUT_RESTART_DEPLOYMENT',
      'ROLLBACK_DEPLOYMENT',
      'ESCALATE_UNRECOVERABLE'
    ])
    .optional(),
  confirmAction: z.boolean()
});

export class RemediationController {
  constructor(
    private readonly policyEngine: PolicyEngineService,
    private readonly orchestrator: RemediationOrchestratorService,
    private readonly databaseManager: DatabaseManager,
    private readonly operatorAuthToken = config.operatorAuthToken
  ) {}

  getHealth = (_req: Request, res: Response): void => {
    const integration = this.orchestrator.getIntegrationStatus();
    const mongoConnected = this.databaseManager.isConnected();
    res.status(200).json({
      success: true,
      data: {
        status: integration.telemetryConnected && mongoConnected ? 'UP' : 'DEGRADED',
        uptimeSeconds: Math.floor(process.uptime()),
        mongoConnected,
        telemetryConnected: integration.telemetryConnected,
        telemetryHubUrl: integration.telemetryHubUrl,
        policy: this.policyEngine.getPolicyConfig()
      },
      timestamp: new Date().toISOString()
    });
  };

  getLive = (_req: Request, res: Response): void => {
    res.status(200).json({ success: true, data: { status: 'ALIVE' }, timestamp: new Date().toISOString() });
  };

  getReady = (_req: Request, res: Response): void => {
    res.status(200).json({ success: true, data: { ready: true, status: 'READY' }, timestamp: new Date().toISOString() });
  };

  getPolicies = (_req: Request, res: Response): void => {
    res.status(200).json({
      success: true,
      data: this.policyEngine.getPolicyConfig(),
      timestamp: new Date().toISOString()
    });
  };

  updatePolicies = (req: Request, res: Response): void => {
    if (!this.isAuthorized(req)) {
      res.status(401).json({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Valid X-KubePulse-Token header required' },
        timestamp: new Date().toISOString()
      });
      return;
    }
    const patch = toggleSchema.parse(req.body);
    const updated = this.policyEngine.updateToggles(patch);
    res.status(200).json({
      success: true,
      data: updated,
      timestamp: new Date().toISOString()
    });
  };

  listExecutions = async (req: Request, res: Response): Promise<void> => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 30) || 30));
    const items = await this.orchestrator.listExecutions(limit);
    res.status(200).json({
      success: true,
      data: items,
      meta: { total: items.length },
      timestamp: new Date().toISOString()
    });
  };

  getExecution = async (req: Request, res: Response): Promise<void> => {
    const id = String(req.params.remediationId ?? '');
    const item = await this.orchestrator.getExecutionById(id);
    if (!item) {
      res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: `Remediation '${id}' not found` },
        timestamp: new Date().toISOString()
      });
      return;
    }
    res.status(200).json({ success: true, data: item, timestamp: new Date().toISOString() });
  };

  triggerManual = async (req: Request, res: Response): Promise<void> => {
    if (!this.isAuthorized(req)) {
      res.status(401).json({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Valid X-KubePulse-Token header required' },
        timestamp: new Date().toISOString()
      });
      return;
    }

    const body = triggerSchema.parse(req.body);
    if (!body.confirmAction) {
      res.status(400).json({
        success: false,
        error: { code: 'CONFIRMATION_REQUIRED', message: 'confirmAction must be true for manual remediation' },
        timestamp: new Date().toISOString()
      });
      return;
    }

    const input: FailureEventInput = {
      failureId: body.failureId,
      dedupKey: `${body.category}:${body.namespace}:${body.resourceKind}:${body.resourceName}`,
      category: body.category,
      severity: body.severity,
      resourceKind: body.resourceKind,
      resourceName: body.resourceName,
      resourceUid: body.resourceUid ?? null,
      namespace: body.namespace,
      deploymentName: body.deploymentName ?? null,
      status: 'OPEN',
      message: body.message,
      occurrenceCount: 1
    };

    const result = await this.orchestrator.handleFailureSignal(
      input,
      'MANUAL',
      body.strategy as RemediationStrategy | undefined
    );
    res.status(200).json({
      success: true,
      data: result,
      timestamp: new Date().toISOString()
    });
  };

  private isAuthorized(req: Request): boolean {
    if (!this.operatorAuthToken) return true;
    return req.header('X-KubePulse-Token') === this.operatorAuthToken;
  }
}
