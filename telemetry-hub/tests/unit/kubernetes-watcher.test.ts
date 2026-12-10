import { describe, expect, it, vi } from 'vitest';
import { ChaosEngineIntegrationService } from '../../src/services/chaos-engine-integration.service.js';
import { IncidentCorrelationService } from '../../src/services/incident-correlation.service.js';
import { IncidentDetectionService } from '../../src/services/incident-detection.service.js';
import type { IncidentPersistenceService } from '../../src/services/incident-persistence.service.js';
import { KubernetesWatcherService } from '../../src/services/kubernetes-watcher.service.js';
import { PodDiscoveryService } from '../../src/services/pod-discovery.service.js';
import { RecoveryCalculatorService } from '../../src/services/recovery-calculator.service.js';

function createFakePersistence(): IncidentPersistenceService {
  return {
    persistIncident: vi.fn().mockResolvedValue(true),
    persistKubernetesEvent: vi.fn().mockResolvedValue(true),
    persistPodSnapshotIfChanged: vi.fn().mockResolvedValue(true),
    getActiveIncidentsFromDb: vi.fn().mockResolvedValue([])
  } as unknown as IncidentPersistenceService;
}

describe('KubernetesWatcherService', () => {
  it('processes Pod ADDED/MODIFIED/DELETED idempotently and handles HTTP 410 reconnection', async () => {
    const discovery = new PodDiscoveryService();
    const persistence = createFakePersistence();
    const detection = new IncidentDetectionService(
      discovery,
      new IncidentCorrelationService(new ChaosEngineIntegrationService(null)),
      new RecoveryCalculatorService(),
      persistence
    );

    const podListMock = vi
      .fn()
      .mockResolvedValue({ metadata: { resourceVersion: '10' }, items: [] });

    const watchDoneHandlers: Record<string, (err: any) => void> = {};
    const watchCallbacks: Record<string, (phase: string, obj: any) => void> = {};

    const watchMock = vi.fn().mockImplementation(async (path: string, _qp: any, cb: any, done: any) => {
      watchCallbacks[path] = cb;
      watchDoneHandlers[path] = done;
      return new AbortController();
    });

    const watcher = new KubernetesWatcherService(
      {
        coreApi: {
          listNamespacedPod: podListMock,
          listNamespacedEvent: vi.fn().mockResolvedValue({ metadata: { resourceVersion: '1' }, items: [] })
        } as any,
        appsApi: {
          listNamespacedDeployment: vi.fn().mockResolvedValue({ metadata: { resourceVersion: '1' }, items: [] }),
          listNamespacedReplicaSet: vi.fn().mockResolvedValue({ metadata: { resourceVersion: '1' }, items: [] })
        } as any,
        watch: { watch: watchMock } as any
      },
      discovery,
      detection,
      'kubepulse',
      20,
      50,
      60000
    );

    const addedEvents: string[] = [];
    const deletedEvents: string[] = [];
    watcher.addListener({
      onPodAdded: (p) => addedEvents.push(p.name),
      onPodUpdated: () => {},
      onPodDeleted: (p) => deletedEvents.push(p.name),
      onStatusChanged: () => {},
      onError: () => {}
    });

    await watcher.start();
    expect(watcher.getStatus().watchStatus).toBe('ACTIVE');
    expect(watchMock).toHaveBeenCalledTimes(4);

    const podPath = '/api/v1/namespaces/kubepulse/pods';
    const samplePod = {
      metadata: {
        name: 'victim-service-abc-1',
        namespace: 'kubepulse',
        uid: 'uid-1',
        resourceVersion: '11',
        labels: { app: 'victim-service' }
      },
      status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] }
    };

    // Duplicate ADDED with same uid & resourceVersion should only process once
    await watcher.handleWatchCallback('pods', 'ADDED', samplePod);
    await watcher.handleWatchCallback('pods', 'ADDED', samplePod);
    expect(addedEvents).toEqual(['victim-service-abc-1']);

    await watcher.handleWatchCallback('pods', 'DELETED', {
      ...samplePod,
      metadata: { ...samplePod.metadata, resourceVersion: '12' }
    });
    expect(deletedEvents).toEqual(['victim-service-abc-1']);

    // Simulate HTTP 410 Gone disconnection and verify automatic relist + reconnect
    const initialWatchCalls = watchMock.mock.calls.length;
    watchDoneHandlers[podPath]?.(Object.assign(new Error('410 Gone'), { statusCode: 410 }));
    expect(watcher.getStatus().watchStatus).toBe('RECONNECTING');
    expect(watcher.getStatus().reconnectAttempts).toBe(1);

    await new Promise((r) => setTimeout(r, 80));
    expect(watchMock.mock.calls.length).toBeGreaterThan(initialWatchCalls);

    await watcher.stop();
    expect(watcher.getStatus().watchStatus).toBe('STOPPED');
  });

  it('reconciles missed pod deletions from snapshot polling', async () => {
    const discovery = new PodDiscoveryService();
    const persistence = createFakePersistence();
    const detection = new IncidentDetectionService(
      discovery,
      new IncidentCorrelationService(new ChaosEngineIntegrationService(null)),
      new RecoveryCalculatorService(),
      persistence
    );

    const initialPod = {
      metadata: {
        name: 'victim-service-abc-missed',
        namespace: 'kubepulse',
        uid: 'uid-missed',
        labels: { app: 'victim-service' }
      },
      status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] }
    };

    const podListMock = vi
      .fn()
      .mockResolvedValueOnce({ metadata: { resourceVersion: '1' }, items: [initialPod] })
      .mockResolvedValueOnce({ metadata: { resourceVersion: '2' }, items: [] });

    const watcher = new KubernetesWatcherService(
      {
        coreApi: {
          listNamespacedPod: podListMock,
          listNamespacedEvent: vi.fn().mockResolvedValue({ metadata: { resourceVersion: '1' }, items: [] })
        } as any,
        appsApi: {
          listNamespacedDeployment: vi.fn().mockResolvedValue({ metadata: { resourceVersion: '1' }, items: [] }),
          listNamespacedReplicaSet: vi.fn().mockResolvedValue({ metadata: { resourceVersion: '1' }, items: [] })
        } as any,
        watch: { watch: vi.fn().mockResolvedValue(new AbortController()) } as any
      },
      discovery,
      detection
    );

    await watcher.start();
    expect(discovery.getVictimPods()).toHaveLength(1);

    await watcher.reconcileSnapshot();
    expect(discovery.getVictimPods()).toHaveLength(0);
    expect(detection.getActiveIncidents()).toHaveLength(1);
    expect(detection.getActiveIncidents()[0]?.originalPodName).toBe('victim-service-abc-missed');

    await watcher.stop();
  });
});
