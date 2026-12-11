import type * as k8s from '@kubernetes/client-node';
import { config } from '../config/environment.js';
import type { KubernetesClients } from '../config/kubernetes.js';
import type { MonitoredPod } from '../types/kubernetes.types.js';
import type { MonitoringStatus, WatchStatus } from '../types/telemetry.types.js';
import { BoundedDeduplicationCache } from '../utils/idempotency.utils.js';
import { createChildLogger } from '../utils/logger.js';
import type { FailureClassifierService } from './failure-classifier.service.js';
import type { IncidentDetectionService } from './incident-detection.service.js';
import type { PodDiscoveryService } from './pod-discovery.service.js';

const log = createChildLogger('KubernetesWatcher');

export interface WatchEventListener {
  onPodAdded(pod: MonitoredPod): void;
  onPodUpdated(pod: MonitoredPod): void;
  onPodDeleted(pod: MonitoredPod): void;
  onStatusChanged(status: MonitoringStatus): void;
  onError(message: string): void;
}

type WatchResourceKind = 'pods' | 'deployments' | 'replicasets' | 'events';

interface WatchRegistration {
  key: string;
  resourceKind: WatchResourceKind;
  namespace: string;
  path: string;
  controller: AbortController | null;
  reconnectTimer: NodeJS.Timeout | null;
  reconnectAttempt: number;
  resourceVersion: string | undefined;
}

export class KubernetesWatcherService {
  private readonly dedupCache = new BoundedDeduplicationCache(4000, 10 * 60 * 1000);
  private readonly listeners: WatchEventListener[] = [];
  private readonly registrations = new Map<string, WatchRegistration>();
  private readonly watchedNamespaces: string[];
  private eventQueue: Promise<void> = Promise.resolve();
  private reconciliationTimer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private watchStatus: WatchStatus = 'INITIALIZING';
  private kubernetesConnected = false;
  private lastReconciledAt: string | null = null;
  private totalReconnectAttempts = 0;
  private lastError: string | null = null;

  constructor(
    private readonly clients: Pick<KubernetesClients, 'coreApi' | 'appsApi' | 'watch'>,
    private readonly podDiscovery: PodDiscoveryService,
    private readonly incidentDetection: IncidentDetectionService,
    private readonly namespace = config.kubernetesNamespace,
    private readonly reconnectBaseMs = config.watchReconnectBaseMs,
    private readonly reconnectMaxMs = config.watchReconnectMaxMs,
    private readonly reconciliationIntervalMs = config.reconciliationIntervalMs,
    private readonly failureClassifier?: FailureClassifierService,
    additionalNamespaces: string[] = []
  ) {
    this.watchedNamespaces = [
      this.namespace,
      ...additionalNamespaces.filter((ns) => ns && ns !== this.namespace)
    ];

    if (this.failureClassifier) {
      this.incidentDetection.addListener({
        onIncidentCreated: () => {},
        onIncidentUpdated: () => {},
        onIncidentRecovered: (incident) => {
          void this.failureClassifier?.resolveFromRecoveredIncident(incident);
        },
        onIncidentFailed: () => {}
      });
    }

    for (const ns of this.watchedNamespaces) {
      const suffix = ns === this.namespace ? '' : `:${ns}`;
      const defs: Array<[WatchResourceKind, string]> = [
        ['replicasets', `/apis/apps/v1/namespaces/${ns}/replicasets`],
        ['deployments', `/apis/apps/v1/namespaces/${ns}/deployments`],
        ['pods', `/api/v1/namespaces/${ns}/pods`],
        ['events', `/api/v1/namespaces/${ns}/events`]
      ];
      for (const [resourceKind, path] of defs) {
        const key = `${resourceKind}${suffix}`;
        this.registrations.set(key, {
          key,
          resourceKind,
          namespace: ns,
          path,
          controller: null,
          reconnectTimer: null,
          reconnectAttempt: 0,
          resourceVersion: undefined
        });
      }
    }
  }

  addListener(listener: WatchEventListener): void {
    this.listeners.push(listener);
  }

  getStatus(): MonitoringStatus {
    const activeWatches = Array.from(this.registrations.values())
      .filter((reg) => reg.controller !== null)
      .map((reg) => reg.key);

    return {
      kubernetesConnected: this.kubernetesConnected,
      watchStatus: this.watchStatus,
      activeWatches,
      lastReconciledAt: this.lastReconciledAt,
      reconnectAttempts: this.totalReconnectAttempts,
      lastError: this.lastError
    };
  }

