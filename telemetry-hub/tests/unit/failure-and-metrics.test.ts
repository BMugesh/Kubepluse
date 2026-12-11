import { describe, expect, it, vi } from 'vitest';
import { FailureClassifierService } from '../../src/services/failure-classifier.service.js';
import type { IncidentPersistenceService } from '../../src/services/incident-persistence.service.js';
import { PodDiscoveryService } from '../../src/services/pod-discovery.service.js';
import {
  parseCpuToMillicores,
  parseMemoryToBytes,
  ResourceMetricsService
} from '../../src/services/resource-metrics.service.js';

function createMockPersistence(): IncidentPersistenceService {
  return {
    persistIncident: vi.fn().mockResolvedValue(true),
    persistKubernetesEvent: vi.fn().mockResolvedValue(true),
    persistPodSnapshotIfChanged: vi.fn().mockResolvedValue(true),
    persistFailure: vi.fn().mockResolvedValue(true),
    getActiveIncidentsFromDb: vi.fn().mockResolvedValue([]),
    getActiveFailuresFromDb: vi.fn().mockResolvedValue([])
  } as unknown as IncidentPersistenceService;
}

describe('ResourceMetricsService & FailureClassifierService', () => {
  it('parses Kubernetes CPU and memory units accurately', () => {
    expect(parseCpuToMillicores('250m')).toBe(250);
    expect(parseCpuToMillicores('150000000n')).toBe(150);
    expect(parseCpuToMillicores('2')).toBe(2000);
    expect(parseMemoryToBytes('128Mi')).toBe(128 * 1024 * 1024);
    expect(parseMemoryToBytes('1Gi')).toBe(1024 * 1024 * 1024);
    expect(parseMemoryToBytes('1024Ki')).toBe(1024 * 1024);
  });

  it('reports metricsServerAvailable=false cleanly without fabricating utilization when metrics API fails', async () => {
    const discovery = new PodDiscoveryService();
    const svc = new ResourceMetricsService(
      {
        coreApi: {
          listNode: vi.fn().mockResolvedValue({
            items: [
              {
                metadata: { name: 'minikube', uid: 'node-1' },
                status: {
                  conditions: [{ type: 'Ready', status: 'True' }],
                  allocatable: { cpu: '2', memory: '4Gi' },
                  capacity: { cpu: '2', memory: '4Gi' },
                  nodeInfo: { kubeletVersion: 'v1.37.0', osImage: 'Debian' }
                }
              }
            ]
          }),
          listNamespace: vi.fn().mockResolvedValue({
            items: [{ metadata: { name: 'kubepulse' }, status: { phase: 'Active' } }]
          })
        } as any,
        metricsClient: {
          getNodeMetrics: vi.fn().mockRejectedValue(new Error('Metrics API not available')),
          getPodMetrics: vi.fn().mockRejectedValue(new Error('Metrics API not available'))
        } as any
      },
      discovery,
      ['kubepulse'],
      60000,
      null
    );

    const snapshot = await svc.collect();
    expect(snapshot.metricsServerAvailable).toBe(false);
    expect(snapshot.nodes).toHaveLength(1);
    expect(snapshot.nodes[0]?.ready).toBe(true);
    expect(snapshot.nodes[0]?.cpuUsagePercent).toBeNull();
    expect(snapshot.nodes[0]?.memoryUsageBytes).toBeNull();
    expect(snapshot.pods).toHaveLength(0);
  });

  it('classifies CrashLoopBackOff, ImagePullBackOff, OOMKilled, Deployment mismatch, and deduplicates repeat observations', async () => {
    const persistence = createMockPersistence();
    const classifier = new FailureClassifierService(persistence, 85, 85, 1);
    const discovery = new PodDiscoveryService();

    const detected: string[] = [];
    const resolved: string[] = [];
    classifier.addListener({
      onFailureDetected: (f) => detected.push(f.category),
      onFailureUpdated: () => {},
      onFailureResolved: (f) => resolved.push(f.category)
    });

    const crashPod = discovery.normalizePod({
      metadata: {
        name: 'fault-pod-1',
        namespace: 'kubepulse-test',
        uid: 'uid-crash',
        labels: { 'app.kubernetes.io/part-of': 'kubepulse' }
      },
      status: {
        phase: 'Running',
        conditions: [{ type: 'Ready', status: 'False' } as any],
        containerStatuses: [
          {
            name: 'app',
            ready: false,
            restartCount: 3,
            state: { waiting: { reason: 'CrashLoopBackOff' } as any },
            lastState: { terminated: { reason: 'OOMKilled', exitCode: 137 } as any }
          } as any
        ]
      }
    } as any);

    await classifier.evaluatePod(undefined, crashPod);
    await classifier.evaluatePod(crashPod, crashPod);

    const imgPullPod = discovery.normalizePod({
      metadata: {
        name: 'bad-image-pod',
        namespace: 'kubepulse-test',
        uid: 'uid-img',
        labels: { 'app.kubernetes.io/part-of': 'kubepulse' }
      },
      status: {
        phase: 'Pending',
        conditions: [{ type: 'Ready', status: 'False' } as any],
        containerStatuses: [
          {
            name: 'app',
            ready: false,
            restartCount: 0,
            state: { waiting: { reason: 'ImagePullBackOff' } as any }
          } as any
        ]
      }
    } as any);
    await classifier.evaluatePod(undefined, imgPullPod);

    await classifier.evaluateDeployment({
      name: 'victim-service',
      namespace: 'kubepulse',
      uid: 'dep-1',
      desiredReplicas: 3,
      readyReplicas: 2,
      availableReplicas: 2,
      updatedReplicas: 3,
      paused: false,
      lastObservedTimestamp: new Date().toISOString()
    });

    expect(detected).toContain('CRASH_LOOP_BACKOFF');
    expect(detected).toContain('OOM_KILLED');
    expect(detected).toContain('IMAGE_PULL_BACKOFF');
    expect(detected).toContain('DEPLOYMENT_REPLICA_MISMATCH');

    const crashFailure = classifier
      .getActiveFailures()
      .find((f) => f.category === 'CRASH_LOOP_BACKOFF');
    expect(crashFailure?.occurrenceCount).toBe(2);

    // Resolve Deployment mismatch when replicas restore 3/3
    await classifier.evaluateDeployment({
      name: 'victim-service',
      namespace: 'kubepulse',
      uid: 'dep-1',
      desiredReplicas: 3,
      readyReplicas: 3,
      availableReplicas: 3,
      updatedReplicas: 3,
      paused: false,
      lastObservedTimestamp: new Date().toISOString()
    });
    expect(resolved).toContain('DEPLOYMENT_REPLICA_MISMATCH');
  });

  it('respects startup grace period before flagging a newly warming Pod as POD_READINESS_FAILURE', async () => {
    const persistence = createMockPersistence();
    const classifier = new FailureClassifierService(persistence, 85, 85, 1, 100, 45_000);
    const discovery = new PodDiscoveryService();

    const detected: string[] = [];
    classifier.addListener({
      onFailureDetected: (f) => detected.push(f.category),
      onFailureUpdated: () => {},
      onFailureResolved: () => {}
    });

    const warmingPod = discovery.normalizePod({
      metadata: {
        name: 'warming-pod-1',
        namespace: 'kubepulse-test',
        uid: 'uid-warm',
        creationTimestamp: new Date().toISOString() as any
      },
      status: {
        phase: 'Running',
        startTime: new Date().toISOString() as any,
        conditions: [{ type: 'Ready', status: 'False' } as any],
        containerStatuses: [{ name: 'app', ready: false, restartCount: 0, state: { running: {} } } as any]
      }
    } as any);

    await classifier.evaluatePod(undefined, warmingPod);
    await classifier.evaluatePod(warmingPod, warmingPod);
    await classifier.evaluateKubernetesEvent({
      eventId: 'evt-unhealthy-warm',
      namespace: 'kubepulse-test',
      involvedObjectKind: 'Pod',
      involvedObjectName: 'warming-pod-1',
      involvedObjectUid: 'uid-warm',
      reason: 'Unhealthy',
      message: 'Readiness probe failed: HTTP probe failed with statuscode: 503',
      eventType: 'Warning',
      sourceTimestamp: new Date(),
      observedTimestamp: new Date(),
      relatedIncidentId: null,
      rawMetadata: {}
    });

    expect(detected).not.toContain('POD_READINESS_FAILURE');
  });
});
