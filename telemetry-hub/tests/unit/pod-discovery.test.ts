import type * as k8s from '@kubernetes/client-node';
import { describe, expect, it } from 'vitest';
import { PodDiscoveryService } from '../../src/services/pod-discovery.service.js';

function makePod(overrides: Partial<k8s.V1Pod> = {}): k8s.V1Pod {
  return {
    metadata: {
      name: 'victim-service-abc-123',
      namespace: 'kubepulse',
      uid: 'uid-pod-1',
      labels: { app: 'victim-service' },
      creationTimestamp: new Date('2026-12-10T04:00:00.000Z'),
      ownerReferences: [{ kind: 'ReplicaSet', name: 'victim-service-abc', uid: 'uid-rs-1' } as any],
      ...overrides.metadata
    },
    spec: {
      nodeName: 'minikube',
      ...overrides.spec
    },
    status: {
      phase: 'Running',
      podIP: '10.244.0.10',
      conditions: [{ type: 'Ready', status: 'True' } as any],
      containerStatuses: [
        {
          name: 'victim-service',
          ready: true,
          restartCount: 0,
          state: { running: { startedAt: new Date('2026-12-10T04:00:05.000Z') } }
        } as any
      ],
      ...overrides.status
    }
  };
}

describe('PodDiscoveryService', () => {
  it('distinguishes Running from Ready using Ready condition', () => {
    const discovery = new PodDiscoveryService();

    const runningNotReady = discovery.normalizePod(
      makePod({
        status: {
          phase: 'Running',
          conditions: [{ type: 'Ready', status: 'False' } as any],
          containerStatuses: [{ name: 'victim-service', ready: false, restartCount: 0 } as any]
        }
      })
    );

    expect(runningNotReady.phase).toBe('Running');
    expect(runningNotReady.ready).toBe(false);
    expect(runningNotReady.state).toBe('Not Ready');

    const readyPod = discovery.normalizePod(makePod());
    expect(readyPod.ready).toBe(true);
    expect(readyPod.state).toBe('Ready');
  });

  it('tracks Terminating, Deleted, Pending, Failed, and container termination metadata', () => {
    const discovery = new PodDiscoveryService();

    const terminating = discovery.normalizePod(
      makePod({
        metadata: {
          name: 'victim-term',
          namespace: 'kubepulse',
          uid: 'uid-term',
          labels: { app: 'victim-service' },
          deletionTimestamp: '2026-12-10T04:05:00.000Z' as any
        }
      })
    );
    expect(terminating.ready).toBe(false);
    expect(terminating.state).toBe('Terminating');

    const deleted = discovery.normalizePod(makePod(), true);
    expect(deleted.ready).toBe(false);
    expect(deleted.state).toBe('Deleted');

    const pending = discovery.normalizePod(
      makePod({ status: { phase: 'Pending', conditions: [] } })
    );
    expect(pending.state).toBe('Pending');

    const failed = discovery.normalizePod(
      makePod({
        status: {
          phase: 'Failed',
          conditions: [],
          containerStatuses: [
            {
              name: 'victim-service',
              ready: false,
              restartCount: 2,
              state: { terminated: { reason: 'Error', exitCode: 137 } as any },
              lastState: { terminated: { reason: 'OOMKilled', exitCode: 137 } as any }
            } as any
          ]
        }
      })
    );
    expect(failed.state).toBe('Failed');
    expect(failed.restartCount).toBe(2);
    expect(failed.lastTerminationReason).toBe('OOMKilled');
    expect(failed.lastTerminationExitCode).toBe(137);
  });

  it('resolves deployment ownership from ReplicaSet ownerReferences', () => {
    const discovery = new PodDiscoveryService();
    discovery.upsertReplicaSet({
      metadata: {
        name: 'victim-service-6c44cf5789',
        namespace: 'kubepulse',
        uid: 'uid-rs',
        ownerReferences: [{ kind: 'Deployment', name: 'victim-service', uid: 'uid-dep' } as any]
      },
      spec: { replicas: 3 },
      status: { readyReplicas: 3, availableReplicas: 3 }
    });

    const { current } = discovery.upsertPod(
      makePod({
        metadata: {
          name: 'victim-service-6c44cf5789-7gnjq',
          namespace: 'kubepulse',
          uid: 'uid-new',
          labels: { app: 'victim-service' },
          ownerReferences: [
            { kind: 'ReplicaSet', name: 'victim-service-6c44cf5789', uid: 'uid-rs' } as any
          ]
        }
      })
    );

    expect(current.deploymentName).toBe('victim-service');
    expect(current.replicaSetName).toBe('victim-service-6c44cf5789');
    expect(current.workloadRole).toBe('victim');
  });

  it('monitors disposable workloads in opted-in auxiliary namespaces such as kubepulse-test', () => {
    const discovery = new PodDiscoveryService();
    const sandboxPod = makePod({
      metadata: {
        name: 'disposable-victim-1',
        namespace: 'kubepulse-test',
        uid: 'uid-sandbox-1',
        labels: { app: 'disposable-victim' }
      }
    });
    expect(discovery.isMonitoredPodObject(sandboxPod)).toBe(true);
  });
});
