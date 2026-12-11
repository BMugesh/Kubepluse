import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { GlassCard, StatusPill } from './components/common/GlassCard';
import { FacetBackShard } from './components/glass/FacetBackShard';
import { FacetGlassBackdrop } from './components/glass/FacetGlassBackdrop';
import { FacetGlassDefinitionsView } from './components/glass/FacetGlassDefinitionsView';
import type { ShatterPhase } from './components/glass/FacetGlassStage';
import { Sidebar } from './components/layout/Sidebar';
import { TopBar } from './components/layout/TopBar';
import { useKubePulseData } from './hooks/useKubePulseData';
import { ChaosExperimentsPage } from './pages/ChaosExperimentsPage';
import { ClusterMonitoringPage } from './pages/ClusterMonitoringPage';
import { DocumentationPage } from './pages/DocumentationPage';
import { IncidentsPage } from './pages/IncidentsPage';
import { OverviewPage } from './pages/OverviewPage';
import { RecoveryHistoryPage } from './pages/RecoveryHistoryPage';
import { SelfHealingCenterPage } from './pages/SelfHealingCenterPage';
import { SettingsPage } from './pages/SettingsPage';
import { TelemetryAnalyticsPage } from './pages/TelemetryAnalyticsPage';
import { WorkloadsPage } from './pages/WorkloadsPage';
import type { NavPageId } from './types/kubepulse';

const PAGE_META: Record<NavPageId, { title: string; eyebrow: string; subtitle: string; group: string }> = {
  overview: {
    title: 'Healix Dashboard',
    eyebrow: 'Real-time Materialized Observability',
    subtitle: 'Detect failures, verify Kubernetes recovery, and explore cluster shards live.',
    group: 'Control Plane'
  },
  'self-healing': {
    title: 'Autonomous Self-Healing Center',
    eyebrow: 'DETECT -> UNDERSTAND -> DECIDE -> FIX -> VERIFY -> LEARN',
    subtitle: 'Operational command center for autonomous remediation and independent verification.',
    group: 'Control Plane'
  },
  cluster: {
    title: 'Cluster Monitoring',
    eyebrow: 'Cluster -> Namespace -> Workload -> Pod',
    subtitle: 'Live node capacities, container termination details, and Kubernetes event streams.',
    group: 'Control Plane'
  },
  workloads: {
    title: 'Workloads & Deployments',
    eyebrow: 'ReplicaSet & Probe Health',
    subtitle: 'Deployment replica availability and live application health probe status.',
    group: 'Control Plane'
  },
  incidents: {
    title: 'Incident Management',
    eyebrow: 'Disruption & Correlation Lifecycle',
    subtitle: 'Severity-filtered incident timeline with replacement pod and event evidence.',
    group: 'Operations'
  },
  chaos: {
    title: 'Chaos Experiments',
    eyebrow: 'Controlled Fault Injection',
    subtitle: 'Namespace-isolated chaos scenarios with RBAC protection and CNI capability checks.',
    group: 'Operations'
  },
  'recovery-history': {
    title: 'Recovery Audit History',
    eyebrow: 'Verified Remediation Ledger',
    subtitle: 'Before-and-after Kubernetes snapshots with strict independent verification.',
    group: 'Operations'
  },
  telemetry: {
    title: 'Telemetry & Analytics',
    eyebrow: 'metrics.k8s.io & Event Stream',
    subtitle: 'Observed CPU, memory, latency comparisons, and documented reliability formulas.',
    group: 'Operations'
  },
  settings: {
    title: 'Platform Settings & Policy',
    eyebrow: 'Policy Engine & Diagnostics',
    subtitle: 'Auto-Heal toggles, session operator token, and microservice diagnostics.',
    group: 'System'
  },
  docs: {
    title: 'Architecture & Documentation',
    eyebrow: 'Healix Technical Reference',
    subtitle: 'Six-stage healing pipeline, 11 failure categories, and least-privilege RBAC matrix.',
    group: 'System'
  }
};

