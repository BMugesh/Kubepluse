export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.round((ms % 60_000) / 1000);
  return `${mins}m ${secs}s`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${Math.round(kib)} Ki`;
  const mib = kib / 1024;
  if (mib < 1024) return `${Math.round(mib)} Mi`;
  return `${(mib / 1024).toFixed(2)} Gi`;
}

export function formatMillicores(m: number | null | undefined): string {
  if (m === null || m === undefined || Number.isNaN(m)) return '—';
  if (m >= 1000) return `${(m / 1000).toFixed(2)} cores`;
  return `${Math.round(m)}m`;
}

export function formatClockTime(input: string | number | Date | null | undefined): string {
  if (!input) return '—';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function formatDateTime(input: string | number | Date | null | undefined): string {
  if (!input) return '—';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

export function formatRelativeTime(input: string | number | Date | null | undefined): string {
  if (!input) return '—';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

export function statusTone(
  status: string
): 'ok' | 'warn' | 'err' | 'info' | 'violet' | 'neutral' {
  const s = status.toUpperCase();
  if (['RECOVERED', 'SUCCEEDED', 'RESOLVED', 'READY', 'UP', 'COMPLETED', 'ACTIVE'].includes(s)) {
    return 'ok';
  }
  if (['FAILED', 'TIMED_OUT', 'ESCALATED', 'CRITICAL', 'DOWN', 'NOTREADY', 'CRASHLOOPBACKOFF', 'OOMKILLED'].includes(s)) {
    return 'err';
  }
  if (['VERIFYING', 'RECOVERING', 'REMEDIATING', 'INVESTIGATING', 'PENDING', 'NOT READY', 'TERMINATING', 'DEGRADED', 'WARNING', 'HIGH', 'SKIPPED', 'CANCELLED'].includes(s)) {
    return 'warn';
  }
  if (['DETECTED', 'OPEN', 'EXECUTING', 'RUNNING', 'CREATED', 'MEDIUM'].includes(s)) {
    return 'info';
  }
  return 'neutral';
}

export const SYSTEM_PROTECTED_NAMESPACES = new Set([
  'kube-system',
  'kube-public',
  'kube-node-lease',
  'default'
]);
