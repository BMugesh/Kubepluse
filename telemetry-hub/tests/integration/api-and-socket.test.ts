import { createServer } from 'node:http';
import { io as createSocketClient } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import type { DatabaseManager } from '../../src/config/database.js';
import { createSocketServer } from '../../src/config/socket.js';
import { EventController } from '../../src/controllers/event.controller.js';
import { HealthController } from '../../src/controllers/health.controller.js';
import { IncidentController } from '../../src/controllers/incident.controller.js';
import { MetricsController } from '../../src/controllers/metrics.controller.js';
import { PodController } from '../../src/controllers/pod.controller.js';
import { ChaosEngineIntegrationService } from '../../src/services/chaos-engine-integration.service.js';
import { IncidentCorrelationService } from '../../src/services/incident-correlation.service.js';
import { IncidentDetectionService } from '../../src/services/incident-detection.service.js';
import type { IncidentPersistenceService } from '../../src/services/incident-persistence.service.js';
import { KubernetesWatcherService } from '../../src/services/kubernetes-watcher.service.js';
import { MetricsService } from '../../src/services/metrics.service.js';
import { PodDiscoveryService } from '../../src/services/pod-discovery.service.js';
import { RecoveryCalculatorService } from '../../src/services/recovery-calculator.service.js';
import { TELEMETRY_SOCKET_EVENTS } from '../../src/sockets/telemetry.events.js';
import { TelemetryGateway } from '../../src/sockets/telemetry.gateway.js';

