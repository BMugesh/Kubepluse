import {
  Bell,
  Box,
  ChevronRight,
  KeyRound,
  Menu,
  RefreshCw,
  Search,
  Wifi,
  WifiOff
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  FailureRecord,
  IncidentRecord,
  MonitoredDeployment,
  MonitoredPod,
  NamespaceSummary,
  NavPageId,
  RemediationExecution,
  TelemetryHealthData
} from '../../types/kubepulse';
import { formatClockTime } from '../../utils/formatters';

interface SearchEntry {
  id: string;
  kind: 'Pod' | 'Deployment' | 'Failure' | 'Incident' | 'Remediation';
  title: string;
  subtitle: string;
  page: NavPageId;
  caseId?: string;
}

interface TopBarProps {
  pageTitle: string;
  breadcrumbTrail: string[];
  clusterName: string;
  clusterConnected: boolean;
  namespaces: NamespaceSummary[];
  selectedNamespace: string;
  onSelectNamespace: (ns: string) => void;
  socketConnected: boolean;
  lastUpdatedAt: number | null;
  staleSeconds: number;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenMobileMenu: () => void;
  operatorToken: string;
  onChangeOperatorToken: (token: string) => void;
  pods: MonitoredPod[];
  deployments: MonitoredDeployment[];
  failures: FailureRecord[];
  incidents: IncidentRecord[];
  remediations: RemediationExecution[];
  telemetryHealth: TelemetryHealthData | null;
  onNavigate: (page: NavPageId, caseId?: string) => void;
}