  async start(): Promise<void> {
    if (this.isRunning) {
      return;
    }
    this.isRunning = true;
    this.watchStatus = 'INITIALIZING';
    this.emitStatus();

    log.info(
      { namespace: this.namespace, watchedNamespaces: this.watchedNamespaces },
      'Starting Kubernetes monitoring watches'
    );

    // Start ReplicaSets & Deployments before Pods so ownership resolution is populated
    for (const kind of ['replicasets', 'deployments', 'pods', 'events'] as WatchResourceKind[]) {
      for (const reg of this.registrations.values()) {
        if (reg.resourceKind === kind) {
          await this.syncAndWatch(reg.key);
          if (kind === 'pods' && reg.namespace === this.namespace) {
            this.incidentDetection.markBaselineSeeded();
          }
        }
      }
    }
    this.incidentDetection.markBaselineSeeded();

    if (this.kubernetesConnected) {
      this.watchStatus = 'ACTIVE';
      this.emitStatus();
    }

    this.reconciliationTimer = setInterval(() => {
      void this.reconcileSnapshot();
    }, this.reconciliationIntervalMs);
    this.reconciliationTimer.unref();
  }

  async stop(): Promise<void> {
    this.isRunning = false;
    this.watchStatus = 'STOPPED';

    if (this.reconciliationTimer !== null) {
      clearInterval(this.reconciliationTimer);
      this.reconciliationTimer = null;
    }

    for (const reg of this.registrations.values()) {
      if (reg.reconnectTimer !== null) {
        clearTimeout(reg.reconnectTimer);
        reg.reconnectTimer = null;
      }
      if (reg.controller !== null) {
        reg.controller.abort();
        reg.controller = null;
      }
    }

    this.emitStatus();
    log.info('Stopped all Kubernetes watches cleanly');
  }

  async reconcileSnapshot(): Promise<void> {
    if (!this.isRunning) {
      return;
    }
    return this.enqueueWatchWork(() => this.runReconcileSnapshot());
  }

  private async runReconcileSnapshot(): Promise<void> {
    if (!this.isRunning) {
      return;
    }
    try {
      for (const ns of this.watchedNamespaces) {
        const rsList = await this.clients.appsApi.listNamespacedReplicaSet({ namespace: ns });
        for (const rs of rsList.items ?? []) {
          this.podDiscovery.upsertReplicaSet(rs);
        }

        const depList = await this.clients.appsApi.listNamespacedDeployment({ namespace: ns });
        for (const dep of depList.items ?? []) {
          const normalized = this.podDiscovery.upsertDeployment(dep);
          await this.incidentDetection.handleDeploymentModified(normalized);
          await this.failureClassifier?.evaluateDeployment(normalized);
        }

        const podList = await this.clients.coreApi.listNamespacedPod({ namespace: ns });
        const liveUids = new Set<string>();
        for (const rawPod of podList.items ?? []) {
          if (!this.podDiscovery.isMonitoredPodObject(rawPod)) {
            continue;
          }
          const uid = rawPod.metadata?.uid;
          if (uid) {
            liveUids.add(uid);
          }
          const { previous, current } = this.podDiscovery.upsertPod(rawPod);
          await this.failureClassifier?.evaluatePod(previous, current);
          if (!previous) {
            await this.incidentDetection.handlePodAdded(current);
            this.emitPodAdded(current);
          } else if (hasPodChanged(previous, current)) {
            await this.incidentDetection.handlePodModified(previous, current);
            this.emitPodUpdated(current);
          }
        }

        // Detect any pod deletions missed during a watch disconnection window
        for (const cached of this.podDiscovery.getPods({ namespace: ns })) {
          if (!liveUids.has(cached.podUid)) {
            const removed = this.podDiscovery.removePodByUid(cached.podUid);
            if (removed) {
              const deleted: MonitoredPod = { ...removed, state: 'Deleted', ready: false };
              await this.incidentDetection.handlePodDeleted(removed, deleted);
              await this.failureClassifier?.handlePodRemoved(deleted);
              this.emitPodDeleted(deleted);
            }
          }
        }
      }

      this.kubernetesConnected = true;
      this.lastReconciledAt = new Date().toISOString();
      this.lastError = null;
      if (this.watchStatus !== 'ACTIVE' && this.hasActiveWatch()) {
        this.watchStatus = 'ACTIVE';
      }
      this.emitStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.kubernetesConnected = false;
      this.lastError = msg;
      this.watchStatus = 'DEGRADED';
      log.warn({ err: msg }, 'Snapshot reconciliation failed');
      this.emitStatus();
      this.emitError(`Kubernetes reconciliation failed: ${msg}`);
    }
  }

