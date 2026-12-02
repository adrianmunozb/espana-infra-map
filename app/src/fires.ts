import { useEffect, useState } from 'react';
import type { Feature, FeatureCollection, MultiPolygon, Polygon } from 'geojson';

// ---------------------------------------------------------------------------
// Focos activos por satélite: NASA FIRMS (VIIRS 375 m en tres satélites + MODIS 1 km).
// Se leen a través de /firms/* (Pages Function en producción, proxy de Vite en desarrollo),
// que añade la clave gratuita FIRMS_MAP_KEY sin exponerla al navegador.

export const FIRMS_SENSORS = {
  VIIRS_SNPP_NRT: 'VIIRS · Suomi NPP',
  VIIRS_NOAA20_NRT: 'VIIRS · NOAA-20',
  VIIRS_NOAA21_NRT: 'VIIRS · NOAA-21',
  MODIS_NRT: 'MODIS · Terra/Aqua',
} as const;
type Sensor = keyof typeof FIRMS_SENSORS;
export const FIRE_POLL_MS = 15 * 60 * 1000;

export type Conf = 'baja' | 'nominal' | 'alta';
export interface Fire { lon: number; lat: number; frp: number; t: number; sensor: Sensor; conf: Conf; night: boolean }

function parseCsv(text: string, sensor: Sensor): Fire[] {
  const lines = text.trim().split('\n');
  const head = lines[0].split(',');
  const ix = (k: string) => head.indexOf(k);
  const [iLat, iLon, iDate, iTime, iConf, iFrp, iDn] = ['latitude', 'longitude', 'acq_date', 'acq_time', 'confidence', 'frp', 'daynight'].map(ix);
  const out: Fire[] = [];
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(',');
    const lat = +c[iLat], lon = +c[iLon];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const hhmm = c[iTime].padStart(4, '0');
    const t = Date.parse(`${c[iDate]}T${hhmm.slice(0, 2)}:${hhmm.slice(2)}:00Z`);
    const raw = c[iConf];
    // VIIRS da l/n/h; MODIS un porcentaje 0-100
    const conf: Conf = raw === 'h' ? 'alta' : raw === 'l' ? 'baja' : raw === 'n' ? 'nominal'
      : +raw >= 80 ? 'alta' : +raw < 30 ? 'baja' : 'nominal';
    out.push({ lat, lon, t, sensor, conf, frp: +c[iFrp] || 0, night: c[iDn] === 'N' });
  }
  return out;
}

export interface FirmsState { fires: Fire[]; updated: Date | null; error: string | null; noKey: boolean; loading: boolean }

export function useFirms(enabled: boolean): FirmsState {
  const [st, setSt] = useState<FirmsState>({ fires: [], updated: null, error: null, noKey: false, loading: false });
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = async () => {
      setSt((s) => ({ ...s, loading: true }));
      let noKey = false, oldest = Date.now();
      const errors: string[] = [];
      const parts = await Promise.all((Object.keys(FIRMS_SENSORS) as Sensor[]).map(async (s) => {
        try {
          const r = await fetch(`firms/${s}/5`);
          const text = await r.text();
          if (r.status === 503 || /invalid map_key/i.test(text)) { noKey = true; return []; }
          if (!r.ok || !text.startsWith('latitude')) throw new Error(r.ok ? 'respuesta inesperada' : `HTTP ${r.status}`);
          const age = Number(r.headers.get('X-Data-Age'));
          if (Number.isFinite(age)) oldest = Math.min(oldest, Date.now() - age * 1000);
          return parseCsv(text, s);
        } catch (e) { errors.push(`${FIRMS_SENSORS[s]}: ${String(e)}`); return []; }
      }));
      if (!alive) return;
      setSt({ fires: parts.flat(), updated: new Date(oldest), error: errors.length ? errors.join(' · ') : null, noKey, loading: false });
    };
    load();
    const t = setInterval(load, FIRE_POLL_MS);
    return () => { alive = false; clearInterval(t); };
  }, [enabled]);
  return st;
}

/** Color por antigüedad del foco: recién detectado (blanco-amarillo) → apagándose (granate). */
export const FIRE_AGE: [number, string, string][] = [
  [3, '#fff3a8', 'Menos de 3 h'], [12, '#ffb020', '3–12 h'], [24, '#ff5a1f', '12–24 h'], [Infinity, '#b3132f', 'De 1 a 5 días'],
];
export const fireColor = (h: number) => FIRE_AGE.find(([max]) => h < max)![1];

