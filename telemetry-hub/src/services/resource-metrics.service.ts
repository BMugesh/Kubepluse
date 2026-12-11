import type * as k8s from '@kubernetes/client-node';
import { config } from '../config/environment.js';
import type { KubernetesClients } from '../config/kubernetes.js';
import type {
  ClusterNodeInfo,
  NamespaceSummary,
  PodResourceUsage,
  ResourceMetricsSnapshot
} from '../types/kubernetes.types.js';
import { createChildLogger } from '../utils/logger.js';
import type { PodDiscoveryService } from './pod-discovery.service.js';

const log = createChildLogger('ResourceMetrics');

export function parseCpuToMillicores(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.endsWith('n')) {
    const val = Number(trimmed.slice(0, -1));
    return Number.isFinite(val) ? Number((val / 1_000_000).toFixed(2)) : null;
  }
  if (trimmed.endsWith('u')) {
    const val = Number(trimmed.slice(0, -1));
    return Number.isFinite(val) ? Number((val / 1_000).toFixed(2)) : null;
  }
  if (trimmed.endsWith('m')) {
    const val = Number(trimmed.slice(0, -1));
    return Number.isFinite(val) ? val : null;
  }
  const cores = Number(trimmed);
  return Number.isFinite(cores) ? Number((cores * 1000).toFixed(2)) : null;
}

export function parseMemoryToBytes(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = /^([0-9]+(?:\.[0-9]+)?)(Ki|Mi|Gi|Ti|K|M|G|T)?$/i.exec(trimmed);
  if (!match) return null;

  const num = Number(match[1]);
  if (!Number.isFinite(num)) return null;
  const unit = match[2] ?? '';

  const multipliers: Record<string, number> = {
    '': 1,
    Ki: 1024,
    Mi: 1024 ** 2,
    Gi: 1024 ** 3,
    Ti: 1024 ** 4,
    K: 1000,
    M: 1000 ** 2,
    G: 1000 ** 3,
    T: 1000 ** 4
  };
  const mult = multipliers[unit] ?? multipliers[Object.keys(multipliers).find((k) => k.toLowerCase() === unit.toLowerCase()) ?? ''];
  return mult ? Math.round(num * mult) : null;
}

export interface ResourceObservationListener {
  onResourcesUpdated(snapshot: ResourceMetricsSnapshot): void;
  onAppHealthChecked(result: { url: string; healthy: boolean; statusCode: number | null; detail: string }): void;
}

export class ResourceMetricsService {
  private nodes: ClusterNodeInfo[] = [];
  private namespaces: NamespaceSummary[] = [];
  private podMetrics: PodResourceUsage[] = [];
  private metricsServerAvailable = false;
  private lastMetricsError: string | null = 'Metrics Server not queried yet';
  private collectedAt: string = new Date().toISOString();
  private lastAppHealth: { url: string; healthy: boolean; statusCode: number | null; detail: string; checkedAt: string } | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private healthTimer: NodeJS.Timeout | null = null;
  private readonly listeners: ResourceObservationListener[] = [];

  constructor(
    private readonly clients: Pick<KubernetesClients, 'coreApi' | 'metricsClient'>,
    private readonly podDiscovery: PodDiscoveryService,
    private readonly monitoredNamespaces = config.monitoredNamespaces,
    private readonly pollIntervalMs = config.metricsPollIntervalMs,
    private readonly victimHealthCheckUrl = config.victimHealthCheckUrl,
    private readonly healthProbeIntervalMs = config.healthProbeIntervalMs
  ) {}

  addListener(listener: ResourceObservationListener): void {
    this.listeners.push(listener);
  }

  start(): void {
    if (!this.pollTimer) {
      void this.collect();
      this.pollTimer = setInterval(() => {
        void this.collect();
      }, this.pollIntervalMs);
      this.pollTimer.unref();
    }

    if (this.victimHealthCheckUrl && !this.healthTimer) {
      void this.probeAppHealth();
      this.healthTimer = setInterval(() => {
        void this.probeAppHealth();
      }, this.healthProbeIntervalMs);
      this.healthTimer.unref();
    }
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
  }