  async handleWatchCallback(
    key: string,
    phase: string,
    apiObj: any
  ): Promise<void> {
    if (phase === 'BOOKMARK') {
      const rv = apiObj?.metadata?.resourceVersion;
      const reg = this.registrations.get(key);
      if (reg && rv) {
        reg.resourceVersion = rv;
      }
      return;
    }

    if (phase === 'ERROR') {
      const code = apiObj?.code;
      const message = apiObj?.message ?? 'Kubernetes watch error status received';
      log.warn({ watch: key, code, message }, 'Kubernetes watch ERROR event received');
      if (code === 410) {
        const reg = this.registrations.get(key);
        if (reg) {
          reg.resourceVersion = undefined;
        }
      }
      throw Object.assign(new Error(message), { statusCode: code });
    }

    const uid = apiObj?.metadata?.uid ?? apiObj?.metadata?.name ?? 'unknown';
    const rv = apiObj?.metadata?.resourceVersion ?? '';
    const dedupKey = `${key}:${phase}:${uid}:${rv}`;
    if (!this.dedupCache.markIfNew(dedupKey)) {
      return;
    }

    const reg = this.registrations.get(key);
    const kind = reg?.resourceKind ?? (key.split(':')[0] as WatchResourceKind);
    if (reg && rv) {
      reg.resourceVersion = rv;
    }

    if (kind === 'replicasets') {
      this.podDiscovery.upsertReplicaSet(apiObj as k8s.V1ReplicaSet);
      return;
    }

    if (kind === 'deployments') {
      const normalized = this.podDiscovery.upsertDeployment(apiObj as k8s.V1Deployment);
      await this.incidentDetection.handleDeploymentModified(normalized);
      await this.failureClassifier?.evaluateDeployment(normalized);
      return;
    }

    if (kind === 'pods') {
      const rawPod = apiObj as k8s.V1Pod;
      if (!this.podDiscovery.isMonitoredPodObject(rawPod)) {
        return;
      }
      if (phase === 'DELETED') {
        const { previous, deleted } = this.podDiscovery.markPodDeleted(rawPod);
        await this.incidentDetection.handlePodDeleted(previous, deleted);
        await this.failureClassifier?.handlePodRemoved(deleted);
        this.emitPodDeleted(deleted);
      } else {
        const { previous, current } = this.podDiscovery.upsertPod(rawPod);
        await this.failureClassifier?.evaluatePod(previous, current);
        if (!previous && phase === 'ADDED') {
          await this.incidentDetection.handlePodAdded(current);
          this.emitPodAdded(current);
        } else {
          await this.incidentDetection.handlePodModified(previous, current);
          this.emitPodUpdated(current);
        }
      }
      return;
    }

    if (kind === 'events') {
      const normalizedEvent = this.podDiscovery.normalizeEvent(apiObj as k8s.CoreV1Event);
      await this.incidentDetection.handleKubernetesEvent(normalizedEvent);
      await this.failureClassifier?.evaluateKubernetesEvent(normalizedEvent);
    }
  }

  private async syncAndWatch(key: string): Promise<void> {
    const reg = this.registrations.get(key);
    if (!reg || !this.isRunning) {
      return;
    }

    try {
      reg.resourceVersion = await this.relistResource(reg);
      this.kubernetesConnected = true;
      this.lastError = null;
      this.lastReconciledAt = new Date().toISOString();
      reg.reconnectAttempt = 0;

      if (reg.controller !== null) {
        reg.controller.abort();
      }

      const controller = await this.clients.watch.watch(
        reg.path,
        {
          ...(reg.resourceVersion ? { resourceVersion: reg.resourceVersion } : {}),
          allowWatchBookmarks: true
        },
        (phase, apiObj) => {
          void this.enqueueWatchWork(() => this.handleWatchCallback(key, phase, apiObj)).catch((err) => {
            log.warn(
              { watch: key, err: err instanceof Error ? err.message : String(err) },
              'Error processing watch callback'
            );
            const statusCode = (err as any)?.statusCode;
            if (statusCode === 410) {
              reg.resourceVersion = undefined;
              reg.controller?.abort();
            }
          });
        },
        (err) => {
          reg.controller = null;
          if (!this.isRunning) {
            return;
          }
          const statusCode = (err as any)?.statusCode;
          const message = err instanceof Error ? err.message : err ? String(err) : 'Watch stream closed';
          if (statusCode === 410) {
            reg.resourceVersion = undefined;
            log.warn({ watch: key }, 'Watch resourceVersion expired (HTTP 410); relisting and restarting');
          } else {
            log.warn({ watch: key, err: message }, 'Kubernetes watch disconnected; scheduling reconnect');
          }
          this.lastError = message;
          this.watchStatus = 'RECONNECTING';
          this.emitStatus();
          this.scheduleReconnect(key);
        }
      );

      reg.controller = controller;
      if (this.hasActiveWatch()) {
        this.watchStatus = 'ACTIVE';
      }
      this.emitStatus();
    } catch (err) {
      reg.controller = null;
      const msg = err instanceof Error ? err.message : String(err);
      this.kubernetesConnected = false;
      this.lastError = msg;
      this.watchStatus = 'RECONNECTING';
      log.error({ watch: key, err: msg }, 'Failed to initialize Kubernetes watch; scheduling reconnect');
      this.emitStatus();
      this.emitError(`Watch initialization failed for ${key}: ${msg}`);
      this.scheduleReconnect(key);
    }
  }

