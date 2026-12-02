import { REGIONAL_TRAFFIC } from '../traffic-feeds';
import type { IncCat, Incident } from './dgt';

const decoder = new TextDecoder();

function category(type: string, cause: string, detail: string): IncCat {
  const text = `${type} ${cause} ${detail}`.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  if (/tallad[ae]s?|carretera cerrada|calzada cortada|corte total|\bcerrado\b/.test(text)) return 'corte';
  if (/accident|colision/.test(text)) return 'accidente';
  if (/retencio|congest|circulacio intensa|trafico lento/.test(text)) return 'retencion';
  if (/obres|obras/.test(text)) return 'obras';
  if (/meteorolog|invernal|neu|nieve|gelad|hielo|puertos de montana|boira|niebla/.test(text)) return 'meteo';
  if (/avaria|averia|obsta|object|objet|esllaviss|desprend/.test(text)) return 'obstaculo';
  return 'otros';
}

export function parseCatalanTraffic(body: ArrayBuffer): Incident[] {
  const doc = new DOMParser().parseFromString(decoder.decode(body), 'application/xml');
  if (doc.documentElement.localName !== REGIONAL_TRAFFIC.catalunya.root)
    throw new Error('Publicación del Servei Català de Trànsit no válida');

  const entries = doc.getElementsByTagNameNS('*', 'mct2_v_afectacions_data');
  const incidents = new Map<string, Incident>();
  for (const entry of entries) {
    const fields = new Map(Array.from(entry.children, (field) => [field.localName, field.textContent.trim()]));
    const get = (name: string) => fields.get(name) ?? '';
    const position = entry.getElementsByTagNameNS('*', 'coordinates')[0]?.textContent.trim().split(',') ?? [];
    const [lon, lat] = position.map((value) => value.trim() ? Number(value) : NaN);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90 || (lat === 0 && lon === 0)) continue;

    const type = get('descripcio_tipus');
    const cause = get('causa');
    const detail = get('descripcio');
    const road = get('carretera');
    const pk = get('pk_inici');
    const time = Date.parse(get('data'));
    const since = Number.isFinite(time) ? new Date(time).toISOString() : '';
    const what = [...new Set([type, detail, cause].filter(Boolean))].join(' · ');
    const place = get('cap_a');
    const key = get('identificador') || entry.getAttribute('fid') || JSON.stringify([road, pk, lon, lat, since, type, get('sentit')]);
    const id = `catalunya:${key}`;
    const point: [number, number] = [lon, lat];
    incidents.set(id, {
      id, cat: category(type, cause, detail), what, road, place, since,
      ccaa: 'Cataluña',
      km: pk && Number.isFinite(Number(pk)) ? Number(pk).toLocaleString('es-ES', { maximumFractionDigits: 2, useGrouping: false }) : undefined,
      severity: '',
      from: point, to: point,
    });
  }
  return [...incidents.values()];
}
