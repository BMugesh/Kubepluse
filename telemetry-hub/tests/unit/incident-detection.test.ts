import { describe, expect, it, vi } from 'vitest';
import { ChaosEngineIntegrationService } from '../../src/services/chaos-engine-integration.service.js';
import { IncidentCorrelationService } from '../../src/services/incident-correlation.service.js';
import { IncidentDetectionService } from '../../src/services/incident-detection.service.js';
import type { IncidentPersistenceService } from '../../src/services/incident-persistence.service.js';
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

function rawPod(name: string, uid: string, ready = true, terminating = false, restarts = 0, exitCode?: number) {
  return {
    metadata: {
      name,
      namespace: 'kubepulse',
      uid,
      labels: { app: 'victim-service' },
      creationTimestamp: new Date(),
      ...(terminating ? { deletionTimestamp: new Date() } : {}),
      ownerReferences: [{ kind: 'ReplicaSet', name: 'victim-service-rs1', uid: 'rs-uid' }]
    },
    spec: { nodeName: 'minikube' },
    status: {
      phase: 'Running',
      podIP: '10.244.0.5',
      conditions: [{ type: 'Ready', status: ready ? 'True' : 'False' }],
      containerStatuses: [
        {
          name: 'victim-service',
          ready,
          restartCount: restarts,
          ...(exitCode !== undefined
            ? { lastState: { terminated: { reason: 'Error', exitCode } } }
            : {})
        }
      ]
    }
  } as any;
}