  private async relistResource(reg: WatchRegistration): Promise<string | undefined> {
    const kind = reg.resourceKind;
    const ns = reg.namespace;

    if (kind === 'replicasets') {
      const list = await this.clients.appsApi.listNamespacedReplicaSet({ namespace: ns });
      for (const item of list.items ?? []) {
        this.podDiscovery.upsertReplicaSet(item);
      }
      return list.metadata?.resourceVersion;
    }

    if (kind === 'deployments') {
      const list = await this.clients.appsApi.listNamespacedDeployment({ namespace: ns });
      for (const item of list.items ?? []) {
        const normalized = this.podDiscovery.upsertDeployment(item);
        await this.incidentDetection.handleDeploymentModified(normalized);
        await this.failureClassifier?.evaluateDeployment(normalized);
      }
      return list.metadata?.resourceVersion;
    }

    if (kind === 'pods') {
      const list = await this.clients.coreApi.listNamespacedPod({ namespace: ns });
      for (const item of list.items ?? []) {
        if (this.podDiscovery.isMonitoredPodObject(item)) {
          const { current } = this.podDiscovery.upsertPod(item);
          await this.failureClassifier?.evaluatePod(undefined, current);
        }
      }
      return list.metadata?.resourceVersion;
    }

    const list = await this.clients.coreApi.listNamespacedEvent({ namespace: ns });
    return list.metadata?.resourceVersion;
  }

  private enqueueWatchWork<T>(work: () => Promise<T>): Promise<T> {
    const next = this.eventQueue.then(work, work);
    this.eventQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private scheduleReconnect(key: string): void {
    const reg = this.registrations.get(key);
    if (!reg || !this.isRunning || reg.reconnectTimer !== null) {
      return;
    }

    const exponential = Math.min(
      this.reconnectMaxMs,
      this.reconnectBaseMs * Math.pow(2, reg.reconnectAttempt)
    );
    const jitterMultiplier = 0.75 + Math.random() * 0.5;
    const delayMs = Math.round(exponential * jitterMultiplier);

    reg.reconnectAttempt++;
    this.totalReconnectAttempts++;

    reg.reconnectTimer = setTimeout(() => {
      reg.reconnectTimer = null;
      if (this.isRunning) {
        void this.syncAndWatch(key);
      }
    }, delayMs);
    reg.reconnectTimer.unref();
  }

  private hasActiveWatch(): boolean {
    return Array.from(this.registrations.values()).some((reg) => reg.controller !== null);
  }

  private emitPodAdded(pod: MonitoredPod): void {
    for (const listener of this.listeners) listener.onPodAdded(pod);
  }

  private emitPodUpdated(pod: MonitoredPod): void {
    for (const listener of this.listeners) listener.onPodUpdated(pod);
  }

  private emitPodDeleted(pod: MonitoredPod): void {
    for (const listener of this.listeners) listener.onPodDeleted(pod);
  }

  private emitStatus(): void {
    const status = this.getStatus();
    for (const listener of this.listeners) listener.onStatusChanged(status);
  }

  private emitError(message: string): void {
    for (const listener of this.listeners) listener.onError(message);
  }
}

function hasPodChanged(previous: MonitoredPod, current: MonitoredPod): boolean {
  return (
    previous.phase !== current.phase ||
    previous.ready !== current.ready ||
    previous.state !== current.state ||
    previous.restartCount !== current.restartCount ||
    previous.podIP !== current.podIP ||
    previous.deletionTimestamp !== current.deletionTimestamp
  );
}
