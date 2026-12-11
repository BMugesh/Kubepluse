import type * as k8s from '@kubernetes/client-node';
import { config } from '../config/environment.js';
import type {
  ContainerStateSummary,
  MonitoredDeployment,
  MonitoredPod,
  MonitoredReplicaSet,
  NormalizedK8sEvent,
  OwnerReferenceInfo,
  PodTrackedState,
  WorkloadRole
} from '../types/kubernetes.types.js';
import { nowUtc, parseUtcDate, toUtcIso } from '../utils/date.utils.js';
import { parseCpuToMillicores, parseMemoryToBytes } from './resource-metrics.service.js';

export interface PodFilterOptions {
  namespace?: string;
  deployment?: string;
  status?: string;
  ready?: boolean;
}

function parseSelector(selector: string): Array<[string, string]> {
  return selector
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.includes('='))
    .map((part) => {
      const idx = part.indexOf('=');
      return [part.slice(0, idx).trim(), part.slice(idx + 1).trim()];
    });
}

function matchesSelector(labels: Record<string, string>, selector: string): boolean {
  const pairs = parseSelector(selector);
  return pairs.length > 0 && pairs.every(([k, v]) => labels[k] === v);
}

export class PodDiscoveryService {
  private readonly podsByUid = new Map<string, MonitoredPod>();
  private readonly deploymentsByName = new Map<string, MonitoredDeployment>();
  private readonly replicaSetsByName = new Map<string, MonitoredReplicaSet>();
  private readonly victimPairs: Array<[string, string]>;
  private readonly chaosPairs: Array<[string, string]>;

  constructor(
    private readonly victimSelector = config.victimServiceSelector,
    private readonly chaosSelector = config.chaosEngineSelector,
    private readonly victimDeploymentName = config.victimDeploymentName,
    private readonly chaosDeploymentName = config.chaosEngineDeploymentName,
    private readonly defaultNamespace = config.kubernetesNamespace,
    private readonly managedSelector = config.managedWorkloadSelector
  ) {
    this.victimPairs = parseSelector(victimSelector);
    this.chaosPairs = parseSelector(chaosSelector);
  }

  isMonitoredPodObject(rawPod: k8s.V1Pod): boolean {
    const labels = rawPod.metadata?.labels ?? {};
    const uid = rawPod.metadata?.uid;
    const ns = rawPod.metadata?.namespace;
    if (uid && this.podsByUid.has(uid)) {
      return true;
    }
    // Any Pod inside an explicitly opted-in auxiliary namespace (e.g. kubepulse-test) is monitored directly.
    if (ns && ns !== this.defaultNamespace) {
      return true;
    }
    return (
      matchesSelector(labels, this.victimSelector) ||
      matchesSelector(labels, this.chaosSelector) ||
      matchesSelector(labels, this.managedSelector)
    );
  }

