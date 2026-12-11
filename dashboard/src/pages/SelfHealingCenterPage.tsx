import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Layers,
  Play,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wrench
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { loadIncidentDetail } from '../services/api';
import type {
  AppHealthStatus,
  FailureRecord,
  HealingStageKey,
  IncidentRecord,
  NormalizedK8sEvent,
  PolicyConfigView,
  SelfHealingCase
} from '../types/kubepulse';
import { formatDateTime, formatDurationMs, formatRelativeTime, statusTone } from '../utils/formatters';
import {
  buildFailureAnalysisNotes,
  previewPolicyDecision,
  REMEDIATION_STRATEGIES
} from '../utils/healingPipeline';
import { ConfirmModal, EmptyState, GlassCard, StatusPill } from '../components/common/GlassCard';

interface SelfHealingCenterPageProps {
  cases: SelfHealingCase[];
  selectedCaseId: string | null;
  onSelectCase: (caseId: string) => void;
  policy: PolicyConfigView | null;
  events: NormalizedK8sEvent[];
  appHealth: AppHealthStatus | null;
  busyActionId: string | null;
  onTogglePolicy: (patch: { autoHealEnabled?: boolean; autoRollbackEnabled?: boolean }) => void;
  onManualRemediate: (failure: FailureRecord, strategy?: string) => void;
}

const STAGES: Array<{ key: HealingStageKey; num: string; label: string; desc: string }> = [
  { key: 'detect', num: '01', label: 'DETECT', desc: 'Signal & Failure Capture' },
  { key: 'understand', num: '02', label: 'UNDERSTAND', desc: 'Root-Cause & Context' },
  { key: 'decide', num: '03', label: 'DECIDE', desc: 'Policy & Strategy Gate' },
  { key: 'fix', num: '04', label: 'FIX', desc: 'Kubernetes Action' },
  { key: 'verify', num: '05', label: 'VERIFY', desc: 'Independent K8s Proof' },
  { key: 'learn', num: '06', label: 'LEARN', desc: 'Outcome & History' }
];

