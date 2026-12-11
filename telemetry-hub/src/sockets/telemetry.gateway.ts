import { randomUUID } from 'node:crypto';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import type { DatabaseManager } from '../config/database.js';
import type { FailureRecord, IncidentRecord, RemediationSummaryRecord } from '../types/incident.types.js';
import type { MonitoredPod, ResourceMetricsSnapshot } from '../types/kubernetes.types.js';
import type {
  ClusterSnapshotPayload,
  MonitoringStatus,
  SocketEventEnvelope
} from '../types/telemetry.types.js';
import { createChildLogger } from '../utils/logger.js';
import type { FailureClassifierService, FailureListener } from '../services/failure-classifier.service.js';
import type { IncidentDetectionService, IncidentListener } from '../services/incident-detection.service.js';
import type { IncidentPersistenceService } from '../services/incident-persistence.service.js';
import type { KubernetesWatcherService, WatchEventListener } from '../services/kubernetes-watcher.service.js';
import type { MetricsService } from '../services/metrics.service.js';
import type { PodDiscoveryService } from '../services/pod-discovery.service.js';
import type { ResourceMetricsService, ResourceObservationListener } from '../services/resource-metrics.service.js';
import { TELEMETRY_SOCKET_EVENTS, type TelemetrySocketEventName } from './telemetry.events.js';

const log = createChildLogger('TelemetryGateway');

const BLOCKED_COMMAND_EVENTS = new Set([
  'pod:delete',
  'pod:kill',
  'chaos:trigger',
  'chaos:kill-pod',
  'experiment:start'
]);