  normalizePod(rawPod: k8s.V1Pod, isDeleted = false): MonitoredPod {
    const metadata = rawPod.metadata;
    const spec = rawPod.spec;
    const status = rawPod.status;
    const labels = { ...(metadata?.labels ?? {}) };
    const ownerReferences: OwnerReferenceInfo[] = (metadata?.ownerReferences ?? []).map((ref) => ({
      kind: ref.kind ?? '',
      name: ref.name ?? '',
      uid: ref.uid ?? ''
    }));

    const replicaSetOwner = ownerReferences.find((ref) => ref.kind === 'ReplicaSet')?.name ?? null;
    const workloadRole = this.resolveWorkloadRole(labels, ownerReferences, replicaSetOwner);
    const deploymentName = this.resolveDeploymentName(
      labels,
      replicaSetOwner,
      workloadRole,
      metadata?.name ?? 'unknown'
    );

    const deletionTimestamp = toUtcIso(metadata?.deletionTimestamp);
    const isTerminating = deletionTimestamp !== null;
    const phase = status?.phase ?? 'Unknown';

    const readyConditionTrue = (status?.conditions ?? []).some(
      (cond) => cond.type === 'Ready' && cond.status === 'True'
    );
    const ready = !isDeleted && !isTerminating && phase === 'Running' && readyConditionTrue;

    let state: PodTrackedState;
    if (isDeleted) {
      state = 'Deleted';
    } else if (isTerminating) {
      state = 'Terminating';
    } else if (phase === 'Pending') {
      state = 'Pending';
    } else if (phase === 'Failed') {
      state = 'Failed';
    } else if (phase === 'Unknown') {
      state = 'Unknown';
    } else if (phase === 'Running') {
      state = ready ? 'Ready' : 'Not Ready';
    } else {
      state = 'Unknown';
    }

    const containerStates: ContainerStateSummary[] = (status?.containerStatuses ?? []).map((cs) => {
      let currentState: ContainerStateSummary['state'] = 'unknown';
      let reason: string | null = null;
      if (cs.state?.running) {
        currentState = 'running';
      } else if (cs.state?.waiting) {
        currentState = 'waiting';
        reason = cs.state.waiting.reason ?? null;
      } else if (cs.state?.terminated) {
        currentState = 'terminated';
        reason = cs.state.terminated.reason ?? null;
      }

      const lastTerminated = cs.lastState?.terminated;
      return {
        name: cs.name ?? 'container',
        ready: Boolean(cs.ready),
        restartCount: cs.restartCount ?? 0,
        state: currentState,
        reason,
        lastTerminationReason: lastTerminated?.reason ?? null,
        lastTerminationExitCode: lastTerminated?.exitCode ?? null,
        lastTerminationFinishedAt: toUtcIso(lastTerminated?.finishedAt)
      };
    });

    const restartCount = containerStates.reduce((sum, cs) => sum + cs.restartCount, 0);
    const lastTermination = containerStates.find((cs) => cs.lastTerminationReason !== null);

    let cpuLimitSum = 0;
    let hasCpuLimit = false;
    let memLimitSum = 0;
    let hasMemLimit = false;
    for (const c of spec?.containers ?? []) {
      const cLim = parseCpuToMillicores(c.resources?.limits?.cpu);
      if (cLim !== null) {
        cpuLimitSum += cLim;
        hasCpuLimit = true;
      }
      const mLim = parseMemoryToBytes(c.resources?.limits?.memory);
      if (mLim !== null) {
        memLimitSum += mLim;
        hasMemLimit = true;
      }
    }

    return {
      podUid: metadata?.uid ?? `${metadata?.namespace ?? this.defaultNamespace}/${metadata?.name ?? 'unknown'}`,
      name: metadata?.name ?? 'unknown',
      namespace: metadata?.namespace ?? this.defaultNamespace,
      deploymentName,
      replicaSetName: replicaSetOwner,
      workloadRole,
      podIP: status?.podIP ?? null,
      nodeName: spec?.nodeName ?? null,
      ownerReferences,
      labels,
      creationTimestamp: toUtcIso(metadata?.creationTimestamp),
      startTimestamp: toUtcIso(status?.startTime),
      phase,
      ready,
      state,
      restartCount,
      containerStates,
      lastTerminationReason: lastTermination?.lastTerminationReason ?? null,
      lastTerminationExitCode: lastTermination?.lastTerminationExitCode ?? null,
      cpuLimitMillicores: hasCpuLimit ? cpuLimitSum : null,
      memoryLimitBytes: hasMemLimit ? memLimitSum : null,
      deletionTimestamp,
      lastObservedTimestamp: nowUtc().toISOString()
    };
  }

  upsertPod(rawPod: k8s.V1Pod): { previous: MonitoredPod | undefined; current: MonitoredPod } {
    const current = this.normalizePod(rawPod, false);
    const previous = this.podsByUid.get(current.podUid);
    this.podsByUid.set(current.podUid, current);
    return { previous, current };
  }