describe('IncidentDetectionService', () => {
  it('deduplicates Terminating + Deleted into one incident and tracks full recovery', async () => {
    const discovery = new PodDiscoveryService();
    const persistence = createFakePersistence();
    const correlation = new IncidentCorrelationService(new ChaosEngineIntegrationService(null));
    const calculator = new RecoveryCalculatorService();
    const detection = new IncidentDetectionService(discovery, correlation, calculator, persistence, 60000, 1);

    const events: string[] = [];
    detection.addListener({
      onIncidentCreated: () => events.push('created'),
      onIncidentUpdated: () => events.push('updated'),
      onIncidentRecovered: () => events.push('recovered'),
      onIncidentFailed: () => events.push('failed')
    });

    discovery.upsertReplicaSet({
      metadata: {
        name: 'victim-service-rs1',
        namespace: 'kubepulse',
        uid: 'rs-uid',
        ownerReferences: [{ kind: 'Deployment', name: 'victim-service', uid: 'dep-uid' } as any]
      }
    });
    discovery.upsertDeployment({
      metadata: { name: 'victim-service', namespace: 'kubepulse', uid: 'dep-uid' },
      spec: { replicas: 3 },
      status: { readyReplicas: 3, availableReplicas: 3 }
    });
    discovery.upsertPod(rawPod('victim-1', 'uid-1'));
    discovery.upsertPod(rawPod('victim-2', 'uid-2'));
    discovery.upsertPod(rawPod('victim-3', 'uid-3'));
    detection.markBaselineSeeded();

    // 1. Pod enters Terminating
    const termUpdate = discovery.upsertPod(rawPod('victim-2', 'uid-2', false, true));
    await detection.handlePodModified(termUpdate.previous, termUpdate.current);
    expect(detection.getActiveIncidents()).toHaveLength(1);
    expect(detection.getActiveIncidents()[0]?.incidentType).toBe('POD_DELETED');

    // 2. Pod is Deleted -> must NOT create duplicate incident
    const delResult = discovery.markPodDeleted(rawPod('victim-2', 'uid-2', false, true));
    await detection.handlePodDeleted(delResult.previous, delResult.deleted);
    expect(detection.getActiveIncidents()).toHaveLength(1);

    // 3. Replacement Pod created (Not Ready yet -> stays RECOVERING, NOT RECOVERED)
    const depDegraded = discovery.upsertDeployment({
      metadata: { name: 'victim-service', namespace: 'kubepulse', uid: 'dep-uid' },
      spec: { replicas: 3 },
      status: { readyReplicas: 2, availableReplicas: 2 }
    });
    await detection.handleDeploymentModified(depDegraded);

    const repAdded = discovery.upsertPod(rawPod('victim-4', 'uid-4', false, false));
    await detection.handlePodAdded(repAdded.current);
    expect(detection.getActiveIncidents()[0]?.status).toBe('RECOVERING');
    expect(detection.getActiveIncidents()[0]?.replacementPodName).toBe('victim-4');

    // 4. Replacement Pod becomes Ready + Deployment restores 3/3 -> RECOVERED
    const repReady = discovery.upsertPod(rawPod('victim-4', 'uid-4', true, false));
    await detection.handlePodModified(repReady.previous, repReady.current);
    const depHealthy = discovery.upsertDeployment({
      metadata: { name: 'victim-service', namespace: 'kubepulse', uid: 'dep-uid' },
      spec: { replicas: 3 },
      status: { readyReplicas: 3, availableReplicas: 3 }
    });
    await detection.handleDeploymentModified(depHealthy);

    expect(detection.getActiveIncidents()).toHaveLength(0);
    const recent = detection.getRecentIncidents();
    expect(recent[0]?.status).toBe('RECOVERED');
    expect(recent[0]?.observedRecoveryTimeMs).toBeGreaterThanOrEqual(0);
    expect(events).toEqual(['created', 'updated', 'updated', 'recovered']);
  });

  it('distinguishes meaningful non-zero container restarts and marks unrecovered incidents TIMED_OUT', async () => {
    const discovery = new PodDiscoveryService();
    const persistence = createFakePersistence();
    const correlation = new IncidentCorrelationService(new ChaosEngineIntegrationService(null));
    const calculator = new RecoveryCalculatorService();
    const detection = new IncidentDetectionService(discovery, correlation, calculator, persistence, 5000, 1);

    discovery.upsertPod(rawPod('victim-1', 'uid-1', true, false, 0));
    detection.markBaselineSeeded();

    // Non-zero exit container restart triggers CONTAINER_RESTART_DISRUPTION
    const restarted = discovery.upsertPod(rawPod('victim-1', 'uid-1', false, false, 1, 137));
    await detection.handlePodModified(restarted.previous, restarted.current);

    expect(detection.getActiveIncidents()).toHaveLength(1);
    const active = detection.getActiveIncidents()[0]!;
    expect(active.incidentType).toBe('CONTAINER_RESTART_DISRUPTION');

    const future = new Date(active.detectionTimestamp.getTime() + 6000);
    await detection.checkTimeouts(future);

    expect(detection.getActiveIncidents()).toHaveLength(0);
    const timedOut = detection.getRecentIncidents()[0]!;
    expect(timedOut.status).toBe('TIMED_OUT');
    expect(timedOut.recoveryTimestamp).toBeNull();
    expect(timedOut.observedRecoveryTimeMs).toBeNull();
  });

  it('emits created before updated and recovers cleanly even when Chaos correlation overlaps with replacement creation', async () => {
    const discovery = new PodDiscoveryService();
    const persistence = createFakePersistence();
    const slowChaos = {
      findExperimentForPod: vi.fn().mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  experimentId: 'exp-race-1',
                  status: 'TERMINATING',
                  terminatedPod: 'victim-2',
                  replacementPod: null,
                  recoveryTimeMs: null,
                  recoverySuccessful: false,
                  startTime: new Date().toISOString(),
                  endTime: null
                }),
              15
            )
          )
      )
    } as unknown as ChaosEngineIntegrationService;
    const correlation = new IncidentCorrelationService(slowChaos);
    const calculator = new RecoveryCalculatorService();
    const detection = new IncidentDetectionService(discovery, correlation, calculator, persistence, 60000, 1);

    const emitted: Array<{ kind: string; status: string; replacement: string | null }> = [];
    detection.addListener({
      onIncidentCreated: (inc) => emitted.push({ kind: 'created', status: inc.status, replacement: inc.replacementPodName }),
      onIncidentUpdated: (inc) => emitted.push({ kind: 'updated', status: inc.status, replacement: inc.replacementPodName }),
      onIncidentRecovered: (inc) => emitted.push({ kind: 'recovered', status: inc.status, replacement: inc.replacementPodName }),
      onIncidentFailed: () => {}
    });

    discovery.upsertReplicaSet({
      metadata: {
        name: 'victim-service-rs1',
        namespace: 'kubepulse',
        uid: 'rs-uid',
        ownerReferences: [{ kind: 'Deployment', name: 'victim-service', uid: 'dep-uid' } as any]
      }
    });
    discovery.upsertDeployment({
      metadata: { name: 'victim-service', namespace: 'kubepulse', uid: 'dep-uid' },
      spec: { replicas: 3 },
      status: { readyReplicas: 3, availableReplicas: 3 }
    });
    discovery.upsertPod(rawPod('victim-1', 'uid-1'));
    discovery.upsertPod(rawPod('victim-2', 'uid-2'));
    discovery.upsertPod(rawPod('victim-3', 'uid-3'));
    detection.markBaselineSeeded();

    const termUpdate = discovery.upsertPod(rawPod('victim-2', 'uid-2', false, true));
    const openPromise = detection.handlePodModified(termUpdate.previous, termUpdate.current);
    const repAdded = discovery.upsertPod(rawPod('victim-4', 'uid-4', false, false));
    await detection.handlePodAdded(repAdded.current);
    await openPromise;

    const depHealthy = discovery.upsertDeployment({
      metadata: { name: 'victim-service', namespace: 'kubepulse', uid: 'dep-uid' },
      spec: { replicas: 3 },
      status: { readyReplicas: 3, availableReplicas: 3 }
    });
    await detection.handleDeploymentModified(depHealthy);
    const repReady = discovery.upsertPod(rawPod('victim-4', 'uid-4', true, false));
    await detection.handlePodModified(repReady.previous, repReady.current);

    expect(emitted[0]?.kind).toBe('created');
    expect(emitted[emitted.length - 1]?.kind).toBe('recovered');
    expect(emitted.some((e) => e.status === 'INVESTIGATING' && e.replacement === 'victim-4')).toBe(false);
    const recent = detection.getRecentIncidents();
    expect(recent[0]?.status).toBe('RECOVERED');
    expect(recent[0]?.relatedExperimentId).toBe('exp-race-1');
  });
});
