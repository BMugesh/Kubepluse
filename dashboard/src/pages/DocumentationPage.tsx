import { BookOpen, Layers, ShieldCheck, Terminal } from 'lucide-react';
import { GlassCard, StatusPill } from '../components/common/GlassCard';

export function DocumentationPage() {
  const workflowSteps = [
    { step: '01 · DETECT', owner: 'Telemetry Hub', detail: 'Watches Kubernetes Pods, Deployments, ReplicaSets, Events, metrics.k8s.io, and HTTP probes; classifies 11 failure categories with startup grace & dedup.' },
    { step: '02 · UNDERSTAND', owner: 'Telemetry Hub', detail: 'Captures container waiting/termination exit codes, replica baselines, correlated Chaos experiments, and Kubernetes events.' },
    { step: '03 · DECIDE', owner: 'Remediation Engine', detail: 'PolicyEngine enforces namespace allowlists, protected deployments, cooldown windows, bounded retry budgets, and picks an action or ESCALATE_UNRECOVERABLE.' },
    { step: '04 · FIX', owner: 'Remediation Engine', detail: 'Captures beforeState and executes scoped K8s operation (recreate unhealthy pod, restore replicas, rollout restart, or rollback) with 409 conflict retries.' },
    { step: '05 · VERIFY', owner: 'Recovery Verifier', detail: 'Independently polls live Kubernetes Pods & Deployments until replacement Ready + desiredReplicas met, or marks FAILED/ESCALATED on timeout.' },
    { step: '06 · LEARN', owner: 'MongoDB Audit', detail: 'Persists full failure, incident timeline, recovery duration, before/after state, and prevents silent recurrence loops.' }
  ];

  return (
    <div className="stack-v">
      <GlassCard
        title="Healix Architecture & Autonomous Self-Healing Workflow"
        subtitle="DETECT → UNDERSTAND → DECIDE → FIX → VERIFY → LEARN"
        icon={<BookOpen size={18} />}
        glow="blue"
      >
        <div className="grid-3">
          {workflowSteps.map((s) => (
            <div key={s.step} className="diff-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <strong className="mono" style={{ color: 'var(--accent-blue)' }}>{s.step}</strong>
                <StatusPill tone="info">{s.owner}</StatusPill>
              </div>
              <div style={{ fontSize: '0.79rem', color: 'var(--text-secondary)' }}>{s.detail}</div>
            </div>
          ))}
        </div>
      </GlassCard>

      <div className="grid-2">
        <GlassCard title="11-Category Failure Classifier & Policy Matrix" icon={<ShieldCheck size={17} />}>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Default Policy Strategy</th>
                </tr>
              </thead>
              <tbody>
                {[
                  ['DEPLOYMENT_REPLICA_MISMATCH', 'RESTORE_DEPLOYMENT_REPLICAS (or ROLLBACK_DEPLOYMENT)'],
                  ['CRASH_LOOP_BACKOFF', 'RECREATE_UNHEALTHY_POD'],
                  ['OOM_KILLED', 'RECREATE_UNHEALTHY_POD'],
                  ['RESTART_SPIKE', 'RECREATE_UNHEALTHY_POD'],
                  ['POD_READINESS_FAILURE', 'RECREATE_UNHEALTHY_POD / ROLLBACK_DEPLOYMENT'],
                  ['APP_HEALTH_CHECK_FAILURE', 'ROLLOUT_RESTART_DEPLOYMENT'],
                  ['POD_DELETED', 'MONITOR_ONLY (ReplicaSet reconciles)'],
                  ['IMAGE_PULL_BACKOFF', 'ESCALATE_UNRECOVERABLE (Registry/Tag issue)'],
                  ['NODE_NOT_READY', 'ESCALATE_UNRECOVERABLE (Operator required)'],
                  ['HIGH_CPU_UTILIZATION', 'ESCALATE_UNRECOVERABLE (Capacity alert)'],
                  ['HIGH_MEMORY_UTILIZATION', 'ESCALATE_UNRECOVERABLE (Capacity alert)']
                ].map(([cat, strat]) => (
                  <tr key={cat}>
                    <td className="mono">{cat}</td>
                    <td className="mono" style={{ color: 'var(--text-secondary)' }}>{strat}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassCard>

        <GlassCard title="Least-Privilege RBAC & Honest Limitations" icon={<Layers size={17} />}>
          <div className="stack-v" style={{ gap: 10, fontSize: '0.81rem' }}>
            <div className="diff-box">
              <strong>Read-Only Telemetry Hub</strong>
              <div className="kpi-meta" style={{ marginTop: 4 }}>
                Cluster-wide read for nodes, namespaces, and <code>metrics.k8s.io</code>; namespaced read-only watches in <code>kubepulse</code> and <code>kubepulse-test</code>; zero Secrets or Pod delete permissions.
              </div>
            </div>
            <div className="diff-box">
              <strong>Namespace-Scoped Chaos &amp; Remediation</strong>
              <div className="kpi-meta" style={{ marginTop: 4 }}>
                Blocked from <code>kube-system</code>, <code>default</code>, and protected control-plane Deployments. Unprivileged Nginx dashboard container mounts zero ServiceAccount tokens.
              </div>
            </div>
            <div className="diff-box">
              <strong>Honest CNI Boundary (`NETWORK_DISRUPTION`)</strong>
              <div className="kpi-meta" style={{ marginTop: 4 }}>
                Minikube default <code>kindnet</code> CNI does not enforce NetworkPolicy; Chaos Engine explicitly returns HTTP <code>501 Not Implemented</code> rather than simulating fake packet loss.
              </div>
            </div>
          </div>
        </GlassCard>
      </div>

      <GlassCard title="Integrated Backend REST & Socket.IO Contracts" icon={<Terminal size={17} />}>
        <div className="grid-3">
          <div className="diff-box">
            <strong>Telemetry Hub (/api/telemetry)</strong>
            <div className="mono kpi-meta" style={{ marginTop: 6 }}>
              /health · /pods · /deployments · /nodes · /namespaces · /resources · /metrics · /failures · /incidents · /events · /remediations · Socket.IO /socket.io
            </div>
          </div>
          <div className="diff-box">
            <strong>Chaos Engine (/api/chaos)</strong>
            <div className="mono kpi-meta" style={{ marginTop: 6 }}>
              /health · /pods · /kill-pod · /experiments · /scenarios/capabilities · /scenarios · /scenarios/:id/cancel · /scenarios/:id/cleanup
            </div>
          </div>
          <div className="diff-box">
            <strong>Remediation Engine (/api/remediation)</strong>
            <div className="mono kpi-meta" style={{ marginTop: 6 }}>
              /health · /policies (GET/PUT) · /executions · /executions/:id · /trigger (POST + confirmAction)
            </div>
          </div>
        </div>
      </GlassCard>
    </div>
  );
}