export function SelfHealingCenterPage({
  cases,
  selectedCaseId,
  onSelectCase,
  policy,
  events,
  appHealth,
  busyActionId,
  onTogglePolicy,
  onManualRemediate
}: SelfHealingCenterPageProps) {
  const [filterMode, setFilterMode] = useState<'ALL' | 'ACTIVE' | 'RECOVERED' | 'ESCALATED'>('ALL');
  const [selectedStage, setSelectedStage] = useState<HealingStageKey>('detect');
  const [incidentDetail, setIncidentDetail] = useState<{
    incident: IncidentRecord;
    events: NormalizedK8sEvent[];
  } | null>(null);
  const [overrideStrategy, setOverrideStrategy] = useState<string>('');
  const [confirmOpen, setConfirmOpen] = useState(false);

  const filteredCases = useMemo(() => {
    return cases.filter((c) => {
      if (filterMode === 'ACTIVE') return c.overallStatus === 'ACTIVE' || c.overallStatus === 'VERIFYING';
      if (filterMode === 'RECOVERED') return c.overallStatus === 'RECOVERED';
      if (filterMode === 'ESCALATED') return c.overallStatus === 'ESCALATED' || c.overallStatus === 'FAILED';
      return true;
    });
  }, [cases, filterMode]);

  const activeCase = useMemo(() => {
    if (selectedCaseId) {
      const found = cases.find((c) => c.caseId === selectedCaseId);
      if (found) return found;
    }
    return filteredCases[0] ?? cases[0] ?? null;
  }, [cases, filteredCases, selectedCaseId]);

  useEffect(() => {
    if (activeCase) {
      setSelectedStage(activeCase.activeStage);
    }
  }, [activeCase?.caseId, activeCase?.activeStage]);

  useEffect(() => {
    const incId = activeCase?.incident?.incidentId;
    if (!incId) {
      setIncidentDetail(null);
      return;
    }
    let cancelled = false;
    void loadIncidentDetail(incId)
      .then((res) => {
        if (!cancelled) setIncidentDetail(res);
      })
      .catch(() => {
        if (!cancelled) setIncidentDetail(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeCase?.incident?.incidentId]);

  const correlatedEvents = useMemo(() => {
    if (!activeCase) return [];
    if (incidentDetail && incidentDetail.events.length > 0) return incidentDetail.events;
    return events.filter(
      (ev) =>
        ev.namespace === activeCase.namespace &&
        (ev.involvedObjectName === activeCase.resourceName ||
          (activeCase.deploymentName && ev.involvedObjectName.startsWith(activeCase.deploymentName)) ||
          (activeCase.incident?.incidentId && ev.relatedIncidentId === activeCase.incident.incidentId))
    );
  }, [activeCase, incidentDetail, events]);

  const analysis = useMemo(
    () => (activeCase ? buildFailureAnalysisNotes(activeCase.failure, activeCase.incident) : null),
    [activeCase]
  );

  const policyPreview = useMemo(
    () =>
      activeCase
        ? previewPolicyDecision(activeCase.failure, activeCase.incident, policy)
        : null,
    [activeCase, policy]
  );

  const activeIncidentRecord = incidentDetail?.incident ?? activeCase?.incident ?? null;
  const activeStageData = activeCase ? activeCase.stages[selectedStage] : null;

  return (
    <div className="stack-v">
      {/* Policy Control Header */}
      <GlassCard
        title="Autonomous Self-Healing Policy Engine"
        subtitle="Real-time Remediation Engine guardrails, bounded retries & anti-loop enforcement"
        icon={<ShieldCheck size={18} />}
        glow="blue"
        actions={
          policy ? (
            <>
              <button
                type="button"
                className={`btn btn-sm ${policy.autoHealEnabled ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => onTogglePolicy({ autoHealEnabled: !policy.autoHealEnabled })}
              >
                Auto-Heal: {policy.autoHealEnabled ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${policy.autoRollbackEnabled ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => onTogglePolicy({ autoRollbackEnabled: !policy.autoRollbackEnabled })}
              >
                Auto-Rollback: {policy.autoRollbackEnabled ? 'ON' : 'OFF'}
              </button>
              <StatusPill tone="info">
                Max Retries: {policy.maxRetriesPerResource} · Cooldown: {Math.round(policy.cooldownMs / 1000)}s
              </StatusPill>
            </>
          ) : (
            <StatusPill tone="err">Remediation Engine Offline</StatusPill>
          )
        }
      >
        {policy ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: '0.77rem', color: 'var(--text-secondary)' }}>
            <span>
              Allowed Namespaces: <code>{policy.allowedNamespaces.join(', ')}</code>
            </span>
            <span>
              Protected Control Plane: <code>{policy.protectedDeployments.join(', ')}</code>
            </span>
            <span>
              Verification Timeout: <code>{Math.round(policy.verificationTimeoutMs / 1000)}s</code>
            </span>
          </div>
        ) : (
          <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
            Connect Remediation Engine (:8083) to control autonomous healing policies or trigger manual remediations.
          </div>
        )}
      </GlassCard>

      {/* Main Split Command Center */}
      <div className="sh-command-grid">
        {/* Case Selector Rail */}
        <GlassCard
          title={`Self-Healing Cases (${filteredCases.length})`}
          subtitle="Select an incident or failure to inspect all 6 stages"
          actions={
            <div className="segmented" role="group" aria-label="Filter self-healing cases">
              {(['ALL', 'ACTIVE', 'RECOVERED', 'ESCALATED'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={`segmented-btn ${filterMode === mode ? 'active' : ''}`}
                  onClick={() => setFilterMode(mode)}
                >
                  {mode === 'ALL' ? 'All' : mode === 'ACTIVE' ? 'Open' : mode === 'RECOVERED' ? 'Fixed' : 'Esc'}
                </button>
              ))}
            </div>
          }
        >
          {filteredCases.length === 0 ? (
            <EmptyState
              title="No matching cases"
              detail="No failures or incidents recorded for the selected filter."
            />
          ) : (
            <div className="sh-case-list">
              {filteredCases.map((c) => {
                const isSelected = activeCase?.caseId === c.caseId;
                return (
                  <button
                    key={c.caseId}
                    type="button"
                    className={`sh-case-item ${isSelected ? 'active' : ''}`}
                    onClick={() => onSelectCase(c.caseId)}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <StatusPill tone={statusTone(c.overallStatus)} dot>
                        {c.overallStatus}
                      </StatusPill>
                      <span className="mono" style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                        {formatRelativeTime(c.detectedAt)}
                      </span>
                    </div>
                    <div style={{ fontWeight: 600, fontSize: '0.82rem' }}>{c.category}</div>
                    <div className="mono" style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                      {c.namespace}/{c.resourceName}
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                      <span>Stage: {c.activeStage.toUpperCase()}</span>
                      {c.durationMs !== null && <span>{formatDurationMs(c.durationMs)}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </GlassCard>

        {/* Interactive 6-Stage Command Canvas */}
        {!activeCase ? (
          <GlassCard title="6-Stage Self-Healing Pipeline" glow="blue">
            <EmptyState
              title="No Failure or Incident Selected"
              detail="Healix monitors pods, deployments, nodes, and HTTP health probes continuously. Inject a controlled chaos test or wait for a real anomaly to walk through DETECT → UNDERSTAND → DECIDE → FIX → VERIFY → LEARN."
            />
          </GlassCard>
        ) : (
          <div className="stack-v">
            <GlassCard
              title={activeCase.title}
              subtitle={`Case ID: ${activeCase.caseId} · Namespace: ${activeCase.namespace} · Detected: ${formatDateTime(activeCase.detectedAt)}`}
              glow={
                activeCase.overallStatus === 'RECOVERED'
                  ? 'green'
                  : activeCase.overallStatus === 'FAILED' || activeCase.overallStatus === 'ESCALATED'
                    ? 'red'
                    : 'blue'
              }
              actions={
                <>
                  <StatusPill tone={statusTone(activeCase.severity)}>{activeCase.severity}</StatusPill>
                  <StatusPill tone={statusTone(activeCase.overallStatus)} dot>
                    {activeCase.overallStatus}
                  </StatusPill>
                  {activeCase.failure && activeCase.failure.status !== 'RESOLVED' && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={!policy || busyActionId === activeCase.failure.failureId}
                      onClick={() => setConfirmOpen(true)}
                    >
                      <Play size={13} />
                      <span>
                        {busyActionId === activeCase.failure.failureId ? 'Remediating...' : 'Manual Remediate'}
                      </span>
                    </button>
                  )}
                </>
              }
            >
              {/* 6-Stage Interactive Stepper */}
              <div className="pipeline-stepper" role="tablist" aria-label="Self-healing workflow stages">
                {STAGES.map(({ key, num, label, desc }) => {
                  const st = activeCase.stages[key];
                  const isSel = selectedStage === key;
                  const isPulsing = st.state === 'in_progress' || st.state === 'awaiting_verification';
                  return (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={isSel}
                      className={`stage-node state-${st.state} ${isSel ? 'selected' : ''} ${isPulsing ? 'pulse-active' : ''}`}
                      onClick={() => setSelectedStage(key)}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <span className="stage-icon-ring" aria-hidden="true">
                          {key === 'detect' && <ShieldAlert size={15} />}
                          {key === 'understand' && <Sparkles size={15} />}
                          {key === 'decide' && <Layers size={15} />}
                          {key === 'fix' && <Wrench size={15} />}
                          {key === 'verify' && <CheckCircle2 size={15} />}
                          {key === 'learn' && <Activity size={15} />}
                        </span>
                        <span className="mono" style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                          {num}
                        </span>
                      </div>
                      <div style={{ fontWeight: 700, fontSize: '0.81rem', letterSpacing: '0.02em' }}>{label}</div>
                      <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>{desc}</div>
                      <StatusPill
                        tone={
                          st.state === 'completed'
                            ? 'ok'
                            : st.state === 'failed'
                              ? 'err'
                              : st.state === 'awaiting_verification' || st.state === 'skipped'
                                ? 'warn'
                                : st.state === 'in_progress'
                                  ? 'info'
                                  : 'neutral'
                        }
                      >
                        {st.state.replace('_', ' ')}
                      </StatusPill>
                    </button>
                  );
                })}
              </div>

              {/* Active Stage Banner */}
              {activeStageData && (
                <div
                  className={`banner ${
                    activeStageData.state === 'completed'
                      ? 'ok'
                      : activeStageData.state === 'failed'
                        ? 'err'
                        : activeStageData.state === 'awaiting_verification' || activeStageData.state === 'skipped'
                          ? 'warn'
                          : 'info'
                  }`}
                  style={{ marginTop: 14, marginBottom: 0 }}
                >
                  <div>
                    <strong>Stage {activeStageData.title}:</strong> {activeStageData.summary}
                  </div>
                  {activeStageData.timestamp && (
                    <span className="mono" style={{ fontSize: '0.73rem', whiteSpace: 'nowrap' }}>
                      {formatDateTime(activeStageData.timestamp)}
                    </span>
                  )}
                </div>
              )}
            </GlassCard>

            {/* Stage-Specific Deep Evidence Panel */}
            <GlassCard
              title={`Stage Evidence — ${selectedStage.toUpperCase()}`}
              subtitle="Live Kubernetes API, Telemetry Hub, and Remediation Engine verification artifacts"
              icon={<Clock size={17} />}
            >
              {selectedStage === 'detect' && (
                <div className="stack-v" style={{ gap: 14 }}>
                  <div className="grid-3">
                    <div className="diff-box">
                      <div className="kpi-label">Failure Category</div>
                      <div className="mono" style={{ fontWeight: 600, marginTop: 4 }}>{activeCase.category}</div>
                    </div>
                    <div className="diff-box">
                      <div className="kpi-label">Affected Target</div>
                      <div className="mono" style={{ fontWeight: 600, marginTop: 4 }}>
                        {activeCase.resourceKind}/{activeCase.resourceName}
                      </div>
                      <div className="kpi-meta">ns: {activeCase.namespace}</div>
                    </div>
                    <div className="diff-box">
                      <div className="kpi-label">Detection Latency</div>
                      <div className="mono" style={{ fontWeight: 600, marginTop: 4 }}>
                        {activeCase.failure?.detectionLatencyMs !== null && activeCase.failure?.detectionLatencyMs !== undefined
                          ? `${activeCase.failure.detectionLatencyMs} ms`
                          : 'Watch instant'}
                      </div>
                      <div className="kpi-meta">
                        Occurrences: {activeCase.failure?.occurrenceCount ?? 1}
                      </div>
                    </div>
                  </div>

                  {activeCase.failure?.telemetry && Object.keys(activeCase.failure.telemetry).length > 0 && (
                    <div>
                      <div className="kpi-label" style={{ marginBottom: 6 }}>Supporting Kubernetes Telemetry Payload</div>
                      <pre
                        className="diff-box mono"
                        style={{ margin: 0, overflowX: 'auto', fontSize: '0.75rem', color: '#bfdbfe' }}
                      >
                        {JSON.stringify(activeCase.failure.telemetry, null, 2)}
                      </pre>
                    </div>
                  )}

                  <div>
                    <div className="kpi-label" style={{ marginBottom: 6 }}>
                      Supporting Kubernetes Events ({correlatedEvents.length})
                    </div>
                    {correlatedEvents.length === 0 ? (
                      <EmptyState title="No Kubernetes events correlated for this resource yet" />
                    ) : (
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th>Time</th>
                              <th>Type</th>
                              <th>Reason</th>
                              <th>Object</th>
                              <th>Message</th>
                            </tr>
                          </thead>
                          <tbody>
                            {correlatedEvents.slice(0, 8).map((ev) => (
                              <tr key={ev.eventId}>
                                <td className="mono">{formatDateTime(ev.sourceTimestamp ?? ev.observedTimestamp)}</td>
                                <td>
                                  <StatusPill tone={ev.eventType === 'Warning' ? 'warn' : 'info'}>
                                    {ev.eventType}
                                  </StatusPill>
                                </td>
                                <td className="mono">{ev.reason}</td>
                                <td className="mono">{ev.involvedObjectKind}/{ev.involvedObjectName}</td>
                                <td>{ev.message}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {selectedStage === 'understand' && analysis && (
                <div className="stack-v" style={{ gap: 14 }}>
                  <div className="banner info" style={{ marginBottom: 0 }}>
                    <span>
                      <strong>Failure Analysis:</strong> {analysis.summary}
                    </span>
                    <StatusPill tone="violet">Deterministic Classifier</StatusPill>
                  </div>

                  {analysis.signals.length > 0 && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 10 }}>
                      {analysis.signals.map((sig) => (
                        <div key={sig.label} className="diff-box">
                          <div className="kpi-label">{sig.label}</div>
                          <div className="mono" style={{ fontWeight: 600, marginTop: 4 }}>{sig.value}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  {activeCase.relatedScenario && (
                    <div className="diff-box">
                      <div className="kpi-label">Correlated Chaos Scenario</div>
                      <div style={{ marginTop: 4, fontSize: '0.82rem' }}>
                        <span className="mono">{activeCase.relatedScenario.scenarioId}</span> ·{' '}
                        <strong>{activeCase.relatedScenario.type}</strong> — {activeCase.relatedScenario.observedImpact}
                      </div>
                    </div>
                  )}

                  {activeIncidentRecord?.timeline && activeIncidentRecord.timeline.length > 0 && (
                    <div>
                      <div className="kpi-label" style={{ marginBottom: 8 }}>Incident State Machine Timeline</div>
                      <div className="activity-timeline">
                        {activeIncidentRecord.timeline.map((entry, idx) => (
                          <div key={`${entry.timestamp}-${idx}`} className="activity-entry">
                            <span className={`activity-entry-dot ${statusTone(entry.status) === 'neutral' ? 'info' : statusTone(entry.status) === 'violet' ? 'info' : statusTone(entry.status) as 'ok' | 'warn' | 'err' | 'info'}`} />
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                              <strong style={{ fontSize: '0.8rem' }}>{entry.status}</strong>
                              <span className="mono" style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                                {formatDateTime(entry.timestamp)}
                              </span>
                            </div>
                            <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>{entry.note}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {selectedStage === 'decide' && policyPreview && (
                <div className="stack-v" style={{ gap: 14 }}>
                  <div className="grid-2">
                    <div className="diff-box">
                      <div className="kpi-label">Selected Strategy</div>
                      <div className="mono" style={{ fontSize: '0.95rem', fontWeight: 700, marginTop: 4, color: 'var(--accent-blue)' }}>
                        {activeCase.remediation?.strategy ?? policyPreview.strategy}
                      </div>
                      <div className="kpi-meta" style={{ marginTop: 4 }}>
                        {activeCase.remediation
                          ? `Triggered ${activeCase.remediation.triggeredBy} at ${formatDateTime(activeCase.remediation.startedAt)}`
                          : 'Policy preview (awaiting remediation trigger)'}
                      </div>
                    </div>
                    <div className="diff-box">
                      <div className="kpi-label">Decision Rationale</div>
                      <div style={{ fontSize: '0.81rem', marginTop: 4 }}>
                        {activeCase.remediation?.message ?? policyPreview.reason}
                      </div>
                    </div>
                  </div>

                  <div>
                    <div className="kpi-label" style={{ marginBottom: 8 }}>Safety Boundary Checks</div>
                    <div className="grid-3">
                      {policyPreview.safetyChecks.map((chk) => (
                        <div key={chk.label} className="diff-box">
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                            <strong style={{ fontSize: '0.79rem' }}>{chk.label}</strong>
                            <StatusPill tone={chk.passed ? 'ok' : 'warn'}>{chk.passed ? 'PASS' : 'GATE'}</StatusPill>
                          </div>
                          <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginTop: 6 }}>
                            {chk.detail}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="kpi-label" style={{ marginBottom: 6 }}>Alternative Policy Strategies</div>
                    <div className="service-pills">
                      {policyPreview.alternatives.map((alt) => (
                        <StatusPill key={alt} tone="neutral">{alt}</StatusPill>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {selectedStage === 'fix' && (
                <div className="stack-v" style={{ gap: 14 }}>
                  {!activeCase.remediation ? (
                    <EmptyState
                      title="No Remediation Execution Recorded"
                      detail={
                        activeCase.incident
                          ? `Kubernetes ReplicaSet/Controller handled this incident directly (${activeCase.incident.status}).`
                          : 'Remediation Engine has not executed an action for this failure yet. Use Manual Remediate if intervention is required.'
                      }
                    />
                  ) : (
                    <>
                      <div className="grid-3">
                        <div className="diff-box">
                          <div className="kpi-label">Executed Action</div>
                          <div className="mono" style={{ fontWeight: 700, marginTop: 4 }}>
                            {activeCase.remediation.strategy}
                          </div>
                          <div className="kpi-meta">
                            Target: {activeCase.remediation.targetKind}/{activeCase.remediation.targetName}
                          </div>
                        </div>
                        <div className="diff-box">
                          <div className="kpi-label">Execution Status</div>
                          <div style={{ marginTop: 4 }}>
                            <StatusPill tone={statusTone(activeCase.remediation.status)} dot>
                              {activeCase.remediation.status}
                            </StatusPill>
                          </div>
                          <div className="kpi-meta" style={{ marginTop: 4 }}>
                            Attempt {activeCase.remediation.attemptNumber}/{activeCase.remediation.maxAttempts} ·{' '}
                            {activeCase.remediation.loopPrevented ? 'Anti-loop triggered' : 'Within budget'}
                          </div>
                        </div>
                        <div className="diff-box">
                          <div className="kpi-label">Execution Duration</div>
                          <div className="mono" style={{ fontWeight: 700, marginTop: 4 }}>
                            {formatDurationMs(activeCase.remediation.durationMs)}
                          </div>
                          <div className="kpi-meta">Started: {formatDateTime(activeCase.remediation.startedAt)}</div>
                        </div>
                      </div>
                      <div className="diff-box">
                        <div className="kpi-label">Kubernetes API Execution Evidence</div>
                        <div style={{ marginTop: 6, fontSize: '0.82rem' }}>{activeCase.remediation.message}</div>
                      </div>
                    </>
                  )}
                </div>
              )}

              {selectedStage === 'verify' && (
                <div className="stack-v" style={{ gap: 14 }}>
                  <div
                    className={`banner ${
                      activeCase.overallStatus === 'RECOVERED'
                        ? 'ok'
                        : activeCase.overallStatus === 'FAILED' || activeCase.overallStatus === 'ESCALATED'
                          ? 'err'
                          : 'warn'
                    }`}
                    style={{ marginBottom: 0 }}
                  >
                    <span>
                      <strong>Independent Verification Result:</strong> {activeCase.stages.verify.summary}
                    </span>
                    <StatusPill tone={statusTone(activeCase.overallStatus)}>
                      {activeCase.overallStatus === 'RECOVERED' ? 'VERIFIED' : activeCase.overallStatus}
                    </StatusPill>
                  </div>

                  {activeCase.remediation?.beforeState || activeCase.remediation?.afterState ? (
                    <div className="diff-grid">
                      <div className="diff-box before">
                        <div className="kpi-label">Before Remediation Snapshot</div>
                        {activeCase.remediation.beforeState ? (
                          <div className="stack-v" style={{ gap: 4, marginTop: 8, fontSize: '0.78rem' }}>
                            <div>Ready: <strong className="mono">{String(activeCase.remediation.beforeState.ready)}</strong></div>
                            <div>Exists: <strong className="mono">{String(activeCase.remediation.beforeState.exists)}</strong></div>
                            {activeCase.remediation.beforeState.desiredReplicas !== undefined && (
                              <div>
                                Replicas: <strong className="mono">
                                  {activeCase.remediation.beforeState.readyReplicas ?? 0}/
                                  {activeCase.remediation.beforeState.desiredReplicas ?? 0}
                                </strong>
                              </div>
                            )}
                            <div style={{ color: 'var(--text-secondary)' }}>{activeCase.remediation.beforeState.detail}</div>
                          </div>
                        ) : (
                          <div className="kpi-meta" style={{ marginTop: 6 }}>Not captured</div>
                        )}
                      </div>

                      <div
                        className={`diff-box ${
                          activeCase.remediation.afterState?.ready ? 'after-ok' : 'after-err'
                        }`}
                      >
                        <div className="kpi-label">After Independent Verification</div>
                        {activeCase.remediation.afterState ? (
                          <div className="stack-v" style={{ gap: 4, marginTop: 8, fontSize: '0.78rem' }}>
                            <div>Ready: <strong className="mono">{String(activeCase.remediation.afterState.ready)}</strong></div>
                            <div>Exists: <strong className="mono">{String(activeCase.remediation.afterState.exists)}</strong></div>
                            {activeCase.remediation.afterState.desiredReplicas !== undefined && (
                              <div>
                                Replicas: <strong className="mono">
                                  {activeCase.remediation.afterState.readyReplicas ?? 0}/
                                  {activeCase.remediation.afterState.desiredReplicas ?? 0}
                                </strong>
                              </div>
                            )}
                            <div style={{ color: 'var(--text-secondary)' }}>{activeCase.remediation.afterState.detail}</div>
                          </div>
                        ) : (
                          <div className="kpi-meta" style={{ marginTop: 6 }}>Awaiting verification snapshot</div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="grid-2">
                      <div className="diff-box">
                        <div className="kpi-label">Incident Replacement Verification</div>
                        <div style={{ marginTop: 6, fontSize: '0.8rem' }}>
                          Original: <span className="mono">{activeIncidentRecord?.originalPodName ?? '—'}</span>
                          <ArrowRight size={12} style={{ margin: '0 6px' }} />
                          Replacement: <span className="mono">{activeIncidentRecord?.replacementPodName ?? 'Pending'}</span>
                        </div>
                      </div>
                      <div className="diff-box">
                        <div className="kpi-label">Live Application Health Probe</div>
                        <div style={{ marginTop: 6, fontSize: '0.8rem' }}>
                          {appHealth
                            ? `${appHealth.healthy ? 'Healthy' : 'Failing'} (${appHealth.detail})`
                            : 'Probe URL not configured or warming up'}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {selectedStage === 'learn' && analysis && (
                <div className="stack-v" style={{ gap: 14 }}>
                  <div className="grid-3">
                    <div className="diff-box">
                      <div className="kpi-label">Final Outcome</div>
                      <div style={{ marginTop: 4 }}>
                        <StatusPill tone={statusTone(activeCase.overallStatus)} dot>
                          {activeCase.overallStatus}
                        </StatusPill>
                      </div>
                    </div>
                    <div className="diff-box">
                      <div className="kpi-label">Observed Recovery Duration</div>
                      <div className="mono" style={{ fontWeight: 700, marginTop: 4 }}>
                        {formatDurationMs(activeCase.durationMs)}
                      </div>
                    </div>
                    <div className="diff-box">
                      <div className="kpi-label">Failure Recurrence</div>
                      <div className="mono" style={{ fontWeight: 700, marginTop: 4 }}>
                        {activeCase.failure?.occurrenceCount ?? 1} observation(s)
                      </div>
                      <div className="kpi-meta">
                        Retry attempts: {activeCase.remediation?.attemptNumber ?? 0}
                      </div>
                    </div>
                  </div>

                  <div className="diff-box">
                    <div className="kpi-label">Policy-Backed Operational Guidance</div>
                    <div style={{ marginTop: 6, fontSize: '0.82rem', color: 'var(--text)' }}>
                      {analysis.recommendation}
                    </div>
                  </div>
                </div>
              )}
            </GlassCard>
          </div>
        )}
      </div>

      {/* Manual Remediation Confirmation Modal */}
      <ConfirmModal
        open={confirmOpen}
        title="Confirm Manual Kubernetes Remediation"
        description={
          activeCase?.failure
            ? `Trigger controlled remediation for ${activeCase.failure.category} on ${activeCase.failure.namespace}/${activeCase.failure.resourceName}.`
            : ''
        }
        confirmLabel="Execute Remediation"
        danger={false}
        busy={Boolean(activeCase?.failure && busyActionId === activeCase.failure.failureId)}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          if (activeCase?.failure) {
            onManualRemediate(activeCase.failure, overrideStrategy || undefined);
            setConfirmOpen(false);
          }
        }}
      >
        <label className="field">
          Remediation Strategy (leave Auto to use Policy Engine decision)
          <select value={overrideStrategy} onChange={(e) => setOverrideStrategy(e.target.value)}>
            <option value="">Auto (Policy Engine Selected)</option>
            {REMEDIATION_STRATEGIES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <div className="banner warn" style={{ marginTop: 10, marginBottom: 0 }}>
          <AlertTriangle size={15} />
          <span>
            Kubernetes mutations are audited in MongoDB and independently verified before recovery is claimed.
          </span>
        </div>
      </ConfirmModal>
    </div>
  );
}
