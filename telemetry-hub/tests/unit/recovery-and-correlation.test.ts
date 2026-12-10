import { describe, expect, it } from 'vitest';
import { ChaosEngineIntegrationService } from '../../src/services/chaos-engine-integration.service.js';
import { IncidentCorrelationService } from '../../src/services/incident-correlation.service.js';
import { RecoveryCalculatorService } from '../../src/services/recovery-calculator.service.js';
import type { IncidentRecord } from '../../src/types/incident.types.js';
import type { MonitoredDeployment, MonitoredPod } from '../../src/types/kubernetes.types.js';
import { computeNonNegativeDurationMs, parseUtcDate } from '../../src/utils/date.utils.js';
import { BoundedDeduplicationCache } from '../../src/utils/idempotency.utils.js';

function makeMonitoredPod(overrides: Partial<MonitoredPod> = {}): MonitoredPod {
  return {
    podUid: 'uid-1',
    name: 'victim-service-6c44cf5789-aaa',
    namespace: 'kubepulse',
    deploymentName: 'victim-service',
    replicaSetName: 'victim-service-6c44cf5789',
    workloadRole: 'victim',
    podIP: '10.244.0.10',
    nodeName: 'minikube',
    ownerReferences: [],
    labels: { app: 'victim-service' },
    creationTimestamp: '2026-12-10T04:01:00.000Z',
    startTimestamp: '2026-12-10T04:01:01.000Z',
    phase: 'Running',
    ready: true,
    state: 'Ready',
    restartCount: 0,
    containerStates: [],
    lastTerminationReason: null,
    lastTerminationExitCode: null,
    deletionTimestamp: null,
    lastObservedTimestamp: '2026-12-10T04:01:05.000Z',
    ...overrides
  };
}

function makeIncident(overrides: Partial<IncidentRecord> = {}): IncidentRecord {
  const detectedAt = new Date('2026-12-10T04:00:50.000Z');
  return {
    incidentId: 'inc-1',
    incidentType: 'POD_DELETED',
    namespace: 'kubepulse',
    deploymentName: 'victim-service',
    replicaSetName: 'victim-service-6c44cf5789',
    originalPodName: 'victim-service-6c44cf5789-old',
    originalPodUid: 'uid-old',
    replacementPodName: null,
    replacementPodUid: null,
    status: 'DETECTED',
    severity: 'HIGH',
    description: 'Pod deleted',
    detectionTimestamp: detectedAt,
    sourceEventTimestamp: null,
    observationTimestamp: detectedAt,
    recoveryTimestamp: null,
    observedRecoveryTimeMs: null,
    relatedExperimentId: null,
    relatedKubernetesEventIds: [],
    timeline: [],
    ...overrides
  };
}

describe('IncidentCorrelationService & RecoveryCalculatorService', () => {
  it('correlates replacement pod using ReplicaSet ownership and distinct UID, never name prefix alone', () => {
    const correlation = new IncidentCorrelationService(new ChaosEngineIntegrationService(null));
    const incident = makeIncident();

    const wrongReplicaSet = makeMonitoredPod({
      podUid: 'uid-wrong-rs',
      name: 'victim-service-6c44cf5789-lookalike',
      replicaSetName: 'victim-service-other-rs'
    });
    expect(correlation.findMatchingActiveIncidentForReplacement(wrongReplicaSet, [incident])).toBeNull();

    const preExistingPod = makeMonitoredPod({
      podUid: 'uid-preexisting',
      creationTimestamp: '2026-12-10T03:00:00.000Z'
    });
    expect(correlation.findMatchingActiveIncidentForReplacement(preExistingPod, [incident])).toBeNull();

    const validReplacement = makeMonitoredPod({
      podUid: 'uid-new-replacement',
      name: 'victim-service-6c44cf5789-new',
      creationTimestamp: '2026-12-10T04:00:51.000Z'
    });
    expect(correlation.findMatchingActiveIncidentForReplacement(validReplacement, [incident])?.incidentId).toBe('inc-1');
  });

  it('requires Ready replacement AND restored Deployment replicas before marking RECOVERED', () => {
    const calculator = new RecoveryCalculatorService();
    const incident = makeIncident();

    const runningButNotReady = makeMonitoredPod({
      podUid: 'uid-new',
      ready: false,
      state: 'Not Ready'
    });
    const degradedDep: MonitoredDeployment = {
      name: 'victim-service',
      namespace: 'kubepulse',
      uid: 'dep-1',
      desiredReplicas: 3,
      readyReplicas: 2,
      availableReplicas: 2,
      updatedReplicas: 3,
      paused: false,
      lastObservedTimestamp: '2026-12-10T04:01:05.000Z'
    };

    const notReadyEval = calculator.evaluateRecovery(
      incident,
      runningButNotReady,
      degradedDep,
      [makeMonitoredPod({ podUid: 'p1' }), makeMonitoredPod({ podUid: 'p2' }), runningButNotReady]
    );
    expect(notReadyEval.recovered).toBe(false);

    const readyReplacement = makeMonitoredPod({
      podUid: 'uid-new',
      ready: true,
      state: 'Ready'
    });
    const healthyDep: MonitoredDeployment = {
      ...degradedDep,
      readyReplicas: 3,
      availableReplicas: 3
    };
    const recoveredAt = new Date('2026-12-10T04:01:17.500Z');
    const fullEval = calculator.evaluateRecovery(
      incident,
      readyReplacement,
      healthyDep,
      [makeMonitoredPod({ podUid: 'p1' }), makeMonitoredPod({ podUid: 'p2' }), readyReplacement],
      recoveredAt
    );

    expect(fullEval.recovered).toBe(true);
    expect(fullEval.observedRecoveryTimeMs).toBe(27500);
  });

  it('computes MTTR safely without dividing by zero and guards negative durations', () => {
    const calculator = new RecoveryCalculatorService();
    expect(calculator.computeMttrSummary([])).toEqual({ averageMs: null, minMs: null, maxMs: null });

    expect(computeNonNegativeDurationMs('2026-12-10T04:01:00.000Z', '2026-12-10T04:00:50.000Z')).toBe(0);
    expect(parseUtcDate('not-a-date')).toBeNull();

    const inc1 = makeIncident({
      incidentId: 'i1',
      status: 'RECOVERED',
      recoveryTimestamp: new Date('2026-12-10T04:01:10.000Z'),
      observedRecoveryTimeMs: 20000
    });
    const inc2 = makeIncident({
      incidentId: 'i2',
      status: 'RECOVERED',
      recoveryTimestamp: new Date('2026-12-10T04:02:30.000Z'),
      observedRecoveryTimeMs: 30000
    });
    const incTimedOut = makeIncident({
      incidentId: 'i3',
      status: 'TIMED_OUT',
      recoveryTimestamp: null,
      observedRecoveryTimeMs: null
    });

    expect(calculator.computeMttrSummary([inc1, inc2, incTimedOut])).toEqual({
      averageMs: 25000,
      minMs: 20000,
      maxMs: 30000
    });
  });

  it('deduplicates repeated watch events cleanly within bounded cache', () => {
    const cache = new BoundedDeduplicationCache(2, 60000);
    expect(cache.markIfNew('k1', 1000)).toBe(true);
    expect(cache.markIfNew('k1', 2000)).toBe(false);
    expect(cache.markIfNew('k2', 3000)).toBe(true);
    expect(cache.markIfNew('k3', 4000)).toBe(true);
    expect(cache.size()).toBe(2);
  });
});
