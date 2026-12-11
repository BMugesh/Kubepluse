import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Flame,
  Server,
  ShieldAlert,
  ShieldCheck,
  Skull
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  ChaosCapability,
  ChaosHealthData,
  ChaosScenarioRecord,
  FailureRecord,
  IncidentRecord,
  MonitoredDeployment,
  MonitoredPod,
  NavPageId,
  Phase2ExperimentResult,
  SelfHealingCase
} from '../types/kubepulse';
import { formatDateTime, formatDurationMs, formatRelativeTime, statusTone } from '../utils/formatters';
import { EmptyState, GlassCard, StatusPill } from './common/GlassCard';

interface ChaosControlPanelProps {
  capabilities: ChaosCapability[];
  scenarios: ChaosScenarioRecord[];
  experiments: Phase2ExperimentResult[];
  chaosOnline: boolean;
  chaosHealth?: ChaosHealthData | null;
  operatorToken: string;
  deployments?: MonitoredDeployment[];
  pods?: MonitoredPod[];
  failures?: FailureRecord[];
  incidents?: IncidentRecord[];
  healingCases?: SelfHealingCase[];
  protectedDeployments?: string[];
  busyActionId?: string | null;
  onLaunchScenario: (payload: {
    type: string;
    targetNamespace: string;
    targetDeployment: string;
    targetPodName?: string;
    durationSeconds: number;
    memoryMb?: number;
    autoRestore: boolean;
    confirmDestructive: boolean;
    reason: string;
  }) => Promise<void>;
  onCancelOrCleanup: (scenarioId: string, action: 'cancel' | 'cleanup') => Promise<void>;
  onPhase2KillPod?: () => Promise<void>;
  onCancelPhase2?: (experimentId: string) => Promise<void>;
  onNavigate?: (page: NavPageId, caseId?: string) => void;
}

const DEFAULT_PROTECTED = ['chaos-engine', 'telemetry-hub', 'remediation-engine', 'mongodb', 'kubepulse-dashboard'];

