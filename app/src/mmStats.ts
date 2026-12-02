// Derivados de la serie de satélite y del indicador de riesgo del Mar Menor.
// Al reproducir la serie (una imagen cada 0,9 s) o arrastrar el control de fecha, cada
// render volvía a recorrer todas las escenas de cada zona para calcular su percentil (dos
// veces por zona: marcadores y lista) y copiaba e invertía los ~4.000 días de riesgo. Aquí
// la historia de cada zona se ordena una vez y cada consulta es una búsqueda binaria.

import type { Point, SatScene, SatVar, ZoneKey } from './data';
import type { RiskDay } from './anoxia';

export type Light = 'verde' | 'ambar' | 'rojo';
export const pctLight = (p: number): Light => (p > 0.85 ? 'rojo' : p > 0.6 ? 'ambar' : 'verde');
export const worst = (a: Light, b: Light): Light => (a === 'rojo' || b === 'rojo' ? 'rojo' : a === 'ambar' || b === 'ambar' ? 'ambar' : 'verde');

export type ZoneHist = Record<SatVar, Map<ZoneKey, Float64Array>>;

/** Valores históricos de cada zona y variable, ordenados. */
export function zoneHistory(scenes: SatScene[], zones: readonly ZoneKey[]): ZoneHist {
  const out = { ndci: new Map(), turb: new Map() } as ZoneHist;
  for (const v of ['ndci', 'turb'] as const) {
    for (const k of zones) {
      const a: number[] = [];
      for (const s of scenes) { const x = s[v][k]; if (x != null) a.push(x); }
      out[v].set(k, Float64Array.from(a).sort());
    }
  }
  return out;
}

/** Fracción de valores <= x (mismo resultado que `hist.filter((h) => h <= x).length / hist.length`). */
export function percentileSorted(sorted: Float64Array, x: number) {
  const n = sorted.length;
  if (!n) return 0.5;
  let lo = 0, hi = n;
  while (lo < hi) { const m = (lo + hi) >>> 1; if (sorted[m] <= x) lo = m + 1; else hi = m; }
  return lo / n;
}

export interface ZoneLight { light: Light; pc: number | null; pt: number | null }

export function zoneLights(hist: ZoneHist, scene: SatScene | undefined, zones: readonly ZoneKey[]): Record<ZoneKey, ZoneLight> {
  const out = {} as Record<ZoneKey, ZoneLight>;
  for (const k of zones) {
    if (!scene) { out[k] = { light: 'verde', pc: null, pt: null }; continue; }
    const c = scene.ndci[k], t = scene.turb[k];
    const pc = c == null ? null : percentileSorted(hist.ndci.get(k)!, c);
    const pt = t == null ? null : percentileSorted(hist.turb.get(k)!, t);
    out[k] = { light: worst(pctLight(pc ?? 0), pctLight(pt ?? 0)), pc, pt };
  }
  return out;
}

/** Series mensuales de cada zona (y de toda la laguna) para una variable. */
export function zoneSeries(scenes: SatScene[], v: SatVar, keys: readonly (ZoneKey | 'laguna')[]): Map<ZoneKey | 'laguna', Point[]> {
  const m = new Map<ZoneKey | 'laguna', Point[]>();
  for (const k of keys) m.set(k, scenes.filter((s) => s[v][k] != null).map((s) => [s.date.slice(0, 7), s[v][k] as number]));
  return m;
}

/**
 * Día de riesgo "de hoy" (el último con fecha <= hoy, o el último de la serie) y los 7
 * siguientes. `risk` viene ordenado por fecha y sin días repetidos.
 */
export function riskWindow(risk: RiskDay[], todayIso: string): { today: RiskDay; next: RiskDay[] } | null {
  if (!risk.length) return null;
  let lo = 0, hi = risk.length;
  while (lo < hi) { const m = (lo + hi) >>> 1; if (risk[m].date <= todayIso) lo = m + 1; else hi = m; }
  const i = lo ? lo - 1 : risk.length - 1;
  return { today: risk[i], next: risk.slice(i + 1, i + 8) };
}
