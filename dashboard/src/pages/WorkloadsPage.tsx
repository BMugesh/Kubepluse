import { Boxes, CheckCircle2, HeartPulse } from 'lucide-react';
import type {
  AppHealthStatus,
  MonitoredDeployment,
  MonitoredPod,
  NamespaceSummary,
  PodResourceUsage
} from '../types/kubepulse';
import { formatBytes, formatDateTime, formatMillicores, statusTone } from '../utils/formatters';
import { DonutChart } from '../components/common/Charts';
import { EmptyState, GlassCard, StatusPill } from '../components/common/GlassCard';

interface WorkloadsPageProps {
  deployments: MonitoredDeployment[];
  pods: MonitoredPod[];
  namespaces: NamespaceSummary[];
  podResources: PodResourceUsage[];
  appHealth: AppHealthStatus | null;
  selectedNamespace: string;
}

export function WorkloadsPage({
  deployments,
  pods,
  namespaces,
  podResources,
  appHealth,
  selectedNamespace
}: WorkloadsPageProps) {
  const filteredDeps = deployments.filter((d) =>
    selectedNamespace === 'ALL' ? true : d.namespace === selectedNamespace
  );
  const filteredPods = pods.filter((p) =>
    selectedNamespace === 'ALL' ? true : p.namespace === selectedNamespace
  );

  const readyPods = filteredPods.filter((p) => p.ready).length;
  const pendingOrUnready = filteredPods.filter((p) => !p.ready && p.state !== 'Failed').length;
  const failedPods = filteredPods.filter((p) => p.state === 'Failed').length;

  const resourceMap = new Map(podResources.map((r) => [`${r.namespace}/${r.podName}`, r]));

  return (
    <div className="stack-v">
      <div className="grid-3">
        <GlassCard title="Pod Readiness Distribution" icon={<Boxes size={17} />}>
          <DonutChart
            centerValue={String(filteredPods.length)}
            centerLabel="Total Pods"
            segments={[
              { label: 'Ready', value: readyPods, color: '#36D67E' },
              { label: 'Unready / Pending', value: pendingOrUnready, color: '#F5B942' },
              { label: 'Failed', value: failedPods, color: '#F05252' }
            ]}
          />
        </GlassCard>

        <GlassCard
          title="Target App Health Probe"
          subtitle="Live HTTP probe from Telemetry Hub"
          icon={<HeartPulse size={17} />}
          glow={appHealth ? (appHealth.healthy ? 'green' : 'red') : 'none'}
        >
          {!appHealth ? (
            <EmptyState
              title="HTTP Health Probe Not Reported"
              detail="Configured via VICTIM_HEALTH_CHECK_URL on Telemetry Hub."
            />
          ) : (
            <div className="stack-v" style={{ gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <StatusPill tone={appHealth.healthy ? 'ok' : 'err'} dot>
                  {appHealth.healthy ? 'HEALTHY' : 'FAILING'}
                </StatusPill>
                <span className="mono" style={{ fontSize: '0.78rem' }}>
                  HTTP {appHealth.statusCode ?? 'ERR'}
                </span>
              </div>
              <div className="mono" style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', wordBreak: 'break-all' }}>
                {appHealth.url}
              </div>
              <div style={{ fontSize: '0.8rem' }}>{appHealth.detail}</div>
              <div className="kpi-meta">Checked: {formatDateTime(appHealth.checkedAt)}</div>
            </div>
          )}
        </GlassCard>

        <GlassCard title="Monitored Namespaces" icon={<CheckCircle2 size={17} />}>
          {namespaces.length === 0 ? (
            <EmptyState title="No namespaces observed" />
          ) : (
            <div className="stack-v" style={{ gap: 9 }}>
              {namespaces
                .filter((ns) => ns.monitored || ns.totalPods > 0)
                .slice(0, 5)
                .map((ns) => (
                  <div key={ns.name} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="mono">{ns.name}</span>
                    <StatusPill tone={ns.unhealthyPods > 0 ? 'warn' : 'ok'}>
                      {ns.readyPods}/{ns.totalPods} Ready
                    </StatusPill>
                  </div>
                ))}
            </div>
          )}
        </GlassCard>
      </div>

      {/* Deployments & Grouped Pods */}
      <GlassCard
        title={`Deployments & Replica Health (${filteredDeps.length})`}
        subtitle="Desired vs ready vs available replicas across monitored namespaces"
      >
        {filteredDeps.length === 0 ? (
          <EmptyState title="No monitored deployments in selected scope" />
        ) : (
          <div className="stack-v" style={{ gap: 14 }}>
            {filteredDeps.map((dep) => {
              const depPods = filteredPods.filter(
                (p) => p.namespace === dep.namespace && p.deploymentName === dep.name
              );
              const healthy = dep.readyReplicas >= dep.desiredReplicas && dep.desiredReplicas > 0;
              return (
                <div key={`${dep.namespace}/${dep.name}`} className="diff-box">
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      marginBottom: 10
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <strong className="mono" style={{ fontSize: '0.92rem' }}>{dep.name}</strong>
                      <StatusPill tone="neutral">{dep.namespace}</StatusPill>
                      <StatusPill tone={healthy ? 'ok' : dep.readyReplicas === 0 ? 'err' : 'warn'} dot>
                        {dep.readyReplicas}/{dep.desiredReplicas} Ready
                      </StatusPill>
                    </div>
                    <div className="mono" style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                      Available: {dep.availableReplicas} · Updated: {dep.updatedReplicas}
                    </div>
                  </div>

                  {depPods.length === 0 ? (
                    <div className="kpi-meta">No active pods currently owned by {dep.name}.</div>
                  ) : (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Pod</th>
                            <th>State</th>
                            <th>Restarts</th>
                            <th>CPU / Memory</th>
                            <th>Pod IP / Node</th>
                          </tr>
                        </thead>
                        <tbody>
                          {depPods.map((pod) => {
                            const res = resourceMap.get(`${pod.namespace}/${pod.name}`);
                            return (
                              <tr key={pod.podUid}>
                                <td className="mono">{pod.name}</td>
                                <td>
                                  <StatusPill tone={statusTone(pod.state)} dot>{pod.state}</StatusPill>
                                </td>
                                <td className="mono">{pod.restartCount}</td>
                                <td className="mono">
                                  {res
                                    ? `${formatMillicores(res.cpuUsageMillicores)} / ${formatBytes(res.memoryUsageBytes)}`
                                    : '—'}
                                </td>
                                <td className="mono">
                                  {pod.podIP ?? '—'} · {pod.nodeName ?? '—'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </GlassCard>
    </div>
  );
}
