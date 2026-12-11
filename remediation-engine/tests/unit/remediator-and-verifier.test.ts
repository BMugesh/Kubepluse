import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import type { DatabaseManager } from '../../src/config/database.js';
import { RemediationController } from '../../src/controllers/remediation.controller.js';
import { KubernetesRemediatorService } from '../../src/services/kubernetes-remediator.service.js';
import { PolicyEngineService } from '../../src/services/policy-engine.service.js';
import { RecoveryVerifierService } from '../../src/services/recovery-verifier.service.js';
import { RemediationOrchestratorService } from '../../src/services/remediation-orchestrator.service.js';

describe('Remediator, Verifier & API integration', () => {
  it('refuses to delete Ready pods or unmanaged pods without controller owner', async () => {
    const deleteMock = vi.fn();
    const coreApi = {
      readNamespacedPod: vi
        .fn()
        .mockResolvedValueOnce({
          metadata: {
            name: 'healthy-pod',
            uid: 'u1',
            ownerReferences: [{ kind: 'ReplicaSet', name: 'rs1' }]
          },
          status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] }
        })
        .mockResolvedValueOnce({
          metadata: { name: 'bare-pod', uid: 'u2', ownerReferences: [] },
          status: { phase: 'Failed', conditions: [{ type: 'Ready', status: 'False' }] }
        }),
      deleteNamespacedPod: deleteMock,
      listNamespacedPod: vi.fn()
    } as any;
    const appsApi = { readNamespacedDeployment: vi.fn() } as any;

    const remediator = new KubernetesRemediatorService(coreApi, appsApi);
    const res1 = await remediator.recreateUnhealthyPod('kubepulse', 'healthy-pod');
    expect(res1.executed).toBe(false);
    expect(deleteMock).not.toHaveBeenCalled();

    const res2 = await remediator.recreateUnhealthyPod('kubepulse', 'bare-pod');
    expect(res2.executed).toBe(false);
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('independently verifies recovery completion and reports FAILED cleanly on timeout', async () => {
    const coreApi = {
      listNamespacedPod: vi
        .fn()
        .mockResolvedValueOnce({
          items: [
            {
              metadata: { name: 'app-new', uid: 'u-new', labels: { app: 'victim-service' } },
              status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] }
            }
          ]
        })
        .mockResolvedValue({
          items: [
            {
              metadata: { name: 'app-bad', uid: 'u-bad', labels: { app: 'broken-app' } },
              status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'False' }] }
            }
          ]
        }),
      readNamespacedPod: vi.fn()
    } as any;

    const appsApi = {
      readNamespacedDeployment: vi
        .fn()
        .mockResolvedValueOnce({
          spec: { replicas: 1 },
          status: { readyReplicas: 1, availableReplicas: 1, updatedReplicas: 1 }
        })
        .mockResolvedValue({
          spec: { replicas: 1 },
          status: { readyReplicas: 0, availableReplicas: 0, updatedReplicas: 1 }
        })
    } as any;

    const verifier = new RecoveryVerifierService(coreApi, appsApi, 200, 30);
    const ok = await verifier.verifyPodReplacementAndReadiness('kubepulse', 'app-old', 'u-old', 'victim-service');
    expect(ok.verified).toBe(true);

    const fail = await verifier.verifyDeploymentHealthy('kubepulse-test', 'broken-app', 1);
    expect(fail.verified).toBe(false);
    expect(fail.afterState.ready).toBe(false);
  });

  it('enforces operator token and confirmAction on manual remediation API and runs rollback cleanly', async () => {
    const db = { isConnected: () => false } as DatabaseManager;
    const policy = new PolicyEngineService({ autoHealEnabled: true, allowedNamespaces: ['kubepulse-test'] });

    const replaceDep = vi.fn().mockResolvedValue({});
    const remediator = new KubernetesRemediatorService(
      { readNamespacedPod: vi.fn().mockRejectedValue(new Error('not needed')) } as any,
      {
        readNamespacedDeployment: vi.fn().mockResolvedValue({
          metadata: { name: 'app', namespace: 'kubepulse-test', annotations: { 'deployment.kubernetes.io/revision': '2' } },
          spec: { replicas: 1, template: { metadata: {}, spec: { containers: [{ name: 'c', image: 'bad:1' }] } } },
          status: { readyReplicas: 0, availableReplicas: 0 }
        }),
        replaceNamespacedDeployment: replaceDep,
        listNamespacedReplicaSet: vi.fn().mockResolvedValue({
          items: [
            {
              metadata: {
                name: 'app-rs1',
                annotations: { 'deployment.kubernetes.io/revision': '1' },
                ownerReferences: [{ kind: 'Deployment', name: 'app' }]
              },
              spec: {
                template: {
                  metadata: { labels: { app: 'app', 'pod-template-hash': 'abc' } },
                  spec: { containers: [{ name: 'c', image: 'victim-service:1.0.0' }] }
                }
              }
            }
          ]
        })
      } as any
    );

    const verifier = new RecoveryVerifierService(
      {
        listNamespacedPod: vi.fn().mockResolvedValue({
          items: [
            {
              metadata: { name: 'app-healthy', uid: 'u-ok', labels: { app: 'app' } },
              status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] }
            }
          ]
        }),
        readNamespacedPod: vi.fn()
      } as any,
      {
        readNamespacedDeployment: vi.fn().mockResolvedValue({
          spec: { replicas: 1 },
          status: { readyReplicas: 1, availableReplicas: 1, updatedReplicas: 1 }
        })
      } as any,
      1000,
      20
    );

    const orch = new RemediationOrchestratorService(policy, remediator, verifier, db);
    const controller = new RemediationController(policy, orch, db, 'op-secret');
    const app = createApp(controller);

    const unauth = await request(app)
      .post('/api/remediation/trigger')
      .send({ failureId: 'f1', resourceName: 'app', namespace: 'kubepulse-test', confirmAction: true });
    expect(unauth.status).toBe(401);

    const unconfirmed = await request(app)
      .post('/api/remediation/trigger')
      .set('X-KubePulse-Token', 'op-secret')
      .send({ failureId: 'f1', resourceName: 'app', namespace: 'kubepulse-test', confirmAction: false });
    expect(unconfirmed.status).toBe(400);

    const rollback = await request(app)
      .post('/api/remediation/trigger')
      .set('X-KubePulse-Token', 'op-secret')
      .send({
        failureId: 'f1',
        category: 'POD_READINESS_FAILURE',
        resourceKind: 'Deployment',
        resourceName: 'app',
        deploymentName: 'app',
        namespace: 'kubepulse-test',
        strategy: 'ROLLBACK_DEPLOYMENT',
        confirmAction: true
      });
    expect(rollback.status).toBe(200);
    expect(rollback.body.data.status).toBe('SUCCEEDED');
    expect(replaceDep).toHaveBeenCalledTimes(1);
  });

  it('retries Kubernetes 409 Conflict responses when restoring Deployment replicas', async () => {
    const readScale = vi.fn().mockImplementation(async () => ({
      metadata: { resourceVersion: '10' },
      spec: { replicas: 1 }
    }));
    const replaceScale = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('HTTP-Code: 409 Conflict'), { code: 409 }))
      .mockResolvedValueOnce({ spec: { replicas: 2 } });

    const remediator = new KubernetesRemediatorService(
      {} as any,
      {
        readNamespacedDeploymentScale: readScale,
        replaceNamespacedDeploymentScale: replaceScale
      } as any
    );

    const res = await remediator.restoreDeploymentReplicas('kubepulse-test', 'disposable-victim', 2);
    expect(res.executed).toBe(true);
    expect(readScale).toHaveBeenCalledTimes(2);
    expect(replaceScale).toHaveBeenCalledTimes(2);
  });
});