  markPodDeleted(rawPod: k8s.V1Pod): { previous: MonitoredPod | undefined; deleted: MonitoredPod } {
    const uid = rawPod.metadata?.uid;
    const previous = uid ? this.podsByUid.get(uid) : undefined;
    const deleted = this.normalizePod(rawPod, true);
    if (uid) {
      this.podsByUid.delete(uid);
    }
    return { previous, deleted };
  }

  removePodByUid(podUid: string): MonitoredPod | undefined {
    const existing = this.podsByUid.get(podUid);
    if (existing) {
      this.podsByUid.delete(podUid);
    }
    return existing;
  }

  upsertDeployment(rawDeployment: k8s.V1Deployment): MonitoredDeployment {
    const metadata = rawDeployment.metadata;
    const spec = rawDeployment.spec;
    const status = rawDeployment.status;
    const normalized: MonitoredDeployment = {
      name: metadata?.name ?? 'unknown',
      namespace: metadata?.namespace ?? this.defaultNamespace,
      uid: metadata?.uid ?? null,
      desiredReplicas: spec?.replicas ?? 0,
      readyReplicas: status?.readyReplicas ?? 0,
      availableReplicas: status?.availableReplicas ?? 0,
      updatedReplicas: status?.updatedReplicas ?? 0,
      paused: Boolean(spec?.paused),
      lastObservedTimestamp: nowUtc().toISOString()
    };
    this.deploymentsByName.set(`${normalized.namespace}/${normalized.name}`, normalized);
    return normalized;
  }

  upsertReplicaSet(rawRs: k8s.V1ReplicaSet): MonitoredReplicaSet {
    const metadata = rawRs.metadata;
    const spec = rawRs.spec;
    const status = rawRs.status;
    const deploymentOwner =
      (metadata?.ownerReferences ?? []).find((ref) => ref.kind === 'Deployment')?.name ?? null;

    const normalized: MonitoredReplicaSet = {
      name: metadata?.name ?? 'unknown',
      namespace: metadata?.namespace ?? this.defaultNamespace,
      uid: metadata?.uid ?? null,
      deploymentName: deploymentOwner,
      desiredReplicas: spec?.replicas ?? 0,
      readyReplicas: status?.readyReplicas ?? 0,
      availableReplicas: status?.availableReplicas ?? 0,
      lastObservedTimestamp: nowUtc().toISOString()
    };
    this.replicaSetsByName.set(normalized.name, normalized);

    // Backfill deploymentName for any pod already cached under this ReplicaSet
    if (deploymentOwner) {
      for (const [uid, pod] of this.podsByUid.entries()) {
        if (pod.replicaSetName === normalized.name && pod.deploymentName !== deploymentOwner) {
          this.podsByUid.set(uid, { ...pod, deploymentName: deploymentOwner });
        }
      }
    }
    return normalized;
  }

  normalizeEvent(rawEvent: k8s.CoreV1Event): NormalizedK8sEvent {
    const metadata = rawEvent.metadata ?? {};
    const involved = rawEvent.involvedObject ?? {};
    const sourceTs =
      parseUtcDate(rawEvent.eventTime) ??
      parseUtcDate(rawEvent.lastTimestamp) ??
      parseUtcDate(rawEvent.firstTimestamp) ??
      parseUtcDate(metadata.creationTimestamp);

    const count = rawEvent.count ?? 1;
    const baseUid = metadata.uid ?? `${metadata.namespace ?? this.defaultNamespace}/${metadata.name ?? 'event'}`;
    const eventId = `${baseUid}:${count}`;

    return {
      eventId,
      namespace: metadata.namespace ?? this.defaultNamespace,
      involvedObjectKind: involved.kind ?? 'Unknown',
      involvedObjectName: involved.name ?? 'unknown',
      involvedObjectUid: involved.uid ?? null,
      reason: rawEvent.reason ?? 'Unknown',
      message: rawEvent.message ?? '',
      eventType: rawEvent.type ?? 'Normal',
      sourceTimestamp: sourceTs,
      observedTimestamp: nowUtc(),
      relatedIncidentId: null,
      rawMetadata: {
        name: metadata.name ?? null,
        uid: metadata.uid ?? null,
        count,
        reportingComponent: rawEvent.reportingComponent ?? rawEvent.source?.component ?? null
      }
    };
  }

