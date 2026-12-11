import type {
  FailureRecord,
  IncidentRecord,
  PolicyConfigView,
  RemediationExecution
} from '../types/kubepulse';
import { formatDurationMs, statusTone } from '../utils/formatters';
import { EmptyState, GlassCard, StatusPill } from './common/GlassCard';

interface FailuresAndRemediationPanelProps {
  failures: FailureRecord[];
  incidents: IncidentRecord[];
  remediations: RemediationExecution[];
  policy: PolicyConfigView | null;
  busyActionId: string | null;
  onTogglePolicy: (patch: { autoHealEnabled?: boolean; autoRollbackEnabled?: boolean }) => void;
  onManualRemediate: (failure: FailureRecord) => void;
}

export function FailuresAndRemediationPanel({
  failures,
  incidents,
  remediations,
  policy,
  busyActionId,
  onTogglePolicy,
  onManualRemediate
}: FailuresAndRemediationPanelProps) {
  return (
    <div className="stack-v">
      <GlassCard
        title="Autonomous Self-Healing Policy Engine"
        actions={
          policy ? (
            <>
              <button
                type="button"
                className={`btn btn-sm ${policy.autoHealEnabled ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => onTogglePolicy({ autoHealEnabled: !policy.autoHealEnabled })}
              >
                Auto-Heal: {policy.autoHealEnabled ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${policy.autoRollbackEnabled ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => onTogglePolicy({ autoRollbackEnabled: !policy.autoRollbackEnabled })}
              >
                Auto-Rollback: {policy.autoRollbackEnabled ? 'ON' : 'OFF'}
              </button>
              <StatusPill tone="info">
                Max Retries: {policy.maxRetriesPerResource} · Cooldown: {Math.round(policy.cooldownMs / 1000)}s
              </StatusPill>
            </>
          ) : (
            <StatusPill tone="err">Remediation Engine Offline</StatusPill>
          )
        }
      >
        {policy && (
          <div className="kpi-meta">
            Allowed namespaces: <code>{policy.allowedNamespaces.join(', ')}</code> · Protected control plane:{' '}
            <code>{policy.protectedDeployments.join(', ')}</code>
          </div>
        )}
      </GlassCard>

      <div className="grid-2">
        <GlassCard title={`Detected Failures (${failures.length})`}>
          {failures.length === 0 ? (
            <EmptyState title="No failures recorded. Cluster telemetry is clean." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Category</th>
                    <th>Resource</th>
                    <th>Status</th>
                    <th>Count</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {failures.map((f) => (
                    <tr key={f.failureId}>
                      <td>
                        <strong>{f.category}</strong>
                        <div className="kpi-meta">{f.severity}</div>
                      </td>
                      <td>
                        <span className="mono">
                          {f.namespace}/{f.resourceName}
                        </span>
                        <div className="kpi-meta">{f.message}</div>
                      </td>
                      <td>
                        <StatusPill tone={statusTone(f.status)} dot>{f.status}</StatusPill>
                      </td>
                      <td className="mono">{f.occurrenceCount}</td>
                      <td>
                        {f.status !== 'RESOLVED' && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={!policy || busyActionId === f.failureId}
                            onClick={() => onManualRemediate(f)}
                          >
                            {busyActionId === f.failureId ? 'Running...' : 'Remediate'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </GlassCard>

        <GlassCard title={`Remediation Execution History (${remediations.length})`}>
          {remediations.length === 0 ? (
            <EmptyState title="No remediation actions executed yet." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Strategy &amp; Target</th>
                    <th>Attempt</th>
                    <th>Result</th>
                    <th>Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {remediations.map((r) => (
                    <tr key={r.remediationId}>
                      <td>
                        <span className="mono">{r.strategy}</span>
                        <div className="kpi-meta">
                          {r.namespace}/{r.targetName} ({r.failureCategory})
                        </div>
                        {r.beforeState && r.afterState && (
                          <div className="kpi-meta">
                            Before: ready={String(r.beforeState.ready)} · After: ready={String(r.afterState.ready)}
                          </div>
                        )}
                        <div className="kpi-meta">{r.verificationSummary ?? r.message}</div>
                      </td>
                      <td className="mono">
                        {r.attemptNumber}/{r.maxAttempts}
                        <div className="kpi-meta">{r.triggeredBy}</div>
                      </td>
                      <td>
                        <StatusPill tone={statusTone(r.status)} dot>{r.status}</StatusPill>
                      </td>
                      <td className="mono">{formatDurationMs(r.durationMs)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </GlassCard>
      </div>

      <GlassCard title={`Incidents & Recovery Verification History (${incidents.length})`}>
        {incidents.length === 0 ? (
          <EmptyState title="No incidents recorded yet." />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Incident ID</th>
                  <th>Type</th>
                  <th>Disrupted Pod</th>
                  <th>Replacement</th>
                  <th>Status</th>
                  <th>Observed Recovery</th>
                  <th>Experiment ID</th>
                </tr>
              </thead>
              <tbody>
                {incidents.map((inc) => (
                  <tr key={inc.incidentId}>
                    <td className="mono">{inc.incidentId}</td>
                    <td>{inc.incidentType}</td>
                    <td className="mono">{inc.originalPodName}</td>
                    <td className="mono">{inc.replacementPodName ?? '—'}</td>
                    <td>
                      <StatusPill tone={statusTone(inc.status)} dot>{inc.status}</StatusPill>
                    </td>
                    <td className="mono">{formatDurationMs(inc.observedRecoveryTimeMs)}</td>
                    <td className="mono">{inc.relatedExperimentId ?? 'External / Manual'}</td>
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