export function App() {
  const [activePage, setActivePage] = useState<NavPageId>('overview');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [selectedNamespace, setSelectedNamespace] = useState<string>('ALL');
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [prefer2DTopology, setPrefer2DTopology] = useState(false);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
    return false;
  });
  const [pollIntervalMs, setPollIntervalMs] = useState<number>(10000);

  // Facet 3D glass shatter / fly-in transition state across all 10 pages
  const [shatterPhase, setShatterPhase] = useState<ShatterPhase>(() =>
    reducedMotion ? 'idle' : 'entering'
  );
  const [shatterToken, setShatterToken] = useState<number>(1);
  const [domTransitionState, setDomTransitionState] = useState<'idle' | 'shattering' | 'reassembling'>('idle');
  const [paperViewOpen, setPaperViewOpen] = useState(false);
  const navTimeoutRef = useRef<number | null>(null);

  const data = useKubePulseData(pollIntervalMs);

  useEffect(() => {
    document.documentElement.classList.toggle('reduced-motion', reducedMotion);
  }, [reducedMotion]);

  // Global cursor coordinate & subtle shard tilt CSS variables across all smoked-glass cards
  useEffect(() => {
    if (reducedMotion || typeof window === 'undefined') return;
    let raf = 0;
    let lastX = 0;
    let lastY = 0;
    const onMove = (e: PointerEvent) => {
      lastX = e.clientX;
      lastY = e.clientY;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const cards = document.querySelectorAll<HTMLElement>(
          '.glass-card, .kpi-card, .facet-hero-card, .stage-node'
        );
        cards.forEach((el) => {
          const rect = el.getBoundingClientRect();
          const lx = lastX - rect.left;
          const ly = lastY - rect.top;
          el.style.setProperty('--mx', `${lx}px`);
          el.style.setProperty('--my', `${ly}px`);
          const inside = lx >= 0 && lx <= rect.width && ly >= 0 && ly <= rect.height;
          if (inside && rect.width > 0 && rect.height > 0) {
            const nx = (lx / rect.width) * 2 - 1;
            const ny = (ly / rect.height) * 2 - 1;
            el.style.setProperty('--rx', `${(-ny * 2.2).toFixed(2)}deg`);
            el.style.setProperty('--ry', `${(nx * 2.2).toFixed(2)}deg`);
          } else {
            el.style.setProperty('--rx', '0deg');
            el.style.setProperty('--ry', '0deg');
          }
        });
      });
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [reducedMotion]);

  useEffect(() => {
    return () => {
      if (navTimeoutRef.current !== null) {
        window.clearTimeout(navTimeoutRef.current);
      }
    };
  }, []);

  const triggerPageTransition = useCallback(
    (nextPage: NavPageId, caseId?: string) => {
      if (caseId) setSelectedCaseId(caseId);
      setPaperViewOpen(false);

      if (nextPage === activePage) return;

      if (reducedMotion || prefer2DTopology || typeof navigator !== 'undefined' && navigator.userAgent.includes('jsdom')) {
        setActivePage(nextPage);
        if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
          window.scrollTo({ top: 0, behavior: 'auto' });
        }
        return;
      }

      if (navTimeoutRef.current !== null) {
        window.clearTimeout(navTimeoutRef.current);
      }

      // Shatter current glass shards briefly, swap page, then fly shards back in
      setShatterPhase('shattering');
      setShatterToken((t) => t + 1);
      setDomTransitionState('shattering');

      navTimeoutRef.current = window.setTimeout(() => {
        setActivePage(nextPage);
        if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
          window.scrollTo({ top: 0, behavior: 'auto' });
        }
        setShatterPhase('reassembling');
        setShatterToken((t) => t + 1);
        setDomTransitionState('reassembling');

        navTimeoutRef.current = window.setTimeout(() => {
          setShatterPhase('idle');
          setDomTransitionState('idle');
        }, 460);
      }, 240);
    },
    [activePage, reducedMotion, prefer2DTopology]
  );

  const handleOpenPaper = useCallback(() => {
    const isJsdom = typeof navigator !== 'undefined' && navigator.userAgent.includes('jsdom');
    if (reducedMotion || prefer2DTopology || isJsdom) {
      setPaperViewOpen(true);
      return;
    }
    setShatterPhase('shattering');
    setShatterToken((t) => t + 1);
    setDomTransitionState('shattering');
    window.setTimeout(() => {
      setPaperViewOpen(true);
    }, 280);
  }, [reducedMotion, prefer2DTopology]);

  const handleClosePaper = useCallback(() => {
    setPaperViewOpen(false);
    const isJsdom = typeof navigator !== 'undefined' && navigator.userAgent.includes('jsdom');
    if (reducedMotion || prefer2DTopology || isJsdom) {
      setShatterPhase('idle');
      setDomTransitionState('idle');
      return;
    }
    setShatterPhase('reassembling');
    setShatterToken((t) => t + 1);
    setDomTransitionState('reassembling');
    window.setTimeout(() => {
      setShatterPhase('idle');
      setDomTransitionState('idle');
    }, 680);
  }, [reducedMotion, prefer2DTopology]);

  const activeScenarios = data.scenarios.filter((s) => s.status === 'RUNNING');
  const activeExperiments = data.experiments.filter(
    (e) => !['RECOVERED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(e.status)
  );
  const runningChaosCount = activeScenarios.length + activeExperiments.length;
  const activeIncidentCount = data.incidents.filter((i) =>
    ['DETECTED', 'INVESTIGATING', 'RECOVERING'].includes(i.status)
  ).length;
  const openFailureCount = data.failures.filter((f) => f.status !== 'RESOLVED').length;
  const isStale = !data.socketConnected && data.staleSeconds > 15;
  const pageInfo = PAGE_META[activePage];

  return (
    <>
      <FacetGlassBackdrop
        pageTitle={pageInfo.title}
        pageEyebrow={pageInfo.eyebrow}
        pageSubtitle={pageInfo.subtitle}
        shatterPhase={shatterPhase}
        shatterToken={shatterToken}
        reducedMotion={reducedMotion}
        prefer2D={prefer2DTopology}
        sidebarOffsetPx={sidebarCollapsed ? 74 : 252}
        onShatterComplete={() => {
          if (shatterPhase === 'entering' || shatterPhase === 'reassembling') {
            setShatterPhase('idle');
            setDomTransitionState('idle');
          }
        }}
      />

      <FacetGlassDefinitionsView
        open={paperViewOpen}
        reducedMotion={reducedMotion}
        prefer2D={prefer2DTopology}
        onBack={handleClosePaper}
      />

      <div className={`kp-shell ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
        <Sidebar
          activePage={activePage}
          collapsed={sidebarCollapsed}
          mobileOpen={mobileMenuOpen}
          clusterName={data.clusterName}
          telemetryHealth={data.telemetryHealth}
          chaosOnline={Boolean(data.chaosHealth?.kubernetesConnected)}
          remediationOnline={Boolean(data.remediationHealth)}
          activeIncidentCount={activeIncidentCount}
          openFailureCount={openFailureCount}
          runningChaosCount={runningChaosCount}
          hasOperatorToken={Boolean(data.operatorToken)}
          onSelectPage={(page) => triggerPageTransition(page)}
          onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        <div className="kp-main-wrap">
          <TopBar
            pageTitle={pageInfo.title}
            breadcrumbTrail={['Healix', pageInfo.group, pageInfo.title]}
            clusterName={data.clusterName}
            clusterConnected={Boolean(data.telemetryHealth?.kubernetesConnected)}
            namespaces={data.namespaces}
            selectedNamespace={selectedNamespace}
            onSelectNamespace={setSelectedNamespace}
            socketConnected={data.socketConnected}
            lastUpdatedAt={data.lastUpdatedAt}
            staleSeconds={data.staleSeconds}
            refreshing={data.refreshing}
            onRefresh={() => void data.refreshAll()}
            onOpenMobileMenu={() => setMobileMenuOpen(true)}
            operatorToken={data.operatorToken}
            onChangeOperatorToken={data.setOperatorToken}
            pods={data.pods}
            deployments={data.deployments}
            failures={data.failures}
            incidents={data.incidents}
            remediations={data.remediations}
            telemetryHealth={data.telemetryHealth}
            onNavigate={triggerPageTransition}
          />

          <main className={`kp-content kp-page-stage ${domTransitionState}`}>
            {/* Live Control-Plane Service Health Bar + Floating 3D Back Shard on sub-pages */}
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                marginBottom: 14
              }}
            >
              <div className="service-pills">
                <StatusPill tone={data.telemetryHealth?.kubernetesConnected ? 'ok' : 'err'} dot>
                  Telemetry Hub: {data.telemetryHealth?.status ?? 'DOWN'}
                </StatusPill>
                <StatusPill tone={data.telemetryHealth?.mongoConnected ? 'ok' : 'warn'} dot>
                  MongoDB: {data.telemetryHealth?.mongoConnected ? 'CONNECTED' : 'DEGRADED'}
                </StatusPill>
                <button
                  type="button"
                  onClick={() => triggerPageTransition('chaos')}
                  style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}
                  title="Open Chaos Experiments"
                >
                  <StatusPill tone={data.chaosHealth?.kubernetesConnected ? 'ok' : 'err'} dot>
                    Chaos Engine: {data.chaosHealth?.status ?? 'OFFLINE'}
                  </StatusPill>
                </button>
                {(runningChaosCount > 0 || data.chaosHealth?.activeExperimentId) && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm pulse-active"
                    onClick={() => triggerPageTransition('chaos')}
                    title="Live chaos execution active — click to view Chaos Monitor"
                  >
                    <span>
                      Chaos Running:{' '}
                      {activeScenarios[0]?.type ?? activeExperiments[0]?.status ?? 'ACTIVE'}
                    </span>
                  </button>
                )}
                <StatusPill tone={data.remediationHealth ? 'ok' : 'err'} dot>
                  Remediation: {data.remediationHealth?.status ?? 'OFFLINE'}
                </StatusPill>
                {data.policy && (
                  <StatusPill tone={data.policy.autoHealEnabled ? 'info' : 'warn'}>
                    Auto-Heal: {data.policy.autoHealEnabled ? 'ON' : 'OFF'}
                  </StatusPill>
                )}
              </div>

              {activePage !== 'overview' && (
                <FacetBackShard
                  visible={true}
                  label="← Back"
                  reducedMotion={reducedMotion}
                  prefer2D={prefer2DTopology}
                  onClick={() => triggerPageTransition('overview')}
                />
              )}
            </div>

            {isStale && (
              <div className="banner warn">
                <span>
                  Stale data warning: Socket.IO telemetry stream disconnected ({data.staleSeconds}s since last update). Showing latest polled snapshot.
                </span>
              </div>
            )}

            {data.errorMsg && (
              <div className="banner err" role="alert">
                <span>{data.errorMsg}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  aria-label="Dismiss error message"
                  onClick={() => data.setErrorMsg(null)}
                >
                  <X size={14} />
                </button>
              </div>
            )}

            {data.actionFeedback && (
              <div className="banner ok" role="status">
                <span>{data.actionFeedback}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  aria-label="Dismiss notification"
                  onClick={() => data.setActionFeedback(null)}
                >
                  <X size={14} />
                </button>
              </div>
            )}

            {data.loading && !data.metrics ? (
              <GlassCard title="Connecting to Healix Control Plane">
                <div className="empty-state">
                  Loading live Kubernetes telemetry, failure intelligence, and self-healing state...
                </div>
              </GlassCard>
            ) : (
              <>
                {activePage === 'overview' && (
                  <OverviewPage
                    telemetryHealth={data.telemetryHealth}
                    nodes={data.nodes}
                    namespaces={data.namespaces}
                    deployments={data.deployments}
                    pods={data.pods}
                    resourceInfo={data.resourceInfo}
                    metrics={data.metrics}
                    incidents={data.incidents}
                    scenarios={data.scenarios}
                    experiments={data.experiments}
                    healingCases={data.healingCases}
                    activityFeed={data.activityFeed}
                    telemetryHistory={data.telemetryHistory}
                    prefer2DTopology={prefer2DTopology}
                    reducedMotion={reducedMotion}
                    onNavigate={triggerPageTransition}
                    onReadPaper={handleOpenPaper}
                  />
                )}

                {activePage === 'self-healing' && (
                  <SelfHealingCenterPage
                    cases={data.healingCases}
                    selectedCaseId={selectedCaseId}
                    onSelectCase={setSelectedCaseId}
                    policy={data.policy}
                    events={data.events}
                    appHealth={data.resourceInfo.appHealth ?? null}
                    busyActionId={data.busyActionId}
                    onTogglePolicy={(p) => void data.handleTogglePolicy(p)}
                    onManualRemediate={(f, s) => void data.handleManualRemediate(f, s)}
                  />
                )}

                {activePage === 'cluster' && (
                  <ClusterMonitoringPage
                    clusterName={data.clusterName}
                    nodes={data.nodes}
                    namespaces={data.namespaces}
                    deployments={data.deployments}
                    pods={data.pods}
                    podResources={data.resourceInfo.pods}
                    events={data.events}
                    selectedNamespace={selectedNamespace}
                    onSelectNamespace={setSelectedNamespace}
                  />
                )}

                {activePage === 'workloads' && (
                  <WorkloadsPage
                    deployments={data.deployments}
                    pods={data.pods}
                    namespaces={data.namespaces}
                    podResources={data.resourceInfo.pods}
                    appHealth={data.resourceInfo.appHealth ?? null}
                    selectedNamespace={selectedNamespace}
                  />
                )}

                {activePage === 'chaos' && (
                  <ChaosExperimentsPage
                    capabilities={data.capabilities}
                    scenarios={data.scenarios}
                    experiments={data.experiments}
                    chaosOnline={Boolean(data.chaosHealth?.kubernetesConnected)}
                    chaosHealth={data.chaosHealth}
                    operatorToken={data.operatorToken}
                    deployments={data.deployments}
                    pods={data.pods}
                    failures={data.failures}
                    incidents={data.incidents}
                    healingCases={data.healingCases}
                    policy={data.policy}
                    busyActionId={data.busyActionId}
                    onLaunchScenario={data.handleLaunchScenario}
                    onCancelOrCleanup={data.handleCancelOrCleanup}
                    onPhase2KillPod={data.handlePhase2KillPod}
                    onCancelPhase2={data.handleCancelPhase2Experiment}
                    onNavigate={triggerPageTransition}
                  />
                )}

                {activePage === 'incidents' && (
                  <IncidentsPage
                    incidents={data.incidents}
                    failures={data.failures}
                    selectedNamespace={selectedNamespace}
                    onNavigate={triggerPageTransition}
                  />
                )}

                {activePage === 'recovery-history' && (
                  <RecoveryHistoryPage
                    remediations={data.remediations}
                    selectedNamespace={selectedNamespace}
                    onNavigate={triggerPageTransition}
                  />
                )}

                {activePage === 'telemetry' && (
                  <TelemetryAnalyticsPage
                    metrics={data.metrics}
                    resourceInfo={data.resourceInfo}
                    telemetryHistory={data.telemetryHistory}
                    failures={data.failures}
                    incidents={data.incidents}
                    remediations={data.remediations}
                    scenarios={data.scenarios}
                    events={data.events}
                    selectedNamespace={selectedNamespace}
                  />
                )}

                {activePage === 'settings' && (
                  <SettingsPage
                    policy={data.policy}
                    telemetryHealth={data.telemetryHealth}
                    chaosHealth={data.chaosHealth}
                    remediationHealth={data.remediationHealth}
                    operatorToken={data.operatorToken}
                    onChangeOperatorToken={data.setOperatorToken}
                    onTogglePolicy={(p) => void data.handleTogglePolicy(p)}
                    prefer2DTopology={prefer2DTopology}
                    onTogglePrefer2D={setPrefer2DTopology}
                    reducedMotion={reducedMotion}
                    onToggleReducedMotion={setReducedMotion}
                    pollIntervalMs={pollIntervalMs}
                    onChangePollIntervalMs={setPollIntervalMs}
                  />
                )}

                {activePage === 'docs' && <DocumentationPage />}
              </>
            )}
          </main>
        </div>
      </div>
    </>
  );
}

export default App;
