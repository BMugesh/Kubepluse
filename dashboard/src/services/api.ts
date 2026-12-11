import type {
  ChaosCapability,
  ChaosHealthData,
  ChaosScenarioRecord,
  ClusterNodeInfo,
  FailureRecord,
  IncidentRecord,
  MonitoredDeployment,
  MonitoredPod,
  NamespaceSummary,
  NormalizedK8sEvent,
  Phase2ExperimentResult,
  PolicyConfigView,
  RemediationExecution,
  RemediationHealthData,
  ResourceSnapshotInfo,
  TelemetryHealthData,
  TelemetryMetrics
} from '../types/kubepulse';

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Request timed out after 12s')), 12000);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    const body = text ? JSON.parse(text) : {};
    if (!res.ok) {
      const errMsg =
        body?.error?.message || body?.message || `HTTP ${res.status} (${res.statusText})`;
      throw new Error(errMsg);
    }
    return body as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function loadTelemetryState(options?: {
  failureLimit?: number;
  incidentLimit?: number;
  eventLimit?: number;
}) {
  const failureLimit = options?.failureLimit ?? 60;
  const incidentLimit = options?.incidentLimit ?? 60;
  const eventLimit = options?.eventLimit ?? 80;

  const [
    healthRes,
    podsRes,
    depsRes,
    nodesRes,
    nsRes,
    resUsageRes,
    metricsRes,
    failuresRes,
    incidentsRes,
    eventsRes,
    remFallbackRes
  ] = await Promise.all([
    fetchJson<{ data: TelemetryHealthData }>('/api/telemetry/health'),
    fetchJson<{ data: MonitoredPod[] }>('/api/telemetry/pods'),
    fetchJson<{ data: MonitoredDeployment[] }>('/api/telemetry/deployments'),
    fetchJson<{ data: ClusterNodeInfo[] }>('/api/telemetry/nodes'),
    fetchJson<{ data: NamespaceSummary[] }>('/api/telemetry/namespaces'),
    fetchJson<{ data: ResourceSnapshotInfo }>('/api/telemetry/resources'),
    fetchJson<{ data: TelemetryMetrics }>('/api/telemetry/metrics'),
    fetchJson<{ data: FailureRecord[] }>(`/api/telemetry/failures?limit=${failureLimit}`),
    fetchJson<{ data: IncidentRecord[] }>(`/api/telemetry/incidents?limit=${incidentLimit}`),
    fetchJson<{ data: NormalizedK8sEvent[] }>(`/api/telemetry/events?limit=${eventLimit}`).catch(() => ({
      data: [] as NormalizedK8sEvent[]
    })),
    fetchJson<{ data: RemediationExecution[] }>('/api/telemetry/remediations?limit=40').catch(() => ({
      data: [] as RemediationExecution[]
    }))
  ]);

  return {
    health: healthRes.data,
    pods: Array.isArray(podsRes.data) ? podsRes.data : [],
    deployments: Array.isArray(depsRes.data) ? depsRes.data : [],
    nodes: Array.isArray(nodesRes.data) ? nodesRes.data : [],
    namespaces: Array.isArray(nsRes.data) ? nsRes.data : [],
    resourceInfo: {
      metricsServerAvailable: Boolean(resUsageRes.data?.metricsServerAvailable),
      lastError: resUsageRes.data?.lastError ?? null,
      collectedAt: resUsageRes.data?.collectedAt,
      pods: Array.isArray(resUsageRes.data?.pods) ? resUsageRes.data.pods : [],
      nodes: Array.isArray(resUsageRes.data?.nodes) ? resUsageRes.data.nodes : [],
      appHealth: resUsageRes.data?.appHealth ?? null
    },
    metrics: metricsRes.data,
    failures: Array.isArray(failuresRes.data) ? failuresRes.data : [],
    incidents: Array.isArray(incidentsRes.data) ? incidentsRes.data : [],
    events: Array.isArray(eventsRes.data) ? eventsRes.data : [],
    remediationFallback: Array.isArray(remFallbackRes.data) ? remFallbackRes.data : []
  };
}

export async function loadIncidentDetail(incidentId: string): Promise<{
  incident: IncidentRecord;
  events: NormalizedK8sEvent[];
}> {
  const [incRes, evRes] = await Promise.all([
    fetchJson<{ data: IncidentRecord }>(`/api/telemetry/incidents/${encodeURIComponent(incidentId)}`),
    fetchJson<{ data: NormalizedK8sEvent[] }>(
      `/api/telemetry/incidents/${encodeURIComponent(incidentId)}/events`
    ).catch(() => ({ data: [] as NormalizedK8sEvent[] }))
  ]);
  return { incident: incRes.data, events: Array.isArray(evRes.data) ? evRes.data : [] };
}

