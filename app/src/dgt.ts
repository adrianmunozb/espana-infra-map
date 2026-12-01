import { useEffect, useState } from 'react';
import type { FeatureCollection } from 'geojson';

// Incidencias de tráfico en tiempo real de la DGT (Punto de Acceso Nacional,
// DATEX II v3). En desarrollo se leen a través del proxy de Vite (/dgt -> nap.dgt.es).
const URL = 'dgt/datex2/v3/dgt/SituationPublication/datex2_v37.xml';
export const DGT_POLL_MS = 3 * 60 * 1000;

export type IncCat = 'retencion' | 'accidente' | 'corte' | 'meteo' | 'obstaculo' | 'obras' | 'otros';
export const INC_CATS: Record<IncCat, { label: string; color: string; icon: string }> = {
  retencion: { label: 'Retenciones y tráfico lento', color: '#ff2d55', icon: '🚗' },
  accidente: { label: 'Accidentes', color: '#ff8c1a', icon: '💥' },
  corte: { label: 'Carreteras cortadas', color: '#d946ef', icon: '⛔' },
  meteo: { label: 'Meteorología adversa', color: '#38bdf8', icon: '🌧️' },
  obstaculo: { label: 'Obstáculos y vehículos detenidos', color: '#facc15', icon: '⚠️' },
  obras: { label: 'Obras', color: '#a3a3a3', icon: '🚧' },
  otros: { label: 'Otras incidencias', color: '#64748b', icon: 'ℹ️' },
};

const ES: Record<string, string> = {
  slowTraffic: 'Tráfico lento', stationaryTraffic: 'Tráfico detenido', queuingTraffic: 'Retención', heavyTraffic: 'Tráfico denso',
  roadworks: 'Obras', laneClosures: 'Carriles cortados', carriagewayClosures: 'Calzada cortada', roadClosed: 'Carretera cortada',
  singleAlternateLineTraffic: 'Paso alternativo', narrowLanes: 'Carriles estrechos', lanesDeviated: 'Carriles desviados',
  doNotUseSpecifiedLanesOrCarriageways: 'No usar carriles indicados', newRoadworksLayout: 'Nuevo trazado por obras',
  rockfalls: 'Desprendimientos', snowploughsInUse: 'Quitanieves trabajando', fog: 'Niebla', snowfall: 'Nieve', heavyRain: 'Lluvia intensa',
  strongWinds: 'Viento fuerte', ice: 'Hielo', flooding: 'Inundación', brokenDownVehicle: 'Vehículo averiado', vehicleOnFire: 'Vehículo en llamas',
  objectOnTheRoad: 'Objeto en la calzada', animalsOnTheRoad: 'Animales en la calzada', accident: 'Accidente', vehicleObstruction: 'Vehículo detenido',
  highest: 'muy alta', high: 'alta', medium: 'media', low: 'baja', lowest: 'muy baja',
};
export const es = (s?: string) => (s ? ES[s] ?? s.replace(/([A-Z])/g, ' $1').toLowerCase() : '');

export interface Incident {
  id: string; cat: IncCat; what: string; road: string; km?: string; place: string; ccaa: string; severity: string;
  from: [number, number]; to: [number, number]; since: string;
}

const txt = (el: Element | null | undefined) => el?.textContent?.trim() ?? '';
const first = (el: Element, name: string) => el.getElementsByTagNameNS('*', name)[0] as Element | undefined;
const all = (el: Element, name: string) => Array.from(el.getElementsByTagNameNS('*', name));

function categorize(type: string, cause: string, detail: string, mgmt: string): IncCat {
  if (type === 'AbnormalTraffic' || /Traffic$/.test(detail)) return 'retencion';
  if (cause === 'accident' || type === 'Accident') return 'accidente';
  if (cause !== 'roadMaintenance' && /roadClosed|carriagewayClosures/.test(mgmt)) return 'corte';
  if (cause === 'poorEnvironment' || type === 'PoorEnvironmentConditions' || type === 'NonWeatherRelatedRoadConditions') return 'meteo';
  if (/obstruction|Obstruction/.test(cause) || /Obstruction/.test(type)) return 'obstaculo';
  if (cause === 'roadMaintenance' || type === 'MaintenanceWorks' || /roadClosed|carriagewayClosures|lane/i.test(mgmt)) return 'obras';
  return 'otros';
}

