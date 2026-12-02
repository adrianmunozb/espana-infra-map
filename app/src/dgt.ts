import { useEffect, useMemo, useState } from 'react';
import type { FeatureCollection } from 'geojson';
import { REGIONAL_TRAFFIC } from '../traffic-feeds';
import { parseCatalanTraffic } from './regionalTraffic';

// Incidencias de tráfico en tiempo real de la DGT (Punto de Acceso Nacional,
// DATEX II v3). En desarrollo se leen a través del proxy de Vite (/dgt -> nap.dgt.es).
const URL = 'dgt/datex2/v3/dgt/SituationPublication/datex2_v37.xml';
const POLL_MS = 3 * 60 * 1000;
const decoder = new TextDecoder();
function parseDatexBody(body: ArrayBuffer, basque = false) {
  const xml = decoder.decode(body);
  if (!xml.slice(0, 2048).includes('SituationPublication')) throw new Error('Publicación DATEX II no válida');
  return parseDatex(xml, basque);
}
const FEEDS = [
  { path: URL, label: 'DGT', parse: parseDatexBody },
  { path: 'traffic/catalunya', label: REGIONAL_TRAFFIC.catalunya.label, parse: parseCatalanTraffic },
  { path: 'traffic/euskadi', label: REGIONAL_TRAFFIC.euskadi.label, parse: (body: ArrayBuffer) => parseDatexBody(body, true) },
];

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
  lanesBlocked: 'Carriles bloqueados', roadPartiallyObstructed: 'Carretera parcialmente obstruida', constructionWorks: 'Obras',
  ConstructionWorks: 'Obras', MaintenanceWorks: 'Mantenimiento', Activities: 'Actividad en la vía', GeneralObstruction: 'Obstáculo en la vía',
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

function categorize(type: string, cause: string, detail: string, mgmt: string): IncCat {
  if (type === 'AbnormalTraffic' || /Traffic$/.test(detail)) return 'retencion';
  if (cause === 'accident' || type === 'Accident') return 'accidente';
  if (cause !== 'roadMaintenance' && /roadClosed|carriagewayClosures/.test(mgmt)) return 'corte';
  if (cause === 'poorEnvironment' || type === 'PoorEnvironmentConditions' || type === 'NonWeatherRelatedRoadConditions') return 'meteo';
  if (/obstruction|Obstruction/.test(cause) || /Obstruction/.test(type)) return 'obstaculo';
  if (cause === 'roadMaintenance' || type === 'MaintenanceWorks' || /roadClosed|carriagewayClosures|lane/i.test(mgmt)) return 'obras';
  return 'otros';
}

// --------------------------------------------------------------------------
// Lector de DATEX II sin DOM. El XML de la DGT pesa ~4 MB: construir el árbol con
// DOMParser y buscar cada campo con getElementsByTagNameNS (que recorre el registro
// entero en cada llamada) era lo más caro de cada actualización. Aquí se recorre el
// texto una vez, registro a registro, y solo se guarda la primera aparición de cada
// campo (igual que `getElementsByTagNameNS(...)[0]`), por nombre local y sin espacio
// de nombres.

const ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function decode(s: string): string {
  if (s.indexOf('\r') >= 0) s = s.replace(/\r\n?/g, '\n');
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, (m, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e] ?? m);
}

/** Fin del nombre de una etiqueta que empieza en `i`. */
function nameEnd(xml: string, i: number): number {
  for (;;) {
    const c = xml.charCodeAt(i);
    if (c === 62 || c === 47 || c === 32 || c === 10 || c === 13 || c === 9 || Number.isNaN(c)) return i;
    i++;
  }
}
const local = (q: string) => q.slice(q.indexOf(':') + 1);

