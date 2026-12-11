import { Box, Cpu, HardDrive, Layers, Search, Server, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  ClusterNodeInfo,
  MonitoredDeployment,
  MonitoredPod,
  NamespaceSummary,
  NormalizedK8sEvent,
  PodResourceUsage
} from '../types/kubepulse';
import { formatBytes, formatDateTime, formatMillicores, statusTone } from '../utils/formatters';
import { EmptyState, GlassCard, StatusPill } from '../components/common/GlassCard';

interface ClusterMonitoringPageProps {
  clusterName: string;
  nodes: ClusterNodeInfo[];
  namespaces: NamespaceSummary[];
  deployments: MonitoredDeployment[];
  pods: MonitoredPod[];
  podResources: PodResourceUsage[];
  events: NormalizedK8sEvent[];
  selectedNamespace: string;
  onSelectNamespace: (ns: string) => void;
}

export function ClusterMonitoringPage({
  clusterName,
  nodes,
  namespaces,
  deployments,
  pods,
  podResources,
  events,
  selectedNamespace,
  onSelectNamespace
}: ClusterMonitoringPageProps) {
  const [selectedDeployment, setSelectedDeployment] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [query, setQuery] = useState<string>('');
  const [inspectedPod, setInspectedPod] = useState<MonitoredPod | null>(null);

  const resourceMap = useMemo(
    () => new Map(podResources.map((r) => [`${r.namespace}/${r.podName}`, r])),
    [podResources]
  );

  const visibleDeployments = useMemo(() => {
    return deployments.filter((d) =>
      selectedNamespace === 'ALL' ? true : d.namespace === selectedNamespace
    );
  }, [deployments, selectedNamespace]);

  const visiblePods = useMemo(() => {
    const q = query.trim().toLowerCase();
    return pods.filter((p) => {
      if (selectedNamespace !== 'ALL' && p.namespace !== selectedNamespace) return false;
      if (selectedDeployment !== 'ALL' && p.deploymentName !== selectedDeployment) return false;
      if (statusFilter === 'READY' && !p.ready) return false;
      if (statusFilter === 'UNHEALTHY' && p.ready) return false;
      if (q && !p.name.toLowerCase().includes(q) && !p.deploymentName.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [pods, selectedNamespace, selectedDeployment, statusFilter, query]);

  const podEvents = useMemo(() => {
    if (!inspectedPod) return [];
    return events.filter(
      (ev) =>
        ev.namespace === inspectedPod.namespace &&
        (ev.involvedObjectUid === inspectedPod.podUid || ev.involvedObjectName === inspectedPod.name)
    );
  }, [events, inspectedPod]);

  return (
    <div className="stack-v">
      {/* Drill-down Bar: Cluster -> Namespace -> Workload -> Pod */}
      <GlassCard
        title="Cluster Drill-Down Explorer"
        subtitle="Navigate Cluster → Namespace → Workload (Deployment) → Pod"
        icon={<Layers size={18} />}
        actions={
          <div className="service-pills">
            <StatusPill tone="info">Cluster: {clusterName}</StatusPill>
            <StatusPill tone="neutral">
              ns: {selectedNamespace === 'ALL' ? 'All Monitored' : selectedNamespace}
            </StatusPill>
            <StatusPill tone="neutral">
              Workload: {selectedDeployment === 'ALL' ? 'All' : selectedDeployment}
            </StatusPill>
            {(selectedNamespace !== 'ALL' || selectedDeployment !== 'ALL') && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  onSelectNamespace('ALL');
                  setSelectedDeployment('ALL');
                }}
              >
                Reset Drill-Down
              </button>
            )}
          </div>
        }
      >
        <div className="form-grid" style={{ marginBottom: 0 }}>
          <label className="field">
            Namespace
            <select
              value={selectedNamespace}
              onChange={(e) => {
                onSelectNamespace(e.target.value);
                setSelectedDeployment('ALL');
              }}
            >
              <option value="ALL">All Namespaces ({namespaces.length})</option>
              {namespaces.map((ns) => (
                <option key={ns.name} value={ns.name}>
                  {ns.name} ({ns.readyPods}/{ns.totalPods} ready){ns.monitored ? ' [monitored]' : ''}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            Deployment / Workload
            <select value={selectedDeployment} onChange={(e) => setSelectedDeployment(e.target.value)}>
              <option value="ALL">All Deployments ({visibleDeployments.length})</option>
              {visibleDeployments.map((d) => (
                <option key={`${d.namespace}/${d.name}`} value={d.name}>
                  {d.name} ({d.readyReplicas}/{d.desiredReplicas})
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            Pod Health Filter
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="ALL">All States</option>
              <option value="READY">Ready Only</option>
              <option value="UNHEALTHY">Unready / Failing Only</option>
            </select>
          </label>

          <label className="field">
            Search Pods
            <div style={{ position: 'relative' }}>
              <Search
                size={14}
                style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-muted)' }}
              />
              <input
                type="text"
                placeholder="Pod or deployment name..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                style={{ width: '100%', paddingLeft: 30 }}
              />
            </div>
          </label>
        </div>
      </GlassCard>

      {/* Nodes & Deployments */}
      <div className="grid-2">
        <GlassCard title={`Kubernetes Nodes (${nodes.length})`} icon={<Server size={17} />}>
          {nodes.length === 0 ? (
            <EmptyState title="No Kubernetes node telemetry available" />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Node</th>
                    <th>Status</th>
                    <th>Pressures</th>
                    <th>CPU Usage</th>
                    <th>Memory Usage</th>
                    <th>Runtime</th>
                  </tr>
                </thead>
                <tbody>
                  {nodes.map((n) => (
                    <tr key={n.name}>
                      <td>
                        <div className="mono" style={{ fontWeight: 600 }}>{n.name}</div>
                        <div className="kpi-meta">{n.osImage ?? 'Linux'}</div>
                      </td>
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
                          : 'Healthy'}
                      </td>
                      <td className="mono">
                        {n.cpuUsageMillicores !== null ? (
                          <div>
                            {formatMillicores(n.cpuUsageMillicores)} ({n.cpuUsagePercent ?? '—'}%)
                            <div className="kpi-meta">Alloc: {formatMillicores(n.cpuAllocatableMillicores)}</div>
                          </div>
                        ) : (
                          'N/A'
                        )}
                      </td>
                      <td className="mono">
                        {n.memoryUsageBytes !== null ? (
                          <div>
                            {formatBytes(n.memoryUsageBytes)} ({n.memoryUsagePercent ?? '—'}%)
                            <div className="kpi-meta">Alloc: {formatBytes(n.memoryAllocatableBytes)}</div>
                          </div>
                        ) : (
                          'N/A'
                        )}
                      </td>
                      <td className="mono">{n.kubeletVersion ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </GlassCard>

        <GlassCard title={`Monitored Deployments (${visibleDeployments.length})`} icon={<Box size={17} />}>
          {visibleDeployments.length === 0 ? (
            <EmptyState title="No monitored deployments in selected namespace" />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Deployment</th>
                    <th>Namespace</th>
                    <th>Ready / Desired</th>
                    <th>Available / Updated</th>
                    <th>State</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleDeployments.map((d) => {
                    const healthy = d.readyReplicas >= d.desiredReplicas && d.desiredReplicas > 0;
                    const selected = selectedDeployment === d.name;
                    return (
                      <tr
                        key={`${d.namespace}/${d.name}`}
                        className={`clickable-row ${selected ? 'selected-row' : ''}`}
                        onClick={() => setSelectedDeployment(selected ? 'ALL' : d.name)}
                      >
                        <td className="mono" style={{ fontWeight: 600 }}>{d.name}</td>
                        <td>{d.namespace}</td>
                        <td>
                          <StatusPill tone={healthy ? 'ok' : d.readyReplicas === 0 ? 'err' : 'warn'}>
                            {d.readyReplicas}/{d.desiredReplicas}
                          </StatusPill>
                        </td>
                        <td className="mono">{d.availableReplicas} / {d.updatedReplicas}</td>
                        <td>{d.paused ? <StatusPill tone="warn">Paused</StatusPill> : <StatusPill tone="ok">Active</StatusPill>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </GlassCard>
      </div>

      {/* Pods Table & Pod Inspector */}
      <div className={inspectedPod ? 'grid-2' : 'stack-v'}>
        <GlassCard
          title={`Pods (${visiblePods.length})`}
          subtitle="Click any pod row to inspect container states, limits, owner references, and Kubernetes events"
          icon={<Cpu size={17} />}
        >
          {visiblePods.length === 0 ? (
            <EmptyState title="No pods match active filters" />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Pod</th>
                    <th>Namespace</th>
                    <th>Workload</th>
                    <th>State</th>
                    <th>Restarts</th>
                    <th>CPU / Memory</th>
                    <th>IP / Node</th>
                  </tr>
                </thead>
                <tbody>
                  {visiblePods.map((pod) => {
                    const res = resourceMap.get(`${pod.namespace}/${pod.name}`);
                    const isSelected = inspectedPod?.podUid === pod.podUid;
                    return (
                      <tr
                        key={pod.podUid}
                        className={`clickable-row ${isSelected ? 'selected-row' : ''}`}
                        onClick={() => setInspectedPod(isSelected ? null : pod)}
                      >
                        <td>
                          <div className="mono" style={{ fontWeight: 600 }}>{pod.name}</div>
                          <div className="kpi-meta">{pod.workloadRole}</div>
                        </td>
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

        {inspectedPod && (
          <GlassCard
            title={`Pod Inspector: ${inspectedPod.name}`}
            subtitle={`UID: ${inspectedPod.podUid}`}
            icon={<HardDrive size={17} />}
            glow="blue"
            actions={
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setInspectedPod(null)}>
                <X size={13} />
                <span>Close</span>
              </button>
            }
          >
            <div className="stack-v" style={{ gap: 12 }}>
              <div className="grid-2" style={{ gap: 10 }}>
                <div className="diff-box">
                  <div className="kpi-label">Phase &amp; Readiness</div>
                  <div style={{ marginTop: 4 }}>
                    <StatusPill tone={statusTone(inspectedPod.state)} dot>{inspectedPod.state}</StatusPill>
                  </div>
                  <div className="kpi-meta" style={{ marginTop: 4 }}>
                    Phase: {inspectedPod.phase} · Restarts: {inspectedPod.restartCount}
                  </div>
                </div>
                <div className="diff-box">
                  <div className="kpi-label">Resource Limits</div>
                  <div className="mono" style={{ marginTop: 4, fontWeight: 600 }}>
                    CPU: {formatMillicores(inspectedPod.cpuLimitMillicores)} · Mem: {formatBytes(inspectedPod.memoryLimitBytes)}
                  </div>
                  <div className="kpi-meta">ReplicaSet: {inspectedPod.replicaSetName ?? 'Standalone'}</div>
                </div>
              </div>

              {inspectedPod.containerStates && inspectedPod.containerStates.length > 0 && (
                <div>
                  <div className="kpi-label" style={{ marginBottom: 6 }}>Container States</div>
                  <div className="stack-v" style={{ gap: 8 }}>
                    {inspectedPod.containerStates.map((c) => (
                      <div key={c.name} className="diff-box">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <strong className="mono">{c.name}</strong>
                          <StatusPill tone={c.ready ? 'ok' : c.state === 'waiting' ? 'warn' : 'err'}>
                            {c.state}{c.reason ? ` (${c.reason})` : ''}
                          </StatusPill>
                        </div>
                        <div className="kpi-meta" style={{ marginTop: 4 }}>
                          Restarts: {c.restartCount}
                          {c.lastTerminationReason && ` · Last terminated: ${c.lastTerminationReason} (exit ${c.lastTerminationExitCode ?? '?'})`}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="kpi-label" style={{ marginBottom: 6 }}>Pod Kubernetes Events ({podEvents.length})</div>
                {podEvents.length === 0 ? (
                  <EmptyState title="No Kubernetes events recorded for this Pod" />
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Time</th>
                          <th>Reason</th>
                          <th>Message</th>
                        </tr>
                      </thead>
                      <tbody>
                        {podEvents.slice(0, 6).map((ev) => (
                          <tr key={ev.eventId}>
                            <td className="mono">{formatDateTime(ev.sourceTimestamp ?? ev.observedTimestamp)}</td>
                            <td className="mono">{ev.reason}</td>
                            <td>{ev.message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </GlassCard>
        )}
      </div>
    </div>
  );
}
