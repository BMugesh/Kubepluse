import { useId, useState } from 'react';
import { EmptyState } from './GlassCard';

export function MiniSparkline({
  values,
  color = '#398BFF',
  height = 30
}: {
  values: number[];
  color?: string;
  height?: number;
}) {
  const gradId = useId();
  if (values.length < 2) {
    return (
      <div
        style={{
          height,
          display: 'flex',
          alignItems: 'center',
          fontSize: '0.68rem',
          color: 'var(--text-muted)'
        }}
      >
        <span style={{ borderBottom: `1px dashed ${color}44`, width: '100%' }} />
      </div>
    );
  }

  const w = 180;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => {
    const x = (i / (values.length - 1)) * w;
    const y = height - 4 - ((v - min) / span) * (height - 8);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const linePath = `M ${pts.join(' L ')}`;
  const areaPath = `${linePath} L ${w},${height} L 0,${height} Z`;

  return (
    <svg
      viewBox={`0 0 ${w} ${height}`}
      style={{ width: '100%', height, display: 'block', overflow: 'visible' }}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.34" />
          <stop offset="100%" stopColor={color} stopOpacity="0.0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path d={linePath} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export interface ChartSeries {
  id: string;
  label: string;
  color: string;
  unit?: string;
  values: Array<number | null>;
}

export function TelemetryAreaChart({
  labels,
  series,
  height = 220,
  yMin = 0,
  yMax,
  unit = '',
  emptyTitle = 'Collecting real-time telemetry observations',
  emptyDetail = 'Data points appear here as Kubernetes metrics and events stream in.'
}: {
  labels: string[];
  series: ChartSeries[];
  height?: number;
  yMin?: number;
  yMax?: number;
  unit?: string;
  emptyTitle?: string;
  emptyDetail?: string;
}) {
  const baseId = useId();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const validCounts = series.map((s) => s.values.filter((v) => v !== null).length);
  const maxValid = Math.max(0, ...validCounts);

  if (labels.length < 2 || maxValid < 2) {
    return <EmptyState title={emptyTitle} detail={emptyDetail} />;
  }

  const w = 640;
  const padL = 44;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = height - padT - padB;

  const allNums = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const computedMax = yMax ?? Math.max(10, Math.ceil((Math.max(...allNums) * 1.15) / 5) * 5);
  const span = computedMax - yMin || 1;

  const xAt = (idx: number) => padL + (idx / Math.max(1, labels.length - 1)) * plotW;
  const yAt = (val: number) => padT + plotH - ((val - yMin) / span) * plotH;

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => ({
    val: Math.round(yMin + t * span),
    y: padT + plotH - t * plotH
  }));

  const labelStep = Math.max(1, Math.floor(labels.length / 5));

  return (
    <div style={{ position: 'relative', width: '100%' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, marginBottom: 8, fontSize: '0.75rem' }}>
        {series.map((s) => (
          <span key={s.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--text-secondary)' }}>
            <span style={{ width: 9, height: 9, borderRadius: 3, background: s.color }} />
            <span>{s.label}</span>
          </span>
        ))}
      </div>

      <svg
        viewBox={`0 0 ${w} ${height}`}
        style={{ width: '100%', height: 'auto', display: 'block', overflow: 'visible' }}
        role="img"
        aria-label={`Time series chart for ${series.map((s) => s.label).join(' and ')}`}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          {series.map((s) => (
            <linearGradient key={s.id} id={`${baseId}-${s.id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.color} stopOpacity="0.28" />
              <stop offset="100%" stopColor={s.color} stopOpacity="0.0" />
            </linearGradient>
          ))}
        </defs>

        {yTicks.map((t) => (
          <g key={t.val}>
            <line
              x1={padL}
              y1={t.y}
              x2={w - padR}
              y2={t.y}
              stroke="rgba(148, 163, 184, 0.12)"
              strokeDasharray="3 3"
            />
            <text
              x={padL - 8}
              y={t.y + 4}
              textAnchor="end"
              fill="#64748b"
              fontSize="10.5"
              fontFamily="JetBrains Mono, monospace"
            >
              {t.val}
              {unit}
            </text>
          </g>
        ))}

        {labels.map((lbl, idx) => {
          if (idx % labelStep !== 0 && idx !== labels.length - 1) return null;
          return (
            <text
              key={`${lbl}-${idx}`}
              x={xAt(idx)}
              y={height - 6}
              textAnchor="middle"
              fill="#64748b"
              fontSize="10"
              fontFamily="JetBrains Mono, monospace"
            >
              {lbl}
            </text>
          );
        })}

        {series.map((s) => {
          const segments: Array<{ x: number; y: number; v: number }> = [];
          s.values.forEach((v, i) => {
            if (v !== null) segments.push({ x: xAt(i), y: yAt(v), v });
          });
          if (segments.length < 2) return null;
          const linePath = segments.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
          const areaPath = `${linePath} L ${segments[segments.length - 1].x.toFixed(1)},${padT + plotH} L ${segments[0].x.toFixed(1)},${padT + plotH} Z`;
          return (
            <g key={s.id}>
              <path d={areaPath} fill={`url(#${baseId}-${s.id})`} />
              <path d={linePath} fill="none" stroke={s.color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            </g>
          );
        })}

        {hoverIdx !== null && (
          <line
            x1={xAt(hoverIdx)}
            y1={padT}
            x2={xAt(hoverIdx)}
            y2={padT + plotH}
            stroke="rgba(233, 238, 247, 0.35)"
            strokeDasharray="3 3"
          />
        )}

        {hoverIdx !== null &&
          series.map((s) => {
            const val = s.values[hoverIdx];
            if (val === null || val === undefined) return null;
            return (
              <circle
                key={`dot-${s.id}`}
                cx={xAt(hoverIdx)}
                cy={yAt(val)}
                r={4.2}
                fill={s.color}
                stroke="#050812"
                strokeWidth="2"
              />
            );
          })}

        {labels.map((_, idx) => {
          const segW = plotW / labels.length;
          return (
            <rect
              key={`hit-${idx}`}
              x={xAt(idx) - segW / 2}
              y={padT}
              width={segW}
              height={plotH}
              fill="transparent"
              onMouseEnter={() => setHoverIdx(idx)}
            />
          );
        })}
      </svg>

      {hoverIdx !== null && (
        <div
          style={{
            position: 'absolute',
            top: 26,
            right: 12,
            background: 'rgba(10, 16, 32, 0.94)',
            border: '1px solid rgba(57, 139, 255, 0.35)',
            borderRadius: 8,
            padding: '7px 10px',
            fontSize: '0.74rem',
            pointerEvents: 'none',
            boxShadow: '0 8px 20px rgba(0,0,0,0.5)'
          }}
        >
          <div className="mono" style={{ color: 'var(--text-secondary)', marginBottom: 3 }}>
            {labels[hoverIdx]}
          </div>
          {series.map((s) => {
            const v = s.values[hoverIdx];
            return (
              <div key={s.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ color: s.color }}>{s.label}</span>
                <span className="mono" style={{ fontWeight: 600 }}>
                  {v !== null && v !== undefined ? `${v}${s.unit ?? unit}` : '—'}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function DonutChart({
  segments,
  centerValue,
  centerLabel,
  size = 132
}: {
  segments: Array<{ label: string; value: number; color: string }>;
  centerValue: string;
  centerLabel: string;
  size?: number;
}) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  const strokeW = 13;
  const r = (size - strokeW) / 2;
  const circ = 2 * Math.PI * r;
  let offset = 0;

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
      <div style={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
        <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} role="img" aria-label={`${centerLabel}: ${centerValue}`}>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="rgba(148, 163, 184, 0.12)"
            strokeWidth={strokeW}
          />
          {total > 0 &&
            segments
              .filter((s) => s.value > 0)
              .map((seg) => {
                const len = (seg.value / total) * circ;
                const dashArray = `${len} ${circ - len}`;
                const dashOffset = -offset;
                offset += len;
                return (
                  <circle
                    key={seg.label}
                    cx={size / 2}
                    cy={size / 2}
                    r={r}
                    fill="none"
                    stroke={seg.color}
                    strokeWidth={strokeW}
                    strokeDasharray={dashArray}
                    strokeDashoffset={dashOffset}
                    strokeLinecap={segments.filter((s) => s.value > 0).length === 1 ? 'butt' : 'round'}
                    transform={`rotate(-90 ${size / 2} ${size / 2})`}
                  />
                );
              })}
        </svg>
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            pointerEvents: 'none'
          }}
        >
          <span className="kpi-value" style={{ fontSize: '1.2rem' }}>
            {centerValue}
          </span>
          <span style={{ fontSize: '0.68rem', color: 'var(--text-secondary)' }}>{centerLabel}</span>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 7, minWidth: 130, flex: 1 }}>
        {segments.map((seg) => {
          const pct = total > 0 ? Math.round((seg.value / total) * 100) : 0;
          return (
            <div key={seg.label} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, fontSize: '0.78rem' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, color: 'var(--text-secondary)' }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: seg.color }} />
                <span>{seg.label}</span>
              </span>
              <span className="mono" style={{ fontWeight: 600 }}>
                {seg.value} <span style={{ color: 'var(--text-muted)' }}>({pct}%)</span>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function TelemetryBarChart({
  items,
  unit = '',
  emptyTitle = 'No observations recorded yet'
}: {
  items: Array<{ label: string; value: number; color?: string; subtitle?: string }>;
  unit?: string;
  emptyTitle?: string;
}) {
  if (items.length === 0) {
    return <EmptyState title={emptyTitle} />;
  }
  const max = Math.max(1, ...items.map((i) => i.value));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {items.map((item) => {
        const pct = Math.max(2, Math.round((item.value / max) * 100));
        return (
          <div key={item.label} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: '0.78rem' }}>
              <span className="mono" style={{ color: 'var(--text)' }}>
                {item.label}
                {item.subtitle && (
                  <span style={{ color: 'var(--text-secondary)', marginLeft: 8 }}>{item.subtitle}</span>
                )}
              </span>
              <span className="mono" style={{ fontWeight: 600 }}>
                {item.value}
                {unit}
              </span>
            </div>
            <div className="progress-track">
              <div
                className="progress-fill"
                style={{
                  width: `${pct}%`,
                  background: item.color ?? 'linear-gradient(90deg, #2563eb, #398bff)'
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