describe('Express REST API & Socket.IO Gateway integration', () => {
  let httpServer: ReturnType<typeof createServer>;
  let ioServer: ReturnType<typeof createSocketServer>;
  let baseUrl: string;
  let watcher: KubernetesWatcherService;
  let gateway: TelemetryGateway;

  beforeAll(async () => {
    const fakeDb = {
      isConnected: () => false,
      getStatus: () => ({
        mongoConnected: false,
        state: 'disconnected',
        bufferedWrites: 0,
        droppedWrites: 0,
        lastError: 'Test degraded mode',
        degradedMode: true
      }),
      setBufferStatsProvider: () => {},
      onConnected: () => {}
    } as unknown as DatabaseManager;

    const fakePersistence = {
      persistIncident: vi.fn().mockResolvedValue(false),
      persistKubernetesEvent: vi.fn().mockResolvedValue(false),
      persistPodSnapshotIfChanged: vi.fn().mockResolvedValue(false),
      getActiveIncidentsFromDb: vi.fn().mockResolvedValue([])
    } as unknown as IncidentPersistenceService;

    const discovery = new PodDiscoveryService();
    const chaosIntegration = new ChaosEngineIntegrationService(null);
    const correlation = new IncidentCorrelationService(chaosIntegration);
    const calculator = new RecoveryCalculatorService();
    const detection = new IncidentDetectionService(discovery, correlation, calculator, fakePersistence);

    watcher = new KubernetesWatcherService(
      {
        coreApi: {
          listNamespacedPod: vi.fn().mockResolvedValue({
            metadata: { resourceVersion: '1' },
            items: [
              {
                metadata: {
                  name: 'victim-service-rs1-pod1',
                  namespace: 'kubepulse',
                  uid: 'uid-pod1',
                  labels: { app: 'victim-service' },
                  ownerReferences: [{ kind: 'ReplicaSet', name: 'victim-service-rs1', uid: 'rs1' }]
                },
                status: { phase: 'Running', podIP: '10.244.0.1', conditions: [{ type: 'Ready', status: 'True' }] }
              },
              {
                metadata: {
                  name: 'victim-service-rs1-pod2',
                  namespace: 'kubepulse',
                  uid: 'uid-pod2',
                  labels: { app: 'victim-service' },
                  ownerReferences: [{ kind: 'ReplicaSet', name: 'victim-service-rs1', uid: 'rs1' }]
                },
                status: { phase: 'Running', podIP: '10.244.0.2', conditions: [{ type: 'Ready', status: 'True' }] }
              },
              {
                metadata: {
                  name: 'victim-service-rs1-pod3',
                  namespace: 'kubepulse',
                  uid: 'uid-pod3',
                  labels: { app: 'victim-service' },
                  ownerReferences: [{ kind: 'ReplicaSet', name: 'victim-service-rs1', uid: 'rs1' }]
                },
                status: { phase: 'Running', podIP: '10.244.0.3', conditions: [{ type: 'Ready', status: 'True' }] }
              }
            ]
          }),
          listNamespacedEvent: vi.fn().mockResolvedValue({ metadata: { resourceVersion: '1' }, items: [] })
        } as any,
        appsApi: {
          listNamespacedDeployment: vi.fn().mockResolvedValue({
            metadata: { resourceVersion: '1' },
            items: [
              {
                metadata: { name: 'victim-service', namespace: 'kubepulse', uid: 'dep-1' },
                spec: { replicas: 3 },
                status: { readyReplicas: 3, availableReplicas: 3, updatedReplicas: 3 }
              }
            ]
          }),
          listNamespacedReplicaSet: vi.fn().mockResolvedValue({
            metadata: { resourceVersion: '1' },
            items: [
              {
                metadata: {
                  name: 'victim-service-rs1',
                  namespace: 'kubepulse',
                  uid: 'rs1',
                  ownerReferences: [{ kind: 'Deployment', name: 'victim-service', uid: 'dep-1' }]
                }
              }
            ]
          })
        } as any,
        watch: { watch: vi.fn().mockResolvedValue(new AbortController()) } as any
      },
      discovery,
      detection
    );

    const metricsService = new MetricsService(discovery, detection, fakePersistence, calculator, fakeDb);
    const app = createApp({
      health: new HealthController(watcher, fakeDb, chaosIntegration, 'kubepulse', false),
      pods: new PodController(discovery),
      incidents: new IncidentController(fakePersistence, detection, fakeDb),
      metrics: new MetricsController(metricsService),
      events: new EventController(fakePersistence, fakeDb)
    });

    httpServer = createServer(app);
    ioServer = createSocketServer(httpServer);
    gateway = new TelemetryGateway(ioServer, discovery, detection, metricsService, watcher, fakeDb);

    await watcher.start();
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => {
        const addr = httpServer.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await watcher.stop();
    await new Promise<void>((resolve) => ioServer.close(() => resolve()));
    httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });

  it('serves health, readiness (degraded mode supported), pods, metrics, and validates queries', async () => {
    const health = await request(baseUrl).get('/api/telemetry/health').expect(200);
    expect(health.body.success).toBe(true);
    expect(health.body.data.kubernetesConnected).toBe(true);
    expect(health.body.data.status).toBe('DEGRADED');

    const ready = await request(baseUrl).get('/api/telemetry/health/ready').expect(200);
    expect(ready.body.data.ready).toBe(true);
    expect(ready.body.data.degradedMode).toBe(true);

    const pods = await request(baseUrl).get('/api/telemetry/pods?ready=true').expect(200);
    expect(pods.body.data).toHaveLength(3);

    await request(baseUrl).get('/api/telemetry/pods/non-existent').expect(404);
    await request(baseUrl).get('/api/telemetry/incidents?status=INVALID').expect(400);

    const metrics = await request(baseUrl).get('/api/telemetry/metrics').expect(200);
    expect(metrics.body.data.currentPodCount).toBe(3);
    expect(metrics.body.data.desiredReplicaCount).toBe(3);
  });

  it('streams initial cluster:snapshot, live pod/incident lifecycle, and rejects destructive commands over Socket.IO', async () => {
    const client = createSocketClient(baseUrl, { transports: ['websocket'] });

    const received: Record<string, any[]> = {
      snapshot: [],
      podDeleted: [],
      podAdded: [],
      incidentCreated: [],
      incidentRecovered: [],
      metricsUpdated: [],
      errors: []
    };

    const snapshotPromise = new Promise<void>((resolve) => {
      client.on(TELEMETRY_SOCKET_EVENTS.CLUSTER_SNAPSHOT, (msg) => {
        received.snapshot.push(msg);
        resolve();
      });
    });

    client.on(TELEMETRY_SOCKET_EVENTS.POD_DELETED, (msg) => received.podDeleted.push(msg));
    client.on(TELEMETRY_SOCKET_EVENTS.POD_ADDED, (msg) => received.podAdded.push(msg));
    client.on(TELEMETRY_SOCKET_EVENTS.INCIDENT_CREATED, (msg) => received.incidentCreated.push(msg));
    client.on(TELEMETRY_SOCKET_EVENTS.INCIDENT_RECOVERED, (msg) => received.incidentRecovered.push(msg));
    client.on(TELEMETRY_SOCKET_EVENTS.METRICS_UPDATED, (msg) => received.metricsUpdated.push(msg));
    client.on(TELEMETRY_SOCKET_EVENTS.TELEMETRY_ERROR, (msg) => received.errors.push(msg));

    await snapshotPromise;
    expect(received.snapshot[0].data.victimPods).toHaveLength(3);
    expect(gateway.getConnectedClientCount()).toBe(1);

    // Reject destructive client socket commands
    client.emit('pod:delete', { podName: 'victim-service-rs1-pod1' });
    await new Promise((r) => setTimeout(r, 50));
    expect(received.errors.some((e) => e.data.code === 'READ_ONLY_SOCKET')).toBe(true);

    // Trigger pod deletion & replacement recovery via Kubernetes watch callback
    await watcher.handleWatchCallback('pods', 'DELETED', {
      metadata: {
        name: 'victim-service-rs1-pod1',
        namespace: 'kubepulse',
        uid: 'uid-pod1',
        resourceVersion: '20',
        labels: { app: 'victim-service' },
        ownerReferences: [{ kind: 'ReplicaSet', name: 'victim-service-rs1', uid: 'rs1' }]
      },
      status: { phase: 'Running' }
    });

    await watcher.handleWatchCallback('pods', 'ADDED', {
      metadata: {
        name: 'victim-service-rs1-pod4',
        namespace: 'kubepulse',
        uid: 'uid-pod4',
        resourceVersion: '21',
        creationTimestamp: new Date().toISOString(),
        labels: { app: 'victim-service' },
        ownerReferences: [{ kind: 'ReplicaSet', name: 'victim-service-rs1', uid: 'rs1' }]
      },
      status: { phase: 'Running', podIP: '10.244.0.4', conditions: [{ type: 'Ready', status: 'True' }] }
    });

    await new Promise((r) => setTimeout(r, 80));

    expect(received.podDeleted).toHaveLength(1);
    expect(received.podAdded).toHaveLength(1);
    expect(received.incidentCreated).toHaveLength(1);
    expect(received.incidentRecovered).toHaveLength(1);
    expect(received.incidentRecovered[0].data.status).toBe('RECOVERED');
    expect(received.metricsUpdated.length).toBeGreaterThanOrEqual(2);

    client.disconnect();
  });
});
