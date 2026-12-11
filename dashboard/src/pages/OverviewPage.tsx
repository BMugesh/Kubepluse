import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Cpu,
  Flame,
  Layers,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wrench
} from 'lucide-react';
import { useState } from 'react';
import type {
  ActivityItem,
  ChaosScenarioRecord,
  ClusterNodeInfo,
  IncidentRecord,
  MonitoredDeployment,
  MonitoredPod,
  NamespaceSummary,
  NavPageId,
  Phase2ExperimentResult,
  ResourceSnapshotInfo,
  SelfHealingCase,
  TelemetryHealthData,
  TelemetryMetrics,
  TelemetrySample
} from '../types/kubepulse';
import { formatClockTime, formatDurationMs, formatRelativeTime, statusTone } from '../utils/formatters';
import { DonutChart, TelemetryAreaChart } from '../components/common/Charts';
import { EmptyState, GlassCard, StatusPill } from '../components/common/GlassCard';
import { KpiStrip } from '../components/KpiStrip';
import { ClusterTopologyHero } from '../components/topology/ClusterTopologyHero';

interface OverviewPageProps {
  telemetryHealth: TelemetryHealthData | null;
  nodes: ClusterNodeInfo[];
  namespaces: NamespaceSummary[];
  deployments: MonitoredDeployment[];
  pods: MonitoredPod[];
  resourceInfo: ResourceSnapshotInfo;
  metrics: TelemetryMetrics | null;
  incidents: IncidentRecord[];
  scenarios: ChaosScenarioRecord[];
  experiments: Phase2ExperimentResult[];
  healingCases: SelfHealingCase[];
  activityFeed: ActivityItem[];
  telemetryHistory: TelemetrySample[];
  prefer2DTopology: boolean;
  reducedMotion: boolean;
  onNavigate: (page: NavPageId, caseId?: string) => void;
  onReadPaper: () => void;
}

