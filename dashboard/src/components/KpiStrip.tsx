import {
  Activity,
  AlertTriangle,
  Boxes,
  Clock,
  Flame,
  ShieldCheck
} from 'lucide-react';
import type { NavPageId, TelemetryMetrics, TelemetrySample } from '../types/kubepulse';
import { MiniSparkline } from './common/Charts';

interface KpiStripProps {
  metrics: TelemetryMetrics | null;
  telemetryHistory?: TelemetrySample[];
  chaosCount?: number;
  runningChaosCount?: number;
  connected?: boolean;
  onNavigate?: (page: NavPageId) => void;
}

export function KpiStrip({
  metrics,
  telemetryHistory = [],
  chaosCount = 0,
  runningChaosCount = 0,
  connected = true,
  onNavigate
}: KpiStripProps) {
  if (!metrics) {
    return (
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Cluster Telemetry</div>
          <div className="kpi-value">Unavailable</div>
          <div className="kpi-meta">Connecting to Telemetry Hub metrics stream</div>
        </div>
      </div>
    );
  }

  const readyPct =
    metrics.currentPodCount > 0
      ? Number(((metrics.readyPodCount / metrics.currentPodCount) * 100).toFixed(1))
      : null;

  const healthLabel = !connected
    ? 'Disconnected'
    : metrics.openFailureCount > 0 || metrics.activeIncidents > 0
      ? 'Degraded'
      : readyPct !== null
        ? `${readyPct}% Ready`
        : 'Waiting';

  const healthTone = !connected
    ? 'red'
    : metrics.openFailureCount > 0 || metrics.activeIncidents > 0
      ? 'amber'
      : 'green';

  const activeIssueTotal = metrics.activeIncidents + metrics.openFailureCount;
  const successRate = metrics.remediationSuccessRate ?? metrics.recoverySuccessRate;
  const avgRecoveryMs = metrics.mttrMs ?? metrics.averageObservedRecoveryTimeMs;

  const cpuSamples = telemetryHistory
    .map((s) => s.cpuPercent)
    .filter((v): v is number => v !== null);
  const readySamples = telemetryHistory.map((s) => s.readyPods);
  const issueSamples = telemetryHistory.map((s) => s.openFailures + s.activeIncidents);

  return (
    <div className="kpi-grid">
      {/* 1. Cluster Health */}
      <div
        className="kpi-card"
        style={{ cursor: onNavigate ? 'pointer' : undefined }}
        onClick={() => onNavigate?.('cluster')}
      >
        <div className="kpi-top">
          <span className="kpi-label">Cluster Health</span>
          <span className={`kpi-icon-badge ${healthTone}`}>
            <Activity size={15} />
          </span>
        </div>
        <div
          className="kpi-value"
          style={{
            color:
              healthTone === 'red'
                ? 'var(--red)'
                : healthTone === 'amber'
                  ? 'var(--amber)'
                  : 'var(--green)'
          }}
        >
          {healthLabel}
        </div>
        <div className="kpi-meta">
          Nodes: {metrics.readyNodeCount}/{metrics.nodeCount} ·{' '}
          {metrics.metricsServerAvailable && metrics.clusterCpuUsagePercent !== null ? (
            <span>
              CPU {metrics.clusterCpuUsagePercent}% / Mem {metrics.clusterMemoryUsagePercent ?? '—'}%
            </span>
          ) : (
            <span>Metrics API Unavailable</span>
          )}
        </div>
        <MiniSparkline values={cpuSamples} color="#36D67E" />
      </div>

      {/* 2. Active Incidents */}
      <div
        className="kpi-card"
        style={{ cursor: onNavigate ? 'pointer' : undefined }}
        onClick={() => onNavigate?.('incidents')}
      >
        <div className="kpi-top">
          <span className="kpi-label">Active Incidents</span>
          <span className={`kpi-icon-badge ${activeIssueTotal > 0 ? 'red' : 'green'}`}>
            <AlertTriangle size={15} />
          </span>
        </div>
        <div
          className="kpi-value"
          style={{ color: activeIssueTotal > 0 ? 'var(--red)' : 'var(--text)' }}
        >
          {activeIssueTotal}
        </div>
        <div className="kpi-meta">
          Open failures: {metrics.openFailureCount} · Active: {metrics.activeIncidents} · Restarts:{' '}
          {metrics.containerRestartTotal}
        </div>
        <MiniSparkline values={issueSamples} color="#F05252" />
      </div>

      {/* 3. Running Workloads */}
      <div
        className="kpi-card"
        style={{ cursor: onNavigate ? 'pointer' : undefined }}
        onClick={() => onNavigate?.('workloads')}
      >
        <div className="kpi-top">
          <span className="kpi-label">Running Workloads</span>
          <span className="kpi-icon-badge blue">
            <Boxes size={15} />
          </span>
        </div>
        <div className="kpi-value">
          {metrics.currentReadyReplicaCount}/{metrics.desiredReplicaCount}
        </div>
        <div className="kpi-meta">
          Live pods ready: {metrics.readyPodCount}/{metrics.currentPodCount}
        </div>
        <MiniSparkline values={readySamples} color="#398BFF" />
      </div>

      {/* 4. Chaos Experiments */}
      <div
        className="kpi-card"
        style={{ cursor: onNavigate ? 'pointer' : undefined }}
        onClick={() => onNavigate?.('chaos')}
      >
        <div className="kpi-top">
          <span className="kpi-label">Chaos Experiments</span>
          <span className={`kpi-icon-badge ${runningChaosCount > 0 ? 'amber' : 'violet'}`}>
            <Flame size={15} />
          </span>
        </div>
        <div className="kpi-value">{chaosCount}</div>
        <div className="kpi-meta">
          {runningChaosCount > 0
            ? `${runningChaosCount} experiment currently running`
            : 'Controlled fault injection suite'}
        </div>
        <MiniSparkline values={[]} color="#8B5CF6" />
      </div>

      {/* 5. Recovery Success Rate */}
      <div
        className="kpi-card"
        style={{ cursor: onNavigate ? 'pointer' : undefined }}
        onClick={() => onNavigate?.('recovery-history')}
      >
        <div className="kpi-top">
          <span className="kpi-label">Recovery Success Rate</span>
          <span className="kpi-icon-badge green">
            <ShieldCheck size={15} />
          </span>
        </div>
        <div className="kpi-value">
          {successRate !== null ? `${successRate}%` : '—'}
        </div>
        <div className="kpi-meta">
          Succeeded: {metrics.remediationSucceeded} · Failed: {metrics.remediationFailed} · Escalated:{' '}
          {metrics.remediationEscalated}
        </div>
        <MiniSparkline values={[]} color="#36D67E" />
      </div>

      {/* 6. Average Recovery Time */}
      <div
        className="kpi-card"
        style={{ cursor: onNavigate ? 'pointer' : undefined }}
        onClick={() => onNavigate?.('self-healing')}
      >
        <div className="kpi-top">
          <span className="kpi-label">Avg Recovery Time</span>
          <span className="kpi-icon-badge blue">
            <Clock size={15} />
          </span>
        </div>
        <div className="kpi-value">
          {avgRecoveryMs !== null ? `${(avgRecoveryMs / 1000).toFixed(2)}s` : '—'}
        </div>
        <div className="kpi-meta">
          Recovered: {metrics.recoveredIncidents}/{metrics.totalIncidents} · Detection lag:{' '}
          {metrics.averageDetectionLatencyMs !== null ? `${metrics.averageDetectionLatencyMs}ms` : 'N/A'}
        </div>
        <MiniSparkline values={[]} color="#398BFF" />
      </div>
    </div>
  );
}