  async collect(): Promise<ResourceMetricsSnapshot> {
    const nowIso = new Date().toISOString();

    let rawNodes: k8s.V1Node[] = [];
    try {
      const nodeList = await this.clients.coreApi.listNode();
      rawNodes = nodeList.items ?? [];
    } catch (err) {
      log.debug({ err: err instanceof Error ? err.message : String(err) }, 'Could not list cluster nodes');
    }

    let rawNamespaces: k8s.V1Namespace[] = [];
    try {
      const nsList = await this.clients.coreApi.listNamespace();
      rawNamespaces = nsList.items ?? [];
    } catch (err) {
      log.debug({ err: err instanceof Error ? err.message : String(err) }, 'Could not list cluster namespaces');
    }

    let nodeMetricMap = new Map<string, { cpuMs: number | null; memBytes: number | null }>();
    const podUsages: PodResourceUsage[] = [];

    try {
      const nodeMetrics = await this.clients.metricsClient.getNodeMetrics();
      for (const nm of nodeMetrics.items ?? []) {
        nodeMetricMap.set(nm.metadata.name, {
          cpuMs: parseCpuToMillicores(nm.usage?.cpu),
          memBytes: parseMemoryToBytes(nm.usage?.memory)
        });
      }

      for (const ns of this.monitoredNamespaces) {
        try {
          const pmList = await this.clients.metricsClient.getPodMetrics(ns);
          for (const pm of pmList.items ?? []) {
            let cpuSum = 0;
            let memSum = 0;
            for (const c of pm.containers ?? []) {
              cpuSum += parseCpuToMillicores(c.usage?.cpu) ?? 0;
              memSum += parseMemoryToBytes(c.usage?.memory) ?? 0;
            }
            const podObj = this.podDiscovery
              .getPods({ namespace: pm.metadata.namespace })
              .find((p) => p.name === pm.metadata.name);

            const cpuLimit = podObj?.cpuLimitMillicores ?? null;
            const memLimit = podObj?.memoryLimitBytes ?? null;

            podUsages.push({
              podName: pm.metadata.name,
              namespace: pm.metadata.namespace,
              cpuUsageMillicores: Number(cpuSum.toFixed(2)),
              memoryUsageBytes: memSum,
              cpuLimitMillicores: cpuLimit,
              memoryLimitBytes: memLimit,
              cpuUtilizationPercent:
                cpuLimit && cpuLimit > 0 ? Number(((cpuSum / cpuLimit) * 100).toFixed(1)) : null,
              memoryUtilizationPercent:
                memLimit && memLimit > 0 ? Number(((memSum / memLimit) * 100).toFixed(1)) : null,
              timestamp: pm.timestamp ?? nowIso
            });
          }
        } catch {
          // Namespace may not exist yet (e.g., disposable test namespace); ignore silently
        }
      }

      this.metricsServerAvailable = true;
      this.lastMetricsError = null;
    } catch (err) {
      this.metricsServerAvailable = false;
      this.lastMetricsError = err instanceof Error ? err.message : 'Metrics API unavailable';
      nodeMetricMap = new Map();
    }

    this.nodes = rawNodes.map((n) => {
      const name = n.metadata?.name ?? 'unknown';
      const conditions = n.status?.conditions ?? [];
      const readyCond = conditions.find((c) => c.type === 'Ready');
      const ready = readyCond?.status === 'True';
      const memoryPressure = conditions.some((c) => c.type === 'MemoryPressure' && c.status === 'True');
      const diskPressure = conditions.some((c) => c.type === 'DiskPressure' && c.status === 'True');
      const pidPressure = conditions.some((c) => c.type === 'PIDPressure' && c.status === 'True');

      const cpuCap = parseCpuToMillicores(n.status?.capacity?.cpu);
      const memCap = parseMemoryToBytes(n.status?.capacity?.memory);
      const cpuAlloc = parseCpuToMillicores(n.status?.allocatable?.cpu);
      const memAlloc = parseMemoryToBytes(n.status?.allocatable?.memory);
      const usage = nodeMetricMap.get(name);
      const cpuUsage = usage?.cpuMs ?? null;
      const memUsage = usage?.memBytes ?? null;

      return {
        name,
        uid: n.metadata?.uid ?? null,
        ready,
        status: ready ? 'Ready' : readyCond ? 'NotReady' : 'Unknown',
        memoryPressure,
        diskPressure,
        pidPressure,
        kubeletVersion: n.status?.nodeInfo?.kubeletVersion ?? null,
        osImage: n.status?.nodeInfo?.osImage ?? null,
        cpuCapacityMillicores: cpuCap,
        memoryCapacityBytes: memCap,
        cpuAllocatableMillicores: cpuAlloc,
        memoryAllocatableBytes: memAlloc,
        cpuUsageMillicores: cpuUsage,
        memoryUsageBytes: memUsage,
        cpuUsagePercent:
          cpuUsage !== null && cpuAlloc && cpuAlloc > 0
            ? Number(((cpuUsage / cpuAlloc) * 100).toFixed(1))
            : null,
        memoryUsagePercent:
          memUsage !== null && memAlloc && memAlloc > 0
            ? Number(((memUsage / memAlloc) * 100).toFixed(1))
            : null,
        lastObservedTimestamp: nowIso
      };
    });

    const monitoredSet = new Set(this.monitoredNamespaces);
    const allPods = this.podDiscovery.getPods();
    this.namespaces = rawNamespaces.map((ns) => {
      const name = ns.metadata?.name ?? 'unknown';
      const nsPods = allPods.filter((p) => p.namespace === name);
      const readyCount = nsPods.filter((p) => p.ready).length;
      return {
        name,
        status: ns.status?.phase ?? 'Active',
        monitored: monitoredSet.has(name),
        totalPods: nsPods.length,
        readyPods: readyCount,
        unhealthyPods: nsPods.length - readyCount
      };
    });

    this.podMetrics = podUsages;
    this.collectedAt = nowIso;

    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener.onResourcesUpdated(snapshot);
    }
    return snapshot;
  }

  async probeAppHealth(): Promise<void> {
    if (!this.victimHealthCheckUrl) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    let healthy = false;
    let statusCode: number | null = null;
    let detail = 'Unknown';

    try {
      const res = await fetch(this.victimHealthCheckUrl, {
        method: 'GET',
        signal: controller.signal
      });
      statusCode = res.status;
      healthy = res.ok;
      detail = res.ok ? 'Application health probe returned HTTP 200' : `HTTP ${res.status} from health endpoint`;
    } catch (err) {
      detail = err instanceof Error ? err.message : 'Health check request failed';
      healthy = false;
    } finally {
      clearTimeout(timer);
    }

    this.lastAppHealth = {
      url: this.victimHealthCheckUrl,
      healthy,
      statusCode,
      detail,
      checkedAt: new Date().toISOString()
    };

    for (const listener of this.listeners) {
      listener.onAppHealthChecked(this.lastAppHealth);
    }
  }

  getNodes(): ClusterNodeInfo[] {
    return this.nodes;
  }

  getNamespaces(): NamespaceSummary[] {
    return this.namespaces;
  }

  getSnapshot(): ResourceMetricsSnapshot {
    return {
      metricsServerAvailable: this.metricsServerAvailable,
      lastError: this.lastMetricsError,
      collectedAt: this.collectedAt,
      nodes: this.nodes,
      pods: this.podMetrics
    };
  }

  getAppHealth() {
    return this.lastAppHealth;
  }
}
