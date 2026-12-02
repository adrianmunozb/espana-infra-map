import { useId, useMemo, useState } from 'react';
import type { Point } from './data';

// Crear un Intl.NumberFormat cuesta mucho más que usarlo: se crea uno por número de decimales.
const NF = new Map<number, Intl.NumberFormat>();
const nf = (d: number) => {
  let f = NF.get(d);
  if (!f) NF.set(d, (f = new Intl.NumberFormat('es-ES', { maximumFractionDigits: d, minimumFractionDigits: d })));
  return f;
};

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

export interface LineSeries { name: string; color: string; points: Point[]; dashed?: boolean }

export const CHART_W = 520;
const P = { l: 46, r: 10, t: 10, b: 22 };

export interface ChartModel {
  labels: string[];
  x: (i: number) => number;
  ticks: { y: number; label: string }[];
  xt: number[];
  paths: { d: string; area: string | null }[];
  yTop: number; yBottom: number;
  /** Valor formateado de cada serie en la etiqueta i (o null), calculado al primer hover. */
  tip: (i: number) => (string | null)[];
}

/**
 * Geometría del gráfico. Solo depende de las series, así que se calcula una vez por
 * conjunto de datos y el hover solo consulta `tip(i)` (antes se recalculaba entero,
 * caminos SVG incluidos, en cada movimiento del ratón).
 */
