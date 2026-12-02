// Derivados de los indicadores (último valor, rango y ranking por comunidad).
// Antes se recalculaban en cada render: el panel de una comunidad ordenaba las 19
// comunidades de cada indicador solo para saber su posición. Ahora se calculan una vez
// por conjunto de datos y el resto son consultas.

import type { Indicator, Point } from './data';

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
  let lo = Infinity, hi = -Infinity, n = 0, nan = false;
  for (const c in vals) {
    if (c === 'ES' || c === '18' || c === '19') continue;
    const x = vals[c];
    n++;
    if (Number.isNaN(x)) nan = true;
    else { if (x < lo) lo = x; if (x > hi) hi = x; }
  }
  return !n ? [0, 1] : nan ? [NaN, NaN] : [lo, hi]; // como Math.min/Math.max
}

export interface IndStats {
  vals: Record<string, number>;
  period: string;
  ranking: [string, number][];   // sin 'ES', de mayor a menor (orden estable)
  rank: Map<string, number>;     // posición 1..n
  range: [number, number];
}

const cache = new WeakMap<Indicator, IndStats>();

/** Estadísticos de un indicador, memorizados por objeto (los datos no cambian tras cargarse). */
export function indStats(ind: Indicator): IndStats {
  let s = cache.get(ind);
  if (!s) {
    const { vals, period } = latest(ind.series);
    const ranking = Object.entries(vals).filter(([c]) => c !== 'ES').sort((a, b) => b[1] - a[1]);
    const rank = new Map<string, number>();
    ranking.forEach(([c], i) => rank.set(c, i + 1));
    s = { vals, period, ranking, rank, range: rangeOf(vals) };
    cache.set(ind, s);
  }
  return s;
}

/** Posición de una comunidad (0 si no tiene dato), como el antiguo `findIndex + 1`. */
export const rankOf = (ind: Indicator, code: string) => indStats(ind).rank.get(code) ?? 0;
