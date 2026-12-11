import type { ReactNode } from 'react';

interface GlassCardProps {
  title?: string;
  subtitle?: string;
  icon?: ReactNode;
  actions?: ReactNode;
  glow?: 'blue' | 'green' | 'amber' | 'red' | 'none';
  interactive?: boolean;
  className?: string;
  children: ReactNode;
}

export function GlassCard({
  title,
  subtitle,
  icon,
  actions,
  glow = 'none',
  interactive = false,
  className = '',
  children
}: GlassCardProps) {
  const glowClass = glow !== 'none' ? `hero-glow-${glow}` : '';
  return (
    <section
      className={`glass-card ${glowClass} ${interactive ? 'interactive' : ''} ${className}`.trim()}
    >
      {(title || actions) && (
        <header className="card-header">
          <div className="card-title-group">
            {icon && <span aria-hidden="true" style={{ display: 'grid', placeItems: 'center', color: 'var(--accent-blue)' }}>{icon}</span>}
            <div style={{ minWidth: 0 }}>
              {title && <h2 className="card-title">{title}</h2>}
              {subtitle && <p className="card-subtitle">{subtitle}</p>}
            </div>
          </div>
          {actions && <div className="service-pills">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function StatusPill({
  tone,
  children,
  dot = false
}: {
  tone: 'ok' | 'warn' | 'err' | 'info' | 'violet' | 'neutral';
  children: ReactNode;
  dot?: boolean;
}) {
  const cls = tone === 'neutral' ? 'pill' : `pill ${tone}`;
  return (
    <span className={cls}>
      {dot && tone !== 'neutral' && tone !== 'violet' && <span className={`status-dot ${tone}`} />}
      {children}
    </span>
  );
}

export function EmptyState({
  title,
  detail,
  icon
}: {
  title: string;
  detail?: string;
  icon?: ReactNode;
}) {
  return (
    <div className="empty-state">
      {icon && <div style={{ marginBottom: 8, opacity: 0.75 }}>{icon}</div>}
      <div style={{ fontWeight: 600, color: 'var(--text)', marginBottom: detail ? 4 : 0 }}>{title}</div>
      {detail && <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{detail}</div>}
    </div>
  );
}

export function ConfirmModal({
  open,
  title,
  description,
  confirmLabel,
  danger = true,
  busy = false,
  onCancel,
  onConfirm,
  children
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="confirm-modal-title">
      <div className="modal-card">
        <h3 id="confirm-modal-title" style={{ margin: '0 0 6px', fontSize: '1.05rem' }}>
          {title}
        </h3>
        <p style={{ margin: '0 0 12px', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
          {description}
        </p>
        {children && <div style={{ marginBottom: 14 }}>{children}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? 'Executing...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