export function parseDatex(xml: string): Incident[] {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const out: Incident[] = [];
  for (const r of all(doc.documentElement, 'situationRecord')) {
    const type = (r.getAttribute('xsi:type') ?? '').replace(/^.*:/, '');
    const lats = all(r, 'latitude').map((e) => Number(txt(e)));
    const lons = all(r, 'longitude').map((e) => Number(txt(e)));
    if (!lats.length || !Number.isFinite(lats[0])) continue;
    const cause = txt(first(r, 'causeType'));
    const dct = first(r, 'detailedCauseType');
    const detail = txt(dct?.firstElementChild) || txt(first(r, 'abnormalTrafficType'));
    const mgmt = txt(first(r, 'roadOrCarriagewayOrLaneManagementType'));
    const cat = categorize(type, cause, detail, mgmt);
    const what = [es(detail) || es(cause), mgmt ? es(mgmt) : ''].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(' · ') || es(type);
    out.push({
      id: r.getAttribute('id') ?? String(out.length), cat, what,
      road: txt(first(r, 'roadName')), km: txt(first(r, 'kilometerPoint')) ? String(Math.round(Number(txt(first(r, 'kilometerPoint'))) * 10) / 10).replace('.', ',') : undefined,
      place: [txt(first(r, 'municipality')), txt(first(r, 'province'))].filter(Boolean).join(', '),
      ccaa: txt(first(r, 'autonomousCommunity')), severity: txt(first(r, 'severity')),
      from: [lons[0], lats[0]], to: [lons[lons.length - 1], lats[lats.length - 1]],
      since: txt(first(r, 'overallStartTime')) || txt(first(r, 'situationRecordCreationTime')),
    });
  }
  return out;
}

export function incidentsGeo(list: Incident[], on: Record<IncCat, boolean>): { points: FeatureCollection; lines: FeatureCollection } {
  const vis = list.filter((i) => on[i.cat]);
  return {
    points: { type: 'FeatureCollection', features: vis.map((i) => ({ type: 'Feature', properties: { ...i, from: undefined, to: undefined, color: INC_CATS[i.cat].color, big: i.cat === 'retencion' || i.cat === 'accidente' || i.cat === 'corte' ? 1 : 0 }, geometry: { type: 'Point', coordinates: i.from } })) },
    lines: {
      type: 'FeatureCollection',
      features: vis.filter((i) => (i.from[0] !== i.to[0] || i.from[1] !== i.to[1]) && Math.abs(i.from[0] - i.to[0]) + Math.abs(i.from[1] - i.to[1]) < 0.6)
        .map((i) => ({ type: 'Feature', properties: { color: INC_CATS[i.cat].color }, geometry: { type: 'LineString', coordinates: [i.from, i.to] } })),
    },
  };
}

export function useDgt(enabled: boolean) {
  const [items, setItems] = useState<Incident[]>([]);
  const [updated, setUpdated] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch(import.meta.env.BASE_URL + URL, { cache: 'no-store' });
        if (!r.ok) throw new Error(`DGT: HTTP ${r.status}`);
        const list = parseDatex(await r.text());
        if (alive) { setItems(list); setUpdated(new Date()); setError(null); }
      } catch (e) { if (alive) setError(String(e)); }
    };
    // Sin polling con la pestaña oculta; al volver, recarga al momento
    const tick = () => { if (!document.hidden) load(); };
    load();
    const t = setInterval(tick, DGT_POLL_MS);
    document.addEventListener('visibilitychange', tick);
    return () => { alive = false; clearInterval(t); document.removeEventListener('visibilitychange', tick); };
  }, [enabled]);
  return { items, updated, error };
}
