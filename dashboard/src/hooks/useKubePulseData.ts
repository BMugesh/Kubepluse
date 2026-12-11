import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  cancelOrCleanupScenario,
  cancelPhase2Experiment,
  loadChaosState,
  loadRemediationState,
  loadTelemetryState,
  startChaosScenario,
  triggerManualRemediation,
  triggerPhase2KillPod,
  updateRemediationPolicies
} from '../services/api';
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
  PodResourceUsage,
  PolicyConfigView,
  RemediationExecution,
  RemediationHealthData,
  ResourceSnapshotInfo,
  TelemetryHealthData,
  TelemetryMetrics,
  TelemetrySample
} from '../types/kubepulse';
import { buildActivityFeed, buildHealingCases } from '../utils/healingPipeline';

const MAX_HISTORY_SAMPLES = 120;

export function useKubePulseData(pollIntervalMs: number) {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [operatorToken, setOperatorToken] = useState<string>('');
  const [socketConnected, setSocketConnected] = useState<boolean>(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [staleSeconds, setStaleSeconds] = useState<number>(0);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  const [telemetryHealth, setTelemetryHealth] = useState<TelemetryHealthData | null>(null);
  const [chaosHealth, setChaosHealth] = useState<ChaosHealthData | null>(null);
  const [remediationHealth, setRemediationHealth] = useState<RemediationHealthData | null>(null);

  const [pods, setPods] = useState<MonitoredPod[]>([]);
  const [deployments, setDeployments] = useState<MonitoredDeployment[]>([]);
  const [nodes, setNodes] = useState<ClusterNodeInfo[]>([]);
  const [namespaces, setNamespaces] = useState<NamespaceSummary[]>([]);
  const [resourceInfo, setResourceInfo] = useState<ResourceSnapshotInfo>({
    metricsServerAvailable: false,
    lastError: null,
    pods: [],
    nodes: [],
    appHealth: null
  });
  const [metrics, setMetrics] = useState<TelemetryMetrics | null>(null);
  const [failures, setFailures] = useState<FailureRecord[]>([]);
  const [incidents, setIncidents] = useState<IncidentRecord[]>([]);
  const [events, setEvents] = useState<NormalizedK8sEvent[]>([]);
  const [capabilities, setCapabilities] = useState<ChaosCapability[]>([]);
  const [scenarios, setScenarios] = useState<ChaosScenarioRecord[]>([]);
  const [experiments, setExperiments] = useState<Phase2ExperimentResult[]>([]);
  const [policy, setPolicy] = useState<PolicyConfigView | null>(null);
  const [remediations, setRemediations] = useState<RemediationExecution[]>([]);
  const [telemetryHistory, setTelemetryHistory] = useState<TelemetrySample[]>([]);

  const socketRef = useRef<Socket | null>(null);
  const inFlightRefreshRef = useRef<Promise<void> | null>(null);
  const queuedRefreshRef = useRef<boolean>(false);

  const appendSample = useCallback((m: TelemetryMetrics) => {
    const sample: TelemetrySample = {
      timestamp: m.computedAt || new Date().toISOString(),
      tsMs: Date.now(),
      cpuPercent: m.clusterCpuUsagePercent,
      memoryPercent: m.clusterMemoryUsagePercent,
      readyPods: m.readyPodCount,
      totalPods: m.currentPodCount,
      openFailures: m.openFailureCount,
      activeIncidents: m.activeIncidents,
      restarts: m.containerRestartTotal,
      metricsServerAvailable: m.metricsServerAvailable
    };
    setTelemetryHistory((prev) => {
      const last = prev[prev.length - 1];
      if (last && sample.tsMs - last.tsMs < 2000) {
        return [...prev.slice(0, -1), sample];
      }
      const next = [...prev, sample];
      return next.length > MAX_HISTORY_SAMPLES ? next.slice(next.length - MAX_HISTORY_SAMPLES) : next;
    });
  }, []);

  const refreshAll = useCallback(async () => {
    if (inFlightRefreshRef.current) {
      queuedRefreshRef.current = true;
      return inFlightRefreshRef.current;
    }

    const run = (async () => {
      setRefreshing(true);
      try {
        const [telResult, chaosResult, remResult] = await Promise.allSettled([
          loadTelemetryState(),
          loadChaosState(),
          loadRemediationState()
        ]);

        if (telResult.status === 'fulfilled') {
          const t = telResult.value;
          setTelemetryHealth(t.health);
          setPods(t.pods);
          setDeployments(t.deployments);
          setNodes(t.nodes);
          setNamespaces(t.namespaces);
          setResourceInfo(t.resourceInfo);
          setMetrics(t.metrics);
          appendSample(t.metrics);
          setFailures(t.failures);
          setIncidents(t.incidents);
          setEvents(t.events);
          setLastUpdatedAt(Date.now());
          setErrorMsg(null);
        } else {
          setTelemetryHealth(null);
          setErrorMsg(`Telemetry Hub unreachable: ${telResult.reason?.message ?? 'connection error'}`);
        }

        if (chaosResult.status === 'fulfilled') {
          setChaosHealth(chaosResult.value.health);
          setCapabilities(chaosResult.value.capabilities);
          setScenarios(chaosResult.value.scenarios);
          setExperiments(chaosResult.value.experiments);
        } else {
          setChaosHealth(null);
        }

        if (remResult.status === 'fulfilled') {
          setRemediationHealth(remResult.value.health);
          setPolicy(remResult.value.policies);
          setRemediations(remResult.value.executions);
        } else {
          setRemediationHealth(null);
          setPolicy(null);
          if (telResult.status === 'fulfilled' && telResult.value.remediationFallback.length > 0) {
            setRemediations(telResult.value.remediationFallback);
          }
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    })();

    inFlightRefreshRef.current = run;
    try {
      await run;
    } finally {
      inFlightRefreshRef.current = null;
      if (queuedRefreshRef.current) {
        queuedRefreshRef.current = false;
        void refreshAll();
      }
    }
  }, [appendSample]);

  useEffect(() => {
    void refreshAll();
    if (pollIntervalMs <= 0) return;
    const timer = setInterval(() => void refreshAll(), pollIntervalMs);
    return () => clearInterval(timer);
  }, [refreshAll, pollIntervalMs]);

  const hasActiveChaos = useMemo(
    () =>
      Boolean(chaosHealth?.activeExperimentId) ||
      scenarios.some((s) => s.status === 'RUNNING') ||
      experiments.some((e) => !['RECOVERED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(e.status)),
    [chaosHealth?.activeExperimentId, scenarios, experiments]
  );

  // Fast 2s polling while Chaos Engine has an active experiment/scenario running
  useEffect(() => {
    if (!hasActiveChaos) return;
    const fastTimer = setInterval(() => void refreshAll(), 2000);
    return () => clearInterval(fastTimer);
  }, [hasActiveChaos, refreshAll]);

  useEffect(() => {
    const staleTimer = setInterval(() => {
      if (lastUpdatedAt !== null) {
        setStaleSeconds(Math.floor((Date.now() - lastUpdatedAt) / 1000));
      }
    }, 1000);
    return () => clearInterval(staleTimer);
  }, [lastUpdatedAt]);

  useEffect(() => {
    const socket = io({ path: '/socket.io', transports: ['websocket', 'polling'] });
    socketRef.current = socket;

    socket.on('connect', () => setSocketConnected(true));
    socket.on('disconnect', () => setSocketConnected(false));

    socket.on('cluster:snapshot', (envelope: { data?: any }) => {
      const snap = envelope?.data;
      if (!snap) return;
      if (Array.isArray(snap.allPods)) setPods(snap.allPods);
      if (Array.isArray(snap.deployments)) setDeployments(snap.deployments);
      if (Array.isArray(snap.nodes)) setNodes(snap.nodes);
      if (Array.isArray(snap.namespaces)) setNamespaces(snap.namespaces);
      if (snap.metrics) {
        setMetrics(snap.metrics);
        appendSample(snap.metrics);
      }
      setLastUpdatedAt(Date.now());
    });

    socket.on('metrics:updated', (envelope: { data?: TelemetryMetrics }) => {
      if (envelope?.data) {
        setMetrics(envelope.data);
        appendSample(envelope.data);
        setLastUpdatedAt(Date.now());
      }
    });

    socket.on(
      'resources:updated',
      (envelope: {
        data?: {
          metricsServerAvailable: boolean;
          lastError: string | null;
          collectedAt?: string;
          nodes: ClusterNodeInfo[];
          pods: PodResourceUsage[];
        };
      }) => {
        if (envelope?.data) {
          const snap = envelope.data;
          setNodes(snap.nodes);
          setResourceInfo((prev) => ({
            ...prev,
            metricsServerAvailable: snap.metricsServerAvailable,
            lastError: snap.lastError,
            collectedAt: snap.collectedAt,
            nodes: snap.nodes,
            pods: snap.pods
          }));
          setLastUpdatedAt(Date.now());
        }
      }
    );

    socket.on('telemetry:error', (envelope: { data?: { message?: string } }) => {
      if (envelope?.data?.message) {
        setErrorMsg(`Telemetry stream warning: ${envelope.data.message}`);
      }
    });

    for (const ev of [
      'pod:added',
      'pod:updated',
      'pod:deleted',
      'incident:created',
      'incident:updated',
      'incident:recovered',
      'incident:failed',
      'failure:detected',
      'failure:updated',
      'failure:resolved',
      'remediation:updated',
      'telemetry:status'
    ]) {
      socket.on(ev, () => {
        setLastUpdatedAt(Date.now());
        void refreshAll();
      });
    }

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [appendSample, refreshAll]);

  const handleTogglePolicy = useCallback(
    async (patch: { autoHealEnabled?: boolean; autoRollbackEnabled?: boolean }) => {
      try {
        const updated = await updateRemediationPolicies(patch, operatorToken);
        setPolicy(updated);
        setActionFeedback(
          `Policy updated: Auto-Heal=${updated.autoHealEnabled ? 'ON' : 'OFF'}, Auto-Rollback=${updated.autoRollbackEnabled ? 'ON' : 'OFF'}`
        );
        setErrorMsg(null);
      } catch (err) {
        setErrorMsg(`Failed updating policy: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [operatorToken]
  );

  const handleManualRemediate = useCallback(
    async (failure: FailureRecord, strategy?: string) => {
      setBusyActionId(failure.failureId);
      try {
        const result = await triggerManualRemediation(failure, operatorToken, strategy);
        setActionFeedback(
          `Remediation ${result.remediationId} finished (${result.status}): ${result.verificationSummary ?? result.message}`
        );
        setErrorMsg(null);
        await refreshAll();
      } catch (err) {
        setErrorMsg(`Manual remediation failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setBusyActionId(null);
      }
    },
    [operatorToken, refreshAll]
  );

  const handleLaunchScenario = useCallback(
    async (payload: Parameters<typeof startChaosScenario>[0]) => {
      try {
        const created = await startChaosScenario(payload, operatorToken);
        setScenarios((prev) => [created, ...prev.filter((s) => s.scenarioId !== created.scenarioId)]);
        setActionFeedback(`Chaos scenario ${created.scenarioId} (${created.type}): ${created.observedImpact}`);
        setErrorMsg(null);
        void refreshAll();
      } catch (err) {
        setErrorMsg(`Chaos launch failed: ${err instanceof Error ? err.message : String(err)}`);
        throw err;
      }
    },
    [operatorToken, refreshAll]
  );

  const handleCancelOrCleanup = useCallback(
    async (scenarioId: string, action: 'cancel' | 'cleanup') => {
      try {
        const updated = await cancelOrCleanupScenario(scenarioId, action, operatorToken);
        setActionFeedback(`Scenario ${updated.scenarioId} ${action}: ${updated.message}`);
        setErrorMsg(null);
        await refreshAll();
      } catch (err) {
        setErrorMsg(`Scenario ${action} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [operatorToken, refreshAll]
  );

  const handlePhase2KillPod = useCallback(async () => {
    setBusyActionId('phase2-kill-pod');
    try {
      const res = await triggerPhase2KillPod();
      setActionFeedback(`Phase 2 kill-pod ${res.experimentId} terminated ${res.terminatedPod}: ${res.message}`);
      setErrorMsg(null);
      await refreshAll();
    } catch (err) {
      setErrorMsg(`Phase 2 kill-pod failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyActionId(null);
    }
  }, [refreshAll]);

  const handleCancelPhase2Experiment = useCallback(
    async (experimentId: string) => {
      try {
        const res = await cancelPhase2Experiment(experimentId);
        setActionFeedback(`Experiment ${res.experimentId} cancelled: ${res.message}`);
        await refreshAll();
      } catch (err) {
        setErrorMsg(`Cancel experiment failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [refreshAll]
  );

  const healingCases = useMemo(
    () =>
      buildHealingCases({
        failures,
        incidents,
        remediations,
        scenarios,
        experiments,
        policy
      }),
    [failures, incidents, remediations, scenarios, experiments, policy]
  );

  const activityFeed = useMemo(
    () =>
      buildActivityFeed({
        failures,
        incidents,
        remediations,
        scenarios,
        events
      }),
    [failures, incidents, remediations, scenarios, events]
  );

  const clusterName = useMemo(() => {
    if (!telemetryHealth?.kubernetesConnected) return 'Disconnected';
    if (nodes.length > 0) return nodes[0].name;
    return telemetryHealth.namespace ? `k8s (${telemetryHealth.namespace})` : 'kubernetes';
  }, [telemetryHealth, nodes]);

  return {
    loading,
    refreshing,
    errorMsg,
    setErrorMsg,
    actionFeedback,
    setActionFeedback,
    operatorToken,
    setOperatorToken,
    socketConnected,
    lastUpdatedAt,
    staleSeconds,
    busyActionId,
    telemetryHealth,
    chaosHealth,
    remediationHealth,
    pods,
    deployments,
    nodes,
    namespaces,
    resourceInfo,
    metrics,
    failures,
    incidents,
    events,
    capabilities,
    scenarios,
    experiments,
    policy,
    remediations,
    telemetryHistory,
    healingCases,
    activityFeed,
    clusterName,
    refreshAll,
    handleTogglePolicy,
    handleManualRemediate,
    handleLaunchScenario,
    handleCancelOrCleanup,
    handlePhase2KillPod,
    handleCancelPhase2Experiment
  };
}