/** Fin ('>') de la etiqueta que empieza en `lt`, saltando comentarios, CDATA e instrucciones. */
function skipSpecial(xml: string, lt: number): { end: number; text: string } | null {
  const c = xml.charCodeAt(lt + 1);
  if (c === 33) {
    if (xml.startsWith('<!--', lt)) return { end: xml.indexOf('-->', lt + 4) + 2, text: '' };
    if (xml.startsWith('<![CDATA[', lt)) { const e = xml.indexOf(']]>', lt + 9); return { end: e + 2, text: xml.slice(lt + 9, e) }; }
    return { end: xml.indexOf('>', lt), text: '' };
  }
  if (c === 63) return { end: xml.indexOf('?>', lt + 2) + 1, text: '' };
  return null;
}

/** textContent del elemento cuyo '>' de apertura está en `gt` (ya sin espacios en los extremos). */
function textAfter(xml: string, gt: number): string {
  let p = gt + 1;
  let lt = xml.indexOf('<', p);
  if (xml.charCodeAt(lt + 1) === 47) return decode(xml.slice(p, lt)).trim(); // hoja: lo habitual
  let depth = 1, acc = '';
  for (;;) {
    if (lt < 0) return decode(acc).trim();
    acc += xml.slice(p, lt);
    const sp = skipSpecial(xml, lt);
    if (sp) { acc += sp.text; p = sp.end + 1; lt = xml.indexOf('<', p); continue; }
    const e = xml.indexOf('>', lt);
    if (xml.charCodeAt(lt + 1) === 47) { if (--depth === 0) return decode(acc).trim(); }
    else if (xml.charCodeAt(e - 1) !== 47) depth++;
    p = e + 1;
    lt = xml.indexOf('<', p);
  }
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([^\s=/<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (let m; (m = re.exec(tag)); ) if (!(m[1] in out)) out[m[1]] = decode(m[2] ?? m[3]).replace(/[\t\n]/g, ' ');
  return out;
}

const isName = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 45 || c === 46;

/** Posición del '<' del siguiente elemento <prefijo:situationRecord ...> a partir de `from`. */
function nextRecord(xml: string, from: number): number {
  let s = xml.indexOf('situationRecord', from);
  while (s >= 0) {
    const after = xml.charCodeAt(s + 15);
    if (after === 32 || after === 62 || after === 47 || after === 10 || after === 13 || after === 9) {
      if (xml.charCodeAt(s - 1) === 60) return s - 1;
      if (xml.charCodeAt(s - 1) === 58) {
        let k = s - 2;
        while (k >= 0 && isName(xml.charCodeAt(k))) k--;
        if (k >= 0 && xml.charCodeAt(k) === 60) return k;
      }
    }
    s = xml.indexOf('situationRecord', s + 15);
  }
  return -1;
}

const WANT = new Set(['causeType', 'detailedCauseType', 'abnormalTrafficType', 'roadOrCarriagewayOrLaneManagementType', 'roadName',
  'kilometerPoint', 'municipality', 'province', 'autonomousCommunity', 'severity', 'overallStartTime', 'situationRecordCreationTime']);
const BASQUE_FIELDS = new Set(['roadNumber', 'administrativeArea', 'referencePointDistance', 'validityStatus',
  'generalObstructionType', 'vehicleObstructionType', 'trafficRestrictionType', 'overallEndTime']);

export function parseDatex(xml: string, basque = false): Incident[] {
  const out: Incident[] = [];
  const now = Date.now();
  let from = 0;
  for (;;) {
    const s = nextRecord(xml, from);
    if (s < 0) break;
    const qEnd = nameEnd(xml, s + 1);
    const qname = xml.slice(s + 1, qEnd);
    const openEnd = xml.indexOf('>', qEnd);
    const selfClosing = xml.charCodeAt(openEnd - 1) === 47;
    const close = selfClosing ? openEnd : xml.indexOf(`</${qname}>`, openEnd);
    const end = close < 0 ? xml.length : close;
    from = end + 1;
    const a = attrs(xml.slice(s, openEnd));

    const f: Record<string, string> = {};
    const lats: number[] = [], lons: number[] = [];
    let p = selfClosing ? end : xml.indexOf('<', openEnd + 1);
    while (p >= 0 && p < end) {
      const c = xml.charCodeAt(p + 1);
      if (c === 47) { p = xml.indexOf('<', p + 2); continue; }
      const sp = skipSpecial(xml, p);
      if (sp) { p = xml.indexOf('<', sp.end + 1); continue; }
      const ne = nameEnd(xml, p + 1);
      const name = local(xml.slice(p + 1, ne));
      const gt = xml.indexOf('>', ne);
      const leaf = xml.charCodeAt(gt - 1) === 47;
      if (name === 'latitude' || name === 'longitude') {
        (name === 'latitude' ? lats : lons).push(Number(leaf ? '' : textAfter(xml, gt)));
      } else if ((WANT.has(name) || (basque && BASQUE_FIELDS.has(name))) && !(name in f)) {
        if (name === 'detailedCauseType') {
          // texto del primer elemento hijo
          let q = leaf ? -1 : xml.indexOf('<', gt + 1);
          while (q >= 0) { const sq = skipSpecial(xml, q); if (!sq) break; q = xml.indexOf('<', sq.end + 1); }
          if (q >= 0 && xml.charCodeAt(q + 1) !== 47) {
            const g2 = xml.indexOf('>', nameEnd(xml, q + 1));
            f[name] = xml.charCodeAt(g2 - 1) === 47 ? '' : textAfter(xml, g2);
          } else f[name] = '';
        } else f[name] = leaf ? '' : textAfter(xml, gt);
      }
      p = xml.indexOf('<', gt + 1);
    }

    if (!lats.length || !Number.isFinite(lats[0])) continue;
    if (basque && (f.validityStatus !== 'active' || Date.parse(f.overallStartTime) > now || Date.parse(f.overallEndTime) <= now
      || !Number.isFinite(lons[0]) || (lons[0] === 0 && lats[0] === 0))) continue;
    const type = (a['xsi:type'] ?? '').replace(/^.*:/, '');
    const cause = f.causeType ?? '';
    const detail = f.detailedCauseType || f.abnormalTrafficType || f.vehicleObstructionType || f.generalObstructionType || '';
    const mgmt = f.roadOrCarriagewayOrLaneManagementType || (f.trafficRestrictionType === 'roadBlocked' ? 'roadClosed' : f.trafficRestrictionType) || '';
    const cat = categorize(type === 'ConstructionWorks' && basque ? 'MaintenanceWorks' : type, cause, detail, mgmt);
    const what = [es(detail) || es(cause), mgmt ? es(mgmt) : ''].filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i).join(' · ') || es(type);
    const kp = f.kilometerPoint || (f.referencePointDistance ? String(Number(f.referencePointDistance) / 1000) : '');
    const id = a.id ?? String(out.length);
    out.push({
      id: basque ? `euskadi:${id}` : id, cat, what,
      road: f.roadName || f.roadNumber || '', km: kp && Number.isFinite(Number(kp)) ? String(Math.round(Number(kp) * 10) / 10).replace('.', ',') : undefined,
      place: [f.municipality || '', f.province || f.administrativeArea || ''].filter(Boolean).join(', '),
      ccaa: basque ? 'País Vasco' : (f.autonomousCommunity ?? ''), severity: f.severity ?? '',
      from: [lons[0], lats[0]], to: [lons[lons.length - 1], lats[lats.length - 1]],
      since: f.overallStartTime || f.situationRecordCreationTime || '',
    });
  }
  return out;
}

export function incidentsGeo(list: Incident[], on: Record<IncCat, boolean>): { points: FeatureCollection; lines: FeatureCollection } {
  const points: FeatureCollection['features'] = [], lines: FeatureCollection['features'] = [];
  for (const i of list) {
    if (!on[i.cat]) continue;
    const color = INC_CATS[i.cat].color;
    const properties = { id: i.id, cat: i.cat, what: i.what, road: i.road, km: i.km, place: i.place, ccaa: i.ccaa, severity: i.severity, since: i.since, color };
    points.push({ type: 'Feature', properties: { ...properties, big: i.cat === 'retencion' || i.cat === 'accidente' || i.cat === 'corte' ? 1 : 0 }, geometry: { type: 'Point', coordinates: i.from } });
    const [a, b] = i.from, [c, d] = i.to;
    if ((a !== c || b !== d) && Math.abs(a - c) + Math.abs(b - d) < 0.6)
      lines.push({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates: [i.from, i.to] } });
  }
  return { points: { type: 'FeatureCollection', features: points }, lines: { type: 'FeatureCollection', features: lines } };
}

