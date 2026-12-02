// Lógica original que vivía dentro de los componentes (commit 74f22aa), copiada tal cual
// para medirla fuera de React. Solo se ha quitado el JSX: los cálculos son los mismos.

import type { Feature, Polygon, MultiPolygon, Position } from 'geojson';
import type { Indicator, Point, SatData, SatScene, SatVar, ZoneKey } from '../../src/data';
import type { RiskDay } from '../../src/anoxia';
import { fmt } from './charts';

// ---------------------------------------------------------------- App.tsx
export function latest(series: Record<string, Point[]>) {
  const vals: Record<string, number> = {};
  let period = '';
  for (const [c, pts] of Object.entries(series)) {
    const p = pts.at(-1);
    if (p) { vals[c] = p[1]; if (c !== 'ES' && p[0] > period) period = p[0]; }
  }
  return { vals, period };
}
export function rangeOf(vals: Record<string, number>): [number, number] {
  const v = Object.entries(vals).filter(([c]) => !['ES', '18', '19'].includes(c)).map(([, x]) => x);
  return v.length ? [Math.min(...v), Math.max(...v)] : [0, 1];
}
/** RankingCard sin JSX: lo que se calcula en cada render. */
export function rankingCard(ind: Indicator, names: Record<string, string>) {
  const { vals } = latest(ind.series);
  const ranking = Object.entries(vals).filter(([c]) => c !== 'ES').sort((a, b) => b[1] - a[1]);
  const max = Math.max(...ranking.map((r) => r[1]), 0), min = Math.min(0, ...ranking.map((r) => r[1]));
  return {
    kpi: vals.ES != null ? fmt(vals.ES, ind.decimals, ind.unit) : null,
    rows: ranking.map(([c, v], i) => [i + 1, names[c], Math.max(2, ((v - min) / (max - min || 1)) * 100), fmt(v, ind.decimals)] as const),
  };
}
/** RegionPanel sin JSX. */
export function regionPanel(code: string, inds: Indicator[]) {
  const rankOf = (i: Indicator) => Object.entries(latest(i.series).vals).filter(([c]) => c !== 'ES').sort((a, b) => b[1] - a[1]).findIndex(([c]) => c === code) + 1;
  return inds.map((i) => {
    const pts = i.series[code];
    if (!pts?.length) return null;
    return [i.id, pts.at(-1)![0], fmt(pts.at(-1)![1], i.decimals, i.unit), rankOf(i)] as const;
  });
}

