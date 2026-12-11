import { Activity, BarChart3, Cpu, FileText, Info } from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  ChaosScenarioRecord,
  FailureRecord,
  IncidentRecord,
  NormalizedK8sEvent,
  RemediationExecution,
  ResourceSnapshotInfo,
  TelemetryMetrics,
  TelemetrySample
} from '../types/kubepulse';
import { formatClockTime, formatDateTime } from '../utils/formatters';
import { TelemetryAreaChart, TelemetryBarChart } from '../components/common/Charts';
import { EmptyState, GlassCard, StatusPill } from '../components/common/GlassCard';

interface TelemetryAnalyticsPageProps {
  metrics: TelemetryMetrics | null;
  resourceInfo: ResourceSnapshotInfo;
  telemetryHistory: TelemetrySample[];
  failures: FailureRecord[];
  incidents: IncidentRecord[];
  remediations: RemediationExecution[];
  scenarios: ChaosScenarioRecord[];
  events: NormalizedK8sEvent[];
  selectedNamespace: string;
}

export function TelemetryAnalyticsPage({
  metrics,
  resourceInfo,
  telemetryHistory,
  failures,
  incidents,
  remediations,
  scenarios,
  events,
  selectedNamespace
}: TelemetryAnalyticsPageProps) {
  const [timeRange, setTimeRange] = useState<'15m' | '1h' | 'all'>('all');
  const [workloadFilter, setWorkloadFilter] = useState<string>('ALL');
  const [eventTypeFilter, setEventTypeFilter] = useState<'ALL' | 'Warning' | 'Normal'>('ALL');
  const [eventSearch, setEventSearch] = useState('');

  const workloads = useMemo(() => {
    const names = new Set<string>();
    failures.forEach((f) => names.add(f.deploymentName ?? f.resourceName));
    incidents.forEach((i) => names.add(i.deploymentName));
    return Array.from(names).sort();
  }, [failures, incidents]);

  const samples = useMemo(() => {
    const now = Date.now();
    return telemetryHistory.filter((s) => {
      if (timeRange === '15m') return now - s.tsMs <= 15 * 60_000;
      if (timeRange === '1h') return now - s.tsMs <= 60 * 60_000;
      return true;
    });
  }, [telemetryHistory, timeRange]);

  const failureCategoryBars = useMemo(() => {
    const counts = new Map<string, number>();
    failures
      .filter((f) => (selectedNamespace === 'ALL' ? true : f.namespace === selectedNamespace))
      .filter((f) => (workloadFilter === 'ALL' ? true : (f.deploymentName ?? f.resourceName) === workloadFilter))
      .forEach((f) => {
        counts.set(f.category, (counts.get(f.category) ?? 0) + f.occurrenceCount);
      });
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([label, value]) => ({ label, value, color: '#398BFF' }));
  }, [failures, selectedNamespace, workloadFilter]);

  const latencyComparisons = useMemo(() => {
    const items: Array<{ label: string; value: number; color?: string; subtitle?: string }> = [];
    if (metrics?.averageDetectionLatencyMs !== null && metrics?.averageDetectionLatencyMs !== undefined) {
      items.push({
        label: 'Avg Detection Latency',
        value: metrics.averageDetectionLatencyMs,
        color: '#398BFF',
        subtitle: 'ms'
      });
    }
    if (metrics?.averageObservedRecoveryTimeMs !== null && metrics?.averageObservedRecoveryTimeMs !== undefined) {
      items.push({
        label: 'Avg Incident Recovery (MTTR)',
        value: metrics.averageObservedRecoveryTimeMs,
        color: '#36D67E',
        subtitle: 'ms'
      });
    }
    if (metrics?.averageRemediationDurationMs !== null && metrics?.averageRemediationDurationMs !== undefined) {
      items.push({
        label: 'Avg Remediation Duration',
        value: metrics.averageRemediationDurationMs,
        color: '#8B5CF6',
        subtitle: 'ms'
      });
    }
    const scenarioDurs = scenarios
      .map((s) => s.durationMs)
      .filter((d): d is number => d !== null);
    if (scenarioDurs.length > 0) {
      items.push({
        label: 'Avg Chaos Scenario Duration',
        value: Math.round(scenarioDurs.reduce((s, d) => s + d, 0) / scenarioDurs.length),
        color: '#F5B942',
        subtitle: 'ms'
      });
    }
    return items;
  }, [metrics, scenarios]);

  const filteredEvents = useMemo(() => {
    const q = eventSearch.trim().toLowerCase();
    return events.filter((ev) => {
      if (selectedNamespace !== 'ALL' && ev.namespace !== selectedNamespace) return false;
      if (eventTypeFilter !== 'ALL' && ev.eventType !== eventTypeFilter) return false;
      if (
        q &&
        !ev.reason.toLowerCase().includes(q) &&
        !ev.message.toLowerCase().includes(q) &&
        !ev.involvedObjectName.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [events, selectedNamespace, eventTypeFilter, eventSearch]);

  return (
    <div className="stack-v">
      {/* Filter & Metric Formula Transparency Bar */}
      <GlassCard
        title="Telemetry & Analytics Controls"
        subtitle="Real-time Kubernetes observations — zero synthetic or backfilled history"
        icon={<BarChart3 size={18} />}
        actions={
          <div className="service-pills">
            <div className="segmented" role="group" aria-label="Telemetry time window">
              {(['15m', '1h', 'all'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  className={`segmented-btn ${timeRange === r ? 'active' : ''}`}
                  onClick={() => setTimeRange(r)}
                >
                  {r === 'all' ? 'Session' : r}
                </button>
              ))}
            </div>
            <select aria-label="Filter analytics by workload" value={workloadFilter} onChange={(e) => setWorkloadFilter(e.target.value)}>
              <option value="ALL">All Workloads</option>
              {workloads.map((w) => (
                <option key={w} value={w}>{w}</option>
              ))}
            </select>
          </div>
        }
      >
        <div className="banner info" style={{ marginBottom: 0 }}>
          <span>
            <Info size={14} style={{ marginRight: 6, verticalAlign: 'text-bottom' }} />
            <strong>Metric Formulas:</strong>{' '}
            <code>MTTR = avg(T_recovery - T_detection)</code> over <code>RECOVERED</code> incidents only ·{' '}
            <code>Recovery Rate = recovered / (recovered + failed + timedOut)</code> ·{' '}
            <code>CPU/Mem % = sum(usage) / allocatable</code> from <code>metrics.k8s.io</code>.
          </span>
          <span className="mono" style={{ fontSize: '0.73rem' }}>
            Samples: {samples.length} · Freshness: {metrics ? formatClockTime(metrics.computedAt) : '—'}
          </span>
        </div>
      </GlassCard>

      {/* CPU/Memory & Pod Readiness Over Time */}
      <div className="grid-2">
        <GlassCard
          title="CPU & Memory Usage Over Time"
          subtitle={
            resourceInfo.metricsServerAvailable
              ? 'Cluster percentage reported by Kubernetes Metrics Server'
              : 'Metrics Server offline'
          }
          icon={<Cpu size={17} />}
        >
          {!resourceInfo.metricsServerAvailable ? (
            <EmptyState
              title="Kubernetes Metrics API Unavailable"
              detail={resourceInfo.lastError ?? 'Enable metrics-server in Minikube to observe CPU and Memory curves.'}
            />
          ) : (
            <TelemetryAreaChart
              labels={samples.map((s) => formatClockTime(s.tsMs))}
              unit="%"
              yMax={100}
              series={[
                { id: 'cpu', label: 'CPU %', color: '#398BFF', unit: '%', values: samples.map((s) => s.cpuPercent) },
                { id: 'mem', label: 'Memory %', color: '#8B5CF6', unit: '%', values: samples.map((s) => s.memoryPercent) }
              ]}
            />
          )}
        </GlassCard>

        <GlassCard
          title="Workload Availability & Container Restarts"
          subtitle="Live Ready Pods vs Total Pods & observed restarts"
          icon={<Activity size={17} />}
        >
          <TelemetryAreaChart
            labels={samples.map((s) => formatClockTime(s.tsMs))}
            series={[
              { id: 'ready', label: 'Ready Pods', color: '#36D67E', values: samples.map((s) => s.readyPods) },
              { id: 'total', label: 'Total Pods', color: '#398BFF', values: samples.map((s) => s.totalPods) },
              { id: 'restarts', label: 'Restarts', color: '#F5B942', values: samples.map((s) => s.restarts) }
            ]}
          />
        </GlassCard>
      </div>

      {/* Incident Frequency & Latency Benchmarks */}
      <div className="grid-2">
        <GlassCard title="Failure Frequency by Category" subtitle="Persisted Telemetry Hub failure counts">
          <TelemetryBarChart
            items={failureCategoryBars}
            emptyTitle="No failures recorded for the selected filters"
          />
        </GlassCard>

        <GlassCard title="Detection, Recovery & Remediation Latencies" subtitle="Observed averages in milliseconds">
          <TelemetryBarChart
            items={latencyComparisons}
            unit=" ms"
            emptyTitle="No latency metrics computed yet"
          />
          {remediations.length > 0 && (
            <div className="kpi-meta" style={{ marginTop: 10 }}>
              Remediation success rate:{' '}
              <strong>
                {metrics?.remediationSuccessRate !== null && metrics?.remediationSuccessRate !== undefined
                  ? `${metrics.remediationSuccessRate}%`
                  : '—'}
              </strong>{' '}
              ({metrics?.remediationSucceeded ?? 0} succeeded / {metrics?.remediationTotal ?? remediations.length} total)
            </div>
          )}
        </GlassCard>
      </div>

      {/* Live Kubernetes Event Explorer */}
      <GlassCard
        title={`Kubernetes Event Stream (${filteredEvents.length})`}
        subtitle="Persisted & live CoreV1 events observed by Telemetry Hub (/api/telemetry/events)"
        icon={<FileText size={17} />}
        actions={
          <div className="service-pills">
            <select
              aria-label="Filter events by type"
              value={eventTypeFilter}
              onChange={(e) => setEventTypeFilter(e.target.value as typeof eventTypeFilter)}
            >
              <option value="ALL">All Types</option>
              <option value="Warning">Warning Only</option>
              <option value="Normal">Normal Only</option>
            </select>
            <input
              type="text"
              placeholder="Filter reason or message..."
              value={eventSearch}
              onChange={(e) => setEventSearch(e.target.value)}
            />
          </div>
        }
      >
        {filteredEvents.length === 0 ? (
          <EmptyState
            title="No Kubernetes events matching filters"
            detail="Events appear when MongoDB persistence is connected and cluster pods/deployments emit Kubernetes events."
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Observed</th>
                  <th>Type</th>
                  <th>Namespace</th>
                  <th>Object</th>
                  <th>Reason</th>
                  <th>Message</th>
                </tr>
              </thead>
              <tbody>
                {filteredEvents.slice(0, 50).map((ev) => (
                  <tr key={ev.eventId}>
                    <td className="mono">{formatDateTime(ev.sourceTimestamp ?? ev.observedTimestamp)}</td>
                    <td>
                      <StatusPill tone={ev.eventType === 'Warning' ? 'warn' : 'info'}>{ev.eventType}</StatusPill>
                    </td>
                    <td>{ev.namespace}</td>
                    <td className="mono">{ev.involvedObjectKind}/{ev.involvedObjectName}</td>
                    <td className="mono" style={{ fontWeight: 600 }}>{ev.reason}</td>
                    <td>{ev.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </GlassCard>
    </div>
  );
}
