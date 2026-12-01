// Indicador experimental de condiciones favorables a la anoxia en el Mar Menor.
//
// No es un modelo oficial ni una predicción: combina los tres ingredientes que han
// precedido a las mortandades de peces documentadas (oct. 2019 y ago. 2021):
//
//  1. Lluvia torrencial en la cuenca (Campo de Cartagena): agua dulce cargada de nitratos
//     que estratifica la laguna. Se usa el mayor episodio de 3 días de los últimos 45 días,
//     porque la falta de oxígeno llega semanas después (2019: DANA el 12-13 sep., anoxia el 12 oct.).
//  2. Calor y calma: agua caliente (menos oxígeno disuelto) y poco viento (no se mezcla la columna).
//  3. Mucho fitoplancton (clorofila-a medida por el IEO-CSIC): su descomposición consume el oxígeno
//     del fondo. Solo pesa sobre el término de calor y calma; la lluvia aporta los nutrientes por sí misma.
//
// Meteorología: Open-Meteo (reanálisis ERA5 para el histórico y su modelo de predicción para
// los próximos días), punto en el centro del Campo de Cartagena. Sin clave de API.

import type { IeoPoint } from './data';

const LAT = 37.74, LON = -0.93;
const VARS = 'precipitation_sum,temperature_2m_mean,wind_speed_10m_mean';
const START = '2016-01-01';

export interface RiskDay {
  date: string;
  score: number;      // 0–1
  rainEvent: number;  // mm, mayor episodio de 3 días en 45 días
  temp7: number;      // °C, media de 7 días
  wind5: number;      // km/h, media de 5 días
  chl: number | null; // mg/m³, clorofila-a IEO aplicada
  forecast: boolean;
}
export type RiskLevel = 'bajo' | 'moderado' | 'alto';
export const riskLevel = (s: number): RiskLevel => (s >= 0.6 ? 'alto' : s >= 0.35 ? 'moderado' : 'bajo');

const clip = (x: number) => Math.max(0, Math.min(1, x));
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
const SEASONS = ['Invierno', 'Primavera', 'Verano', 'Otoño'];

/** Clorofila-a del IEO para la estación del año de esa fecha, o la última publicada antes. */
function chlFor(day: string, chl: IeoPoint[]): number | null {
  const y = day.slice(0, 4), m = Number(day.slice(5, 7));
  const hit = chl.find((p) => p.period === `${y} · ${SEASONS[Math.floor((m - 1) / 3)]}`);
  if (hit) return hit.mean;
  const prev = chl.filter((p) => p.date <= day.slice(0, 7));
  return prev.length ? prev[prev.length - 1].mean : null;
}

export function computeRisk(days: { date: string; p: number; t: number; w: number; forecast: boolean }[], chl: IeoPoint[]): RiskDay[] {
  const out: RiskDay[] = [];
  for (let i = 60; i < days.length; i++) {
    let ev = 0;
    for (let j = i - 44; j <= i; j++) ev = Math.max(ev, days[j].p + days[j - 1].p + days[j - 2].p);
    const t15 = mean(days.slice(i - 14, i + 1).map((d) => d.t));
    const t7 = mean(days.slice(i - 6, i + 1).map((d) => d.t));
    const w5 = mean(days.slice(i - 4, i + 1).map((d) => d.w));
    const c = chlFor(days[i].date, chl);
    const R = clip((ev - 40) / 110);          // 40 mm → 0, 150 mm → 1
    const warmWater = clip((t15 - 16) / 8);    // la lluvia pesa más con el agua templada
    const H = clip((t7 - 24) / 4);             // calor: 24 °C → 0, 28 °C → 1
    const C = clip((16 - w5) / 8);             // calma: 16 km/h → 0, 8 km/h → 1
    const B = c == null ? 0.3 : clip((c - 1.1) / (5 - 1.1)); // fitoplancton: 1,1 mg/m³ (muy buen estado) → 0, 5 → 1
    const score = clip(R * (0.6 + 0.4 * warmWater) + 0.75 * H * C * (0.35 + 0.65 * B));
    out.push({ date: days[i].date, score, rainEvent: ev, temp7: t7, wind5: w5, chl: c, forecast: days[i].forecast });
  }
  return out;
}

type Daily = { time: string[]; precipitation_sum: (number | null)[]; temperature_2m_mean: (number | null)[]; wind_speed_10m_mean: (number | null)[] };

export async function loadRisk(chl: IeoPoint[]): Promise<RiskDay[]> {
  const today = new Date();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const archiveEnd = iso(new Date(today.getTime() - 7 * 864e5));
  const [arch, fc] = await Promise.all([
    fetch(`https://archive-api.open-meteo.com/v1/archive?latitude=${LAT}&longitude=${LON}&start_date=${START}&end_date=${archiveEnd}&daily=${VARS}&timezone=Europe%2FMadrid`).then((r) => r.json()),
    fetch(`https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}&daily=${VARS}&past_days=14&forecast_days=7&timezone=Europe%2FMadrid`).then((r) => r.json()),
  ]);
  const byDate = new Map<string, { date: string; p: number; t: number; w: number; forecast: boolean }>();
  const add = (d: Daily, isFc: boolean) => d.time.forEach((date, i) => {
    const t = d.temperature_2m_mean[i], w = d.wind_speed_10m_mean[i];
    if (t == null || w == null) return;
    byDate.set(date, { date, p: d.precipitation_sum[i] ?? 0, t, w, forecast: isFc && date > iso(today) });
  });
  add(arch.daily as Daily, false);
  add(fc.daily as Daily, true);
  const days = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  return computeRisk(days, chl);
}
