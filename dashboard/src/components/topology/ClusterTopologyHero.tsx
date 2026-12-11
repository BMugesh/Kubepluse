import { Component, type ErrorInfo, lazy, type ReactNode, Suspense, useEffect, useState } from 'react';
import type { ClusterNodeInfo, MonitoredDeployment, MonitoredPod } from '../../types/kubepulse';
import type { TopologySelectedNode } from './ClusterTopology3D';

const LazyClusterTopology3D = lazy(() => import('./ClusterTopology3D'));

function detectWebGLSupport(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (typeof navigator !== 'undefined' && navigator.userAgent.includes('jsdom')) return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(
      window.WebGLRenderingContext &&
        (canvas.getContext('webgl2') || canvas.getContext('webgl'))
    );
  } catch {
    return false;
  }
}

class TopologyErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(_err: Error, _info: ErrorInfo) {
    // Gracefully fall back to 2D SVG topology
  }
  render() {
    return this.state.hasError ? this.props.fallback : this.props.children;
  }
}

function SvgClusterTopologyFallback({
  nodes,
  deployments,
  pods,
  connected,
  onSelectNode
}: {
  nodes: ClusterNodeInfo[];
  deployments: MonitoredDeployment[];
  pods: MonitoredPod[];
  connected: boolean;
  onSelectNode?: (node: TopologySelectedNode) => void;
}) {
  const [hovered, setHovered] = useState<TopologySelectedNode | null>(null);
  const cx = 290;
  const cy = 145;
  const primaryNode = nodes[0];
  const hubColor = !connected
    ? '#F05252'
    : primaryNode && !primaryNode.ready
      ? '#F05252'
      : '#398BFF';

  const visibleDeps = deployments.slice(0, 6);
  const visiblePods = pods.slice(0, 16);

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <svg
        viewBox="0 0 580 290"
        style={{ width: '100%', height: '100%', display: 'block' }}
        role="img"
        aria-label="Kubernetes cluster topology diagram"
      >
        <defs>
          <radialGradient id="kp-hub-glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={hubColor} stopOpacity="0.35" />
            <stop offset="100%" stopColor={hubColor} stopOpacity="0" />
          </radialGradient>
        </defs>

        <circle cx={cx} cy={cy} r={110} fill="none" stroke="rgba(57,139,255,0.14)" strokeDasharray="4 4" />
        <circle cx={cx} cy={cy} r={62} fill="url(#kp-hub-glow)" />

        {visibleDeps.map((dep, idx) => {
          const angle = (idx / Math.max(1, visibleDeps.length)) * Math.PI * 2 - Math.PI / 2;
          const dx = cx + Math.cos(angle) * 76;
          const dy = cy + Math.sin(angle) * 62;
          const depColor =
            dep.desiredReplicas > 0 && dep.readyReplicas >= dep.desiredReplicas
              ? '#36D67E'
              : dep.readyReplicas === 0
                ? '#F05252'
                : '#F5B942';

          const childPods = visiblePods.filter(
            (p) => p.namespace === dep.namespace && p.deploymentName === dep.name
          );

          return (
            <g key={`${dep.namespace}/${dep.name}`}>
              <line x1={cx} y1={cy} x2={dx} y2={dy} stroke={depColor} strokeOpacity="0.35" strokeWidth="1.5" />
              {childPods.map((pod, pIdx) => {
                const spread = (pIdx - (childPods.length - 1) / 2) * 0.46;
                const pa = angle + spread;
                const px = dx + Math.cos(pa) * 52;
                const py = dy + Math.sin(pa) * 44;
                const pColor = pod.ready && pod.state === 'Ready' ? '#36D67E' : pod.state === 'Failed' ? '#F05252' : '#F5B942';
                const nodeData: TopologySelectedNode = {
                  kind: 'Pod',
                  name: pod.name,
                  namespace: pod.namespace,
                  podUid: pod.podUid,
                  status: pod.state,
                  detail: `${pod.namespace} · restarts=${pod.restartCount}`
                };
                return (
                  <g
                    key={pod.podUid}
                    style={{ cursor: 'pointer' }}
                    onMouseEnter={() => setHovered(nodeData)}
                    onMouseLeave={() => setHovered(null)}
                    onClick={() => onSelectNode?.(nodeData)}
                  >
                    <line x1={dx} y1={dy} x2={px} y2={py} stroke={pColor} strokeOpacity="0.32" strokeWidth="1.2" />
                    <circle cx={px} cy={py} r={8.5} fill="#0a1020" stroke={pColor} strokeWidth="2" />
                    <circle cx={px} cy={py} r={3.5} fill={pColor} />
                  </g>
                );
              })}

              <g
                style={{ cursor: 'pointer' }}
                onMouseEnter={() =>
                  setHovered({
                    kind: 'Deployment',
                    name: dep.name,
                    namespace: dep.namespace,
                    status: `${dep.readyReplicas}/${dep.desiredReplicas} Ready`,
                    detail: `ns=${dep.namespace}`
                  })
                }
                onMouseLeave={() => setHovered(null)}
                onClick={() =>
                  onSelectNode?.({
                    kind: 'Deployment',
                    name: dep.name,
                    namespace: dep.namespace,
                    status: `${dep.readyReplicas}/${dep.desiredReplicas} Ready`,
                    detail: `ns=${dep.namespace}`
                  })
                }
              >
                <rect x={dx - 13} y={dy - 13} width={26} height={26} rx={7} fill="#101827" stroke={depColor} strokeWidth="2" />
                <text x={dx} y={dy + 3.5} textAnchor="middle" fill="#e9eef7" fontSize="9.5" fontWeight="700">
                  {dep.readyReplicas}/{dep.desiredReplicas}
                </text>
              </g>
            </g>
          );
        })}

        {/* Central Node */}
        <g
          style={{ cursor: 'pointer' }}
          onClick={() =>
            onSelectNode?.({
              kind: 'Node',
              name: primaryNode?.name ?? 'cluster',
              status: primaryNode?.status ?? (connected ? 'Connected' : 'Disconnected'),
              detail: primaryNode?.kubeletVersion ?? 'Kubernetes control plane'
            })
          }
        >
          <polygon
            points={`${cx},${cy - 23} ${cx + 21},${cy - 10} ${cx + 21},${cy + 10} ${cx},${cy + 23} ${cx - 21},${cy + 10} ${cx - 21},${cy - 10}`}
            fill="#101827"
            stroke={hubColor}
            strokeWidth="2.2"
          />
          <text x={cx} y={cy + 3.5} textAnchor="middle" fill="#e9eef7" fontSize="9" fontWeight="700">
            K8s
          </text>
        </g>
      </svg>

      {hovered && (
        <div className="topology-tooltip" style={{ left: 12, bottom: 12 }}>
          <div style={{ fontWeight: 700 }}>{hovered.kind}: {hovered.name}</div>
          <div style={{ color: 'var(--accent-blue)', fontSize: '0.72rem' }}>Status: {hovered.status}</div>
          <div style={{ color: 'var(--text-secondary)', fontSize: '0.7rem' }}>{hovered.detail}</div>
        </div>
      )}
    </div>
  );
}

