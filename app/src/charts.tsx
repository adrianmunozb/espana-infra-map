import { useMemo, useState } from 'react';
import type { Point } from './data';

const nf = (d: number) => new Intl.NumberFormat('es-ES', { maximumFractionDigits: d, minimumFractionDigits: d });

export function fmt(v: number | null | undefined, decimals = 1, unit = ''): string {
  if (v == null || !Number.isFinite(v)) return '—';
  let s: string;
  const a = Math.abs(v);
  if (unit === 'M€' && a >= 1000) s = nf(1).format(v / 1000) + ' mil M€';
  else if (a >= 1e6 && decimals === 0) s = nf(a >= 1e8 ? 0 : 1).format(v / 1e6) + ' M';
  else s = nf(decimals).format(v);
  if (unit && !s.endsWith('M€')) s += unit === '%' ? ' %' : ` ${unit}`;
  return s;
}

/** Sequential color ramp (deep navy → teal → gold). */
export const RAMP = ['#14284b', '#1b4f72', '#1f7a8c', '#2aa198', '#5cc8a8', '#a8e0a0', '#f3e79b', '#fac484'];
export function rampColor(t: number) {
  const x = Math.max(0, Math.min(1, t)) * (RAMP.length - 1);
  const i = Math.floor(x);
  return RAMP[Math.min(i + (x - i > 0.5 ? 1 : 0), RAMP.length - 1)];
}

interface LineSeries { name: string; color: string; points: Point[]; dashed?: boolean }

/** Gráfico de líneas SVG con tooltip al pasar el ratón. */
export function LineChart({ series, height = 160, decimals = 1, unit = '', area = false }: {
  series: LineSeries[]; height?: number; decimals?: number; unit?: string; area?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 520, H = height, P = { l: 46, r: 10, t: 10, b: 22 };
  const labels = useMemo(() => {
    const set = new Set<string>();
    series.forEach((s) => s.points.forEach((p) => set.add(p[0])));
    return [...set].sort();
  }, [series]);
  const vals = series.flatMap((s) => s.points.map((p) => p[1]));
  if (!labels.length || !vals.length) return <div className="empty">Sin datos</div>;
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (lo > 0 && lo / hi < 0.6) lo = 0;
  if (hi === lo) hi = lo + 1;
  const pad = (hi - lo) * 0.08;
  lo -= lo === 0 ? 0 : pad; hi += pad;
  const x = (i: number) => P.l + (i / Math.max(1, labels.length - 1)) * (W - P.l - P.r);
  const y = (v: number) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
  const idx = new Map(labels.map((l, i) => [l, i]));
  const ticks = [lo, (lo + hi) / 2, hi];
  const xt = labels.length > 6 ? [0, Math.floor(labels.length / 2), labels.length - 1] : labels.map((_, i) => i);

  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height: H }}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          const i = Math.round(((px - P.l) / (W - P.l - P.r)) * (labels.length - 1));
          setHover(Math.max(0, Math.min(labels.length - 1, i)));
        }}>
        <defs>
          {series.map((s, k) => (
            <linearGradient key={k} id={`g-${s.color.slice(1)}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor={s.color} stopOpacity="0.35" />
              <stop offset="1" stopColor={s.color} stopOpacity="0" />
            </linearGradient>
          ))}
        </defs>
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} className="grid" />
            <text x={P.l - 6} y={y(t) + 3} className="axis" textAnchor="end">{fmt(t, Math.abs(hi) < 20 ? 1 : 0)}</text>
          </g>
        ))}
        {xt.map((i) => (
          <text key={i} x={x(i)} y={H - 6} className="axis" textAnchor={i === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'middle'}>{labels[i]}</text>
        ))}
        {series.map((s, k) => {
          const pts = s.points.map((p) => [x(idx.get(p[0])!), y(p[1])] as const);
          if (!pts.length) return null;
          const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
          return (
            <g key={k}>
              {area && <path d={`${d}L${pts.at(-1)![0]},${y(lo)}L${pts[0][0]},${y(lo)}Z`} fill={`url(#g-${s.color.slice(1)})`} />}
              <path d={d} fill="none" stroke={s.color} strokeWidth={k === 0 ? 2.2 : 1.6} strokeDasharray={s.dashed || s.name === 'España' ? '4 3' : undefined} vectorEffect="non-scaling-stroke" />
            </g>
          );
        })}
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={P.t} y2={H - P.b} className="cursor" />}
      </svg>
      {hover != null && (
        <div className="chart-tip" style={{ left: `${(x(hover) / W) * 100}%` }}>
          <b>{labels[hover]}</b>
          {series.map((s) => {
            const p = s.points.find((q) => q[0] === labels[hover]);
            return p ? <span key={s.name}><i style={{ background: s.color }} />{s.name}: {fmt(p[1], decimals, unit)}</span> : null;
          })}
        </div>
      )}
      {series.length > 1 && (
        <div className="chart-legend">
          {series.map((s) => <span key={s.name}><i style={{ background: s.color }} />{s.name}</span>)}
        </div>
      )}
    </div>
  );
}

export function Sparkline({ points, color = '#5cc8a8' }: { points: Point[]; color?: string }) {
  if (points.length < 2) return null;
  const vs = points.map((p) => p[1]);
  const lo = Math.min(...vs), hi = Math.max(...vs) || 1;
  const W = 90, H = 26;
  const d = vs.map((v, i) => `${i ? 'L' : 'M'}${((i / (vs.length - 1)) * W).toFixed(1)},${(H - 2 - ((v - lo) / (hi - lo || 1)) * (H - 4)).toFixed(1)}`).join('');
  return <svg className="spark" viewBox={`0 0 ${W} ${H}`} width={W} height={H}><path d={d} fill="none" stroke={color} strokeWidth="1.6" /></svg>;
}
