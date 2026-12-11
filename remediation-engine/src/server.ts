import { createServer } from 'node:http';
import { createApp } from './app.js';
import { DatabaseManager } from './config/database.js';
import { config } from './config/environment.js';
import { createKubernetesClients } from './config/kubernetes.js';
import { RemediationController } from './controllers/remediation.controller.js';
import { KubernetesRemediatorService } from './services/kubernetes-remediator.service.js';
import { PolicyEngineService } from './services/policy-engine.service.js';
import { RecoveryVerifierService } from './services/recovery-verifier.service.js';
import { RemediationOrchestratorService } from './services/remediation-orchestrator.service.js';
import { createChildLogger } from './utils/logger.js';

const log = createChildLogger('Server');

async function start(): Promise<void> {
  const databaseManager = new DatabaseManager();
  const k8sClients = createKubernetesClients();
  const policyEngine = new PolicyEngineService();
  const remediator = new KubernetesRemediatorService(k8sClients.coreApi, k8sClients.appsApi);
  const verifier = new RecoveryVerifierService(
    k8sClients.coreApi,
    k8sClients.appsApi,
    config.verificationTimeoutMs,
    config.verificationPollMs
  );
  const orchestrator = new RemediationOrchestratorService(
    policyEngine,
    remediator,
    verifier,
    databaseManager
  );
  const controller = new RemediationController(policyEngine, orchestrator, databaseManager);
  const app = createApp(controller);
  const server = createServer(app);

  await databaseManager.connect();
  orchestrator.start();

  await new Promise<void>((resolve) => {
    server.listen(config.port, config.host, () => {
      log.info(
        { host: config.host, port: config.port, autoHealEnabled: config.autoHealEnabled },
        'KubePulse Remediation Engine listening'
      );
      resolve();
    });
  });

  const shutdown = async () => {
    await orchestrator.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await databaseManager.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void start().catch((err) => {
  log.fatal({ err: err instanceof Error ? err.message : String(err) }, 'Remediation Engine failed to start');
  process.exit(1);
});
