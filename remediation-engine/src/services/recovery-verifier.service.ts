import type * as k8s from '@kubernetes/client-node';
import type { WorkloadStateSnapshot } from '../types/remediation.types.js';

export interface VerificationResult {
  verified: boolean;
  afterState: WorkloadStateSnapshot;
  summary: string;
}

export class RecoveryVerifierService {
  constructor(
    private readonly coreApi: Pick<k8s.CoreV1Api, 'listNamespacedPod' | 'readNamespacedPod'>,
    private readonly appsApi: Pick<k8s.AppsV1Api, 'readNamespacedDeployment'>,
    private readonly timeoutMs = 90000,
    private readonly pollMs = 2000
  ) {}

  async verifyPodReplacementAndReadiness(
    namespace: string,
    originalPodName: string,
    originalPodUid: string | null,
    deploymentName: string | null
  ): Promise<VerificationResult> {
    const deadline = Date.now() + this.timeoutMs;
    let lastState: WorkloadStateSnapshot = {
      capturedAt: new Date().toISOString(),
      exists: true,
      ready: false,
      detail: 'Awaiting Pod replacement verification'
    };

    while (Date.now() < deadline) {
      try {
        const podList = await this.coreApi.listNamespacedPod({ namespace });
        const items = podList.items ?? [];

        const sameOriginal = items.find(
          (p) => p.metadata?.name === originalPodName && (!originalPodUid || p.metadata?.uid === originalPodUid)
        );
        const matchingDeploymentPods = deploymentName
          ? items.filter(
              (p) =>
                p.metadata?.labels?.app === deploymentName ||
                (p.metadata?.name ?? '').startsWith(`${deploymentName}-`)
            )
          : items;

        const readyPods = matchingDeploymentPods.filter((p) => isPodReady(p));
        let deploymentReady = true;
        let depDesired: number | null = null;
        let depReady: number | null = null;
        let depAvailable: number | null = null;

        if (deploymentName) {
          const dep = await this.appsApi.readNamespacedDeployment({ name: deploymentName, namespace });
          depDesired = dep.spec?.replicas ?? 0;
          depReady = dep.status?.readyReplicas ?? 0;
          depAvailable = dep.status?.availableReplicas ?? 0;
          deploymentReady =
            depReady >= depDesired && depAvailable >= depDesired && readyPods.length >= depDesired;
        }

        const hasReplacement = deploymentName
          ? readyPods.some((p) => p.metadata?.uid !== originalPodUid)
          : false;

        lastState = {
          capturedAt: new Date().toISOString(),
          exists: matchingDeploymentPods.length > 0,
          ready: !sameOriginal && hasReplacement && deploymentReady,
          desiredReplicas: depDesired,
          readyReplicas: depReady,
          availableReplicas: depAvailable,
          detail: `sameOriginalPresent=${Boolean(sameOriginal)}, readyPods=${readyPods.length}, dep=${depReady}/${depDesired}`
        };

        if (!sameOriginal && hasReplacement && deploymentReady) {
          return {
            verified: true,
            afterState: lastState,
            summary: `Original unhealthy Pod replaced cleanly and Deployment '${deploymentName}' verified ${depReady}/${depDesired} Ready`
          };
        }
      } catch (err) {
        lastState = {
          capturedAt: new Date().toISOString(),
          exists: false,
          ready: false,
          detail: `Verification query error: ${err instanceof Error ? err.message : String(err)}`
        };
      }

      await sleep(this.pollMs);
    }

    return {
      verified: false,
      afterState: lastState,
      summary: `Verification timed out after ${this.timeoutMs}ms: ${lastState.detail}`
    };
  }

  async verifyDeploymentHealthy(
    namespace: string,
    deploymentName: string,
    expectedMinReplicas: number | null
  ): Promise<VerificationResult> {
    const deadline = Date.now() + this.timeoutMs;
    let lastState: WorkloadStateSnapshot = {
      capturedAt: new Date().toISOString(),
      exists: false,
      ready: false,
      detail: 'Awaiting Deployment health verification'
    };

    while (Date.now() < deadline) {
      try {
        const dep = await this.appsApi.readNamespacedDeployment({ name: deploymentName, namespace });
        const desired = dep.spec?.replicas ?? 0;
        const ready = dep.status?.readyReplicas ?? 0;
        const available = dep.status?.availableReplicas ?? 0;
        const updated = dep.status?.updatedReplicas ?? 0;

        const podList = await this.coreApi.listNamespacedPod({ namespace });
        const nonTerminating = (podList.items ?? []).filter(
          (p) =>
            !p.metadata?.deletionTimestamp &&
            (p.metadata?.labels?.app === deploymentName ||
              (p.metadata?.name ?? '').startsWith(`${deploymentName}-`))
        );
        const readyPodCount = nonTerminating.filter((p) => isPodReady(p)).length;

        const meetsFloor = expectedMinReplicas === null || desired >= expectedMinReplicas;
        const healthy =
          meetsFloor &&
          desired > 0 &&
          ready >= desired &&
          available >= desired &&
          updated >= desired &&
          readyPodCount >= desired;

        lastState = {
          capturedAt: new Date().toISOString(),
          exists: true,
          ready: healthy,
          desiredReplicas: desired,
          readyReplicas: ready,
          availableReplicas: available,
          detail: `desired=${desired}, ready=${ready}, available=${available}, updated=${updated}, liveReadyPods=${readyPodCount}`
        };

        if (healthy) {
          return {
            verified: true,
            afterState: lastState,
            summary: `Deployment '${deploymentName}' independently verified healthy (${ready}/${desired} Ready, ${readyPodCount} live Ready pods)`
          };
        }
      } catch (err) {
        lastState = {
          capturedAt: new Date().toISOString(),
          exists: false,
          ready: false,
          detail: `Deployment read error: ${err instanceof Error ? err.message : String(err)}`
        };
      }

      await sleep(this.pollMs);
    }

    return {
      verified: false,
      afterState: lastState,
      summary: `Deployment '${deploymentName}' did not reach healthy state within ${this.timeoutMs}ms (${lastState.detail})`
    };
  }
}

export function isPodReady(pod: k8s.V1Pod): boolean {
  if (pod.metadata?.deletionTimestamp) return false;
  if (pod.status?.phase !== 'Running') return false;
  return (pod.status?.conditions ?? []).some((c) => c.type === 'Ready' && c.status === 'True');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
