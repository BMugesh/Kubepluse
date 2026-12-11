import type * as k8s from '@kubernetes/client-node';
import type { WorkloadStateSnapshot } from '../types/remediation.types.js';
import { createChildLogger } from '../utils/logger.js';
import { isPodReady } from './recovery-verifier.service.js';

const log = createChildLogger('K8sRemediator');

export interface K8sActionResult {
  executed: boolean;
  summary: string;
  originalPodUid?: string | null;
}

function isConflictError(err: unknown): boolean {
  const code = (err as { code?: number; statusCode?: number })?.code ?? (err as { statusCode?: number })?.statusCode;
  if (code === 409) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('HTTP-Code: 409') || msg.includes('"code":409') || msg.includes('Conflict');
}

export class KubernetesRemediatorService {
  constructor(
    private readonly coreApi: Pick<
      k8s.CoreV1Api,
      'deleteNamespacedPod' | 'listNamespacedPod' | 'readNamespacedPod'
    >,
    private readonly appsApi: Pick<
      k8s.AppsV1Api,
      | 'readNamespacedDeployment'
      | 'replaceNamespacedDeployment'
      | 'readNamespacedDeploymentScale'
      | 'replaceNamespacedDeploymentScale'
      | 'listNamespacedReplicaSet'
    >
  ) {}

  async captureBeforeState(
    namespace: string,
    targetKind: 'Pod' | 'Deployment' | 'Node',
    targetName: string,
    deploymentName: string | null
  ): Promise<WorkloadStateSnapshot> {
    const capturedAt = new Date().toISOString();
    try {
      if (targetKind === 'Pod') {
        const pod = await this.coreApi.readNamespacedPod({ name: targetName, namespace });
        const restarts = (pod.status?.containerStatuses ?? []).reduce(
          (sum, cs) => sum + (cs.restartCount ?? 0),
          0
        );
        let depDesired: number | null = null;
        let depReady: number | null = null;
        let depAvailable: number | null = null;
        if (deploymentName) {
          try {
            const dep = await this.appsApi.readNamespacedDeployment({ name: deploymentName, namespace });
            depDesired = dep.spec?.replicas ?? null;
            depReady = dep.status?.readyReplicas ?? null;
            depAvailable = dep.status?.availableReplicas ?? null;
          } catch {
            // Standalone pod without parent Deployment
          }
        }
        return {
          capturedAt,
          exists: true,
          ready: isPodReady(pod),
          phase: pod.status?.phase ?? 'Unknown',
          desiredReplicas: depDesired,
          readyReplicas: depReady,
          availableReplicas: depAvailable,
          restartCount: restarts,
          detail: `Pod ${targetName} phase=${pod.status?.phase}, ready=${isPodReady(pod)}, restarts=${restarts}`
        };
      }

      if (targetKind === 'Deployment') {
        const dep = await this.appsApi.readNamespacedDeployment({ name: targetName, namespace });
        const desired = dep.spec?.replicas ?? 0;
        const ready = dep.status?.readyReplicas ?? 0;
        const available = dep.status?.availableReplicas ?? 0;
        return {
          capturedAt,
          exists: true,
          ready: desired > 0 && ready >= desired && available >= desired,
          desiredReplicas: desired,
          readyReplicas: ready,
          availableReplicas: available,
          detail: `Deployment ${targetName} desired=${desired}, ready=${ready}, available=${available}`
        };
      }

      return {
        capturedAt,
        exists: true,
        ready: false,
        detail: `Node ${targetName} requires cluster operator intervention`
      };
    } catch (err) {
      return {
        capturedAt,
        exists: false,
        ready: false,
        detail: `Could not read ${targetKind}/${targetName}: ${err instanceof Error ? err.message : String(err)}`
      };
    }
  }

  async recreateUnhealthyPod(namespace: string, podName: string): Promise<K8sActionResult> {
    const pod = await this.coreApi.readNamespacedPod({ name: podName, namespace });
    const owners = pod.metadata?.ownerReferences ?? [];
    const hasController = owners.some((o) =>
      ['ReplicaSet', 'StatefulSet', 'DaemonSet', 'ReplicationController'].includes(o.kind)
    );

    if (!hasController) {
      return {
        executed: false,
        originalPodUid: pod.metadata?.uid ?? null,
        summary: `Pod ${podName} has no ReplicaSet/controller owner; refusing unsafe deletion of unmanaged Pod`
      };
    }

    if (isPodReady(pod)) {
      return {
        executed: false,
        originalPodUid: pod.metadata?.uid ?? null,
        summary: `Pod ${podName} is already Running and Ready; skipped unnecessary recreation`
      };
    }

    await this.coreApi.deleteNamespacedPod({
      name: podName,
      namespace,
      gracePeriodSeconds: 15
    });

    log.info({ namespace, podName, uid: pod.metadata?.uid }, 'Deleted unhealthy controller-managed Pod');
    return {
      executed: true,
      originalPodUid: pod.metadata?.uid ?? null,
      summary: `Deleted unhealthy Pod ${podName} (owned by ${owners[0]?.kind}/${owners[0]?.name}) for controller replacement`
    };
  }

