import { createServer, type Server as HttpServer } from 'node:http';
import { createApp } from './app.js';
import { DatabaseManager } from './config/database.js';
import { config } from './config/environment.js';
import { createKubernetesClients } from './config/kubernetes.js';
import { createSocketServer } from './config/socket.js';
import { ClusterController } from './controllers/cluster.controller.js';
import { EventController } from './controllers/event.controller.js';
import { HealthController } from './controllers/health.controller.js';
import { IncidentController } from './controllers/incident.controller.js';
import { MetricsController } from './controllers/metrics.controller.js';
import { PodController } from './controllers/pod.controller.js';
import { ChaosEngineIntegrationService } from './services/chaos-engine-integration.service.js';
import { FailureClassifierService } from './services/failure-classifier.service.js';
import { IncidentCorrelationService } from './services/incident-correlation.service.js';
import { IncidentDetectionService } from './services/incident-detection.service.js';
import { IncidentPersistenceService } from './services/incident-persistence.service.js';
import { KubernetesWatcherService } from './services/kubernetes-watcher.service.js';
import { MetricsService } from './services/metrics.service.js';
import { PodDiscoveryService } from './services/pod-discovery.service.js';
import { RecoveryCalculatorService } from './services/recovery-calculator.service.js';
import { ResourceMetricsService } from './services/resource-metrics.service.js';
import { TelemetryGateway } from './sockets/telemetry.gateway.js';
import { createChildLogger } from './utils/logger.js';

const log = createChildLogger('Server');

export interface TelemetryServerRuntime {
  httpServer: HttpServer;
  shutdown: () => Promise<void>;
}

export async function startTelemetryHub(): Promise<TelemetryServerRuntime> {
  const databaseManager = new DatabaseManager();
  const persistenceService = new IncidentPersistenceService(databaseManager);
  const podDiscovery = new PodDiscoveryService();
  const chaosIntegration = new ChaosEngineIntegrationService();
  const correlationService = new IncidentCorrelationService(chaosIntegration);
  const recoveryCalculator = new RecoveryCalculatorService();
  const incidentDetection = new IncidentDetectionService(
    podDiscovery,
    correlationService,
    recoveryCalculator,
    persistenceService
  );

  const k8sClients = createKubernetesClients();
  const failureClassifier = new FailureClassifierService(persistenceService);
  const resourceMetrics = new ResourceMetricsService(k8sClients, podDiscovery);
  const watcherService = new KubernetesWatcherService(
    k8sClients,
    podDiscovery,
    incidentDetection,
    config.kubernetesNamespace,
    config.watchReconnectBaseMs,
    config.watchReconnectMaxMs,
    config.reconciliationIntervalMs,
    failureClassifier,
    config.additionalNamespaces
  );
  const metricsService = new MetricsService(
    podDiscovery,
    incidentDetection,
    persistenceService,
    recoveryCalculator,
    databaseManager,
    failureClassifier,
    resourceMetrics
  );

  const app = createApp({
    health: new HealthController(watcherService, databaseManager, chaosIntegration),
    pods: new PodController(podDiscovery),
    incidents: new IncidentController(persistenceService, incidentDetection, databaseManager),
    metrics: new MetricsController(metricsService),
    events: new EventController(persistenceService, databaseManager),
    cluster: new ClusterController(
      podDiscovery,
      failureClassifier,
      resourceMetrics,
      persistenceService,
      databaseManager
    )
  });

  const httpServer = createServer(app);
  const io = createSocketServer(httpServer);
  new TelemetryGateway(
    io,
    podDiscovery,
    incidentDetection,
    metricsService,
    watcherService,
    databaseManager,
    failureClassifier,
    resourceMetrics,
    persistenceService
  );

  databaseManager.onConnected(async () => {
    await incidentDetection.rehydrateActiveIncidents();
    await failureClassifier.rehydrateActiveFailures();
  });
  await databaseManager.connect();
  if (databaseManager.isConnected()) {
    await incidentDetection.rehydrateActiveIncidents();
    await failureClassifier.rehydrateActiveFailures();
  }
  await watcherService.start();
  resourceMetrics.start();
  incidentDetection.startTimeoutMonitor();
  void chaosIntegration.checkHealth();

  await new Promise<void>((resolve) => {
    httpServer.listen(config.port, config.host, () => {
      log.info(
        {
          host: config.host,
          port: config.port,
          namespace: config.kubernetesNamespace,
          mongoConnected: databaseManager.isConnected()
        },
        'KubePulse Telemetry Hub is listening'
      );
      resolve();
    });
  });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    log.info('Initiating graceful shutdown of Telemetry Hub');

    incidentDetection.stopTimeoutMonitor();
    resourceMetrics.stop();
    await watcherService.stop();

    await new Promise<void>((resolve) => {
      io.close(() => {
        resolve();
      });
    });

    await new Promise<void>((resolve) => {
      httpServer.close(() => {
        resolve();
      });
    });

    await databaseManager.close();
    log.info('Graceful shutdown complete');
  };

  return { httpServer, shutdown };
}

const isEntryPoint =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.js'));

if (isEntryPoint) {
  let runtime: TelemetryServerRuntime | null = null;

  process.on('unhandledRejection', (reason) => {
    log.error(
      { reason: reason instanceof Error ? reason.message : String(reason) },
      'Unhandled promise rejection caught'
    );
  });

  process.on('uncaughtException', (err) => {
    log.fatal({ err: err.message }, 'Uncaught exception caught; shutting down');
    if (runtime) {
      void runtime.shutdown().finally(() => process.exit(1));
    } else {
      process.exit(1);
    }
  });

  startTelemetryHub()
    .then((rt) => {
      runtime = rt;
      const handleSignal = (signal: string) => {
        log.info({ signal }, 'Received termination signal');
        void rt
          .shutdown()
          .then(() => process.exit(0))
          .catch((err) => {
            log.error({ err: err instanceof Error ? err.message : String(err) }, 'Error during shutdown');
            process.exit(1);
          });
      };
      process.on('SIGINT', () => handleSignal('SIGINT'));
      process.on('SIGTERM', () => handleSignal('SIGTERM'));
    })
    .catch((err) => {
      log.fatal({ err: err instanceof Error ? err.message : String(err) }, 'Failed to start Telemetry Hub');
      process.exit(1);
    });
}
