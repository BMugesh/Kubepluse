import { Database, KeyRound, Settings, ShieldCheck } from 'lucide-react';
import type {
  ChaosHealthData,
  PolicyConfigView,
  RemediationHealthData,
  TelemetryHealthData
} from '../types/kubepulse';
import { statusTone } from '../utils/formatters';
import { EmptyState, GlassCard, StatusPill } from '../components/common/GlassCard';

interface SettingsPageProps {
  policy: PolicyConfigView | null;
  telemetryHealth: TelemetryHealthData | null;
  chaosHealth: ChaosHealthData | null;
  remediationHealth: RemediationHealthData | null;
  operatorToken: string;
  onChangeOperatorToken: (token: string) => void;
  onTogglePolicy: (patch: { autoHealEnabled?: boolean; autoRollbackEnabled?: boolean }) => void;
  prefer2DTopology: boolean;
  onTogglePrefer2D: (val: boolean) => void;
  reducedMotion: boolean;
  onToggleReducedMotion: (val: boolean) => void;
  pollIntervalMs: number;
  onChangePollIntervalMs: (ms: number) => void;
}

export function SettingsPage({
  policy,
  telemetryHealth,
  chaosHealth,
  remediationHealth,
  operatorToken,
  onChangeOperatorToken,
  onTogglePolicy,
  prefer2DTopology,
  onTogglePrefer2D,
  reducedMotion,
  onToggleReducedMotion,
  pollIntervalMs,
  onChangePollIntervalMs
}: SettingsPageProps) {
  return (
    <div className="stack-v">
      <div className="grid-2">
        {/* Policy Configuration */}
        <GlassCard
          title="Remediation Engine Policy Configuration"
          subtitle="Live policy state enforced by remediation-engine (:8083)"
          icon={<ShieldCheck size={18} />}
        >
          {!policy ? (
            <EmptyState
              title="Remediation Engine Offline"
              detail="Start remediation-engine to view and toggle autonomous self-healing policy flags."
            />
          ) : (
            <div className="stack-v" style={{ gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }} className="diff-box">
                <div>
                  <strong>Autonomous Auto-Heal</strong>
                  <div className="kpi-meta">Automatically remediate eligible failures detected by Telemetry Hub</div>
                </div>
                <button
                  type="button"
                  className={`btn btn-sm ${policy.autoHealEnabled ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => onTogglePolicy({ autoHealEnabled: !policy.autoHealEnabled })}
                >
                  {policy.autoHealEnabled ? 'ENABLED' : 'DISABLED'}
                </button>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }} className="diff-box">
                <div>
                  <strong>Autonomous Auto-Rollback</strong>
                  <div className="kpi-meta">Roll back Deployment template to prior ReplicaSet on persistent failures</div>
                </div>
                <button
                  type="button"
                  className={`btn btn-sm ${policy.autoRollbackEnabled ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => onTogglePolicy({ autoRollbackEnabled: !policy.autoRollbackEnabled })}
                >
                  {policy.autoRollbackEnabled ? 'ENABLED' : 'DISABLED'}
                </button>
              </div>

              <div className="grid-2" style={{ gap: 10 }}>
                <div className="diff-box">
                  <div className="kpi-label">Retry Budget &amp; Cooldown</div>
                  <div className="mono" style={{ marginTop: 4 }}>
                    Max Retries: {policy.maxRetriesPerResource} · Cooldown: {Math.round(policy.cooldownMs / 1000)}s
                  </div>
                </div>
                <div className="diff-box">
                  <div className="kpi-label">Verification Timeout</div>
                  <div className="mono" style={{ marginTop: 4 }}>
                    {Math.round(policy.verificationTimeoutMs / 1000)}s
                  </div>
                </div>
              </div>

              <div className="diff-box">
                <div className="kpi-label">RBAC &amp; Policy Boundaries</div>
                <div style={{ fontSize: '0.78rem', marginTop: 6 }}>
                  <div>Allowed Namespaces: <code>{policy.allowedNamespaces.join(', ')}</code></div>
                  <div style={{ marginTop: 4 }}>Protected Deployments: <code>{policy.protectedDeployments.join(', ')}</code></div>
                </div>
              </div>
            </div>
          )}
        </GlassCard>

        {/* Auth & Display Preferences */}
        <div className="stack-v">
          <GlassCard
            title="Operator Authorization"
            subtitle="Session-scoped X-KubePulse-Token header (never written to localStorage or source)"
            icon={<KeyRound size={18} />}
          >
            <label className="field">
              Operator Auth Token
              <input
                type="password"
                placeholder="Optional X-KubePulse-Token"
                value={operatorToken}
                onChange={(e) => onChangeOperatorToken(e.target.value)}
              />
            </label>
            <div className="kpi-meta" style={{ marginTop: 8 }}>
              Required for destructive Chaos scenarios, Policy updates, and Manual Remediation when <code>OPERATOR_AUTH_TOKEN</code> is configured on the backend.
            </div>
          </GlassCard>

          <GlassCard
            title="Interface & Visual Preferences"
            subtitle="Accessibility, WebGL rendering, and polling controls"
            icon={<Settings size={18} />}
          >
            <div className="stack-v" style={{ gap: 10 }}>
              <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.82rem' }}>
                <span>Use 2D SVG Cluster Topology instead of 3D WebGL</span>
                <input
                  type="checkbox"
                  checked={prefer2DTopology}
                  onChange={(e) => onTogglePrefer2D(e.target.checked)}
                />
              </label>

              <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.82rem' }}>
                <span>Reduce UI &amp; 3D Motion (prefers-reduced-motion override)</span>
                <input
                  type="checkbox"
                  checked={reducedMotion}
                  onChange={(e) => onToggleReducedMotion(e.target.checked)}
                />
              </label>

              <label className="field">
                Fallback Polling Interval
                <select value={pollIntervalMs} onChange={(e) => onChangePollIntervalMs(Number(e.target.value))}>
                  <option value={5000}>Every 5 seconds</option>
                  <option value={10000}>Every 10 seconds (Default)</option>
                  <option value={30000}>Every 30 seconds</option>
                </select>
              </label>
            </div>
          </GlassCard>
        </div>
      </div>

      {/* Backend Service Diagnostics */}
      <GlassCard title="Backend Microservice Diagnostics" icon={<Database size={18} />}>
        <div className="grid-3">
          <div className="diff-box">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Telemetry Hub (:8082)</strong>
              <StatusPill tone={telemetryHealth ? statusTone(telemetryHealth.status) : 'err'} dot>
                {telemetryHealth?.status ?? 'OFFLINE'}
              </StatusPill>
            </div>
            {telemetryHealth ? (
              <div className="kpi-meta" style={{ marginTop: 8 }}>
                <div>Kubernetes: {telemetryHealth.kubernetesConnected ? 'Connected' : 'Disconnected'}</div>
                <div>Watch Status: {telemetryHealth.watchStatus} ({telemetryHealth.activeWatches.length} watches)</div>
                <div>
                  MongoDB: {telemetryHealth.mongoConnected ? 'Connected' : 'Degraded'} (buffered:{' '}
                  {telemetryHealth.persistence.bufferedWrites}, dropped: {telemetryHealth.persistence.droppedWrites})
                </div>
              </div>
            ) : (
              <div className="kpi-meta" style={{ marginTop: 8 }}>Unreachable</div>
            )}
          </div>

          <div className="diff-box">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Remediation Engine (:8083)</strong>
              <StatusPill tone={remediationHealth ? statusTone(remediationHealth.status) : 'err'} dot>
                {remediationHealth?.status ?? 'OFFLINE'}
              </StatusPill>
            </div>
            {remediationHealth ? (
              <div className="kpi-meta" style={{ marginTop: 8 }}>
                <div>Telemetry Socket: {remediationHealth.telemetryConnected ? 'Connected' : 'Disconnected'}</div>
                <div>MongoDB Audit: {remediationHealth.mongoConnected ? 'Connected' : 'Memory Cache'}</div>
              </div>
            ) : (
              <div className="kpi-meta" style={{ marginTop: 8 }}>Unreachable</div>
            )}
          </div>

          <div className="diff-box">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Chaos Engine (:8081)</strong>
              <StatusPill tone={chaosHealth ? statusTone(chaosHealth.status) : 'err'} dot>
                {chaosHealth?.status ?? 'OFFLINE'}
              </StatusPill>
            </div>
            {chaosHealth ? (
              <div className="kpi-meta" style={{ marginTop: 8 }}>
                <div>Kubernetes: {chaosHealth.kubernetesConnected ? 'Connected' : 'Disconnected'}</div>
                <div>Target: {chaosHealth.targetNamespace ?? 'kubepulse'}/{chaosHealth.targetDeployment ?? 'victim-service'}</div>
                <div>{chaosHealth.message}</div>
              </div>
            ) : (
              <div className="kpi-meta" style={{ marginTop: 8 }}>Unreachable</div>
            )}
          </div>
        </div>
      </GlassCard>
    </div>
  );
}
