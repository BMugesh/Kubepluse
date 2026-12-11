import * as k8s from '@kubernetes/client-node';
import { createChildLogger } from '../utils/logger.js';

const log = createChildLogger('KubernetesConfig');

export interface KubernetesClients {
  kubeConfig: k8s.KubeConfig;
  coreApi: k8s.CoreV1Api;
  appsApi: k8s.AppsV1Api;
  mode: 'in-cluster' | 'kubeconfig';
}

export function createKubernetesClients(): KubernetesClients {
  const kubeConfig = new k8s.KubeConfig();
  kubeConfig.loadFromDefault();
  const ctx = kubeConfig.getCurrentContext();
  const mode: 'in-cluster' | 'kubeconfig' =
    process.env.KUBERNETES_SERVICE_HOST && ctx === 'inClusterContext' ? 'in-cluster' : 'kubeconfig';
  log.info({ mode, context: ctx }, 'Initialized Remediation Engine Kubernetes client');

  return {
    kubeConfig,
    coreApi: kubeConfig.makeApiClient(k8s.CoreV1Api),
    appsApi: kubeConfig.makeApiClient(k8s.AppsV1Api),
    mode
  };
}
