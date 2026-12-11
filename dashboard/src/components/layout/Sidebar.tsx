import {
  Activity,
  AlertTriangle,
  BarChart3,
  BookOpen,
  Boxes,
  ChevronLeft,
  ChevronRight,
  Flame,
  History,
  LayoutDashboard,
  Server,
  Settings,
  ShieldCheck,
  X
} from 'lucide-react';
import type { NavPageId, TelemetryHealthData } from '../../types/kubepulse';

export interface NavItemConfig {
  id: NavPageId;
  label: string;
  group: 'Control Plane' | 'Operations' | 'System';
  badge?: number;
  badgeTone?: 'err' | 'warn' | 'info';
  highlight?: boolean;
}

interface SidebarProps {
  activePage: NavPageId;
  collapsed: boolean;
  mobileOpen: boolean;
  clusterName: string;
  telemetryHealth: TelemetryHealthData | null;
  chaosOnline: boolean;
  remediationOnline: boolean;
  activeIncidentCount: number;
  openFailureCount: number;
  runningChaosCount: number;
  hasOperatorToken: boolean;
  onSelectPage: (page: NavPageId) => void;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
}

const ICONS: Record<NavPageId, typeof LayoutDashboard> = {
  overview: LayoutDashboard,
  'self-healing': ShieldCheck,
  cluster: Server,
  workloads: Boxes,
  incidents: AlertTriangle,
  chaos: Flame,
  'recovery-history': History,
  telemetry: BarChart3,
  settings: Settings,
  docs: BookOpen
};