// ---------------------------------------------------------------- MarMenor.tsx
type Light = 'verde' | 'ambar' | 'rojo';
export function percentile(hist: number[], x: number) {
  if (!hist.length) return 0.5;
  return hist.filter((h) => h <= x).length / hist.length;
}
export const pctLight = (p: number): Light => (p > 0.85 ? 'rojo' : p > 0.6 ? 'ambar' : 'verde');
export const worst = (a: Light, b: Light): Light => (a === 'rojo' || b === 'rojo' ? 'rojo' : a === 'ambar' || b === 'ambar' ? 'ambar' : 'verde');
function hexToRgb(h: string) { return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); }
export function colorAt(stops: string[], t: number) {
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x)), f = x - i;
  const a = hexToRgb(stops[i]), b = hexToRgb(stops[i + 1]);
  return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * f)).join(',')})`;
}
export function zoneCenter(g: Polygon | MultiPolygon): [number, number] {
  const rings: Position[][] = g.type === 'Polygon' ? [g.coordinates[0]] : g.coordinates.map((p) => p[0]);
  const ring = rings.reduce((a, b) => (b.length > a.length ? b : a));
  const xs = ring.map((c) => c[0]), ys = ring.map((c) => c[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}
export type { Feature };

/** Un render del Mar Menor con la pestaña Satélite abierta (lo que cambia al avanzar la serie). */
export function mmFrame(sat: SatData, scenes: SatScene[], idx: number, v: SatVar, risk: RiskDay[], todayIso: string,
  zoneOrder: ZoneKey[], lineChart: (series: { name: string; color: string; points: Point[] }[]) => unknown, sparkline: (p: Point[]) => unknown) {
  const scene = scenes[idx];
  const sv = v;
  const dec = sv === 'ndci' ? 2 : 1;
  const valColor = (x: number | null | undefined) => {
    if (x == null || !sat) return '#55666e';
    const [lo, hi] = sat.ranges[sv];
    return colorAt(sat.stops[sv], (x - lo) / (hi - lo));
  };
  const series = (k: ZoneKey | 'laguna'): Point[] => scenes.filter((s) => s[sv][k] != null).map((s) => [s.date.slice(0, 7), s[sv][k] as number]);
  const zoneLight = (k: ZoneKey): { light: Light; pc: number | null; pt: number | null } => {
    if (!scene) return { light: 'verde', pc: null, pt: null };
    const hist = (vv: SatVar) => scenes.map((s) => s[vv][k]).filter((x): x is number => x != null);
    const c = scene.ndci[k], t = scene.turb[k];
    const pc = c == null ? null : percentile(hist('ndci'), c), pt = t == null ? null : percentile(hist('turb'), t);
    return { light: worst(pctLight(pc ?? 0), pctLight(pt ?? 0)), pc, pt };
  };
  const riskToday = risk ? [...risk].reverse().find((d) => d.date <= todayIso) ?? risk.at(-1)! : null;
  const riskNext = risk ? risk.filter((d) => d.date > (riskToday?.date ?? '')).slice(0, 7) : [];
  // marcadores del mapa
  const markers = zoneOrder.map((k) => {
    const [lon, lat] = zoneCenter(sat.zones[k].geometry);
    const val = scene[sv][k];
    return [lon, lat, zoneLight(k).light, valColor(val), fmt(val, dec)];
  });
  // filas "Por zonas" con su minigráfico
  const rows = zoneOrder.map((k) => {
    const val = scene[sv][k];
    const lag = scene[sv].laguna;
    const diff = val != null && lag != null ? val - lag : null;
    return [valColor(val), fmt(val, dec), diff == null ? '' : `${diff >= 0 ? '+' : ''}${fmt(diff, dec)} vs laguna`, sparkline(series(k))];
  });
  const chart = lineChart([{ name: 'x', color: '#5ee6d6', points: series('laguna') }]);
  return { markers, rows, chart, riskToday: riskToday?.date, riskNext: riskNext.map((d) => d.date) };
}

// ---------------------------------------------------------------- charts.tsx (cuerpo de LineChart y Sparkline sin JSX)
export function lineChartRender(series: { name: string; color: string; points: Point[] }[], height: number, decimals: number, unit: string, area: boolean, hover: number | null) {
  const W = 520, H = height, P = { l: 46, r: 10, t: 10, b: 22 };
  const set = new Set<string>(); // (useMemo en el original: se recalcula cuando cambian las series)
  series.forEach((s) => s.points.forEach((p) => set.add(p[0])));
  const labels = [...set].sort();
  return lineChartBody(series, labels, W, H, P, decimals, unit, area, hover);
}
export function lineChartBody(series: { name: string; color: string; points: Point[] }[], labels: string[], W: number, H: number,
  P: { l: number; r: number; t: number; b: number }, decimals: number, unit: string, area: boolean, hover: number | null) {
  const vals = series.flatMap((s) => s.points.map((p) => p[1]));
  if (!labels.length || !vals.length) return null;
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
  const tickOut = ticks.map((t) => [y(t), fmt(t, Math.abs(hi) < 20 ? 1 : 0)] as const);
  const xtOut = xt.map((i) => [x(i), labels[i]] as const);
  const paths = series.map((s) => {
    const pts = s.points.map((p) => [x(idx.get(p[0])!), y(p[1])] as const);
    if (!pts.length) return null;
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
    return [d, area ? `${d}L${pts.at(-1)![0]},${y(lo)}L${pts[0][0]},${y(lo)}Z` : null] as const;
  });
  const tip = hover == null ? null : [labels[hover], x(hover), series.map((s) => {
    const p = s.points.find((q) => q[0] === labels[hover]);
    return p ? fmt(p[1], decimals, unit) : null;
  })] as const;
  return { tickOut, xtOut, paths, tip };
}
export function sparklinePath(points: Point[]) {
  if (points.length < 2) return null;
  const vs = points.map((p) => p[1]);
  const lo = Math.min(...vs), hi = Math.max(...vs) || 1;
  const W = 90, H = 26;
  return vs.map((v, i) => `${i ? 'L' : 'M'}${((i / (vs.length - 1)) * W).toFixed(1)},${(H - 2 - ((v - lo) / (hi - lo || 1)) * (H - 4)).toFixed(1)}`).join('');
}
