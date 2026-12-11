import { CheckCircle2, History, ShieldAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { NavPageId, RemediationExecution } from '../types/kubepulse';
import { formatDateTime, formatDurationMs, statusTone } from '../utils/formatters';
import { DonutChart, TelemetryBarChart } from '../components/common/Charts';
import { EmptyState, GlassCard, StatusPill } from '../components/common/GlassCard';

interface RecoveryHistoryPageProps {
  remediations: RemediationExecution[];
  selectedNamespace: string;
  onNavigate: (page: NavPageId, caseId?: string) => void;
}

export function RecoveryHistoryPage({
  remediations,
  selectedNamespace,
  onNavigate
}: RecoveryHistoryPageProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const filtered = useMemo(
    () =>
      remediations.filter((r) =>
        selectedNamespace === 'ALL' ? true : r.namespace === selectedNamespace
      ),
    [remediations, selectedNamespace]
  );

  const stats = useMemo(() => {
    const succeeded = filtered.filter((r) => r.status === 'SUCCEEDED').length;
    const failed = filtered.filter((r) => r.status === 'FAILED').length;
    const escalated = filtered.filter((r) => r.status === 'ESCALATED').length;
    const skippedOrPending = filtered.length - succeeded - failed - escalated;
    const repeated = filtered.filter((r) => r.attemptNumber > 1 || r.loopPrevented).length;
    const durations = filtered
      .filter((r) => r.status === 'SUCCEEDED' && r.durationMs !== null)
      .map((r) => r.durationMs as number);
    const avgDurationMs =
      durations.length > 0 ? Math.round(durations.reduce((s, d) => s + d, 0) / durations.length) : null;

    const strategyCounts = new Map<string, number>();
    for (const r of filtered) {
      strategyCounts.set(r.strategy, (strategyCounts.get(r.strategy) ?? 0) + 1);
    }

    return {
      total: filtered.length,
      succeeded,
      failed,
      escalated,
      skippedOrPending,
      repeated,
      avgDurationMs,
      strategyBars: Array.from(strategyCounts.entries()).map(([label, value]) => ({
        label,
        value,
        color:
          label === 'ESCALATE_UNRECOVERABLE'
            ? '#F5B942'
            : label === 'ROLLBACK_DEPLOYMENT'
              ? '#8B5CF6'
              : '#398BFF'
      }))
    };
  }, [filtered]);

  const selectedRem = useMemo(() => {
    if (selectedId) {
      const f = filtered.find((r) => r.remediationId === selectedId);
      if (f) return f;
    }
    return filtered[0] ?? null;
  }, [filtered, selectedId]);

  return (
    <div className="stack-v">
      {/* Audit Summary Cards */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Remediation Attempts</div>
          <div className="kpi-value">{stats.total}</div>
          <div className="kpi-meta">Recorded audit entries</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Verified Recoveries</div>
          <div className="kpi-value" style={{ color: 'var(--green)' }}>{stats.succeeded}</div>
          <div className="kpi-meta">Only counted after K8s verification</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Failed / Verification Timeout</div>
          <div className="kpi-value" style={{ color: stats.failed > 0 ? 'var(--red)' : 'var(--text)' }}>
            {stats.failed}
          </div>
          <div className="kpi-meta">Verification did not confirm health</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Escalated Safely</div>
          <div className="kpi-value" style={{ color: 'var(--amber)' }}>{stats.escalated}</div>
          <div className="kpi-meta">Unrecoverable or protected target</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Avg Verified Duration</div>
          <div className="kpi-value">{formatDurationMs(stats.avgDurationMs)}</div>
          <div className="kpi-meta">Across SUCCEEDED remediations</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Repeated / Loop-Guarded</div>
          <div className="kpi-value">{stats.repeated}</div>
          <div className="kpi-meta">Multi-attempt or cooldown-gated</div>
        </div>
      </div>

      <div className="grid-2">
        <GlassCard title="Verification Outcomes" icon={<CheckCircle2 size={17} />}>
          <DonutChart
            centerValue={String(stats.total)}
            centerLabel="Attempts"
            segments={[
              { label: 'Verified Succeeded', value: stats.succeeded, color: '#36D67E' },
              { label: 'Failed / Timed Out', value: stats.failed, color: '#F05252' },
              { label: 'Escalated', value: stats.escalated, color: '#F5B942' },
              { label: 'Skipped / Active', value: stats.skippedOrPending, color: '#398BFF' }
            ]}
          />
        </GlassCard>

        <GlassCard title="Remediation Strategies Used" icon={<ShieldAlert size={17} />}>
          <TelemetryBarChart
            items={stats.strategyBars}
            emptyTitle="No remediation strategies executed yet"
          />
        </GlassCard>
      </div>

      <div className="grid-2">
        <GlassCard
          title={`Chronological Remediation Audit (${filtered.length})`}
          subtitle="Select an entry to inspect Before/After Kubernetes snapshots and verification proof"
          icon={<History size={17} />}
        >
          {filtered.length === 0 ? (
            <EmptyState title="No remediation audit history recorded yet" />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>ID / Strategy</th>
                    <th>Target</th>
                    <th>Trigger / Retry</th>
                    <th>Outcome</th>
                    <th>Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((r) => {
                    const isSel = selectedRem?.remediationId === r.remediationId;
                    return (
                      <tr
                        key={r.remediationId}
                        className={`clickable-row ${isSel ? 'selected-row' : ''}`}
                        onClick={() => setSelectedId(r.remediationId)}
                      >
                        <td>
                          <div className="mono" style={{ fontWeight: 600 }}>{r.strategy}</div>
                          <div className="kpi-meta mono">{r.remediationId}</div>
                        </td>
                        <td>
                          <div className="mono">{r.namespace}/{r.targetName}</div>
                          <div className="kpi-meta">{r.failureCategory}</div>
                        </td>
                        <td className="mono">
                          {r.triggeredBy} ({r.attemptNumber}/{r.maxAttempts})
                        </td>
                        <td>
                          <StatusPill tone={statusTone(r.status)} dot>{r.status}</StatusPill>
                        </td>
                        <td className="mono">{formatDurationMs(r.durationMs)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </GlassCard>

        <GlassCard
          title={selectedRem ? `Verification Evidence: ${selectedRem.remediationId}` : 'Evidence Inspector'}
          subtitle={selectedRem ? `${selectedRem.strategy} · Started ${formatDateTime(selectedRem.startedAt)}` : undefined}
          glow={selectedRem ? (selectedRem.status === 'SUCCEEDED' ? 'green' : selectedRem.status === 'FAILED' || selectedRem.status === 'ESCALATED' ? 'red' : 'amber') : 'none'}
          actions={
            selectedRem && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onNavigate('self-healing', selectedRem.failureId)}
              >
                Inspect 6-Stage Case
              </button>
            )
          }
        >
          {!selectedRem ? (
            <EmptyState title="Select a remediation record to inspect evidence" />
          ) : (
            <div className="stack-v" style={{ gap: 12 }}>
              <div className="diff-box">
                <div className="kpi-label">Verification Proof</div>
                <div style={{ marginTop: 6, fontSize: '0.82rem' }}>
                  {selectedRem.verificationSummary ?? selectedRem.message}
                </div>
              </div>

              <div className="diff-grid">
                <div className="diff-box before">
                  <div className="kpi-label">Before State</div>
                  {selectedRem.beforeState ? (
                    <div style={{ marginTop: 6, fontSize: '0.78rem' }}>
                      <div>Ready: <strong className="mono">{String(selectedRem.beforeState.ready)}</strong></div>
                      <div style={{ color: 'var(--text-secondary)', marginTop: 4 }}>{selectedRem.beforeState.detail}</div>
                    </div>
                  ) : (
                    <div className="kpi-meta">No snapshot captured</div>
                  )}
                </div>

                <div className={`diff-box ${selectedRem.afterState?.ready ? 'after-ok' : 'after-err'}`}>
                  <div className="kpi-label">After State</div>
                  {selectedRem.afterState ? (
                    <div style={{ marginTop: 6, fontSize: '0.78rem' }}>
                      <div>Ready: <strong className="mono">{String(selectedRem.afterState.ready)}</strong></div>
                      <div style={{ color: 'var(--text-secondary)', marginTop: 4 }}>{selectedRem.afterState.detail}</div>
                    </div>
                  ) : (
                    <div className="kpi-meta">No post-check snapshot</div>
                  )}
                </div>
              </div>
            </div>
          )}
        </GlassCard>
      </div>
    </div>
  );
}