export function Sidebar({
  activePage,
  collapsed,
  mobileOpen,
  clusterName,
  telemetryHealth,
  chaosOnline,
  remediationOnline,
  activeIncidentCount,
  openFailureCount,
  runningChaosCount,
  hasOperatorToken,
  onSelectPage,
  onToggleCollapse,
  onCloseMobile
}: SidebarProps) {
  const navItems: NavItemConfig[] = [
    { id: 'overview', label: 'Overview', group: 'Control Plane' },
    {
      id: 'self-healing',
      label: 'Self-Healing Center',
      group: 'Control Plane',
      badge: openFailureCount > 0 ? openFailureCount : undefined,
      badgeTone: openFailureCount > 0 ? 'warn' : undefined,
      highlight: true
    },
    { id: 'cluster', label: 'Cluster Monitoring', group: 'Control Plane' },
    { id: 'workloads', label: 'Workloads', group: 'Control Plane' },
    {
      id: 'incidents',
      label: 'Incidents',
      group: 'Operations',
      badge: activeIncidentCount > 0 ? activeIncidentCount : undefined,
      badgeTone: activeIncidentCount > 0 ? 'err' : undefined
    },
    {
      id: 'chaos',
      label: 'Chaos Experiments',
      group: 'Operations',
      badge: runningChaosCount > 0 ? runningChaosCount : undefined,
      badgeTone: runningChaosCount > 0 ? 'info' : undefined
    },
    { id: 'recovery-history', label: 'Recovery History', group: 'Operations' },
    { id: 'telemetry', label: 'Telemetry & Analytics', group: 'Operations' },
    { id: 'settings', label: 'Settings', group: 'System' },
    { id: 'docs', label: 'Documentation', group: 'System' }
  ];

  const groups: Array<NavItemConfig['group']> = ['Control Plane', 'Operations', 'System'];

  const k8sConnected = Boolean(telemetryHealth?.kubernetesConnected);
  const statusTone = !telemetryHealth || !k8sConnected
    ? 'err'
    : openFailureCount > 0 || activeIncidentCount > 0 || !remediationOnline
      ? 'warn'
      : 'ok';

  const statusHeadline = !telemetryHealth
    ? 'Telemetry Hub Offline'
    : !k8sConnected
      ? 'Cluster Disconnected'
      : openFailureCount > 0 || activeIncidentCount > 0
        ? `${openFailureCount + activeIncidentCount} Active Issue${openFailureCount + activeIncidentCount === 1 ? '' : 's'}`
        : remediationOnline
          ? 'Control Plane Healthy'
          : 'Remediation Offline';

  const statusDetail = !telemetryHealth
    ? 'Waiting for /api/telemetry/health'
    : !k8sConnected
      ? `Watch status: ${telemetryHealth.watchStatus}`
      : `Cluster: ${clusterName} · Chaos ${chaosOnline ? 'ON' : 'OFF'}`;

  return (
    <>
      <div
        className={`kp-mobile-backdrop ${mobileOpen ? 'open' : ''}`}
        onClick={onCloseMobile}
        aria-hidden={!mobileOpen}
      />
      <aside
        className={`kp-sidebar ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`}
        aria-label="Primary Sidebar Navigation"
      >
        <div className="kp-sidebar-brand">
          <button
            type="button"
            className="kp-brand-link"
            onClick={() => {
              onSelectPage('overview');
              onCloseMobile();
            }}
            title="Healix Overview"
          >
            <span className="kp-brand-logo" aria-hidden="true">
              <Activity size={19} strokeWidth={2.4} />
            </span>
            <span className="kp-brand-text">
              <span className="kp-brand-name">Healix</span>
              <span className="kp-brand-tag">Self-Healing Platform</span>
            </span>
          </button>

          <button
            type="button"
            className="kp-collapse-btn"
            onClick={mobileOpen ? onCloseMobile : onToggleCollapse}
            aria-label={mobileOpen ? 'Close navigation drawer' : collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={mobileOpen ? 'Close menu' : collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {mobileOpen ? <X size={15} /> : collapsed ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
          </button>
        </div>

        <nav className="kp-nav-scroll" aria-label="Healix sections">
          {groups.map((group) => (
            <div key={group}>
              <div className="kp-nav-group-label">{group}</div>
              <div className="kp-nav-list">
                {navItems
                  .filter((item) => item.group === group)
                  .map((item) => {
                    const Icon = ICONS[item.id];
                    const isActive = activePage === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`kp-nav-item ${isActive ? 'active' : ''} ${item.highlight ? 'highlight' : ''}`}
                        onClick={() => {
                          onSelectPage(item.id);
                          onCloseMobile();
                        }}
                        aria-current={isActive ? 'page' : undefined}
                        aria-label={item.label}
                        title={collapsed ? item.label : undefined}
                      >
                        <span className="kp-nav-icon" aria-hidden="true">
                          <Icon size={17} />
                        </span>
                        <span className="kp-nav-label">{item.label}</span>
                        {item.badge !== undefined && !collapsed && (
                          <span className={`kp-nav-badge ${item.badgeTone ?? 'info'}`}>{item.badge}</span>
                        )}
                      </button>
                    );
                  })}
              </div>
            </div>
          ))}
        </nav>

        <div className="kp-sidebar-footer">
          <div className={`kp-cluster-health-widget ${statusTone}`}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className={`status-dot ${statusTone}`} />
              <div className="kp-sidebar-footer-expanded" style={{ minWidth: 0 }}>
                <div style={{ fontSize: '0.79rem', fontWeight: 600, color: 'var(--text)' }}>{statusHeadline}</div>
                <div
                  style={{
                    fontSize: '0.7rem',
                    color: 'var(--text-secondary)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis'
                  }}
                >
                  {statusDetail}
                </div>
              </div>
            </div>
          </div>

          <div className="kp-sidebar-operator" title={hasOperatorToken ? 'Operator token loaded in session' : 'Standard operator session'}>
            <div className="kp-operator-avatar" aria-hidden="true">
              KP
            </div>
            <div className="kp-sidebar-footer-expanded" style={{ minWidth: 0 }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text)' }}>Cluster Operator</div>
              <div style={{ fontSize: '0.69rem', color: 'var(--text-secondary)' }}>
                {hasOperatorToken ? 'Token header active' : 'Open / Policy-guarded'}
              </div>
            </div>
          </div>
        </div>
      </aside>
    </>
  );
}
