import type { Request, Response } from 'express';
import { z } from 'zod';
import type { DatabaseManager } from '../config/database.js';
import { config } from '../config/environment.js';
import { HttpError } from '../middleware/error-handler.middleware.js';
import type { FailureClassifierService } from '../services/failure-classifier.service.js';
import type { IncidentPersistenceService } from '../services/incident-persistence.service.js';
import type { PodDiscoveryService } from '../services/pod-discovery.service.js';
import type { ResourceMetricsService } from '../services/resource-metrics.service.js';
import type { FailureCategory, FailureStatus, IncidentSeverity } from '../types/incident.types.js';
import { okResponse } from './health.controller.js';

const failureQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['OPEN', 'REMEDIATING', 'RESOLVED', 'ESCALATED']).optional(),
  category: z
    .enum([
      'CRASH_LOOP_BACKOFF',
      'IMAGE_PULL_BACKOFF',
      'OOM_KILLED',
      'POD_READINESS_FAILURE',
      'RESTART_SPIKE',
      'POD_DELETED',
      'DEPLOYMENT_REPLICA_MISMATCH',
      'NODE_NOT_READY',
      'HIGH_CPU_UTILIZATION',
      'HIGH_MEMORY_UTILIZATION',
      'APP_HEALTH_CHECK_FAILURE'
    ])
    .optional(),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  namespace: z.string().min(1).optional()
});

const remediationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30)
});

export class ClusterController {
  constructor(
    private readonly podDiscovery: PodDiscoveryService,
    private readonly failureClassifier: FailureClassifierService,
    private readonly resourceMetrics: ResourceMetricsService,
    private readonly persistenceService: IncidentPersistenceService,
    private readonly databaseManager: DatabaseManager,
    private readonly remediationEngineUrl = config.remediationEngineUrl,
    private readonly remediationTimeoutMs = config.remediationEngineTimeoutMs
  ) {}

  listNodes = (_req: Request, res: Response): void => {
    const nodes = this.resourceMetrics.getNodes();
    res.status(200).json(
      okResponse(nodes, {
        total: nodes.length,
        readyCount: nodes.filter((n) => n.ready).length
      })
    );
  };

  listNamespaces = (_req: Request, res: Response): void => {
    const namespaces = this.resourceMetrics.getNamespaces();
    res.status(200).json(okResponse(namespaces, { total: namespaces.length }));
  };

  listDeployments = (req: Request, res: Response): void => {
    const namespace = typeof req.query.namespace === 'string' && req.query.namespace.trim()
      ? req.query.namespace.trim()
      : undefined;
    const deployments = this.podDiscovery.getDeployments(namespace);
    res.status(200).json(okResponse(deployments, { total: deployments.length }));
  };

  getResources = async (_req: Request, res: Response): Promise<void> => {
    const snapshot = this.resourceMetrics.getSnapshot();
    const appHealth = this.resourceMetrics.getAppHealth();
    res.status(200).json(
      okResponse({
        ...snapshot,
        appHealth
      })
    );
  };

  listFailures = async (req: Request, res: Response): Promise<void> => {
    const parsed = failureQuerySchema.parse(req.query);
    if (this.databaseManager.isConnected()) {
      const result = await this.persistenceService.queryFailures({
        page: parsed.page,
        limit: parsed.limit,
        status: parsed.status as FailureStatus | undefined,
        category: parsed.category as FailureCategory | undefined,
        severity: parsed.severity as IncidentSeverity | undefined,
        namespace: parsed.namespace
      });
      res.status(200).json(
        okResponse(result.items, {
          total: result.total,
          page: result.page,
          limit: result.limit,
          totalPages: Math.ceil(result.total / result.limit),
          source: 'mongodb'
        })
      );
      return;
    }

    const filtered = this.failureClassifier
      .getRecentFailures()
      .filter((f) => (parsed.status ? f.status === parsed.status : true))
      .filter((f) => (parsed.category ? f.category === parsed.category : true))
      .filter((f) => (parsed.severity ? f.severity === parsed.severity : true))
      .filter((f) => (parsed.namespace ? f.namespace === parsed.namespace : true));

    const start = (parsed.page - 1) * parsed.limit;
    res.status(200).json(
      okResponse(filtered.slice(start, start + parsed.limit), {
        total: filtered.length,
        page: parsed.page,
        limit: parsed.limit,
        totalPages: Math.ceil(filtered.length / parsed.limit),
        source: 'memory-degraded'
      })
    );
  };

  getActiveFailures = async (_req: Request, res: Response): Promise<void> => {
    const liveActive = this.failureClassifier.getActiveFailures();
    if (!this.databaseManager.isConnected()) {
      res.status(200).json(okResponse(liveActive, { total: liveActive.length, source: 'memory-degraded' }));
      return;
    }

    const dbActive = await this.persistenceService.getActiveFailuresFromDb();
    const byId = new Map(dbActive.map((f) => [f.failureId, f]));
    for (const f of liveActive) {
      byId.set(f.failureId, f);
    }
    const merged = Array.from(byId.values()).sort(
      (a, b) => b.firstObservedAt.getTime() - a.firstObservedAt.getTime()
    );
    res.status(200).json(okResponse(merged, { total: merged.length, source: 'mongodb' }));
  };

  getFailureById = async (req: Request, res: Response): Promise<void> => {
    const failureId = String(req.params.failureId ?? '');
    const inMem = this.failureClassifier.getFailureById(failureId);
    if (this.databaseManager.isConnected()) {
      const fromDb = await this.persistenceService.getFailureById(failureId);
      if (fromDb) {
        res.status(200).json(okResponse(fromDb));
        return;
      }
    }
    if (inMem) {
      res.status(200).json(okResponse(inMem));
      return;
    }
    throw new HttpError(404, 'FAILURE_NOT_FOUND', `Failure '${failureId}' was not found`);
  };

  listRemediations = async (req: Request, res: Response): Promise<void> => {
    const { limit } = remediationQuerySchema.parse(req.query);

    if (this.remediationEngineUrl) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.remediationTimeoutMs);
      try {
        const resp = await fetch(`${this.remediationEngineUrl}/api/remediation/executions?limit=${limit}`, {
          signal: controller.signal
        });
        if (resp.ok) {
          const body = (await resp.json()) as { data?: unknown[] };
          if (Array.isArray(body.data)) {
            res.status(200).json(
              okResponse(body.data, {
                total: body.data.length,
                source: 'remediation-engine'
              })
            );
            return;
          }
        }
      } catch {
        // Fall through to MongoDB collection if Remediation Engine is offline
      } finally {
        clearTimeout(timer);
      }
    }

    if (this.databaseManager.isConnected()) {
      const items = await this.persistenceService.queryRemediations(limit);
      res.status(200).json(okResponse(items, { total: items.length, source: 'mongodb' }));
      return;
    }

    res.status(200).json(okResponse([], { total: 0, source: 'unavailable' }));
  };
}
