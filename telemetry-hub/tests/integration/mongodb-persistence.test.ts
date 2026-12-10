import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseManager } from '../../src/config/database.js';
import { IncidentModel } from '../../src/models/incident.model.js';
import { KubernetesEventModel } from '../../src/models/kubernetes-event.model.js';
import { PodSnapshotModel } from '../../src/models/pod-snapshot.model.js';
import { IncidentPersistenceService } from '../../src/services/incident-persistence.service.js';
import type { IncidentRecord } from '../../src/types/incident.types.js';
import type { MonitoredPod, NormalizedK8sEvent } from '../../src/types/kubernetes.types.js';

const runMongoIntegration =
  Boolean(process.env.TEST_MONGODB_URI) || Boolean(process.env.MONGOMS_SYSTEM_BINARY);

const describeMongo = runMongoIntegration ? describe : describe.skip;

describeMongo('MongoDB Persistence & Reconnection Integration', () => {
  let mongod: MongoMemoryServer | null = null;
  let dbManager: DatabaseManager;
  let persistence: IncidentPersistenceService;

  beforeAll(async () => {
    let uri = process.env.TEST_MONGODB_URI;
    if (!uri) {
      mongod = await MongoMemoryServer.create();
      uri = mongod.getUri('kubepulse_test');
    }
    dbManager = new DatabaseManager(uri, 5000, 1000);
    const connected = await dbManager.connect();
    expect(connected).toBe(true);
    persistence = new IncidentPersistenceService(dbManager, 50);
  });

  beforeEach(async () => {
    await IncidentModel.deleteMany({});
    await KubernetesEventModel.deleteMany({});
    await PodSnapshotModel.deleteMany({});
  });

  afterAll(async () => {
    await dbManager.close();
    if (mongod) {
      await mongod.stop();
    }
  });

  it('persists incidents, deduplicates events/snapshots, aggregates metrics, and flushes after disconnect', async () => {
    const start = new Date('2026-12-10T04:00:00.000Z');
    const recoveredAt = new Date('2026-12-10T04:00:25.000Z');

    const inc1: IncidentRecord = {
      incidentId: 'inc-mongo-1',
      incidentType: 'POD_DELETED',
      namespace: 'kubepulse',
      deploymentName: 'victim-service',
      replicaSetName: 'victim-rs',
      originalPodName: 'victim-1',
      originalPodUid: 'uid-1',
      replacementPodName: 'victim-2',
      replacementPodUid: 'uid-2',
      status: 'RECOVERED',
      severity: 'HIGH',
      description: 'Recovered pod',
      detectionTimestamp: start,
      sourceEventTimestamp: start,
      observationTimestamp: recoveredAt,
      recoveryTimestamp: recoveredAt,
      observedRecoveryTimeMs: 25000,
      relatedExperimentId: 'exp-1',
      relatedKubernetesEventIds: ['evt-1:1'],
      timeline: [{ status: 'RECOVERED', timestamp: recoveredAt.toISOString(), note: 'Recovered' }]
    };

    expect(await persistence.persistIncident(inc1)).toBe(true);
    const fetched = await persistence.getIncidentById('inc-mongo-1');
    expect(fetched?.observedRecoveryTimeMs).toBe(25000);

    const k8sEvt: NormalizedK8sEvent = {
      eventId: 'evt-1:1',
      namespace: 'kubepulse',
      involvedObjectKind: 'Pod',
      involvedObjectName: 'victim-1',
      involvedObjectUid: 'uid-1',
      reason: 'Killing',
      message: 'Stopping container victim-service',
      eventType: 'Normal',
      sourceTimestamp: start,
      observedTimestamp: new Date(),
      relatedIncidentId: 'inc-mongo-1',
      rawMetadata: { count: 1 }
    };
    await persistence.persistKubernetesEvent(k8sEvt);
    await persistence.persistKubernetesEvent(k8sEvt); // idempotent duplicate
    const storedEvents = await persistence.getEventsByIncidentId('inc-mongo-1');
    expect(storedEvents).toHaveLength(1);

    const podSnap: MonitoredPod = {
      podUid: 'uid-2',
      name: 'victim-2',
      namespace: 'kubepulse',
      deploymentName: 'victim-service',
      replicaSetName: 'victim-rs',
      workloadRole: 'victim',
      podIP: '10.244.0.9',
      nodeName: 'minikube',
      ownerReferences: [],
      labels: { app: 'victim-service' },
      creationTimestamp: start.toISOString(),
      startTimestamp: start.toISOString(),
      phase: 'Running',
      ready: true,
      state: 'Ready',
      restartCount: 0,
      containerStates: [],
      lastTerminationReason: null,
      lastTerminationExitCode: null,
      deletionTimestamp: null,
      lastObservedTimestamp: new Date().toISOString()
    };
    expect(await persistence.persistPodSnapshotIfChanged(podSnap)).toBe(true);
    expect(await persistence.persistPodSnapshotIfChanged(podSnap)).toBe(false);
    expect(await PodSnapshotModel.countDocuments({})).toBe(1);

    const stats = await persistence.getIncidentAggregateStats();
    expect(stats.totalIncidents).toBe(1);
    expect(stats.recoveredIncidents).toBe(1);
    expect(stats.averageObservedRecoveryTimeMs).toBe(25000);

    // Simulate temporary disconnect -> buffered write -> reconnect flush
    await mongoose.disconnect();
    expect(dbManager.isConnected()).toBe(false);

    const inc2: IncidentRecord = {
      ...inc1,
      incidentId: 'inc-mongo-2',
      originalPodUid: 'uid-3',
      observedRecoveryTimeMs: 35000
    };
    expect(await persistence.persistIncident(inc2)).toBe(false);
    expect(persistence.getBufferStats().bufferedWrites).toBe(1);

    expect(await dbManager.connect()).toBe(true);
    await new Promise((r) => setTimeout(r, 150));
    expect(persistence.getBufferStats().bufferedWrites).toBe(0);
    expect(await persistence.getIncidentById('inc-mongo-2')).not.toBeNull();
  });
});
