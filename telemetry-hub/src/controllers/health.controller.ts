import type { Request, Response } from 'express';
import type { DatabaseManager } from '../config/database.js';
import { config } from '../config/environment.js';
import type { ChaosEngineIntegrationService } from '../services/chaos-engine-integration.service.js';
import type { KubernetesWatcherService } from '../services/kubernetes-watcher.service.js';

export function okResponse<T>(data: T, meta?: Record<string, unknown>) {
  return {
    success: true as const,
    data,
    timestamp: new Date().toISOString(),
    ...(meta ? { meta } : {})
  };
}

export class HealthController {
  constructor(
    private readonly watcherService: KubernetesWatcherService,
    private readonly databaseManager: DatabaseManager,
    private readonly chaosIntegration: ChaosEngineIntegrationService,
    private readonly namespace = config.kubernetesNamespace,
    private readonly requireMongoForReadiness = config.mongoRequireForReadiness
  ) {}

  getHealth = async (_req: Request, res: Response): Promise<void> => {
    const monitoring = this.watcherService.getStatus();
    const persistence = this.databaseManager.getStatus();
    const chaosEngine = await this.chaosIntegration.checkHealth();

    const serviceStatus =
      monitoring.kubernetesConnected && persistence.mongoConnected
        ? 'UP'
        : monitoring.kubernetesConnected
          ? 'DEGRADED'
          : 'DOWN';

    res.status(200).json(
      okResponse({
        status: serviceStatus,
        uptimeSeconds: Math.floor(process.uptime()),
        kubernetesConnected: monitoring.kubernetesConnected,
        mongoConnected: persistence.mongoConnected,
        watchStatus: monitoring.watchStatus,
        activeWatches: monitoring.activeWatches,
        namespace: this.namespace,
        monitoring,
        persistence,
        chaosEngineIntegration: chaosEngine
      })
    );
  };

  getLiveness = (_req: Request, res: Response): void => {
    res.status(200).json(
      okResponse({
        status: 'ALIVE',
        uptimeSeconds: Math.floor(process.uptime())
      })
    );
  };

  getReadiness = (_req: Request, res: Response): void => {
    const monitoring = this.watcherService.getStatus();
    const persistence = this.databaseManager.getStatus();

    const k8sReady = monitoring.kubernetesConnected;
    const mongoReady = !this.requireMongoForReadiness || persistence.mongoConnected;
    const ready = k8sReady && mongoReady;

    res.status(ready ? 200 : 503).json(
      okResponse({
        ready,
        status: ready ? (persistence.mongoConnected ? 'READY' : 'READY_DEGRADED') : 'NOT_READY',
        kubernetesConnected: monitoring.kubernetesConnected,
        mongoConnected: persistence.mongoConnected,
        mongoRequiredForReadiness: this.requireMongoForReadiness,
        degradedMode: !persistence.mongoConnected
      })
    );
  };
}