export function ClusterTopologyHero({
  nodes,
  deployments,
  pods,
  connected,
  prefer2D = false,
  reducedMotion = false,
  onSelectNode
}: {
  nodes: ClusterNodeInfo[];
  deployments: MonitoredDeployment[];
  pods: MonitoredPod[];
  connected: boolean;
  prefer2D?: boolean;
  reducedMotion?: boolean;
  onSelectNode?: (node: TopologySelectedNode) => void;
}) {
  const [webglSupported, setWebglSupported] = useState(false);

  useEffect(() => {
    setWebglSupported(detectWebGLSupport());
  }, []);

  const fallback = (
    <SvgClusterTopologyFallback
      nodes={nodes}
      deployments={deployments}
      pods={pods}
      connected={connected}
      onSelectNode={onSelectNode}
    />
  );

  const use3D = webglSupported && !prefer2D;

  return (
    <div className="topology-stage">
      <div
        style={{
          position: 'absolute',
          top: 10,
          left: 12,
          zIndex: 3,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          pointerEvents: 'none'
        }}
      >
        <span className="pill info" style={{ fontSize: '0.68rem', padding: '2px 8px' }}>
          {use3D ? '3D WebGL Topology' : 'Interactive SVG Topology'}
        </span>
        <span style={{ fontSize: '0.69rem', color: 'var(--text-secondary)' }}>
          Click node to inspect workload
        </span>
      </div>

      {use3D ? (
        <TopologyErrorBoundary fallback={fallback}>
          <Suspense fallback={fallback}>
            <LazyClusterTopology3D
              nodes={nodes}
              deployments={deployments}
              pods={pods}
              connected={connected}
              reducedMotion={reducedMotion}
              onSelectNode={onSelectNode}
            />
          </Suspense>
        </TopologyErrorBoundary>
      ) : (
        fallback
      )}
    </div>
  );
}