export class TelemetryGateway
  implements WatchEventListener, IncidentListener, FailureListener, ResourceObservationListener
{
  constructor(
    private readonly io: SocketIOServer,
    private readonly podDiscovery: PodDiscoveryService,
    private readonly incidentDetection: IncidentDetectionService,
    private readonly metricsService: MetricsService,
    private readonly watcherService: KubernetesWatcherService,
    private readonly databaseManager: DatabaseManager,
    private readonly failureClassifier?: FailureClassifierService,
    private readonly resourceMetrics?: ResourceMetricsService,
    private readonly persistenceService?: IncidentPersistenceService
  ) {
    this.watcherService.addListener(this);
    this.incidentDetection.addListener(this);
    this.failureClassifier?.addListener(this);
    this.resourceMetrics?.addListener(this);
    this.registerConnectionHandlers();
  }

  async buildClusterSnapshot(): Promise<ClusterSnapshotPayload> {
    const victimDeployment = this.podDiscovery.getVictimDeployment();
    const chaosEngineDeployment = this.podDiscovery.getChaosEngineDeployment();
    const victimPods = this.podDiscovery.getVictimPods();
    const chaosEnginePods = this.podDiscovery.getChaosEnginePods();
    const allPods = this.podDiscovery.getPods();
    const deployments = this.podDiscovery.getDeployments();
    const nodes = this.resourceMetrics?.getNodes() ?? [];
    const namespaces = this.resourceMetrics?.getNamespaces() ?? [];
    const activeFailures = this.failureClassifier?.getActiveFailures() ?? [];
    let recentRemediations: RemediationSummaryRecord[] = [];
    if (this.persistenceService && this.databaseManager.isConnected()) {
      recentRemediations = await this.persistenceService.queryRemediations(20).catch(() => []);
    }
    const metrics = await this.metricsService.getMetrics();

    return {
      victimPods,
      chaosEnginePods,
      allPods,
      victimDeployment,
      chaosEngineDeployment,
      deployments,
      nodes,
      namespaces,
      desiredReplicaCount: victimDeployment?.desiredReplicas ?? 0,
      readyReplicaCount: victimDeployment?.readyReplicas ?? victimPods.filter((p) => p.ready).length,
      activeIncidents: this.incidentDetection.getActiveIncidents(),
      activeFailures,
      recentRemediations,
      metrics,
      monitoring: this.watcherService.getStatus(),
      persistence: this.databaseManager.getStatus()
    };
  }

  onPodAdded(pod: MonitoredPod): void {
    this.broadcast(TELEMETRY_SOCKET_EVENTS.POD_ADDED, pod.podUid, pod);
    void this.broadcastMetrics();
  }

  onPodUpdated(pod: MonitoredPod): void {
    this.broadcast(TELEMETRY_SOCKET_EVENTS.POD_UPDATED, pod.podUid, pod);
    void this.broadcastMetrics();
  }

  onPodDeleted(pod: MonitoredPod): void {
    this.broadcast(TELEMETRY_SOCKET_EVENTS.POD_DELETED, pod.podUid, pod);
    void this.broadcastMetrics();
  }

  onStatusChanged(status: MonitoringStatus): void {
    this.broadcast(TELEMETRY_SOCKET_EVENTS.TELEMETRY_STATUS, null, status);
  }

  onError(message: string): void {
    this.broadcast(TELEMETRY_SOCKET_EVENTS.TELEMETRY_ERROR, null, { message });
  }

  onIncidentCreated(incident: IncidentRecord): void {
    this.broadcast(TELEMETRY_SOCKET_EVENTS.INCIDENT_CREATED, incident.incidentId, incident);
    void this.broadcastMetrics();
  }

  onIncidentUpdated(incident: IncidentRecord): void {
    this.broadcast(TELEMETRY_SOCKET_EVENTS.INCIDENT_UPDATED, incident.incidentId, incident);
    void this.broadcastMetrics();
  }

  onIncidentRecovered(incident: IncidentRecord): void {
    this.broadcast(TELEMETRY_SOCKET_EVENTS.INCIDENT_RECOVERED, incident.incidentId, incident);
    void this.broadcastMetrics();
  }

  onIncidentFailed(incident: IncidentRecord): void {
    this.broadcast(TELEMETRY_SOCKET_EVENTS.INCIDENT_FAILED, incident.incidentId, incident);
    void this.broadcastMetrics();
  }

  onFailureDetected(failure: FailureRecord): void {
    this.broadcast(TELEMETRY_SOCKET_EVENTS.FAILURE_DETECTED, failure.failureId, failure);
    void this.broadcastMetrics();
  }

  onFailureUpdated(failure: FailureRecord): void {
    this.broadcast(TELEMETRY_SOCKET_EVENTS.FAILURE_UPDATED, failure.failureId, failure);
  }

  onFailureResolved(failure: FailureRecord): void {
    this.broadcast(TELEMETRY_SOCKET_EVENTS.FAILURE_RESOLVED, failure.failureId, failure);
    void this.broadcastMetrics();
  }

  onResourcesUpdated(snapshot: ResourceMetricsSnapshot): void {
    this.broadcast(TELEMETRY_SOCKET_EVENTS.RESOURCES_UPDATED, null, snapshot);
    void this.failureClassifier?.evaluateResources(snapshot);
    void this.broadcastMetrics();
  }

  onAppHealthChecked(result: { url: string; healthy: boolean; statusCode: number | null; detail: string }): void {
    void this.failureClassifier?.evaluateAppHealth(result);
  }

  broadcastRemediationUpdate(remediation: RemediationSummaryRecord): void {
    this.broadcast(TELEMETRY_SOCKET_EVENTS.REMEDIATION_UPDATED, remediation.remediationId, remediation);
    void this.broadcastMetrics();
  }

  async broadcastMetrics(): Promise<void> {
    try {
      const metrics = await this.metricsService.getMetrics();
      this.broadcast(TELEMETRY_SOCKET_EVENTS.METRICS_UPDATED, null, metrics);
    } catch (err) {
      log.debug({ err: err instanceof Error ? err.message : String(err) }, 'Failed to broadcast metrics');
    }
  }

  getConnectedClientCount(): number {
    return this.io.sockets.sockets.size;
  }

  private registerConnectionHandlers(): void {
    this.io.on('connection', (socket: Socket) => {
      log.info({ socketId: socket.id, clients: this.getConnectedClientCount() }, 'Socket.IO telemetry client connected');

      void this.buildClusterSnapshot()
        .then((snapshot) => {
          socket.emit(
            TELEMETRY_SOCKET_EVENTS.CLUSTER_SNAPSHOT,
            createEnvelope(null, snapshot)
          );
        })
        .catch((err) => {
          log.error({ socketId: socket.id, err: err instanceof Error ? err.message : String(err) }, 'Failed to send initial cluster snapshot');
          socket.emit(
            TELEMETRY_SOCKET_EVENTS.TELEMETRY_ERROR,
            createEnvelope(null, { message: 'Failed to build initial cluster snapshot' })
          );
        });

      // Telemetry Hub is strictly read-only; reject any client-side control attempts
      socket.onAny((eventName: string) => {
        if (BLOCKED_COMMAND_EVENTS.has(eventName)) {
          log.warn({ socketId: socket.id, eventName }, 'Rejected destructive command on read-only telemetry socket');
          socket.emit(
            TELEMETRY_SOCKET_EVENTS.TELEMETRY_ERROR,
            createEnvelope(null, {
              code: 'READ_ONLY_SOCKET',
              message: `Command '${eventName}' is forbidden; Telemetry Hub is read-only`
            })
          );
        }
      });

      socket.on('disconnect', (reason) => {
        log.info({ socketId: socket.id, reason }, 'Socket.IO telemetry client disconnected');
      });
    });
  }

  private broadcast<T>(eventName: TelemetrySocketEventName, resourceId: string | null, data: T): void {
    this.io.emit(eventName, createEnvelope(resourceId, data));
  }
}

function createEnvelope<T>(resourceId: string | null, data: T): SocketEventEnvelope<T> {
  return {
    eventId: randomUUID(),
    timestamp: new Date().toISOString(),
    resourceId,
    data
  };
}