  async restoreDeploymentReplicas(
    namespace: string,
    deploymentName: string,
    targetReplicas: number
  ): Promise<K8sActionResult> {
    for (let attempt = 1; attempt <= 4; attempt++) {
      const scale = await this.appsApi.readNamespacedDeploymentScale({ name: deploymentName, namespace });
      const current = scale.spec?.replicas ?? 0;
      if (current >= targetReplicas) {
        return {
          executed: attempt > 1,
          summary:
            attempt > 1
              ? `Restored Deployment ${deploymentName} replicas to ${current} cleanly`
              : `Deployment ${deploymentName} already configured for ${current} >= ${targetReplicas} replicas`
        };
      }

      const updatedScale = {
        ...scale,
        spec: { ...(scale.spec ?? {}), replicas: targetReplicas }
      };
      try {
        await this.appsApi.replaceNamespacedDeploymentScale({
          name: deploymentName,
          namespace,
          body: updatedScale
        });
        log.info({ namespace, deploymentName, from: current, to: targetReplicas, attempt }, 'Restored Deployment replicas');
        return {
          executed: true,
          summary: `Scaled Deployment ${deploymentName} replicas from ${current} back to ${targetReplicas}`
        };
      } catch (err) {
        if (attempt < 4 && isConflictError(err)) {
          log.warn({ namespace, deploymentName, attempt }, 'Optimistic concurrency 409 conflict scaling Deployment; retrying with fresh resourceVersion');
          await new Promise((r) => setTimeout(r, 200));
          continue;
        }
        throw err;
      }
    }

    return {
      executed: false,
      summary: `Exhausted conflict retries restoring replicas on Deployment ${deploymentName}`
    };
  }

  async rolloutRestartDeployment(namespace: string, deploymentName: string): Promise<K8sActionResult> {
    for (let attempt = 1; attempt <= 4; attempt++) {
      const dep = await this.appsApi.readNamespacedDeployment({ name: deploymentName, namespace });
      if (!dep.spec?.template) {
        return { executed: false, summary: `Deployment ${deploymentName} missing pod template` };
      }
      const existingAnn = dep.spec.template.metadata?.annotations ?? {};
      dep.spec.template.metadata = {
        ...(dep.spec.template.metadata ?? {}),
        annotations: {
          ...existingAnn,
          'kubepulse.io/restartedAt': new Date().toISOString()
        }
      };

      try {
        await this.appsApi.replaceNamespacedDeployment({
          name: deploymentName,
          namespace,
          body: dep
        });
        log.info({ namespace, deploymentName, attempt }, 'Triggered Deployment rollout restart');
        return {
          executed: true,
          summary: `Triggered controlled rolling restart for Deployment ${deploymentName}`
        };
      } catch (err) {
        if (attempt < 4 && isConflictError(err)) {
          await new Promise((r) => setTimeout(r, 200));
          continue;
        }
        throw err;
      }
    }

    return {
      executed: false,
      summary: `Exhausted conflict retries restarting Deployment ${deploymentName}`
    };
  }

  async rollbackDeployment(namespace: string, deploymentName: string): Promise<K8sActionResult> {
    for (let attempt = 1; attempt <= 4; attempt++) {
      const dep = await this.appsApi.readNamespacedDeployment({ name: deploymentName, namespace });
      const currentRevStr = dep.metadata?.annotations?.['deployment.kubernetes.io/revision'];
      const currentRev = currentRevStr ? Number(currentRevStr) : NaN;

      const rsList = await this.appsApi.listNamespacedReplicaSet({ namespace });
      const ownedRs = (rsList.items ?? [])
        .filter((rs) =>
          (rs.metadata?.ownerReferences ?? []).some(
            (o) => o.kind === 'Deployment' && o.name === deploymentName
          )
        )
        .map((rs) => ({
          rs,
          rev: Number(rs.metadata?.annotations?.['deployment.kubernetes.io/revision'] ?? '0')
        }))
        .filter((entry) => Number.isFinite(entry.rev) && entry.rev > 0 && (Number.isNaN(currentRev) || entry.rev < currentRev))
        .sort((a, b) => b.rev - a.rev);

      const prior = ownedRs[0];
      if (!prior || !prior.rs.spec?.template) {
        return {
          executed: false,
          summary: `No previous ReplicaSet revision available for Deployment ${deploymentName}; escalation required`
        };
      }

      if (!dep.spec) {
        return { executed: false, summary: `Deployment ${deploymentName} missing spec` };
      }
      const templateCopy = structuredClone(prior.rs.spec.template);
      if (templateCopy.metadata?.labels) {
        delete templateCopy.metadata.labels['pod-template-hash'];
      }
      dep.spec.template = templateCopy;

      try {
        await this.appsApi.replaceNamespacedDeployment({
          name: deploymentName,
          namespace,
          body: dep
        });
        log.info({ namespace, deploymentName, rolledBackToRevision: prior.rev, attempt }, 'Rolled back Deployment revision');
        return {
          executed: true,
          summary: `Rolled back Deployment ${deploymentName} template from revision ${currentRevStr ?? 'current'} to revision ${prior.rev}`
        };
      } catch (err) {
        if (attempt < 4 && isConflictError(err)) {
          await new Promise((r) => setTimeout(r, 200));
          continue;
        }
        throw err;
      }
    }

    return {
      executed: false,
      summary: `Exhausted conflict retries rolling back Deployment ${deploymentName}`
    };
  }
}
