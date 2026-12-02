// Sección Agua: ríos, embalses y reserva hídrica (MITECO, boletín hidrológico semanal).
// Todo lo propio de la sección vive aquí; MapView solo recibe la prop `water`.

import { useEffect, useMemo, useState, type ComponentProps } from 'react';
import { Source, Layer } from '@vis.gl/react-maplibre';
import type { ExpressionSpecification } from 'maplibre-gl';
import type { FeatureCollection } from 'geojson';
import type { Point } from './data';
import { LineChart, fmt } from './charts';

type LineSeries = ComponentProps<typeof LineChart>['series'][number];
import { MenuSection, Toggle } from './ui';

// ---------------------------------------------------------------------------
// Datos (pipeline/build_embalses.py)
export interface Reserve {
  cap: number; now: number; pct: number | null;
  weekAgo: number | null; yearAgo: number | null; avg10: number | null; // en % de llenado
  pctSeries: (number | null)[]; hm3?: (number | null)[];
}
export interface Cuenca extends Reserve { id: string; name: string; n: number }
export interface Embalse {
  id: string; name: string; cuenca: string; cap: number; now: number; pct: number | null;
  weekAgo: number | null; yearAgo: number | null; avg10: number | null; // en hm³
  hydro: boolean; lonlat: [number, number] | null;
}
export interface EmbalsesData {
  generatedAt: string; lastDate: string; start: string; weeks: number;
  source: { name: string; url: string };
  spain: Reserve; cuencas: Cuenca[]; embalses: Embalse[];
}