export function chartModel(series: LineSeries[], height: number, area: boolean, decimals: number, unit: string): ChartModel | null {
  const W = CHART_W, H = height;
  const set = new Set<string>();
  let lo = Infinity, hi = -Infinity, nv = 0;
  for (const s of series) for (const p of s.points) {
    set.add(p[0]);
    const v = p[1];
    nv++;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const labels = [...set].sort();
  if (!labels.length || !nv) return null;
  if (lo > 0 && lo / hi < 0.6) lo = 0;
  if (hi === lo) hi = lo + 1;
  const pad = (hi - lo) * 0.08;
  lo -= lo === 0 ? 0 : pad; hi += pad;
  const x = (i: number) => P.l + (i / Math.max(1, labels.length - 1)) * (W - P.l - P.r);
  const y = (v: number) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
  const idx = new Map(labels.map((l, i) => [l, i]));
  const tickDec = Math.abs(hi) < 20 ? 1 : 0;
  const ticks = [lo, (lo + hi) / 2, hi].map((t) => ({ y: y(t), label: fmt(t, tickDec) }));
  const xt = labels.length > 6 ? [0, Math.floor(labels.length / 2), labels.length - 1] : labels.map((_, i) => i);
  const paths = series.map((s) => {
    if (!s.points.length) return { d: '', area: null };
    let d = '';
    let x0 = 0, xl = 0;
    s.points.forEach((p, i) => {
      const px = x(idx.get(p[0])!), py = y(p[1]);
      if (!i) x0 = px;
      xl = px;
      d += `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`;
    });
    return { d, area: area ? `${d}L${xl},${y(lo)}L${x0},${y(lo)}Z` : null };
  });
  // Búsqueda por etiqueta para el tooltip: la primera aparición, como Array.find
  const byLabel = series.map((s) => {
    const m = new Map<string, number>();
    for (const p of s.points) if (!m.has(p[0])) m.set(p[0], p[1]);
    return m;
  });
  const tips = new Map<number, (string | null)[]>();
  const tip = (i: number) => {
    let t = tips.get(i);
    if (!t) {
      const l = labels[i];
      tips.set(i, (t = byLabel.map((m) => (m.has(l) ? fmt(m.get(l)!, decimals, unit) : null))));
    }
    return t;
  };
  return { labels, x, ticks, xt, paths, yTop: P.t, yBottom: H - P.b, tip };
}

/** Gráfico de líneas SVG con tooltip al pasar el ratón. */
export function LineChart({ series, height = 160, decimals = 1, unit = '', area = false }: {
  series: LineSeries[]; height?: number; decimals?: number; unit?: string; area?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const chartId = useId();
  const W = CHART_W, H = height;
  // El hover solo cambia el estado de este componente: `series` es la misma referencia y no se recalcula.
  const m = useMemo(() => chartModel(series, H, area, decimals, unit), [series, H, area, decimals, unit]);
  if (!m) return <div className="empty">Sin datos</div>;
  const { labels, x } = m;
  const active = hover == null ? null : Math.min(hover, labels.length - 1);
  const tipVals = active != null ? m.tip(active) : null;
  const reading = active == null ? '' : [labels[active], ...series.flatMap((s, k) =>
    tipVals?.[k] == null ? [] : [`${s.name}: ${tipVals[k]}`])].join('. ');

  return (
    <div className="chart" role="group" tabIndex={0} aria-label={`Gráfico: ${series.map((s) => s.name).join(', ')}. Usa las flechas para recorrer las fechas.`}
      onFocus={() => setHover((value) => value ?? labels.length - 1)}
      onBlur={() => setHover(null)}
      onKeyDown={(e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(e.key)) return;
        e.preventDefault();
        if (e.key === 'Escape') { setHover(null); return; }
        if (e.key === 'Home') { setHover(0); return; }
        if (e.key === 'End') { setHover(labels.length - 1); return; }
        const index = active ?? labels.length - 1;
        setHover(Math.max(0, Math.min(labels.length - 1, index + (e.key === 'ArrowLeft' ? -1 : 1))));
      }}>
      <span className="sr-only" aria-live="polite">{reading}</span>
      <svg aria-hidden viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height: H }}
        onPointerLeave={() => { setHover(null); }}
        onPointerDown={(e) => { if (e.pointerType === 'touch') e.currentTarget.parentElement?.focus(); }}
        onPointerMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          const i = Math.round(((px - P.l) / (W - P.l - P.r)) * (labels.length - 1));
          const h = Math.max(0, Math.min(labels.length - 1, i));
          if (h !== hover) setHover(h);
        }}>
        <defs>
          {series.map((s, k) => (
            <linearGradient key={k} id={`${chartId}-${k}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor={s.color} stopOpacity="0.35" />
              <stop offset="1" stopColor={s.color} stopOpacity="0" />
            </linearGradient>
          ))}
        </defs>
        {m.ticks.map((t, i) => (
          <g key={i}>
            <line x1={P.l} x2={W - P.r} y1={t.y} y2={t.y} className="grid" />
            <text x={P.l - 6} y={t.y + 3} className="axis" textAnchor="end">{t.label}</text>
          </g>
        ))}
        {m.xt.map((i) => (
          <text key={i} x={x(i)} y={H - 6} className="axis" textAnchor={i === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'middle'}>{labels[i]}</text>
        ))}
        {series.map((s, k) => {
          const p = m.paths[k];
          if (!p.d) return null;
          return (
            <g key={k}>
              {p.area && <path d={p.area} fill={`url(#${chartId}-${k})`} />}
              <path d={p.d} fill="none" stroke={s.color} strokeWidth={k === 0 ? 2.2 : 1.6} strokeDasharray={s.dashed || s.name === 'España' ? '4 3' : undefined} vectorEffect="non-scaling-stroke" />
            </g>
          );
        })}
        {active != null && <line x1={x(active)} x2={x(active)} y1={m.yTop} y2={m.yBottom} className="cursor" />}
      </svg>
      {active != null && tipVals && (
        <div className="chart-tip" data-align={active > labels.length / 2 ? 'start' : 'end'} aria-hidden>
          <b>{labels[active]}</b>
          {series.map((s, k) => (tipVals[k] != null ? <span key={s.name}><i style={{ background: s.color }} />{s.name}: {tipVals[k]}</span> : null))}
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
  const d = useMemo(() => sparkPath(points), [points]);
  if (!d) return null;
  return <svg className="spark" aria-hidden viewBox="0 0 90 26" width={90} height={26}><path d={d} fill="none" stroke={color} strokeWidth="1.6" /></svg>;
}

export function sparkPath(points: Point[]): string | null {
  if (points.length < 2) return null;
  let lo = Infinity, hi = -Infinity;
  for (const p of points) { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; }
  hi = hi || 1;
  const W = 90, H = 26, n = points.length - 1, span = hi - lo || 1;
  let d = '';
  for (let i = 0; i <= n; i++) d += `${i ? 'L' : 'M'}${((i / n) * W).toFixed(1)},${(H - 2 - ((points[i][1] - lo) / span) * (H - 4)).toFixed(1)}`;
  return d;
}
