import { useState } from 'react';
import type {
  ClusterNodeInfo,
  MonitoredDeployment,
  MonitoredPod,
  NamespaceSummary,
  PodResourceUsage
} from '../types/kubepulse';
import { formatBytes, formatMillicores, statusTone } from '../utils/formatters';
import { EmptyState, GlassCard, StatusPill } from './common/GlassCard';

interface WorkloadsPanelProps {
  nodes: ClusterNodeInfo[];
  namespaces: NamespaceSummary[];
  deployments: MonitoredDeployment[];
  pods: MonitoredPod[];
  podResources: PodResourceUsage[];
}

export function WorkloadsPanel({
  nodes,
  namespaces,
  deployments,
  pods,
  podResources
}: WorkloadsPanelProps) {
  const [nsFilter, setNsFilter] = useState<string>('ALL');
  const uniqueNs = Array.from(new Set(pods.map((p) => p.namespace))).sort();
  const visiblePods = nsFilter === 'ALL' ? pods : pods.filter((p) => p.namespace === nsFilter);

  const resourceMap = new Map(podResources.map((r) => [`${r.namespace}/${r.podName}`, r]));

  return (
    <div className="stack-v">
      <div className="grid-2">
        <GlassCard title={`Nodes (${nodes.length})`}>
          {nodes.length === 0 ? (
            <EmptyState title="No Kubernetes node status available." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Node</th>
                    <th>Status</th>
                    <th>Pressures</th>
                    <th>CPU</th>
                    <th>Memory</th>
                    <th>Kubelet</th>
                  </tr>
                </thead>
                <tbody>
                  {nodes.map((n) => (
                    <tr key={n.name}>
                      <td className="mono">{n.name}</td>
                      <td>
                        <StatusPill tone={n.ready ? 'ok' : 'err'} dot>{n.status}</StatusPill>
                      </td>
                      <td>
                        {n.memoryPressure || n.diskPressure || n.pidPressure
                          ? [
                              n.memoryPressure ? 'Memory' : '',
                              n.diskPressure ? 'Disk' : '',
                              n.pidPressure ? 'PID' : ''
                            ]
                              .filter(Boolean)
                              .join(', ')
                          : 'None'}
                      </td>
                      <td className="mono">
                        {n.cpuUsageMillicores !== null
                          ? `${formatMillicores(n.cpuUsageMillicores)} (${n.cpuUsagePercent ?? '—'}%)`
                          : 'N/A'}
                      </td>
                      <td className="mono">
                        {n.memoryUsageBytes !== null
                          ? `${formatBytes(n.memoryUsageBytes)} (${n.memoryUsagePercent ?? '—'}%)`
                          : 'N/A'}
                      </td>
                      <td className="mono">{n.kubeletVersion ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </GlassCard>

        <GlassCard title="Namespaces & Deployments">
          <div className="service-pills" style={{ marginBottom: 12 }}>
            {namespaces.map((ns) => (
              <StatusPill key={ns.name} tone={ns.monitored ? 'info' : 'neutral'}>
                {ns.name} ({ns.readyPods}/{ns.totalPods})
              </StatusPill>
            ))}
          </div>
          {deployments.length === 0 ? (
            <EmptyState title="No monitored Deployments observed yet." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Deployment</th>
                    <th>Namespace</th>
                    <th>Ready / Desired</th>
                    <th>Available</th>
                  </tr>
                </thead>
                <tbody>
                  {deployments.map((d) => {
                    const healthy = d.readyReplicas >= d.desiredReplicas && d.desiredReplicas > 0;
                    return (
                      <tr key={`${d.namespace}/${d.name}`}>
                        <td className="mono">{d.name}</td>
                        <td>{d.namespace}</td>
                        <td>
                          <StatusPill tone={healthy ? 'ok' : 'warn'}>
                            {d.readyReplicas}/{d.desiredReplicas}
                          </StatusPill>
                        </td>
                        <td className="mono">{d.availableReplicas}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </GlassCard>
      </div>

      <GlassCard
        title={`Monitored Pods (${visiblePods.length})`}
        actions={
          <select aria-label="Filter pods by namespace" value={nsFilter} onChange={(e) => setNsFilter(e.target.value)}>
            <option value="ALL">All Monitored Namespaces</option>
            {uniqueNs.map((ns) => (
              <option key={ns} value={ns}>
                {ns}
              </option>
            ))}
          </select>
        }
      >
        {visiblePods.length === 0 ? (
          <EmptyState title="No pods observed in current filter." />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Pod</th>
                  <th>Namespace</th>
                  <th>Deployment</th>
                  <th>State</th>
                  <th>Restarts</th>
                  <th>CPU / Mem</th>
                  <th>Pod IP / Node</th>
                </tr>
              </thead>
              <tbody>
                {visiblePods.map((pod) => {
                  const res = resourceMap.get(`${pod.namespace}/${pod.name}`);
                  return (
                    <tr key={pod.podUid}>
                      <td className="mono">{pod.name}</td>
                      <td>{pod.namespace}</td>
                      <td className="mono">{pod.deploymentName}</td>
                      <td>
                        <StatusPill tone={statusTone(pod.state)} dot>{pod.state}</StatusPill>
                        {pod.lastTerminationReason && (
                          <div className="kpi-meta">
                            Last: {pod.lastTerminationReason} (exit {pod.lastTerminationExitCode ?? '?'})
                          </div>
                        )}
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
      </GlassCard>
    </div>
  );
}