export interface IncidentSummary {
  byCat: Record<IncCat, number>;
  byCcaa: [string, number][]; // top 6 sin obras ni "otros"
  hot: Incident[];            // últimas 8 retenciones, accidentes y cortes visibles
}

const collator = new Intl.Collator();
/**
 * Todo lo que muestran el menú y la tarjeta de tráfico, en una pasada (antes: siete
 * `filter` por categoría en cada render del menú, otros siete en la tarjeta y una
 * ordenación completa para quedarse con 8). Mismo orden que `sort` estable + `slice`.
 */
export function summarizeIncidents(items: Incident[], incOn: Record<IncCat, boolean>): IncidentSummary {
  const byCat = { retencion: 0, accidente: 0, corte: 0, meteo: 0, obstaculo: 0, obras: 0, otros: 0 } as Record<IncCat, number>;
  const cc = new Map<string, number>();
  const hot: Incident[] = [];
  for (const i of items) {
    byCat[i.cat]++;
    if (i.cat !== 'obras' && i.cat !== 'otros') { const k = i.ccaa || '—'; cc.set(k, (cc.get(k) ?? 0) + 1); }
    if ((i.cat === 'retencion' || i.cat === 'accidente' || i.cat === 'corte') && incOn[i.cat]) {
      // inserción en las 8 más recientes; los empates conservan el orden de llegada
      let k = hot.length;
      while (k > 0 && collator.compare(i.since, hot[k - 1].since) > 0) k--;
      if (k < 8) { hot.splice(k, 0, i); if (hot.length > 8) hot.pop(); }
    }
  }
  const top: [string, number][] = [];
  for (const e of cc) {
    let k = top.length;
    while (k > 0 && e[1] > top[k - 1][1]) k--;
    if (k < 6) { top.splice(k, 0, e); if (top.length > 6) top.pop(); }
  }
  return { byCat, byCcaa: top, hot };
}