export function OverviewPage({
  telemetryHealth,
  nodes,
  namespaces,
  deployments,
  pods,
  resourceInfo,
  metrics,
  incidents,
  scenarios,
  experiments,
  healingCases,
  activityFeed,
  telemetryHistory,
  prefer2DTopology,
  reducedMotion,
  onNavigate,
  onReadPaper
}: OverviewPageProps) {
  const [resourceRange, setResourceRange] = useState<'15m' | '1h' | 'all'>('all');

  const k8sConnected = Boolean(telemetryHealth?.kubernetesConnected);
  const readyNodes = nodes.filter((n) => n.ready).length;
  const unreadyNodes = nodes.length - readyNodes;
  const readyPods = pods.filter((p) => p.ready).length;
  const healthyDeps = deployments.filter((d) => d.desiredReplicas > 0 && d.readyReplicas >= d.desiredReplicas).length;

  const runningChaos =
    scenarios.filter((s) => s.status === 'RUNNING').length +
    experiments.filter((e) => !['RECOVERED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(e.status)).length;
  const totalChaos = scenarios.length + experiments.length;

  const filteredSamples = telemetryHistory.filter((s) => {
    if (resourceRange === '15m') return Date.now() - s.tsMs <= 15 * 60_000;
    if (resourceRange === '1h') return Date.now() - s.tsMs <= 60 * 60_000;
    return true;
  });

  const latestCase = healingCases[0] ?? null;

  // Chaos outcome breakdown (honest counts)
  const chaosCompleted =
    scenarios.filter((s) => s.status === 'COMPLETED' && s.succeeded).length +
    experiments.filter((e) => e.recoverySuccessful).length;
  const chaosFailed =
    scenarios.filter((s) => s.status === 'FAILED').length +
    experiments.filter((e) => !e.recoverySuccessful && e.status !== 'RUNNING').length;
  const chaosCancelledOrOther = Math.max(0, totalChaos - chaosCompleted - chaosFailed);
  const latestScenario = scenarios[0] ?? null;

  // Incident timeline counts grouped chronologically by time slice
  const incidentTimelineSeries = incidents
    .slice(0, 14)
    .reverse()
    .map((inc) => ({
      label: formatClockTime(inc.detectionTimestamp),
      recoverySec: inc.observedRecoveryTimeMs !== null ? Number((inc.observedRecoveryTimeMs / 1000).toFixed(1)) : 0
    }));

  const stageOrder: Array<{ key: keyof SelfHealingCase['stages']; label: string }> = [
    { key: 'detect', label: 'Detect' },
    { key: 'understand', label: 'Understand' },
    { key: 'decide', label: 'Decide' },
    { key: 'fix', label: 'Fix' },
    { key: 'verify', label: 'Verify' },
    { key: 'learn', label: 'Learn' }
  ];

  return (
    <div className="stack-v">
      {/* Healix Control Plane Hero Card */}
      <section className="facet-hero-card animate-stagger" aria-label="Healix control plane hero">
        <div>
          <div className="facet-eyebrow">Real-time Kubernetes observability &amp; self-healing</div>
          <h2 className="facet-headline">Autonomous cluster healing.</h2>
          <p className="facet-subcopy">
            Detect failures, analyze Kubernetes telemetry, choose bounded remediation, verify recovery independently, and audit every outcome in real time.
          </p>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 10 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14 }}>
            <button
              type="button"
              className="facet-pill-cta"
              onClick={() => onNavigate('self-healing', latestCase?.caseId)}
            >
              <span>Open Self-Healing</span>
            </button>
            <button
              type="button"
              className="facet-link-cta"
              onClick={onReadPaper}
            >
              <span>How it works →</span>
            </button>
          </div>
          <div style={{ fontSize: '0.73rem', color: 'rgba(255, 255, 255, 0.42)' }}>
            DETECT → UNDERSTAND → DECIDE → FIX → VERIFY → LEARN
          </div>
        </div>
      </section>

      <div className="animate-stagger">
        <KpiStrip
          metrics={metrics}
          telemetryHistory={telemetryHistory}
          chaosCount={totalChaos}
          runningChaosCount={runningChaos}
          connected={k8sConnected}
          onNavigate={(p) => onNavigate(p)}
        />
      </div>

      <div className="mosaic-grid">
        {/* A. Cluster Health & 3D Topology Hero */}
        <div className="col-6 animate-stagger" style={{ animationDelay: '40ms' }}>
          <GlassCard
            title="Cluster Overview & Topology"
            subtitle={
              k8sConnected
                ? `${nodes[0]?.kubeletVersion ?? 'Kubernetes'} · ${readyNodes}/${nodes.length} Ready Nodes · ${namespaces.length} Namespaces`
                : 'Telemetry Hub disconnected from Kubernetes API'
            }
            icon={<Activity size={18} />}
            glow={k8sConnected ? (metrics && metrics.openFailureCount > 0 ? 'amber' : 'blue') : 'red'}
            actions={
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('cluster')}>
                <span>Cluster View</span>
                <ArrowRight size={13} />
              </button>
            }
          >
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 14 }}>
              <ClusterTopologyHero
                nodes={nodes}
                deployments={deployments}
                pods={pods}
                connected={k8sConnected}
                prefer2D={prefer2DTopology}
                reducedMotion={reducedMotion}
                onSelectNode={() => onNavigate('cluster')}
              />

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                  gap: 10
                }}
              >
                <div className="diff-box">
                  <div className="kpi-label">Nodes Ready</div>
                  <div className="kpi-value" style={{ fontSize: '1.1rem' }}>
                    {readyNodes}/{nodes.length}
                  </div>
                  <div className="kpi-meta">{unreadyNodes > 0 ? `${unreadyNodes} unavailable` : 'All ready'}</div>
                </div>
                <div className="diff-box">
                  <div className="kpi-label">Pods Ready</div>
                  <div className="kpi-value" style={{ fontSize: '1.1rem' }}>
                    {readyPods}/{pods.length}
                  </div>
                  <div className="kpi-meta">{pods.length - readyPods} unready</div>
                </div>
                <div className="diff-box">
                  <div className="kpi-label">Deployments</div>
                  <div className="kpi-value" style={{ fontSize: '1.1rem' }}>
                    {healthyDeps}/{deployments.length}
                  </div>
                  <div className="kpi-meta">Healthy</div>
                </div>
                <div className="diff-box">
                  <div className="kpi-label">App Probe</div>
                  <div className="kpi-value" style={{ fontSize: '1.05rem' }}>
                    {resourceInfo.appHealth
                      ? resourceInfo.appHealth.healthy
                        ? 'HTTP 200'
                        : `Err ${resourceInfo.appHealth.statusCode ?? 'Down'}`
                      : 'N/A'}
                  </div>
                  <div className="kpi-meta">victim-service</div>
                </div>
              </div>
            </div>
          </GlassCard>
        </div>

        {/* B. Resource Utilization */}
        <div className="col-6 animate-stagger" style={{ animationDelay: '80ms' }}>
          <GlassCard
            title="Resource Utilization"
            subtitle={
              resourceInfo.metricsServerAvailable
                ? 'Live CPU & Memory telemetry via Kubernetes metrics.k8s.io'
                : `Metrics Server unavailable${resourceInfo.lastError ? `: ${resourceInfo.lastError}` : ''}`
            }
            icon={<Cpu size={18} />}
            actions={
              <div className="segmented" role="group" aria-label="Resource chart window">
                {(['15m', '1h', 'all'] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    className={`segmented-btn ${resourceRange === r ? 'active' : ''}`}
                    onClick={() => setResourceRange(r)}
                  >
                    {r === 'all' ? 'Session' : r}
                  </button>
                ))}
              </div>
            }
          >
            {!resourceInfo.metricsServerAvailable ? (
              <EmptyState
                title="Kubernetes Metrics API Unavailable"
                detail="metrics-server is not reporting live pod/node CPU or memory usage. Healix never manufactures resource graphs."
              />
            ) : (
              <div className="stack-v" style={{ gap: 12 }}>
                <TelemetryAreaChart
                  labels={filteredSamples.map((s) => formatClockTime(s.tsMs))}
                  unit="%"
                  yMax={100}
                  series={[
                    { id: 'cpu', label: 'Cluster CPU %', color: '#398BFF', unit: '%', values: filteredSamples.map((s) => s.cpuPercent) },
                    { id: 'mem', label: 'Cluster Memory %', color: '#8B5CF6', unit: '%', values: filteredSamples.map((s) => s.memoryPercent) }
                  ]}
                  emptyTitle="Collecting live CPU & Memory telemetry samples..."
                  emptyDetail="Second data point arrives automatically on the next metrics poll interval."
                />
                {resourceInfo.pods.length > 0 && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8 }}>
                    {resourceInfo.pods.slice(0, 4).map((p) => (
                      <div key={`${p.namespace}/${p.podName}`} className="diff-box" style={{ padding: '8px 10px' }}>
                        <div className="mono" style={{ fontSize: '0.73rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {p.podName}
                        </div>
                        <div className="mono" style={{ fontSize: '0.78rem', color: 'var(--accent-blue)', fontWeight: 600 }}>
                          {p.cpuUsageMillicores}m CPU · {Math.round(p.memoryUsageBytes / (1024 * 1024))}Mi
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </GlassCard>
        </div>

        {/* E. Self-Healing Workflow Command Preview (DETECT -> UNDERSTAND -> DECIDE -> FIX -> VERIFY -> LEARN) */}
        <div className="col-8 animate-stagger" style={{ animationDelay: '120ms' }}>
          <GlassCard
            title="Autonomous Self-Healing Workflow"
            subtitle="DETECT → UNDERSTAND → DECIDE → FIX → VERIFY → LEARN"
            icon={<ShieldCheck size={18} />}
            glow={
              latestCase?.overallStatus === 'ACTIVE' || latestCase?.overallStatus === 'VERIFYING'
                ? 'blue'
                : latestCase?.overallStatus === 'FAILED' || latestCase?.overallStatus === 'ESCALATED'
                  ? 'red'
                  : 'none'
            }
            actions={
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onNavigate('self-healing', latestCase?.caseId)}
              >
                <span>Open Self-Healing Center</span>
                <ArrowRight size={13} />
              </button>
            }
          >
            {!latestCase ? (
              <EmptyState
                title="No Failures or Self-Healing Cases Recorded Yet"
                detail="All monitored workloads are operating cleanly. Launch a controlled chaos experiment to observe DETECT → UNDERSTAND → DECIDE → FIX → VERIFY → LEARN live."
              />
            ) : (
              <div className="stack-v" style={{ gap: 12 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <StatusPill tone={statusTone(latestCase.overallStatus)} dot>
                      {latestCase.overallStatus}
                    </StatusPill>
                    <strong style={{ fontSize: '0.9rem' }}>{latestCase.title}</strong>
                    <span className="mono" style={{ color: 'var(--text-secondary)' }}>
                      {latestCase.namespace}
                    </span>
                  </div>
                  <span className="mono" style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                    {formatRelativeTime(latestCase.detectedAt)}
                    {latestCase.durationMs !== null ? ` · Duration ${formatDurationMs(latestCase.durationMs)}` : ''}
                  </span>
                </div>

                <div className="pipeline-stepper">
                  {stageOrder.map(({ key, label }, index) => {
                    const st = latestCase.stages[key];
                    const isPulsing = st.state === 'in_progress' || st.state === 'awaiting_verification';
                    return (
                      <button
                        key={key}
                        type="button"
                        className={`stage-node state-${st.state} ${isPulsing ? 'pulse-active' : ''}`}
                        onClick={() => onNavigate('self-healing', latestCase.caseId)}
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
                            0{index + 1}
                          </span>
                        </div>
                        <div style={{ fontWeight: 600, fontSize: '0.82rem' }}>{label}</div>
                        <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', lineHeight: 1.3 }}>
                          {st.state.replace('_', ' ')}
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div
                  className={`banner ${
                    latestCase.overallStatus === 'RECOVERED'
                      ? 'ok'
                      : latestCase.overallStatus === 'FAILED' || latestCase.overallStatus === 'ESCALATED'
                        ? 'err'
                        : 'info'
                  }`}
                  style={{ marginBottom: 0 }}
                >
                  <span>
                    <strong>Latest Evidence:</strong> {latestCase.stages[latestCase.activeStage].summary}
                  </span>
                  <span className="mono" style={{ fontSize: '0.74rem' }}>
                    {latestCase.remediation?.strategy ?? latestCase.category}
                  </span>
                </div>
              </div>
            )}
          </GlassCard>
        </div>

        {/* C. Recent Activity Feed */}
        <div className="col-4 animate-stagger" style={{ animationDelay: '150ms' }}>
          <GlassCard
            title="Recent Activity"
            subtitle="Live detections, remediations & chaos"
            actions={
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate('telemetry')}>
                Events
              </button>
            }
          >
            {activityFeed.length === 0 ? (
              <EmptyState title="No recent activity yet" detail="Telemetry Hub events appear here in real time." />
            ) : (
              <div className="activity-timeline" style={{ maxHeight: 270, overflowY: 'auto', paddingRight: 4 }}>
                {activityFeed.slice(0, 8).map((item) => (
                  <div
                    key={item.id}
                    className="activity-entry"
                    style={{ cursor: 'pointer' }}
                    onClick={() => onNavigate(item.targetPage, item.targetCaseId)}
                  >
                    <span className={`activity-entry-dot ${item.tone}`} />
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ fontSize: '0.79rem', fontWeight: 600 }}>{item.title}</span>
                      <span className="mono" style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                        {formatClockTime(item.timestamp)}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>{item.detail}</div>
                  </div>
                ))}
              </div>
            )}
          </GlassCard>
        </div>

        {/* D. Namespace Health */}
        <div className="col-4 animate-stagger" style={{ animationDelay: '180ms' }}>
          <GlassCard
            title="Namespace Health"
            subtitle="Workload readiness distribution"
            actions={
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate('workloads')}>
                Workloads
              </button>
            }
          >
            {namespaces.length === 0 ? (
              <EmptyState title="No namespace telemetry available" />
            ) : (
              <div className="stack-v" style={{ gap: 11 }}>
                {namespaces
                  .slice()
                  .sort((a, b) => Number(b.monitored) - Number(a.monitored) || b.totalPods - a.totalPods)
                  .slice(0, 6)
                  .map((ns) => {
                    const pct = ns.totalPods > 0 ? Math.round((ns.readyPods / ns.totalPods) * 100) : 100;
                    const tone = ns.unhealthyPods > 0 ? (ns.readyPods === 0 ? 'err' : 'warn') : 'ok';
                    return (
                      <div key={ns.name}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', marginBottom: 4 }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <span className="mono">{ns.name}</span>
                            {ns.monitored && <StatusPill tone="info">monitored</StatusPill>}
                          </span>
                          <span className="mono" style={{ color: 'var(--text-secondary)' }}>
                            {ns.readyPods}/{ns.totalPods} ({pct}%)
                          </span>
                        </div>
                        <div className="progress-track">
                          <div className={`progress-fill ${tone}`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}
          </GlassCard>
        </div>

        {/* F. Incidents Timeline */}
        <div className="col-4 animate-stagger" style={{ animationDelay: '210ms' }}>
          <GlassCard
            title="Incidents Recovery Latency"
            subtitle="Observed recovery duration per incident"
            actions={
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate('incidents')}>
                All Incidents
              </button>
            }
          >
            <TelemetryAreaChart
              labels={incidentTimelineSeries.map((x) => x.label)}
              unit="s"
              height={185}
              series={[
                {
                  id: 'rec-sec',
                  label: 'Recovery Time (s)',
                  color: '#398BFF',
                  unit: 's',
                  values: incidentTimelineSeries.map((x) => x.recoverySec)
                }
              ]}
              emptyTitle="Fewer than 2 incidents recorded"
              emptyDetail="Observed incident recovery curves plot from persisted Telemetry Hub history."
            />
          </GlassCard>
        </div>

        {/* G. Chaos Engineering Summary & Recent Chaos Experiment */}
        <div className="col-4 animate-stagger" style={{ animationDelay: '240ms' }}>
          <GlassCard
            title="Chaos Engineering"
            subtitle="Controlled scenario outcomes"
            icon={<Flame size={17} />}
            actions={
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate('chaos')}>
                Control Deck
              </button>
            }
          >
            <DonutChart
              centerValue={String(totalChaos)}
              centerLabel="Total Runs"
              segments={[
                { label: 'Succeeded', value: chaosCompleted, color: '#36D67E' },
                { label: 'Failed', value: chaosFailed, color: '#F05252' },
                { label: 'Other / Active', value: chaosCancelledOrOther, color: '#F5B942' }
              ]}
            />
            {latestScenario && (
              <div className="diff-box" style={{ marginTop: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span className="mono" style={{ fontWeight: 600 }}>
                    {latestScenario.scenarioId}
                  </span>
                  <StatusPill tone={statusTone(latestScenario.status)} dot>{latestScenario.status}</StatusPill>
                </div>
                <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginTop: 4 }}>
                  {latestScenario.type} → {latestScenario.targetNamespace}/{latestScenario.targetResourceName ?? latestScenario.targetDeployment}
                </div>
                <div className="service-pills" style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => onNavigate('chaos')}
                  >
                    View in Chaos Deck →
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => onNavigate('self-healing', latestCase?.caseId)}
                  >
                    Trace Healing →
                  </button>
                </div>
              </div>
            )}
          </GlassCard>
        </div>
      </div>
    </div>
  );
}