  getPods(filter: PodFilterOptions = {}): MonitoredPod[] {
    return Array.from(this.podsByUid.values())
      .filter((pod) => (filter.namespace ? pod.namespace === filter.namespace : true))
      .filter((pod) => (filter.deployment ? pod.deploymentName === filter.deployment : true))
      .filter((pod) => (filter.status ? pod.state.toLowerCase() === filter.status.toLowerCase() || pod.phase.toLowerCase() === filter.status.toLowerCase() : true))
      .filter((pod) => (filter.ready !== undefined ? pod.ready === filter.ready : true))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  getVictimPods(): MonitoredPod[] {
    return this.getPods({ deployment: this.victimDeploymentName });
  }

  getChaosEnginePods(): MonitoredPod[] {
    return this.getPods({ deployment: this.chaosDeploymentName });
  }

  getPodByUid(podUid: string): MonitoredPod | undefined {
    return this.podsByUid.get(podUid);
  }

  getDeployment(name: string, namespace?: string): MonitoredDeployment | null {
    if (namespace) {
      return this.deploymentsByName.get(`${namespace}/${name}`) ?? null;
    }
    const defaultMatch = this.deploymentsByName.get(`${this.defaultNamespace}/${name}`);
    if (defaultMatch) {
      return defaultMatch;
    }
    for (const dep of this.deploymentsByName.values()) {
      if (dep.name === name) {
        return dep;
      }
    }
    return null;
  }

  getDeployments(namespace?: string): MonitoredDeployment[] {
    return Array.from(this.deploymentsByName.values())
      .filter((d) => (namespace ? d.namespace === namespace : true))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  getVictimDeployment(): MonitoredDeployment | null {
    return this.getDeployment(this.victimDeploymentName);
  }

  getChaosEngineDeployment(): MonitoredDeployment | null {
    return this.getDeployment(this.chaosDeploymentName);
  }

  getReplicaSet(name: string): MonitoredReplicaSet | null {
    return this.replicaSetsByName.get(name) ?? null;
  }

  private resolveWorkloadRole(
    labels: Record<string, string>,
    _ownerReferences: OwnerReferenceInfo[],
    replicaSetOwner: string | null
  ): WorkloadRole {
    if (
      this.victimPairs.length > 0 &&
      this.victimPairs.every(([k, v]) => labels[k] === v)
    ) {
      return 'victim';
    }
    if (
      this.chaosPairs.length > 0 &&
      this.chaosPairs.every(([k, v]) => labels[k] === v)
    ) {
      return 'chaos-engine';
    }
    if (replicaSetOwner) {
      const rs = this.replicaSetsByName.get(replicaSetOwner);
      if (rs?.deploymentName === this.victimDeploymentName) {
        return 'victim';
      }
      if (rs?.deploymentName === this.chaosDeploymentName) {
        return 'chaos-engine';
      }
    }
    return 'other';
  }

  private resolveDeploymentName(
    labels: Record<string, string>,
    replicaSetOwner: string | null,
    role: WorkloadRole,
    podName: string
  ): string {
    if (replicaSetOwner) {
      const rs = this.replicaSetsByName.get(replicaSetOwner);
      if (rs?.deploymentName) {
        return rs.deploymentName;
      }
    }
    if (role === 'victim') {
      return this.victimDeploymentName;
    }
    if (role === 'chaos-engine') {
      return this.chaosDeploymentName;
    }
    return labels['app.kubernetes.io/name'] ?? labels.app ?? podName;
  }
}