export function TopBar({
  pageTitle,
  breadcrumbTrail,
  clusterName,
  clusterConnected,
  namespaces,
  selectedNamespace,
  onSelectNamespace,
  socketConnected,
  lastUpdatedAt,
  staleSeconds,
  refreshing,
  onRefresh,
  onOpenMobileMenu,
  operatorToken,
  onChangeOperatorToken,
  pods,
  deployments,
  failures,
  incidents,
  remediations,
  telemetryHealth,
  onNavigate
}: TopBarProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [tokenOpen, setTokenOpen] = useState(false);

  const searchResults = useMemo<SearchEntry[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const results: SearchEntry[] = [];

    for (const pod of pods) {
      if (pod.name.toLowerCase().includes(q) || pod.namespace.toLowerCase().includes(q) || pod.state.toLowerCase().includes(q)) {
        results.push({
          id: `pod-${pod.podUid}`,
          kind: 'Pod',
          title: pod.name,
          subtitle: `${pod.namespace} · ${pod.state} · restarts=${pod.restartCount}`,
          page: 'cluster'
        });
      }
    }
    for (const dep of deployments) {
      if (dep.name.toLowerCase().includes(q) || dep.namespace.toLowerCase().includes(q)) {
        results.push({
          id: `dep-${dep.namespace}-${dep.name}`,
          kind: 'Deployment',
          title: dep.name,
          subtitle: `${dep.namespace} · ${dep.readyReplicas}/${dep.desiredReplicas} ready`,
          page: 'workloads'
        });
      }
    }
    for (const f of failures) {
      if (
        f.category.toLowerCase().includes(q) ||
        f.resourceName.toLowerCase().includes(q) ||
        f.failureId.toLowerCase().includes(q)
      ) {
        results.push({
          id: `fail-${f.failureId}`,
          kind: 'Failure',
          title: `${f.category} (${f.resourceName})`,
          subtitle: `${f.namespace} · ${f.status} · ${f.severity}`,
          page: 'self-healing',
          caseId: f.failureId
        });
      }
    }
    for (const inc of incidents) {
      if (
        inc.incidentId.toLowerCase().includes(q) ||
        inc.originalPodName.toLowerCase().includes(q) ||
        inc.incidentType.toLowerCase().includes(q)
      ) {
        results.push({
          id: `inc-${inc.incidentId}`,
          kind: 'Incident',
          title: `${inc.incidentType} · ${inc.originalPodName}`,
          subtitle: `${inc.namespace} · ${inc.status}`,
          page: 'self-healing',
          caseId: inc.incidentId
        });
      }
    }
    for (const rem of remediations) {
      if (rem.remediationId.toLowerCase().includes(q) || rem.strategy.toLowerCase().includes(q)) {
        results.push({
          id: `rem-${rem.remediationId}`,
          kind: 'Remediation',
          title: `${rem.strategy} (${rem.targetName})`,
          subtitle: `${rem.namespace} · ${rem.status}`,
          page: 'recovery-history'
        });
      }
    }
    return results.slice(0, 10);
  }, [searchQuery, pods, deployments, failures, incidents, remediations]);

  const notifications = useMemo(() => {
    const items: Array<{ id: string; tone: 'err' | 'warn' | 'info'; title: string; detail: string; page: NavPageId; caseId?: string }> = [];
    for (const f of failures.filter((x) => x.status !== 'RESOLVED').slice(0, 6)) {
      items.push({
        id: f.failureId,
        tone: f.severity === 'CRITICAL' || f.status === 'ESCALATED' ? 'err' : 'warn',
        title: `${f.category} — ${f.resourceName}`,
        detail: `${f.namespace} · ${f.status} · ${f.message}`,
        page: 'self-healing',
        caseId: f.failureId
      });
    }
    for (const inc of incidents.filter((i) => !['RECOVERED'].includes(i.status)).slice(0, 4)) {
      items.push({
        id: inc.incidentId,
        tone: inc.status === 'FAILED' || inc.status === 'TIMED_OUT' ? 'err' : 'warn',
        title: `${inc.incidentType} — ${inc.originalPodName}`,
        detail: `${inc.namespace} · ${inc.status}`,
        page: 'incidents',
        caseId: inc.incidentId
      });
    }
    if (telemetryHealth && !telemetryHealth.mongoConnected) {
      items.push({
        id: 'mongo-degraded',
        tone: 'warn',
        title: 'MongoDB Persistence Degraded',
        detail: `Buffered writes: ${telemetryHealth.persistence.bufferedWrites}`,
        page: 'settings'
      });
    }
    return items;
  }, [failures, incidents, telemetryHealth]);

  const isStale = !socketConnected && staleSeconds > 15;
  const nsOptions = useMemo(() => {
    const monitored = namespaces.filter((n) => n.monitored).map((n) => n.name);
    const others = namespaces.filter((n) => !n.monitored).map((n) => n.name);
    return Array.from(new Set([...monitored, ...others]));
  }, [namespaces]);

  return (
    <div className="kp-topbar-sticky-wrap">
      <header className="kp-topbar">
      <div className="kp-topbar-left">
        <button
          type="button"
          className="kp-mobile-menu-btn"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
        >
          <Menu size={18} />
        </button>

        <div style={{ minWidth: 0 }}>
          <div className="kp-breadcrumb" aria-label="Breadcrumb">
            {breadcrumbTrail.map((part, idx) => (
              <span key={`${part}-${idx}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                {idx > 0 && <ChevronRight size={12} aria-hidden="true" />}
                <span>{part}</span>
              </span>
            ))}
          </div>
          <h1 className="kp-page-title">{pageTitle}</h1>
        </div>
      </div>

      <div className="kp-topbar-right">
        {/* Cluster indicator */}
        <span
          className={`pill ${clusterConnected ? 'ok' : 'err'}`}
          title={clusterConnected ? `Connected to Kubernetes cluster (${clusterName})` : 'Kubernetes cluster unreachable'}
        >
          <Box size={13} aria-hidden="true" />
          <span>{clusterConnected ? clusterName : 'Cluster Disconnected'}</span>
        </span>

        {/* Namespace Selector */}
        <select
          aria-label="Filter active namespace"
          value={selectedNamespace}
          onChange={(e) => onSelectNamespace(e.target.value)}
          style={{ minWidth: 145 }}
        >
          <option value="ALL">All Namespaces ({namespaces.length || '—'})</option>
          {nsOptions.map((ns) => (
            <option key={ns} value={ns}>
              ns: {ns}
            </option>
          ))}
        </select>

        {/* Global Search */}
        <div className="kp-search-box">
          <Search size={14} className="kp-search-icon" aria-hidden="true" />
          <input
            type="search"
            className="kp-search-input"
            aria-label="Search pods, deployments, failures, incidents"
            placeholder="Search pods, failures, IDs..."
            value={searchQuery}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchFocused && searchQuery.trim().length > 0 && (
            <div className="kp-search-dropdown" role="listbox" aria-label="Search results">
              {searchResults.length === 0 ? (
                <div style={{ padding: '10px 12px', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                  No live Kubernetes resources or incidents match &ldquo;{searchQuery}&rdquo;.
                </div>
              ) : (
                searchResults.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    className="kp-search-result"
                    onMouseDown={() => {
                      onNavigate(entry.page, entry.caseId);
                      setSearchQuery('');
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600 }}>{entry.title}</div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{entry.subtitle}</div>
                    </div>
                    <span className="pill info">{entry.kind}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {/* Stream & Freshness Pill */}
        <span
          className={`pill ${socketConnected ? 'ok' : isStale ? 'err' : 'warn'}`}
          title={
            lastUpdatedAt
              ? `Last telemetry sync: ${formatClockTime(lastUpdatedAt)} (${staleSeconds}s ago)`
              : 'Waiting for initial telemetry response'
          }
        >
          {socketConnected ? <Wifi size={13} aria-hidden="true" /> : <WifiOff size={13} aria-hidden="true" />}
          <span>
            {socketConnected
              ? 'LIVE'
              : isStale
                ? `STALE ${staleSeconds}s`
                : 'POLLING'}
          </span>
          {lastUpdatedAt && (
            <span className="mono" style={{ opacity: 0.85, fontSize: '0.7rem' }}>
              {formatClockTime(lastUpdatedAt)}
            </span>
          )}
        </span>

        {/* Notifications Bell */}
        <div className="kp-popover-wrap">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              setNotifOpen((prev) => !prev);
              setTokenOpen(false);
            }}
            aria-label={`Notifications (${notifications.length})`}
            title="Active alerts and notifications"
          >
            <Bell size={14} />
            {notifications.length > 0 && (
              <span className="kp-nav-badge err" style={{ marginLeft: 2 }}>
                {notifications.length}
              </span>
            )}
          </button>

          {notifOpen && (
            <div className="kp-popover" role="dialog" aria-label="Notifications">
              <div className="card-header" style={{ marginBottom: 8 }}>
                <span style={{ fontSize: '0.84rem', fontWeight: 600 }}>Active Cluster Notifications</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setNotifOpen(false)}>
                  Close
                </button>
              </div>
              {notifications.length === 0 ? (
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', padding: '8px 4px' }}>
                  No active failures, open incidents, or degraded subsystems reported.
                </div>
              ) : (
                <div className="stack-v" style={{ gap: 8 }}>
                  {notifications.map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      className="sh-case-item"
                      onClick={() => {
                        onNavigate(n.page, n.caseId);
                        setNotifOpen(false);
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <span style={{ fontSize: '0.78rem', fontWeight: 600 }}>{n.title}</span>
                        <span className={`status-dot ${n.tone}`} />
                      </div>
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{n.detail}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Operator Token Popover */}
        <div className="kp-popover-wrap">
          <button
            type="button"
            className={`btn btn-sm ${operatorToken ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => {
              setTokenOpen((prev) => !prev);
              setNotifOpen(false);
            }}
            aria-label="Operator Token"
            title="Configure X-KubePulse-Token for authenticated chaos & remediation actions"
          >
            <KeyRound size={14} />
            <span>{operatorToken ? 'Token Set' : 'Auth'}</span>
          </button>

          {tokenOpen && (
            <div className="kp-popover" role="dialog" aria-label="Operator authentication token">
              <div style={{ fontSize: '0.83rem', fontWeight: 600, marginBottom: 4 }}>
                Operator Token (Session Memory Only)
              </div>
              <p style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', margin: '0 0 10px' }}>
                Sent via <code>X-KubePulse-Token</code> for chaos triggers, policy updates, and manual remediations when backend token enforcement is enabled.
              </p>
              <input
                type="password"
                aria-label="Operator token input"
                placeholder="Enter operator token (optional)"
                value={operatorToken}
                onChange={(e) => onChangeOperatorToken(e.target.value)}
                style={{ width: '100%', marginBottom: 10 }}
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => onChangeOperatorToken('')}>
                  Clear
                </button>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setTokenOpen(false)}>
                  Done
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Manual Refresh */}
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onRefresh}
          aria-label="Refresh telemetry data"
          title="Refresh telemetry, chaos, and remediation data"
        >
          <RefreshCw size={14} style={refreshing ? { animation: 'spin 1s linear infinite' } : undefined} />
          <span>Refresh</span>
        </button>
      </div>
    </header>
    </div>
  );
}