export async function loadEmbalses(): Promise<EmbalsesData | null> {
  try {
    const r = await fetch(import.meta.env.BASE_URL + 'data/embalses.json');
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

const DAY = 86400000;
const dateAt = (start: string, k: number) => new Date(Date.parse(start + 'T00:00:00Z') + k * 7 * DAY);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const dmy = (s: string) => { const d = new Date(s + 'T00:00:00Z'); return `${d.getUTCDate()} ${MES[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };

/** Serie semanal alineada con `start` → puntos [fecha, valor] sin huecos. */
function toPoints(start: string, vals: (number | null)[], from = 0, f = (v: number) => v): Point[] {
  const out: Point[] = [];
  for (let k = from; k < vals.length; k++) { const v = vals[k]; if (v != null) out.push([iso(dateAt(start, k)), f(v)]); }
  return out;
}

/**
 * Comparación por año hidrológico (1 oct – 30 sep): año en curso, anterior, y media / mínimo /
 * máximo de los 10 años hidrológicos previos, semana a semana.
 */
function hydroYearSeries(start: string, pct: (number | null)[]): LineSeries[] {
  const byYear = new Map<number, Map<number, number>>();
  for (let k = 0; k < pct.length; k++) {
    const v = pct[k];
    if (v == null) continue;
    const d = dateAt(start, k);
    const hy = d.getUTCMonth() >= 9 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
    const w = Math.floor((d.getTime() - Date.UTC(hy, 9, 1)) / (7 * DAY)) + 1;
    if (!byYear.has(hy)) byYear.set(hy, new Map());
    byYear.get(hy)!.set(Math.min(w, 52), v);
  }
  const years = [...byYear.keys()].sort((a, b) => a - b);
  const cur = years.at(-1)!;
  const label = (w: number) => { const d = new Date(Date.UTC(cur, 9, 1) + (w - 1) * 7 * DAY); return `S${String(w).padStart(2, '0')} · ${d.getUTCDate()} ${MES[d.getUTCMonth()]}`; };
  const ser = (y: number): Point[] => [...(byYear.get(y) ?? new Map()).entries()].sort((a, b) => a[0] - b[0]).map(([w, v]) => [label(w), v]);
  const prev = years.filter((y) => y < cur).slice(-10);
  const mean: Point[] = [], lo: Point[] = [], hi: Point[] = [];
  for (let w = 1; w <= 52; w++) {
    const vs = prev.map((y) => byYear.get(y)?.get(w)).filter((v): v is number => v != null);
    if (vs.length < 3) continue;
    mean.push([label(w), Math.round((vs.reduce((a, b) => a + b, 0) / vs.length) * 10) / 10]);
    lo.push([label(w), Math.min(...vs)]); hi.push([label(w), Math.max(...vs)]);
  }
  return [
    { name: `${cur}-${String(cur + 1).slice(2)} (en curso)`, color: '#5ab4e5', points: ser(cur) },
    { name: `${cur - 1}-${String(cur).slice(2)}`, color: '#ffcf7a', points: ser(cur - 1) },
    { name: `Media ${prev[0]}-${String(cur).slice(2)}`, color: '#9aa6bf', points: mean, dashed: true },
    { name: 'Mínimo 10 años', color: '#e8743b', points: lo, dashed: true },
    { name: 'Máximo 10 años', color: '#3f9be0', points: hi, dashed: true },
  ];
}

// ---------------------------------------------------------------------------
// Colores
type Stop = [number, string];
const PCT_STOPS: Stop[] = [[0, '#b8322a'], [20, '#e8743b'], [40, '#f2c14e'], [60, '#9ed9e8'], [80, '#3f9be0'], [100, '#2563c9']];
const DIV_STOPS: Stop[] = [[-1, '#e8743b'], [-0.35, '#f2c14e'], [0, '#8f9bb3'], [0.35, '#9ed9e8'], [1, '#2f7fd6']];
function lerpStops(stops: Stop[], v: number) {
  if (v <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [b, cb] = stops[i], [a, ca] = stops[i - 1];
    if (v <= b) {
      const t = (v - a) / (b - a), h = (c: string, o: number) => parseInt(c.slice(o, o + 2), 16);
      return '#' + [1, 3, 5].map((o) => Math.round(h(ca, o) + (h(cb, o) - h(ca, o)) * t).toString(16).padStart(2, '0')).join('');
    }
  }
  return stops.at(-1)![1];
}
export const pctColor = (p: number | null | undefined) => (p == null ? '#56607a' : lerpStops(PCT_STOPS, p));

export type ColorBy = 'pct' | 'week' | 'year' | 'avg';
const COLOR_BY: Record<ColorBy, { label: string; span: number }> = {
  pct: { label: '% de llenado', span: 100 },
  week: { label: 'Cambio en la última semana', span: 3 },
  year: { label: 'Frente a hace un año', span: 30 },
  avg: { label: 'Frente a la media de 10 años', span: 30 },
};
/** Valor del modo para un embalse (puntos porcentuales salvo en 'pct'). */
function embValue(e: Embalse, by: ColorBy): number | null {
  const pp = (x: number | null) => (x == null || !e.cap ? null : ((e.now - x) / e.cap) * 100);
  if (by === 'pct') return e.pct;
  return pp(by === 'week' ? e.weekAgo : by === 'year' ? e.yearAgo : e.avg10);
}
const embColor = (e: Embalse, by: ColorBy) => {
  const v = embValue(e, by);
  if (v == null) return '#56607a';
  return by === 'pct' ? pctColor(v) : lerpStops(DIV_STOPS, v / COLOR_BY[by].span);
};

// ---------------------------------------------------------------------------
// Capas del mapa
export interface WaterLayers { rivers: boolean; streams: boolean; canals: boolean; lakes: boolean; embalses: boolean; hydro: boolean }
export const WATER_DEFAULT: WaterLayers = { rivers: true, streams: true, canals: false, lakes: true, embalses: true, hydro: false };

export type MapFocus = { bounds: [number, number, number, number] } | { center: [number, number]; zoom: number };
export interface WaterMapProps {
  layers: WaterLayers; points: FeatureCollection; selected: string | null;
  focus: MapFocus | null; onPick: (id: string) => void;
}

export function embalsesGeo(d: EmbalsesData, by: ColorBy, cuenca: string | null): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: d.embalses.filter((e) => e.lonlat).map((e) => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: e.lonlat! },
      properties: {
        id: e.id, name: e.name, cap: e.cap, pct: e.pct, now: e.now, hydro: e.hydro ? 1 : 0,
        color: embColor(e, by), r: 2.4 + Math.sqrt(e.cap) * 0.3, dim: cuenca && e.cuenca !== cuenca ? 1 : 0,
      },
    })),
  };
}

const vis = (on: boolean) => ({ visibility: on ? 'visible' : 'none' }) as const;
const NAME: ExpressionSpecification = ['coalesce', ['get', 'name:es'], ['get', 'name']];

/** Capas de agua dentro de un <MapGL> (`id` añade el prefijo del mapa de Canarias). */
export function WaterMapLayers({ w, id }: { w: WaterMapProps; id: (s: string) => string }) {
  const L = w.layers;
  const sel = w.selected ?? '__';
  return (
    <>
      <Layer id={id('lakes-hl')} type="fill" source="omt" source-layer="water" layout={vis(L.lakes)}
        filter={['!=', ['get', 'class'], 'ocean']} paint={{ 'fill-color': '#1d6fa8', 'fill-opacity': 0.75 }} />
      <Layer id={id('canals')} type="line" source="omt" source-layer="waterway" layout={{ ...vis(L.canals), 'line-cap': 'round' }}
        filter={['in', ['get', 'class'], ['literal', ['canal', 'drain', 'ditch']]]}
        paint={{ 'line-color': '#7fd0c8', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.6, 14, 2], 'line-dasharray': [3, 2], 'line-opacity': 0.8 }} />
      <Layer id={id('streams')} type="line" source="omt" source-layer="waterway" layout={{ ...vis(L.streams), 'line-cap': 'round' }}
        filter={['==', ['get', 'class'], 'stream']}
        paint={{ 'line-color': '#3b82c4', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.4, 14, 1.4], 'line-opacity': ['case', ['==', ['get', 'intermittent'], 1], 0.45, 0.8] }} />
      <Layer id={id('rivers')} type="line" source="omt" source-layer="waterway" layout={{ ...vis(L.rivers), 'line-cap': 'round', 'line-join': 'round' }}
        filter={['==', ['get', 'class'], 'river']}
        paint={{ 'line-color': '#4fa8e8', 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.7, 8, 1.6, 12, 3, 16, 6], 'line-opacity': 0.95 }} />
      <Layer id={id('rivers-label')} type="symbol" source="omt" source-layer="waterway" minzoom={7}
        filter={['==', ['get', 'class'], 'river']}
        layout={{ ...vis(L.rivers), 'symbol-placement': 'line', 'symbol-spacing': 350, 'text-field': NAME, 'text-font': ['Noto Sans Italic'], 'text-size': 11, 'text-letter-spacing': 0.05 }}
        paint={{ 'text-color': '#9fd3ff', 'text-halo-color': '#070d1a', 'text-halo-width': 1.4 }} />
      <Layer id={id('hydro-plants')} type="circle" source="oim" source-layer="power_plant_point" layout={vis(L.hydro)}
        filter={['==', ['get', 'source'], 'hydro']}
        paint={{
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, ['max', 1.5, ['*', 0.1, ['sqrt', ['to-number', ['get', 'output'], 1]]]], 10, ['max', 4, ['*', 0.4, ['sqrt', ['to-number', ['get', 'output'], 1]]]]],
          'circle-color': '#0c1424', 'circle-stroke-color': '#ffbe0b', 'circle-stroke-width': 1.6,
        }} />
      <Source id="embalses" type="geojson" data={w.points}>
        <Layer id={id('emb-sel')} type="circle" filter={['==', ['get', 'id'], sel]} layout={vis(L.embalses)}
          paint={{ 'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, ['+', ['get', 'r'], 5], 10, ['+', ['*', ['get', 'r'], 1.9], 6]], 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 }} />
        <Layer id={id('emb')} type="circle" layout={{ ...vis(L.embalses), 'circle-sort-key': ['-', 0, ['get', 'cap']] }}
          paint={{
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, ['get', 'r'], 10, ['*', ['get', 'r'], 1.9]],
            'circle-color': ['get', 'color'], 'circle-opacity': ['case', ['==', ['get', 'dim'], 1], 0.18, 0.92],
            'circle-stroke-color': '#06101f', 'circle-stroke-width': 1, 'circle-stroke-opacity': ['case', ['==', ['get', 'dim'], 1], 0.2, 1],
          }} />
        <Layer id={id('emb-label')} type="symbol" minzoom={6.5} filter={['==', ['get', 'dim'], 0]}
          layout={{ ...vis(L.embalses), 'text-field': ['concat', ['get', 'name'], '\n', ['to-string', ['round', ['get', 'pct']]], ' %'], 'text-font': ['Noto Sans Regular'], 'text-size': 10.5, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-optional': true, 'symbol-sort-key': ['-', 0, ['get', 'cap']] }}
          paint={{ 'text-color': '#d6ecff', 'text-halo-color': '#070d1a', 'text-halo-width': 1.4 }} />
      </Source>
    </>
  );
}

export const WATER_INTERACTIVE = ['emb', 'hydro-plants', 'rivers'];

/** Tooltip de las capas de agua; null si la capa no es de esta sección. */
export function waterTip(lid: string, pr: Record<string, unknown>): React.ReactNode | null {
  if (lid === 'emb') return <><span>Embalse · {fmt(Number(pr.cap), 0)} hm³ de capacidad</span><b>{String(pr.name)}</b><em>{fmt(Number(pr.now), 0)} hm³ · {fmt(Number(pr.pct), 1, '%')} lleno</em></>;
  if (lid === 'hydro-plants') return <><span>Central hidroeléctrica</span><b>{String(pr.name ?? 'Sin nombre')}</b>{pr.output ? <em>{fmt(Number(pr.output), 0)} MW</em> : null}</>;
  if (lid === 'rivers') return pr.name ? <><span>Río</span><b>{String(pr['name:es'] ?? pr.name)}</b></> : null;
  return null;
}

// ---------------------------------------------------------------------------
// Menú lateral
export function AguaMenu({ layers: L, setLayers, colorBy, setColorBy, cuenca, setCuenca, data }: {
  layers: WaterLayers; setLayers: (f: (l: WaterLayers) => WaterLayers) => void;
  colorBy: ColorBy; setColorBy: (c: ColorBy) => void; cuenca: string | null; setCuenca: (c: string | null) => void;
  data: EmbalsesData | null;
}) {
  const t = (k: keyof WaterLayers) => () => setLayers((l) => ({ ...l, [k]: !l[k] }));
  return (
    <>
      <MenuSection title="Ríos y cauces">
        <Toggle on={L.rivers} onClick={t('rivers')} color="#4fa8e8" label="Ríos" />
        <Toggle on={L.streams} onClick={t('streams')} color="#3b82c4" label="Arroyos, ramblas y afluentes" hint="Aparecen desde zoom 9" />
        <Toggle on={L.canals} onClick={t('canals')} color="#7fd0c8" dashed label="Canales y acequias" />
        <Toggle on={L.lakes} onClick={t('lakes')} color="#1d6fa8" label="Lagos y lagunas" />
      </MenuSection>
      <MenuSection title="Embalses">
        <Toggle on={L.embalses} onClick={t('embalses')} color="#5ab4e5" label="Embalses del boletín hidrológico" />
        <Toggle on={L.hydro} onClick={t('hydro')} color="#ffbe0b" label="Centrales hidroeléctricas" />
      </MenuSection>
      <MenuSection title="Colorear embalses por">
        {(Object.keys(COLOR_BY) as ColorBy[]).map((k) => (
          <button key={k} className={`ind ${colorBy === k ? 'on' : ''}`} aria-pressed={colorBy === k} onClick={() => setColorBy(k)}>{COLOR_BY[k].label}</button>
        ))}
      </MenuSection>
      {data && (
        <MenuSection title="Cuenca hidrográfica">
          <button className={`ind ${cuenca == null ? 'on' : ''}`} aria-pressed={cuenca == null} onClick={() => setCuenca(null)}>Toda España<small>{fmt(data.spain.pct, 1, '%')}</small></button>
          {[...data.cuencas].sort((a, b) => a.name.localeCompare(b.name, 'es')).map((c) => (
            <button key={c.id} className={`ind ${cuenca === c.id ? 'on' : ''}`} aria-pressed={cuenca === c.id} onClick={() => setCuenca(cuenca === c.id ? null : c.id)}>
              {c.name}<small style={{ color: pctColor(c.pct) }}>{fmt(c.pct, 1, '%')}</small>
            </button>
          ))}
        </MenuSection>
      )}
    </>
  );
}

export function AguaLegend({ colorBy, layers }: { colorBy: ColorBy; layers: WaterLayers }) {
  const c = COLOR_BY[colorBy];
  const stops = colorBy === 'pct' ? PCT_STOPS : DIV_STOPS;
  const grad = `linear-gradient(90deg, ${stops.map(([, col]) => col).join(',')})`;
  const ends = colorBy === 'pct' ? ['0 %', '50 %', '100 %'] : [`−${c.span} pp`, '0', `+${c.span} pp`];
  return (
    <div className="legend">
      {layers.embalses && <><div className="legend-title">Embalses · {c.label}</div>
      <div className="legend-bar" style={{ background: grad }} />
      <div className="legend-ticks"><span>{ends[0]}</span><span>{ends[1]}</span><span>{ends[2]}</span></div>
      <div className="legend-note">Tamaño por capacidad</div>
      </>}
      <div className="agua-legend-lines">
        {layers.rivers && <span><i style={{ background: '#4fa8e8' }} />Ríos</span>}
        {layers.streams && <span><i style={{ background: '#3b82c4' }} />Arroyos y ramblas</span>}
        {layers.canals && <span><i style={{ background: '#7fd0c8' }} />Canales y acequias</span>}
        {layers.lakes && <span><i style={{ background: '#1d6fa8' }} />Lagos y lagunas</span>}
        {layers.hydro && <span><i className="ring" />Centrales hidroeléctricas</span>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel derecho
type Range = '5' | '10' | 'all';
const pp = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null ? null : a - b);
function Delta({ v, unit = 'pp' }: { v: number | null; unit?: string }) {
  if (v == null) return <span className="agua-delta">—</span>;
  const cls = v > 0.05 ? 'up' : v < -0.05 ? 'down' : '';
  return <span className={`agua-delta ${cls}`}>{v > 0 ? '+' : v < 0 ? '−' : ''}{fmt(Math.abs(v), 1)} {unit}</span>;
}

function ReserveCard({ title, r, start, onClose, extra }: { title: string; r: Reserve; start: string; onClose?: () => void; extra?: React.ReactNode }) {
  const [range, setRange] = useState<Range>('10');
  const hy = useMemo(() => hydroYearSeries(start, r.pctSeries), [start, r.pctSeries]);
  const long = useMemo<LineSeries[]>(() => {
    const from = range === 'all' ? 0 : Math.max(0, r.pctSeries.length - Number(range) * 52);
    return [{ name: 'Llenado', color: '#5ab4e5', points: toPoints(start, r.pctSeries, from) }];
  }, [start, r.pctSeries, range]);
  return (
    <section className="card agua-card">
      <div className="card-head"><h2>{title}</h2>{onClose ? <button className="x" onClick={onClose} aria-label="Cerrar">×</button> : <span className="unit">reserva hídrica</span>}</div>
      <div className="agua-hero">
        <div className="agua-gauge" style={{ ['--p' as string]: `${r.pct ?? 0}%`, ['--c' as string]: pctColor(r.pct) }}><i /><b>{fmt(r.pct, 1)}<small>%</small></b></div>
        <div className="agua-hero-txt">
          <div><b>{fmt(r.now, 0)}</b> de {fmt(r.cap, 0)} hm³ embalsados</div>
          <div className="agua-deltas">
            <span>vs semana anterior <Delta v={pp(r.pct, r.weekAgo)} /></span>
            <span>vs hace un año <Delta v={pp(r.pct, r.yearAgo)} /></span>
            <span>vs media 10 años <Delta v={pp(r.pct, r.avg10)} /></span>
          </div>
        </div>
      </div>
      {extra}
      <h3 className="sub">Año hidrológico frente a los anteriores <span>(% de llenado)</span></h3>
      <LineChart series={hy} height={170} decimals={1} unit="%" />
      <h3 className="sub agua-sub-row">Evolución histórica <span>(% de llenado)</span>
        <span className="agua-range">{([['5', '5 años'], ['10', '10 años'], ['all', 'Desde 1988']] as [Range, string][]).map(([k, l]) => (
          <button key={k} className={range === k ? 'on' : ''} aria-pressed={range === k} onClick={() => setRange(k)}>{l}</button>
        ))}</span>
      </h3>
      <LineChart series={long} height={150} decimals={1} unit="%" area />
    </section>
  );
}

interface EmbSeries { id: string; start: string; v: (number | null)[] }
const seriesCache = new Map<string, Promise<EmbSeries>>();
function useEmbSeries(id: string | null) {
  const [s, setS] = useState<EmbSeries | null>(null);
  useEffect(() => {
    setS(null);
    if (!id) return;
    let alive = true;
    if (!seriesCache.has(id)) seriesCache.set(id, fetch(`${import.meta.env.BASE_URL}data/embalses/${id}.json`).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); }));
    seriesCache.get(id)!.then((x) => { if (alive) setS(x); }).catch(() => seriesCache.delete(id));
    return () => { alive = false; };
  }, [id]);
  return s;
}

function EmbalseCard({ e, data, onClose }: { e: Embalse; data: EmbalsesData; onClose: () => void }) {
  const s = useEmbSeries(e.id);
  const cuenca = data.cuencas.find((c) => c.id === e.cuenca);
  const r = useMemo<Reserve | null>(() => s && {
    cap: e.cap, now: e.now, pct: e.pct,
    weekAgo: e.weekAgo != null ? (e.weekAgo / e.cap) * 100 : null, yearAgo: e.yearAgo != null ? (e.yearAgo / e.cap) * 100 : null,
    avg10: e.avg10 != null ? (e.avg10 / e.cap) * 100 : null,
    pctSeries: s.v.map((v) => (v == null || !e.cap ? null : Math.round((v / e.cap) * 1000) / 10)),
  }, [s, e]);
  if (!r || !s) return <section className="card"><div className="card-head"><h2>{e.name}</h2><button className="x" aria-label="Cerrar detalle" onClick={onClose}>×</button></div><div className="empty">Cargando serie…</div></section>;
  const hm3: LineSeries[] = [
    { name: 'Volumen embalsado', color: '#5ab4e5', points: toPoints(s.start, s.v, Math.max(0, s.v.length - 52 * 10)) },
  ];
  return (
    <ReserveCard title={e.name} r={r} start={s.start} onClose={onClose} extra={<>
      <div className="line-chips agua-tags">
        <span>Cuenca <b>{cuenca?.name ?? e.cuenca}</b></span>
        <span>Capacidad <b>{fmt(e.cap, 0)} hm³</b></span>
        {e.hydro && <span>Uso <b>hidroeléctrico</b></span>}
        <span>Datos desde <b>{dmy(s.start)}</b></span>
      </div>
      <h3 className="sub">Volumen, últimos 10 años <span>(hm³ · capacidad {fmt(e.cap, 0)})</span></h3>
      <LineChart series={hm3} height={130} decimals={0} unit="hm³" area />
    </>} />
  );
}

type Sort = 'cap' | 'pct' | 'week';
export function AguaPanel({ data, loading, cuenca, setCuenca, selected, setSelected }: {
  loading: boolean;
  data: EmbalsesData | null; cuenca: string | null; setCuenca: (c: string | null) => void;
  selected: string | null; setSelected: (id: string | null) => void;
}) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>('cap');
  const [more, setMore] = useState(false);
  if (!data) return (
    <section className="card"><div className="card-head"><h2>Reserva hídrica</h2></div>
      <p className="muted" role="status">{loading ? 'Cargando datos de embalses…' : 'Los datos de embalses no están disponibles.'}</p></section>
  );
  const sel = selected ? data.embalses.find((e) => e.id === selected) : null;
  const cu = cuenca ? data.cuencas.find((c) => c.id === cuenca) : null;
  const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const list = data.embalses
    .filter((e) => (!cuenca || e.cuenca === cuenca) && (!q || norm(e.name).includes(norm(q))))
    .sort((a, b) => sort === 'cap' ? b.cap - a.cap : sort === 'pct' ? (b.pct ?? -1) - (a.pct ?? -1)
      : ((b.now - (b.weekAgo ?? b.now)) / (b.cap || 1)) - ((a.now - (a.weekAgo ?? a.now)) / (a.cap || 1)));
  const shown = more ? list.slice(0, 80) : list.slice(0, 12);
  const cuencas = [...data.cuencas].sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0));
  return (
    <>
      {sel && <EmbalseCard key={sel.id} e={sel} data={data} onClose={() => setSelected(null)} />}
      {!sel && <ReserveCard key={cu?.id ?? 'ES'} title={cu ? `Cuenca del ${cu.name}`.replace('del Cuencas', 'de las Cuencas').replace('del Cuenca', 'de la Cuenca') : 'España'} r={cu ?? data.spain} start={data.start}
        onClose={cu ? () => setCuenca(null) : undefined} />}

      <section className="card">
        <div className="card-head"><h2>Reserva por cuenca</h2><span className="unit">{dmy(data.lastDate)}</span></div>
        <ol className="rank agua-rank">
          {cuencas.map((c) => (
            <li key={c.id}><button className="rank-action" aria-pressed={cuenca === c.id} onClick={() => { setSelected(null); setCuenca(cuenca === c.id ? null : c.id); }}>
              <span className="nm">{c.name} <small>{c.n}</small></span>
              <span className="bar"><i style={{ width: `${Math.min(100, c.pct ?? 0)}%`, background: pctColor(c.pct) }} /></span>
              <span className="val">{fmt(c.pct, 1, '%')}</span>
              <Delta v={pp(c.pct, c.weekAgo)} />
            </button></li>
          ))}
        </ol>
        <p className="src">El recuento incluye los embalses del boletín. Variación semanal en puntos porcentuales.</p>
      </section>

      <section className="card">
        <div className="card-head"><h2>Embalses{cu ? ` · ${cu.name}` : ''}</h2><span className="unit">{list.length}</span></div>
        <input type="search" className="agua-search" aria-label="Buscar embalse" placeholder="Buscar embalse…" value={q} onChange={(ev) => setQ(ev.target.value)} />
        <div className="chips">
          {([['cap', 'Mayor capacidad'], ['pct', 'Más llenos'], ['week', 'Más suben esta semana']] as [Sort, string][]).map(([k, l]) => (
            <button key={k} className={sort === k ? 'on' : ''} aria-pressed={sort === k} style={{ ['--c' as string]: '#5ab4e5' }} onClick={() => setSort(k)}>{l}</button>
          ))}
        </div>
        <ol className="rank agua-rank emb">
          {shown.map((e) => (
            <li key={e.id}><button className="rank-action" aria-pressed={selected === e.id} onClick={() => setSelected(selected === e.id ? null : e.id)} title={e.lonlat ? '' : 'Sin ubicación en el mapa'}>
              <span className="nm">{e.name} <small>{fmt(e.cap, 0)} hm³{e.lonlat ? '' : ' · sin ubicar'}</small></span>
              <span className="bar"><i style={{ width: `${Math.min(100, e.pct ?? 0)}%`, background: pctColor(e.pct) }} /></span>
              <span className="val">{fmt(e.pct, 0, '%')}</span>
              <Delta v={e.weekAgo == null || !e.cap ? null : ((e.now - e.weekAgo) / e.cap) * 100} />
            </button></li>
          ))}
        </ol>
        {list.length === 0 && <p className="empty" role="status">No se encontraron embalses.</p>}
        {list.length > 12 && <button className="agua-more" onClick={() => setMore(!more)}>{more ? 'Ver menos' : `Ver más (${Math.min(80, list.length)})`}</button>}
        <p className="src">Datos semanales (martes) del <a href={data.source.url} target="_blank" rel="noreferrer">{data.source.name}</a>, desde 1988. Último dato: {dmy(data.lastDate)}. Ubicación de los embalses: OpenStreetMap.</p>
      </section>
    </>
  );
}

/** Encuadre del mapa para un embalse o una cuenca. */
export function focusFor(data: EmbalsesData | null, selected: string | null, cuenca: string | null): MapFocus | null {
  if (!data) return null;
  const e = selected ? data.embalses.find((x) => x.id === selected) : null;
  if (e?.lonlat) return { center: e.lonlat, zoom: 10 };
  if (cuenca) {
    const pts = data.embalses.filter((x) => x.cuenca === cuenca && x.lonlat).map((x) => x.lonlat!);
    if (!pts.length) return null;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return { bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
  }
  return null;
}