export async function loadChaosState() {
  const [health, capabilities, scenarios, experiments] = await Promise.all([
    fetchJson<ChaosHealthData>('/api/chaos/health'),
    fetchJson<ChaosCapability[]>('/api/chaos/scenarios/capabilities').catch(() => [] as ChaosCapability[]),
    fetchJson<ChaosScenarioRecord[]>('/api/chaos/scenarios').catch(() => [] as ChaosScenarioRecord[]),
    fetchJson<Phase2ExperimentResult[]>('/api/chaos/experiments').catch(() => [] as Phase2ExperimentResult[])
  ]);
  return {
    health,
    capabilities: Array.isArray(capabilities) ? capabilities : [],
    scenarios: Array.isArray(scenarios) ? scenarios : [],
    experiments: Array.isArray(experiments) ? experiments : []
  };
}

export async function startChaosScenario(
  payload: {
    type: string;
    targetNamespace: string;
    targetDeployment: string;
    targetPodName?: string;
    durationSeconds: number;
    memoryMb?: number;
    autoRestore: boolean;
    confirmDestructive: boolean;
    reason: string;
  },
  operatorToken: string
): Promise<ChaosScenarioRecord> {
  return fetchJson<ChaosScenarioRecord>('/api/chaos/scenarios', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(operatorToken ? { 'X-KubePulse-Token': operatorToken } : {})
    },
    body: JSON.stringify(payload)
  });
}

export async function cancelOrCleanupScenario(
  scenarioId: string,
  action: 'cancel' | 'cleanup',
  operatorToken: string
): Promise<ChaosScenarioRecord> {
  return fetchJson<ChaosScenarioRecord>(`/api/chaos/scenarios/${encodeURIComponent(scenarioId)}/${action}`, {
    method: 'POST',
    headers: {
      ...(operatorToken ? { 'X-KubePulse-Token': operatorToken } : {})
    }
  });
}

export async function triggerPhase2KillPod(payload?: {
  reason?: string;
  timeoutSeconds?: number;
}): Promise<{ experimentId: string; terminatedPod: string; message: string }> {
  return fetchJson<{ experimentId: string; terminatedPod: string; message: string }>('/api/chaos/kill-pod', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? { reason: 'Dashboard controlled pod termination', timeoutSeconds: 60 })
  });
}

export async function cancelPhase2Experiment(experimentId: string): Promise<Phase2ExperimentResult> {
  return fetchJson<Phase2ExperimentResult>(
    `/api/chaos/experiments/${encodeURIComponent(experimentId)}/cancel`,
    { method: 'POST' }
  );
}

export async function loadRemediationState() {
  const [health, policies, executions] = await Promise.all([
    fetchJson<{ data: RemediationHealthData }>('/api/remediation/health'),
    fetchJson<{ data: PolicyConfigView }>('/api/remediation/policies'),
    fetchJson<{ data: RemediationExecution[] }>('/api/remediation/executions?limit=50')
  ]);
  return {
    health: health.data,
    policies: policies.data,
    executions: executions.data
  };
}

export async function updateRemediationPolicies(
  patch: { autoHealEnabled?: boolean; autoRollbackEnabled?: boolean },
  operatorToken: string
): Promise<PolicyConfigView> {
  const res = await fetchJson<{ data: PolicyConfigView }>('/api/remediation/policies', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...(operatorToken ? { 'X-KubePulse-Token': operatorToken } : {})
    },
    body: JSON.stringify(patch)
  });
  return res.data;
}

export async function triggerManualRemediation(
  failure: FailureRecord,
  operatorToken: string,
  strategy?: string
): Promise<RemediationExecution> {
  const res = await fetchJson<{ data: RemediationExecution }>('/api/remediation/trigger', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(operatorToken ? { 'X-KubePulse-Token': operatorToken } : {})
    },
    body: JSON.stringify({
      failureId: failure.failureId,
      category: failure.category,
      severity: failure.severity,
      resourceKind: failure.resourceKind,
      resourceName: failure.resourceName,
      resourceUid: failure.resourceUid,
      namespace: failure.namespace,
      deploymentName: failure.deploymentName,
      message: failure.message,
      ...(strategy ? { strategy } : {}),
      confirmAction: true
    })
  });
  return res.data;
}