export function firesGeo(fires: Fire[], hours: number, now = Date.now()): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: fires.filter((f) => now - f.t <= hours * 3600e3).sort((a, b) => b.t - a.t).map((f) => {
      const age = (now - f.t) / 3600e3;
      return {
        type: 'Feature',
        properties: { frp: f.frp, age: Math.round(age * 10) / 10, color: fireColor(age), sensor: FIRMS_SENSORS[f.sensor], conf: f.conf, night: f.night ? 1 : 0, t: f.t },
        geometry: { type: 'Point', coordinates: [f.lon, f.lat] },
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// ¿En qué comunidad cae cada foco? (punto en polígono sobre ccaa.geojson, con caja previa)
type Poly = { code: string; bbox: [number, number, number, number]; rings: number[][][][] };
const polyCache = new WeakMap<FeatureCollection, Poly[]>();
function polys(fc: FeatureCollection): Poly[] {
  let p = polyCache.get(fc);
  if (p) return p;
  p = (fc.features as Feature<Polygon | MultiPolygon>[]).map((f) => {
    const rings = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
    const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const poly of rings) for (const [x, y] of poly[0]) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
    return { code: String(f.properties?.code), bbox: b, rings };
  });
  polyCache.set(fc, p);
  return p;
}
function inRing(x: number, y: number, ring: number[][]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function ccaaOf(lon: number, lat: number, fc: FeatureCollection): string | null {
  for (const p of polys(fc)) {
    if (lon < p.bbox[0] || lon > p.bbox[2] || lat < p.bbox[1] || lat > p.bbox[3]) continue;
    for (const poly of p.rings) if (inRing(lon, lat, poly[0]) && !poly.slice(1).some((h) => inRing(lon, lat, h))) return p.code;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Capas WMS de EFFIS (Copernicus, Sistema Europeo de Información sobre Incendios Forestales).
// Admiten CORS y EPSG:3857, así que MapLibre las pide directamente como teselas.
const EFFIS = 'https://maps.effis.emergency.copernicus.eu/effis?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&STYLES=&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&FORMAT=image/png&TRANSPARENT=true';
export const effisTiles = (layer: string, time?: string) => [`${EFFIS}&LAYERS=${layer}${time ? `&TIME=${time}` : ''}`];
export const EFFIS_ATTR = '© <a href="https://forest-fire.emergency.copernicus.eu/">Copernicus EMS · EFFIS</a>';

/** Clases del Fire Weather Index según EFFIS (colores de su propia leyenda). */
export const FWI_CLASSES: [string, string, string][] = [
  ['#9cffc0', 'Bajo', '< 11,2'], ['#cde24e', 'Moderado', '11,2–21,3'], ['#e6ac00', 'Alto', '21,3–38'],
  ['#d97010', 'Muy alto', '38–50'], ['#ad060e', 'Extremo', '50–70'], ['#3a0015', 'Muy extremo', '> 70'],
];
/** Modelos de combustible de Rothermel/NFFL (los 10 que usa el mapa de EFFIS, versión 2017). */
export const FUEL_CLASSES: [string, string][] = [
  ['#10f060', '1 · Pasto fino, seco y bajo'], ['#10c040', '2 · Pasto con matorral o arbolado claro'], ['#108010', '3 · Pasto alto y denso'],
  ['#e0e000', '4 · Matorral denso y alto (> 2 m)'], ['#ffff00', '5 · Matorral bajo (< 1 m)'], ['#ffcc00', '6 · Matorral seco, más inflamable'],
  ['#ff6600', '7 · Matorral inflamable bajo arbolado'], ['#c08040', '8 · Hojarasca compacta (bosque cerrado)'], ['#a04000', '9 · Hojarasca suelta (pinar, frondosas)'],
  ['#703030', '10 · Hojarasca con restos y matorral'],
];
export const BURNT_YEARS = Array.from({ length: 10 }, (_, i) => String(2025 - i)); // modis.ba.2016 … 2025

export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => isoDay(new Date(Date.parse(iso + 'T12:00:00Z') + n * 864e5));
