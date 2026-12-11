import { AlertTriangle, ArrowRight, Filter } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { loadIncidentDetail } from '../services/api';
import type {
  FailureRecord,
  IncidentRecord,
  NavPageId,
  NormalizedK8sEvent
} from '../types/kubepulse';
import { formatDateTime, formatDurationMs, statusTone } from '../utils/formatters';
import { EmptyState, GlassCard, StatusPill } from '../components/common/GlassCard';

interface IncidentsPageProps {
  incidents: IncidentRecord[];
  failures: FailureRecord[];
  selectedNamespace: string;
  onNavigate: (page: NavPageId, caseId?: string) => void;
}

export function IncidentsPage({
  incidents,
  failures,
  selectedNamespace,
  onNavigate
}: IncidentsPageProps) {
  const [severityFilter, setSeverityFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [timeWindow, setTimeWindow] = useState<'15m' | '1h' | '24h' | 'ALL'>('ALL');
  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ incident: IncidentRecord; events: NormalizedK8sEvent[] } | null>(null);

  const categories = useMemo(
    () => Array.from(new Set(incidents.map((i) => i.incidentType))).sort(),
    [incidents]
  );

  const filteredIncidents = useMemo(() => {
    const now = Date.now();
    return incidents.filter((inc) => {
      if (selectedNamespace !== 'ALL' && inc.namespace !== selectedNamespace) return false;
      if (severityFilter !== 'ALL' && inc.severity !== severityFilter) return false;
      if (statusFilter !== 'ALL' && inc.status !== statusFilter) return false;
      if (categoryFilter !== 'ALL' && inc.incidentType !== categoryFilter) return false;
      if (timeWindow !== 'ALL') {
        const ts = new Date(inc.detectionTimestamp).getTime();
        const limit = timeWindow === '15m' ? 15 * 60_000 : timeWindow === '1h' ? 60 * 60_000 : 24 * 3600_000;
        if (now - ts > limit) return false;
      }
      return true;
    });
  }, [incidents, selectedNamespace, severityFilter, statusFilter, categoryFilter, timeWindow]);

  const activeIncident = useMemo(() => {
    if (selectedIncidentId) {
      const found = filteredIncidents.find((i) => i.incidentId === selectedIncidentId);
      if (found) return found;
    }
    return filteredIncidents[0] ?? null;
  }, [filteredIncidents, selectedIncidentId]);

  useEffect(() => {
    if (!activeIncident) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    void loadIncidentDetail(activeIncident.incidentId)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch(() => {
        if (!cancelled) setDetail(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeIncident?.incidentId]);

  const matchingFailure = useMemo(() => {
    if (!activeIncident) return null;
    return (
      failures.find(
        (f) =>
          f.relatedIncidentId === activeIncident.incidentId ||
          (f.namespace === activeIncident.namespace && f.resourceName === activeIncident.originalPodName)
      ) ?? null
    );
  }, [activeIncident, failures]);

  const shownInc = detail?.incident ?? activeIncident;

  return (
    <div className="stack-v">
      <GlassCard title="Incident Filters" icon={<Filter size={17} />}>
        <div className="form-grid" style={{ marginBottom: 0 }}>
          <label className="field">
            Severity
            <select value={severityFilter} onChange={(e) => setSeverityFilter(e.target.value)}>
              <option value="ALL">All Severities</option>
              <option value="CRITICAL">CRITICAL</option>
              <option value="HIGH">HIGH</option>
              <option value="MEDIUM">MEDIUM</option>
              <option value="LOW">LOW</option>
            </select>
          </label>
          <label className="field">
            Status
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="ALL">All Statuses</option>
              <option value="DETECTED">DETECTED</option>
              <option value="INVESTIGATING">INVESTIGATING</option>
              <option value="RECOVERING">RECOVERING</option>
              <option value="RECOVERED">RECOVERED</option>
              <option value="FAILED">FAILED</option>
              <option value="TIMED_OUT">TIMED_OUT</option>
            </select>
          </label>
          <label className="field">
            Incident Type
            <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
              <option value="ALL">All Types</option>
              {categories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </label>
          <label className="field">
            Time Range
            <select value={timeWindow} onChange={(e) => setTimeWindow(e.target.value as typeof timeWindow)}>
              <option value="ALL">All Persisted History</option>
              <option value="15m">Last 15 minutes</option>
              <option value="1h">Last 1 hour</option>
              <option value="24h">Last 24 hours</option>
            </select>
          </label>
        </div>
      </GlassCard>

      <div className="grid-2">
        <GlassCard
          title={`Incidents (${filteredIncidents.length})`}
          subtitle="Click any incident to inspect its verification timeline and open in Self-Healing Center"
          icon={<AlertTriangle size={17} />}
        >
          {filteredIncidents.length === 0 ? (
            <EmptyState title="No incidents match active filters" />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Incident ID</th>
                    <th>Category &amp; Workload</th>
                    <th>Severity</th>
                    <th>Status</th>
                    <th>Detected</th>
                    <th>Recovery</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredIncidents.map((inc) => {
                    const isSel = activeIncident?.incidentId === inc.incidentId;
                    return (
                      <tr
                        key={inc.incidentId}
                        className={`clickable-row ${isSel ? 'selected-row' : ''}`}
                        onClick={() => setSelectedIncidentId(inc.incidentId)}
                      >
                        <td className="mono">{inc.incidentId.slice(0, 14)}</td>
                        <td>
                          <div style={{ fontWeight: 600 }}>{inc.incidentType}</div>
                          <div className="mono kpi-meta">
                            {inc.namespace}/{inc.originalPodName}
                          </div>
                        </td>
                        <td>
                          <StatusPill tone={statusTone(inc.severity)}>{inc.severity}</StatusPill>
                        </td>
                        <td>
                          <StatusPill tone={statusTone(inc.status)} dot>{inc.status}</StatusPill>
                        </td>
                        <td className="mono">{formatDateTime(inc.detectionTimestamp)}</td>
                        <td className="mono">{formatDurationMs(inc.observedRecoveryTimeMs)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </GlassCard>

        <GlassCard
          title={shownInc ? `Incident Detail: ${shownInc.incidentId}` : 'Incident Detail'}
          subtitle={shownInc ? `${shownInc.namespace} / ${shownInc.deploymentName}` : 'Select an incident'}
          glow={shownInc ? (shownInc.status === 'RECOVERED' ? 'green' : shownInc.status === 'FAILED' || shownInc.status === 'TIMED_OUT' ? 'red' : 'amber') : 'none'}
          actions={
            shownInc && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() =>
                  onNavigate('self-healing', matchingFailure?.failureId ?? shownInc.incidentId)
                }
              >
                <span>Open 6-Stage Pipeline</span>
                <ArrowRight size={13} />
              </button>
            )
          }
        >
          {!shownInc ? (
            <EmptyState title="Select an incident from the table" />
          ) : (
            <div className="stack-v" style={{ gap: 14 }}>
              <div className="grid-2" style={{ gap: 10 }}>
                <div className="diff-box">
                  <div className="kpi-label">Original Disrupted Pod</div>
                  <div className="mono" style={{ fontWeight: 600, marginTop: 4 }}>{shownInc.originalPodName}</div>
                  <div className="kpi-meta">Detected: {formatDateTime(shownInc.detectionTimestamp)}</div>
                </div>
                <div className="diff-box">
                  <div className="kpi-label">Replacement &amp; Verification</div>
                  <div className="mono" style={{ fontWeight: 600, marginTop: 4 }}>
                    {shownInc.replacementPodName ?? 'Awaiting / Same-pod'}
                  </div>
                  <div className="kpi-meta">
                    Observed recovery: {formatDurationMs(shownInc.observedRecoveryTimeMs)}
                  </div>
                </div>
              </div>

              {shownInc.timeline && shownInc.timeline.length > 0 && (
                <div>
                  <div className="kpi-label" style={{ marginBottom: 8 }}>Incident State Transitions</div>
                  <div className="activity-timeline">
                    {shownInc.timeline.map((t, i) => (
                      <div key={`${t.timestamp}-${i}`} className="activity-entry">
                        <span className={`activity-entry-dot ${statusTone(t.status) === 'neutral' || statusTone(t.status) === 'violet' ? 'info' : statusTone(t.status) as 'ok' | 'warn' | 'err' | 'info'}`} />
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                          <strong style={{ fontSize: '0.8rem' }}>{t.status}</strong>
                          <span className="mono" style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                            {formatDateTime(t.timestamp)}
                          </span>
                        </div>
                        <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>{t.note}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="kpi-label" style={{ marginBottom: 6 }}>
                  Correlated Kubernetes Events ({detail?.events.length ?? 0})
                </div>
                {!detail || detail.events.length === 0 ? (
                  <EmptyState title="No Kubernetes events linked to this incident" />
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Reason</th>
                          <th>Type</th>
                          <th>Message</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.events.map((ev) => (
                          <tr key={ev.eventId}>
                            <td className="mono">{ev.reason}</td>
                            <td>
                              <StatusPill tone={ev.eventType === 'Warning' ? 'warn' : 'info'}>
                                {ev.eventType}
                              </StatusPill>
                            </td>
                            <td>{ev.message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </GlassCard>
      </div>
    </div>
  );
}