export function ChaosControlPanel({
  capabilities,
  scenarios,
  experiments,
  chaosOnline,
  chaosHealth = null,
  deployments = [],
  pods = [],
  failures = [],
  incidents = [],
  healingCases = [],
  protectedDeployments = DEFAULT_PROTECTED,
  busyActionId = null,
  onLaunchScenario,
  onCancelOrCleanup,
  onPhase2KillPod,
  onCancelPhase2,
  onNavigate
}: ChaosControlPanelProps) {
  const supportedCaps = capabilities.filter((c) => c.supported);
  const [scenarioType, setScenarioType] = useState<string>('POD_TERMINATION');
  const [targetNamespace, setTargetNamespace] = useState<string>('kubepulse');
  const [targetDeployment, setTargetDeployment] = useState<string>('victim-service');
  const [targetPodName, setTargetPodName] = useState<string>('');
  const [durationSeconds, setDurationSeconds] = useState<number>(25);
  const [memoryMb, setMemoryMb] = useState<number>(64);
  const [autoRestore, setAutoRestore] = useState<boolean>(false);
  const [confirmDestructive, setConfirmDestructive] = useState<boolean>(false);
  const [reason, setReason] = useState<string>('Phase 4 live dashboard resilience verification');
  const [submitting, setSubmitting] = useState<boolean>(false);

  const selectedCap = capabilities.find((c) => c.type === scenarioType);
  const isTargetProtected = protectedDeployments.includes(targetDeployment.trim());

  const namespaceDeployments = useMemo(
    () =>
      deployments.filter(
        (d) => d.namespace === targetNamespace && !protectedDeployments.includes(d.name)
      ),
    [deployments, targetNamespace, protectedDeployments]
  );

  const eligiblePods = useMemo(
    () =>
      pods.filter(
        (p) =>
          p.namespace === targetNamespace &&
          p.deploymentName === targetDeployment &&
          p.ready &&
          p.state === 'Ready'
      ),
    [pods, targetNamespace, targetDeployment]
  );

  const activeScenarios = useMemo(
    () => scenarios.filter((s) => s.status === 'RUNNING'),
    [scenarios]
  );
  const activeExperiments = useMemo(
    () =>
      experiments.filter(
        (e) => !['RECOVERED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(e.status)
      ),
    [experiments]
  );

  // Correlate each scenario/experiment to its Self-Healing Case, Failure, Incident, or Target Pod
  const findLinkedCaseForScenario = (s: ChaosScenarioRecord): SelfHealingCase | null => {
    return (
      healingCases.find((c) => c.relatedScenario?.scenarioId === s.scenarioId) ??
      healingCases.find(
        (c) =>
          c.namespace === s.targetNamespace &&
          (c.resourceName === s.targetResourceName || c.deploymentName === s.targetDeployment)
      ) ??
      null
    );
  };

  const findLinkedCaseForExperiment = (ex: Phase2ExperimentResult): SelfHealingCase | null => {
    return (
      healingCases.find((c) => c.relatedExperiment?.experimentId === ex.experimentId) ??
      healingCases.find(
        (c) =>
          c.namespace === ex.targetNamespace &&
          (c.resourceName === ex.terminatedPod || c.deploymentName === ex.targetDeployment)
      ) ??
      null
    );
  };

  const findLinkedIncident = (id: string, ns: string, resourceName: string | null) => {
    return (
      incidents.find((i) => i.relatedExperimentId === id) ??
      incidents.find((i) => i.namespace === ns && resourceName && i.originalPodName === resourceName) ??
      null
    );
  };

  const findLinkedFailure = (id: string, ns: string, resourceName: string | null, dep: string) => {
    return (
      failures.find((f) => f.relatedExperimentId === id) ??
      failures.find(
        (f) => f.namespace === ns && (f.resourceName === resourceName || f.deploymentName === dep)
      ) ??
      null
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmDestructive || isTargetProtected) return;
    setSubmitting(true);
    try {
      await onLaunchScenario({
        type: scenarioType,
        targetNamespace,
        targetDeployment: targetDeployment.trim(),
        ...(targetPodName ? { targetPodName } : {}),
        durationSeconds,
        ...(scenarioType === 'MEMORY_STRESS' ? { memoryMb } : {}),
        autoRestore,
        confirmDestructive,
        reason
      });
      setConfirmDestructive(false);
    } finally {
      setSubmitting(false);
    }
  };

  const latestRun = scenarios[0] ?? null;
  const latestPhase2 = experiments[0] ?? null;
  const isRunningNow =
    activeScenarios.length > 0 || activeExperiments.length > 0 || Boolean(chaosHealth?.activeExperimentId);

  return (
    <div className="stack-v">
      {/* Live Chaos Execution Monitor & Rerouting Tags */}
      {(isRunningNow || latestRun || latestPhase2) && (
        <GlassCard
          title={isRunningNow ? 'Live Chaos Engine Execution Monitor' : 'Latest Chaos Run & Telemetry Mapping'}
          subtitle={
            isRunningNow
              ? 'Chaos Engine is actively executing — polling every 2s and mapping live Kubernetes impact'
              : 'Follow any Chaos run directly to its detected Failure, Incident, or Self-Healing pipeline'
          }
          icon={<Activity size={18} />}
          glow={isRunningNow ? 'amber' : 'blue'}
        >
          <div className="stack-v" style={{ gap: 10 }}>
            {(activeScenarios.length > 0 ? activeScenarios : latestRun ? [latestRun] : []).map((s) => {
              const linkedCase = findLinkedCaseForScenario(s);
              const linkedInc = findLinkedIncident(s.scenarioId, s.targetNamespace, s.targetResourceName);
              const linkedFail = findLinkedFailure(s.scenarioId, s.targetNamespace, s.targetResourceName, s.targetDeployment);
              const liveTargetPods = pods.filter(
                (p) =>
                  p.namespace === s.targetNamespace &&
                  (p.name === s.targetResourceName || p.deploymentName === s.targetDeployment)
              );
              return (
                <div key={s.scenarioId} className="diff-box">
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <StatusPill tone={statusTone(s.status)} dot>
                        {s.status}
                      </StatusPill>
                      <strong className="mono">{s.scenarioId}</strong>
                      <StatusPill tone="violet">{s.type}</StatusPill>
                      <span className="mono" style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                        {s.targetNamespace}/{s.targetResourceName ?? s.targetDeployment}
                      </span>
                    </div>

                    <div className="service-pills">
                      <span className="mono" style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                        {formatRelativeTime(s.startTime)}
                        {s.durationMs !== null ? ` · ${formatDurationMs(s.durationMs)}` : ''}
                      </span>
                      {s.status === 'RUNNING' && (
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => void onCancelOrCleanup(s.scenarioId, 'cancel')}
                        >
                          Cancel Run
                        </button>
                      )}
                      {!s.cleanupCompleted && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void onCancelOrCleanup(s.scenarioId, 'cleanup')}
                        >
                          Cleanup Artifacts
                        </button>
                      )}
                    </div>
                  </div>

                  <div style={{ fontSize: '0.8rem', marginTop: 8 }}>
                    <strong>Observed Impact:</strong> {s.observedImpact}{' '}
                    <span style={{ color: 'var(--text-secondary)' }}>({s.message})</span>
                  </div>

                  {/* Direct Cross-Page Rerouting Tags */}
                  {onNavigate && (
                    <div className="service-pills" style={{ marginTop: 10 }}>
                      <span style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>Reroute to:</span>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() =>
                          onNavigate('self-healing', linkedCase?.caseId ?? linkedFail?.failureId)
                        }
                      >
                        <ShieldCheck size={13} />
                        <span>
                          Self-Healing Pipeline{linkedCase ? ` (${linkedCase.overallStatus})` : ''}
                        </span>
                        <ArrowUpRight size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => onNavigate('cluster')}
                      >
                        <Server size={13} />
                        <span>Cluster Pods ({liveTargetPods.filter((p) => p.ready).length}/{liveTargetPods.length} Ready)</span>
                        <ArrowUpRight size={13} />
                      </button>
                      {linkedInc && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => onNavigate('incidents')}
                        >
                          <span>Incident {linkedInc.incidentId.slice(0, 10)} ({linkedInc.status})</span>
                          <ArrowUpRight size={13} />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {(activeExperiments.length > 0 ? activeExperiments : latestPhase2 ? [latestPhase2] : []).map((ex) => {
              const linkedCase = findLinkedCaseForExperiment(ex);
              const linkedInc = findLinkedIncident(ex.experimentId, ex.targetNamespace, ex.terminatedPod);
              return (
                <div key={ex.experimentId} className="diff-box">
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <StatusPill tone={ex.recoverySuccessful ? 'ok' : statusTone(ex.status)} dot>
                        Phase 2: {ex.status}
                      </StatusPill>
                      <strong className="mono">{ex.experimentId.slice(0, 14)}</strong>
                      <span className="mono" style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                        Pod: {ex.terminatedPod ?? 'selecting'} → {ex.replacementPod ?? 'awaiting'}
                      </span>
                    </div>

                    <div className="service-pills">
                      {ex.recoveryTimeMs !== null && (
                        <span className="mono" style={{ fontSize: '0.75rem' }}>
                          Recovery: {formatDurationMs(ex.recoveryTimeMs)}
                        </span>
                      )}
                      {!['RECOVERED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(ex.status) && onCancelPhase2 && (
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => void onCancelPhase2(ex.experimentId)}
                        >
                          Cancel Experiment
                        </button>
                      )}
                    </div>
                  </div>

                  <div style={{ fontSize: '0.79rem', marginTop: 6, color: 'var(--text-secondary)' }}>
                    {ex.message}
                  </div>

                  {onNavigate && (
                    <div className="service-pills" style={{ marginTop: 10 }}>
                      <span style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>Reroute to:</span>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => onNavigate('self-healing', linkedCase?.caseId)}
                      >
                        <ShieldCheck size={13} />
                        <span>Self-Healing Case</span>
                        <ArrowUpRight size={13} />
                      </button>
                      {linkedInc && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => onNavigate('incidents')}
                        >
                          <span>Incident ({linkedInc.status})</span>
                          <ArrowUpRight size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => onNavigate('workloads')}
                      >
                        <span>Workloads</span>
                        <ArrowUpRight size={13} />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </GlassCard>
      )}

      {/* Safety Boundaries Banner & Launcher */}
      <GlassCard
        title="Chaos Engineering Control Deck"
        subtitle="Namespace-isolated, RBAC-scoped fault injection with automatic cleanup & honest CNI boundaries"
        icon={<Flame size={18} />}
        glow={chaosOnline ? 'blue' : 'red'}
        actions={
          <div className="service-pills">
            <StatusPill tone={chaosOnline ? 'ok' : 'err'} dot>
              Chaos Engine: {chaosOnline ? 'CONNECTED' : 'OFFLINE'}
            </StatusPill>
            {onPhase2KillPod && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={!chaosOnline || busyActionId === 'phase2-kill-pod'}
                onClick={() => void onPhase2KillPod()}
                title="Trigger Phase 2 controlled single pod kill on victim-service"
              >
                <Skull size={14} />
                <span>{busyActionId === 'phase2-kill-pod' ? 'Terminating...' : 'Quick Kill Victim Pod'}</span>
              </button>
            )}
          </div>
        }
      >
        <div className="banner info" style={{ marginBottom: 14 }}>
          <span>
            <ShieldAlert size={14} style={{ marginRight: 6, verticalAlign: 'text-bottom' }} />
            <strong>Safety Guardrails:</strong> System namespaces (<code>kube-system</code>, <code>default</code>) and control-plane components (<code>{protectedDeployments.join(', ')}</code>) are strictly blocked by backend RBAC &amp; policy.
          </span>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="form-grid">
            <label className="field">
              Scenario Type
              <select value={scenarioType} onChange={(e) => setScenarioType(e.target.value)}>
                {(supportedCaps.length > 0
                  ? capabilities
                  : [{ type: 'POD_TERMINATION', supported: true, description: 'Terminate pod', constraintNote: '' }]
                ).map((c) => (
                  <option key={c.type} value={c.type} disabled={!c.supported}>
                    {c.type} {!c.supported ? '(Unsupported on CNI)' : ''}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              Target Namespace
              <select
                value={targetNamespace}
                onChange={(e) => {
                  setTargetNamespace(e.target.value);
                  setTargetPodName('');
                }}
              >
                <option value="kubepulse">kubepulse</option>
                <option value="kubepulse-test">kubepulse-test (isolated)</option>
              </select>
            </label>

            <label className="field">
              Target Deployment
              <input
                type="text"
                list="kubepulse-eligible-deployments"
                value={targetDeployment}
                onChange={(e) => {
                  setTargetDeployment(e.target.value);
                  setTargetPodName('');
                }}
                required
              />
              <datalist id="kubepulse-eligible-deployments">
                {namespaceDeployments.map((d) => (
                  <option key={`${d.namespace}/${d.name}`} value={d.name} />
                ))}
              </datalist>
            </label>

            {scenarioType === 'POD_TERMINATION' && eligiblePods.length > 0 && (
              <label className="field">
                Target Pod (Optional)
                <select value={targetPodName} onChange={(e) => setTargetPodName(e.target.value)}>
                  <option value="">Auto-select random Ready pod</option>
                  {eligiblePods.map((p) => (
                    <option key={p.podUid} value={p.name}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label className="field">
              Duration (seconds, 5–180)
              <input
                type="number"
                min={5}
                max={180}
                value={durationSeconds}
                onChange={(e) => setDurationSeconds(Number(e.target.value))}
              />
            </label>

            {scenarioType === 'MEMORY_STRESS' && (
              <label className="field">
                Memory Allocation (Mi, 16–160)
                <input
                  type="number"
                  min={16}
                  max={160}
                  value={memoryMb}
                  onChange={(e) => setMemoryMb(Number(e.target.value))}
                />
              </label>
            )}

            <label className="field">
              Execution Reason
              <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
          </div>

          {selectedCap && (
            <div className={`banner ${selectedCap.supported ? 'ok' : 'err'}`} style={{ marginBottom: 12 }}>
              <span>
                <strong>{selectedCap.type}:</strong> {selectedCap.description}
                {selectedCap.constraintNote ? ` — ${selectedCap.constraintNote}` : ''}
              </span>
              <StatusPill tone={selectedCap.supported ? 'ok' : 'err'}>
                {selectedCap.supported ? 'Supported' : 'Blocked on CNI'}
              </StatusPill>
            </div>
          )}

          {isTargetProtected && (
            <div className="banner err" style={{ marginBottom: 12 }}>
              <span>
                <AlertTriangle size={14} style={{ marginRight: 6, verticalAlign: 'text-bottom' }} />
                Target deployment <code>{targetDeployment}</code> is a protected Healix platform service and cannot be targeted.
              </span>
            </div>
          )}

          <div className="service-pills" style={{ justifyContent: 'space-between', marginTop: 8 }}>
            <div className="service-pills" style={{ gap: 16 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: '0.81rem' }}>
                <input
                  type="checkbox"
                  checked={autoRestore}
                  onChange={(e) => setAutoRestore(e.target.checked)}
                />
                Auto-restore after duration (uncheck to let Remediation Engine heal autonomously)
              </label>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: '0.81rem', color: '#fca5a5' }}>
                <input
                  type="checkbox"
                  checked={confirmDestructive}
                  onChange={(e) => setConfirmDestructive(e.target.checked)}
                />
                Confirm controlled Kubernetes chaos injection
              </label>
            </div>

            <button
              type="submit"
              className="btn btn-danger"
              disabled={
                !chaosOnline ||
                !confirmDestructive ||
                submitting ||
                isTargetProtected ||
                selectedCap?.supported === false
              }
            >
              {submitting ? 'Executing...' : 'Execute Chaos Scenario'}
            </button>
          </div>
        </form>
      </GlassCard>

      {/* Capability Catalog */}
      {capabilities.length > 0 && (
        <GlassCard
          title="Cluster Chaos Capability Matrix"
          subtitle="Live capability report from Chaos Engine (/api/chaos/scenarios/capabilities)"
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 10 }}>
            {capabilities.map((cap) => (
              <div
                key={cap.type}
                className="diff-box"
                style={{
                  borderColor: !cap.supported
                    ? 'rgba(240, 82, 82, 0.3)'
                    : scenarioType === cap.type
                      ? 'var(--accent-blue)'
                      : undefined,
                  cursor: cap.supported ? 'pointer' : 'not-allowed',
                  opacity: cap.supported ? 1 : 0.72
                }}
                onClick={() => {
                  if (cap.supported) setScenarioType(cap.type);
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <strong className="mono" style={{ fontSize: '0.77rem' }}>{cap.type}</strong>
                  <StatusPill tone={cap.supported ? 'ok' : 'err'}>
                    {cap.supported ? 'Ready' : 'Unsupported'}
                  </StatusPill>
                </div>
                <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginTop: 6 }}>
                  {cap.description}
                </div>
                {cap.constraintNote && (
                  <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: 4 }}>
                    {cap.constraintNote}
                  </div>
                )}
              </div>
            ))}
          </div>
        </GlassCard>
      )}

      {/* Scenario & Experiment History with Rerouting Tags */}
      <div className="grid-2">
        <GlassCard
          title={`Phase 4 Scenario History (${scenarios.length})`}
          actions={
            onNavigate && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('self-healing')}>
                <CheckCircle2 size={13} />
                <span>Open Self-Healing Center</span>
              </button>
            )
          }
        >
          {scenarios.length === 0 ? (
            <EmptyState title="No multi-mode chaos scenarios executed yet" />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>ID / Type</th>
                    <th>Target</th>
                    <th>Status</th>
                    <th>Observed Impact</th>
                    <th>Controls &amp; Reroute</th>
                  </tr>
                </thead>
                <tbody>
                  {scenarios.map((s) => {
                    const linkedCase = findLinkedCaseForScenario(s);
                    return (
                      <tr key={s.scenarioId}>
                        <td>
                          <div className="mono" style={{ fontWeight: 600 }}>{s.scenarioId}</div>
                          <div className="kpi-meta">{s.type}</div>
                          <div className="kpi-meta">{formatDateTime(s.startTime)}</div>
                        </td>
                        <td className="mono">
                          {s.targetNamespace}/{s.targetResourceName ?? s.targetDeployment}
                        </td>
                        <td>
                          <StatusPill tone={statusTone(s.status)} dot>{s.status}</StatusPill>
                          <div className="kpi-meta mono">{formatDurationMs(s.durationMs)}</div>
                        </td>
                        <td>
                          <div>{s.observedImpact}</div>
                          <div className="kpi-meta">{s.message}</div>
                        </td>
                        <td>
                          <div className="service-pills">
                            {s.status === 'RUNNING' && (
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                onClick={() => void onCancelOrCleanup(s.scenarioId, 'cancel')}
                              >
                                Cancel
                              </button>
                            )}
                            {!s.cleanupCompleted && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => void onCancelOrCleanup(s.scenarioId, 'cleanup')}
                              >
                                Cleanup
                              </button>
                            )}
                            {onNavigate && (
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                onClick={() => onNavigate('self-healing', linkedCase?.caseId)}
                              >
                                <span>Trace Healing</span>
                                <ArrowUpRight size={12} />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </GlassCard>

        <GlassCard title={`Pod Kill Experiment History (${experiments.length})`}>
          {experiments.length === 0 ? (
            <EmptyState title="No Phase 2 pod-kill experiments in engine memory" />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Experiment ID</th>
                    <th>Terminated Pod</th>
                    <th>Replacement</th>
                    <th>Status</th>
                    <th>Recovery &amp; Reroute</th>
                  </tr>
                </thead>
                <tbody>
                  {experiments.map((ex) => {
                    const linkedCase = findLinkedCaseForExperiment(ex);
                    return (
                      <tr key={ex.experimentId}>
                        <td className="mono">{ex.experimentId.slice(0, 12)}</td>
                        <td className="mono">{ex.terminatedPod ?? '—'}</td>
                        <td className="mono">{ex.replacementPod ?? '—'}</td>
                        <td>
                          <StatusPill tone={ex.recoverySuccessful ? 'ok' : statusTone(ex.status)} dot>
                            {ex.status}
                          </StatusPill>
                        </td>
                        <td>
                          <div className="service-pills">
                            <span className="mono">{formatDurationMs(ex.recoveryTimeMs)}</span>
                            {!['RECOVERED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(ex.status) && onCancelPhase2 && (
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                onClick={() => void onCancelPhase2(ex.experimentId)}
                              >
                                Cancel
                              </button>
                            )}
                            {onNavigate && (
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                onClick={() => onNavigate('self-healing', linkedCase?.caseId)}
                              >
                                <span>Trace</span>
                                <ArrowUpRight size={12} />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </GlassCard>
      </div>
    </div>
  );
}