export function useDgt(enabled: boolean) {
  const [updated, setUpdated] = useState<Date | null>(null);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [batches, setBatches] = useState<Record<string, Incident[]>>({});
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let active: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout>;
    let lastStarted = -Infinity;
    const load = async () => {
      if (active || document.hidden) return;
      clearTimeout(timer);
      const delay = POLL_MS - (Date.now() - lastStarted);
      if (delay > 0) {
        timer = setTimeout(load, delay);
        return;
      }

      lastStarted = Date.now();
      active = new AbortController();
      const signal = AbortSignal.any([active.signal, AbortSignal.timeout(15_000)]);
      const results = await Promise.allSettled(FEEDS.map(async (feed) => {
        const response = await fetch(import.meta.env.BASE_URL + feed.path, { cache: 'no-store', signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return { list: feed.parse(await response.arrayBuffer()), stale: response.headers.get('X-Proxy-Cache') === 'stale' };
      }));
      if (!alive) return;

      const refreshed: Record<string, Incident[]> = {};
      const missing: string[] = [];
      let fresh = false;
      results.forEach((result, index) => {
        const { path, label } = FEEDS[index];
        if (result.status === 'fulfilled') {
          refreshed[path] = result.value.list;
          fresh ||= !result.value.stale;
        }
        if (result.status === 'rejected' || result.value.stale) missing.push(label);
      });
      setBatches((previous) => ({ ...previous, ...refreshed }));
      setUnavailable(missing);
      if (fresh) setUpdated(new Date());
      active = null;
      timer = setTimeout(load, Math.max(0, POLL_MS - (Date.now() - lastStarted)));
    };
    load();
    document.addEventListener('visibilitychange', load);
    return () => {
      alive = false;
      active?.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, [enabled]);
  const items = useMemo(() => FEEDS.flatMap(({ path }) => batches[path] ?? []), [batches]);
  return { items, updated, unavailable };
}
