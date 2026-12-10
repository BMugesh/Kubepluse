import { describe, expect, it, vi } from 'vitest';
import type { DatabaseManager } from '../../src/config/database.js';
import { loadEnvironmentConfig } from '../../src/config/environment.js';
import { ChaosEngineIntegrationService } from '../../src/services/chaos-engine-integration.service.js';
import { IncidentPersistenceService } from '../../src/services/incident-persistence.service.js';
import type { IncidentRecord } from '../../src/types/incident.types.js';
import type { MonitoredPod } from '../../src/types/kubernetes.types.js';

function sampleIncident(id: string): IncidentRecord {
  const now = new Date();
  return {
    incidentId: id,
    incidentType: 'POD_DELETED',
    namespace: 'kubepulse',
    deploymentName: 'victim-service',
    replicaSetName: 'victim-service-rs1',
    originalPodName: 'victim-service-rs1-pod1',
    originalPodUid: `uid-${id}`,
    replacementPodName: null,
    replacementPodUid: null,
    status: 'DETECTED',
    severity: 'HIGH',
    description: 'Pod deleted',
    detectionTimestamp: now,
    sourceEventTimestamp: null,
    observationTimestamp: now,
    recoveryTimestamp: null,
    observedRecoveryTimeMs: null,
    relatedExperimentId: null,
    relatedKubernetesEventIds: [],
    timeline: []
  };
}

function samplePod(state: MonitoredPod['state'], ready: boolean): MonitoredPod {
  return {
    podUid: 'uid-snap-1',
    name: 'victim-service-rs1-pod1',
    namespace: 'kubepulse',
    deploymentName: 'victim-service',
    replicaSetName: 'victim-service-rs1',
    workloadRole: 'victim',
    podIP: '10.244.0.10',
    nodeName: 'minikube',
    ownerReferences: [],
    labels: { app: 'victim-service' },
    creationTimestamp: '2026-12-10T04:00:00.000Z',
    startTimestamp: '2026-12-10T04:00:02.000Z',
    phase: 'Running',
    ready,
    state,
    restartCount: 0,
    containerStates: [],
    lastTerminationReason: null,
    lastTerminationExitCode: null,
    deletionTimestamp: null,
    lastObservedTimestamp: new Date().toISOString()
  };
}

describe('Environment validation, Chaos Integration & Persistence Buffering', () => {
  it('validates environment config and blocks wildcard CORS in production', () => {
    expect(() =>
      loadEnvironmentConfig({
        NODE_ENV: 'production',
        CORS_ORIGINS: '*'
      })
    ).toThrow(/wildcard/i);

    expect(() =>
      loadEnvironmentConfig({
        PORT: '99999'
      })
    ).toThrow(/Invalid environment configuration/);

    const valid = loadEnvironmentConfig({
      NODE_ENV: 'development',
      PORT: '8082',
      CORS_ORIGINS: 'http://localhost:5173, http://localhost:3000'
    });
    expect(valid.corsOrigins).toEqual(['http://localhost:5173', 'http://localhost:3000']);
  });

  it('buffers writes when MongoDB is disconnected and enforces bounded buffer limits', async () => {
    let connected = false;
    let bufferStats = { bufferedWrites: 0, droppedWrites: 0 };
    const connectedCallbacks: Array<() => Promise<void> | void> = [];

    const fakeDb = {
      isConnected: () => connected,
      setBufferStatsProvider: (fn: () => { bufferedWrites: number; droppedWrites: number }) => {
        bufferStats = fn();
        return fn;
      },
      onConnected: (cb: () => Promise<void> | void) => {
        connectedCallbacks.push(cb);
      }
    } as unknown as DatabaseManager;

    const persistence = new IncidentPersistenceService(fakeDb, 2);

    expect(await persistence.persistIncident(sampleIncident('inc-1'))).toBe(false);
    expect(await persistence.persistIncident(sampleIncident('inc-2'))).toBe(false);
    expect(await persistence.persistIncident(sampleIncident('inc-3'))).toBe(false);

    const stats = persistence.getBufferStats();
    expect(stats.bufferedWrites).toBe(2);
    expect(stats.droppedWrites).toBe(1);

    // Unchanged snapshot signature should NOT enqueue duplicate snapshot
    await persistence.persistPodSnapshotIfChanged(samplePod('Ready', true));
    await persistence.persistPodSnapshotIfChanged(samplePod('Ready', true));
    expect(persistence.getBufferStats().bufferedWrites).toBe(2);
    expect(persistence.getBufferStats().droppedWrites).toBe(2);

    // Mock reconnect flush
    const writeSpy = vi.spyOn(persistence as any, 'writeIncidentToMongo').mockResolvedValue(undefined);
    const snapSpy = vi.spyOn(persistence as any, 'writeSnapshotToMongo').mockResolvedValue(undefined);
    connected = true;
    for (const cb of connectedCallbacks) {
      await cb();
    }

    expect(persistence.getBufferStats().bufferedWrites).toBe(0);
    expect(writeSpy.mock.calls.length + snapSpy.mock.calls.length).toBe(2);
    expect(bufferStats).toBeDefined();
  });

  it('handles unreachable Chaos Engine gracefully without throwing', async () => {
    const integration = new ChaosEngineIntegrationService('http://127.0.0.1:59999', 250);
    const health = await integration.checkHealth();
    expect(health.configured).toBe(true);
    expect(health.available).toBe(false);
    expect(health.status).toBe('DEGRADED');

    const match = await integration.findExperimentForPod('victim-pod', new Date(), 30000);
    expect(match).toBeNull();
  });
});
