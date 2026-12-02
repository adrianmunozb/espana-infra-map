import { useEffect, useMemo, useRef, useState } from 'react';
import { Map as MapGL, Source, Layer, Marker, useControl, type MapRef } from '@vis.gl/react-maplibre';
import { MapboxOverlay } from '@deck.gl/mapbox';
import { ScatterplotLayer } from '@deck.gl/layers';
import type { StyleSpecification, ExpressionSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { FeatureCollection } from 'geojson';
import { AIRPORTS, PORTS } from './data';
import { fmt, rampColor } from './charts';
import { STATUS, trainPos, type Train } from './trains';
import { es } from './dgt';
import { EFFIS_ATTR, effisTiles } from './fires';
import { WATER_INTERACTIVE, WaterMapLayers, waterTip, type WaterMapProps } from './Agua';

// ---------------------------------------------------------------------------
// Estado de capas
export interface InfraLayers {
  traffic: boolean;
  hsr: boolean; railNet: boolean; transit: boolean; liveC: boolean; liveLD: boolean;
  motorway: boolean; trunk: boolean; primary: boolean; secondary: boolean; tertiary: boolean; minor: boolean; track: boolean;
  airports: boolean; ports: boolean;
  powerLines: boolean; substations: boolean; plants: boolean;
  places: boolean;
}
export const ALL_OFF: InfraLayers = {
  traffic: false, hsr: false, railNet: false, transit: false, liveC: false, liveLD: false,
  motorway: false, trunk: false, primary: false, secondary: false, tertiary: false, minor: false, track: false,
  airports: false, ports: false, powerLines: false, substations: false, plants: false, places: true,
};

export const ROAD_CLASSES: { key: keyof InfraLayers; label: string; classes: string[]; color: string; width: number; fromZoom: number }[] = [
  { key: 'motorway', label: 'Autopistas y autovías', classes: ['motorway'], color: '#ff9f43', width: 1.6, fromZoom: 4 },
  { key: 'trunk', label: 'Vías rápidas y nacionales principales', classes: ['trunk'], color: '#ff6b6b', width: 1.3, fromZoom: 5 },
  { key: 'primary', label: 'Carreteras primarias', classes: ['primary'], color: '#ffd166', width: 1.1, fromZoom: 7 },
  { key: 'secondary', label: 'Carreteras secundarias', classes: ['secondary'], color: '#e9e4a6', width: 0.9, fromZoom: 9 },
  { key: 'tertiary', label: 'Carreteras terciarias / comarcales', classes: ['tertiary'], color: '#a9c1de', width: 0.8, fromZoom: 11 },
  { key: 'minor', label: 'Calles y vías locales', classes: ['minor'], color: '#7f8ca6', width: 0.6, fromZoom: 12 },
  { key: 'track', label: 'Caminos, pistas y vías de servicio', classes: ['service', 'track'], color: '#5d6a80', width: 0.5, fromZoom: 13 },
];

export const PLANT_COLORS: Record<string, string> = {
  solar: '#ffb703', wind: '#8ecae6', hydro: '#219ebc', nuclear: '#c77dff', gas: '#ef476f', coal: '#8d6e63',
  oil: '#a0522d', biomass: '#76c893', biogas: '#76c893', waste: '#9e9e9e', diesel: '#a0522d',
};
export const VOLTAGE_STOPS: [number, string, string][] = [
  [0, '#7c8aa5', '< 66 kV'], [66, '#4cc9f0', '66–132 kV'], [132, '#4361ee', '132–220 kV'], [220, '#f72585', '220 kV'], [380, '#ffbe0b', '400 kV'],
];

// ---------------------------------------------------------------------------
// Mapa base vectorial propio (OpenStreetMap vía OpenFreeMap + OpenInfraMap)
const STYLE: StyleSpecification = {
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: {
    omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '© <a href="https://openfreemap.org">OpenFreeMap</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' },
    oim: { type: 'vector', tiles: ['https://openinframap.org/tiles/{z}/{x}/{y}.pbf'], maxzoom: 17, attribution: '<a href="https://openinframap.org">OpenInfraMap</a>' },
  },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#0c1424' } },
    { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': '#0a2236' } },
    { id: 'border', type: 'line', source: 'omt', 'source-layer': 'boundary', filter: ['==', ['get', 'admin_level'], 2], paint: { 'line-color': '#3a4766', 'line-width': 1 } },
  ],
};

const LABELS: Record<string, [number, number]> = {
  '01': [-4.6, 37.45], '02': [-0.75, 41.45], '03': [-6.0, 43.28], '04': [2.95, 39.62], '05': [-15.9, 29.15], '06': [-4.0, 43.18],
  '07': [-4.8, 41.75], '08': [-3.0, 39.45], '09': [1.45, 41.8], '10': [-0.62, 39.35], '11': [-6.2, 39.2], '12': [-7.9, 42.75],
  '13': [-3.7, 40.45], '14': [-1.5, 38.0], '15': [-1.65, 42.68], '16': [-2.6, 43.06], '17': [-2.5, 42.3], '18': [-5.32, 35.89], '19': [-2.94, 35.29],
};

// Sección Bosques e incendios: capas WMS de EFFIS y focos FIRMS
export interface ForestView {
  fuel: boolean;
  fwi: string | null;     // fecha AAAA-MM-DD del índice de peligro, o null si está apagado
  burnt: string | null;   // 'season' (temporada actual) o un año 2016…2025
  fires: FeatureCollection | null;
}
export const FOREST_OFF: ForestView = { fuel: false, fwi: null, burnt: null, fires: null };
const EMPTY_FC: FeatureCollection = { type: 'FeatureCollection', features: [] };

export interface Choropleth { values: Record<string, number>; range: [number, number]; decimals: number; unit: string; names: Record<string, string> }

interface Props {
  ccaaGeo: FeatureCollection; hsr: FeatureCollection; mask: FeatureCollection;
  choropleth: Choropleth | null; layers: InfraLayers; trains: Train[];
  incidents: { points: FeatureCollection; lines: FeatureCollection } | null;
  forest: ForestView;
  water?: WaterMapProps | null; // sección Agua (Agua.tsx)
  selected: string | null; onSelect: (c: string | null) => void; onOpenMarMenor: () => void;
}

const vis = (on: boolean) => ({ visibility: on ? 'visible' : 'none' }) as const;
const kv: ExpressionSpecification = ['to-number', ['get', 'voltage'], 0];

// Metro, metro ligero y tranvía (relaciones de OSM, ver pipeline/build_transit.py).
// Las teselas base solo traen el metro a partir del zoom 14, por eso usamos capa propia.
let transitReq: Promise<FeatureCollection> | null = null;
function useTransit(on: boolean) {
  const [geo, setGeo] = useState<FeatureCollection | null>(null);
  useEffect(() => {
    if (!on || geo) return;
    transitReq ??= fetch(import.meta.env.BASE_URL + 'data/transit.geojson').then((r) => r.json());
    transitReq.then(setGeo).catch(() => { transitReq = null; });
  }, [on, geo]);
  return geo;
}

function Content({ p, inset }: { p: Props; inset?: boolean }) {
  const L = p.layers;
  const transit = useTransit(L.transit);
  const sel = p.selected ?? '__';
  const fill = useMemo(() => {
    if (!p.choropleth) return 'rgba(0,0,0,0)';
    const m: unknown[] = ['match', ['get', 'code']];
    const { values, range } = p.choropleth;
    for (const [c, v] of Object.entries(values)) if (c !== 'ES' && Number.isFinite(v)) m.push(c, rampColor((v - range[0]) / (range[1] - range[0] || 1)));
    m.push('#2a3145');
    return m as ExpressionSpecification;
  }, [p.choropleth]);
  const ap = useMemo<FeatureCollection>(() => ({ type: 'FeatureCollection', features: AIRPORTS.map((a) => ({ type: 'Feature', properties: { iata: a.iata, name: a.name, r: a.pax ? 5 + Math.sqrt(a.pax / 1e6) * 2.4 : 4.5 }, geometry: { type: 'Point', coordinates: [a.lon, a.lat] } })) }), []);
  const pt = useMemo<FeatureCollection>(() => ({ type: 'FeatureCollection', features: PORTS.map((x) => ({ type: 'Feature', properties: { name: x.name }, geometry: { type: 'Point', coordinates: [x.lon, x.lat] } })) }), []);
  const id = (s: string) => (inset ? 'i-' : '') + s;
  const roadW = (w: number): ExpressionSpecification => ['interpolate', ['exponential', 1.5], ['zoom'], 5, w * 0.6, 10, w * 1.4, 14, w * 4, 18, w * 14];

  return (
    <>
      <Source id="ccaa" type="geojson" data={p.ccaaGeo}>
        <Layer id={id('ccaa-fill')} type="fill" paint={{ 'fill-color': fill, 'fill-opacity': p.choropleth ? ['case', ['==', ['get', 'code'], sel], 0.9, 0.7] : ['case', ['==', ['get', 'code'], sel], 0.08, 0.0] }} />
      </Source>

      {/* Carreteras: todas las clases de OSM, de autopistas a pistas */}
      {[...ROAD_CLASSES].reverse().map((r) => (
        <Layer key={r.key} id={id('road-' + r.key)} type="line" source="omt" source-layer="transportation"
          filter={['in', ['get', 'class'], ['literal', r.classes]]} layout={{ ...vis(!!L[r.key]), 'line-cap': 'round', 'line-join': 'round' }}
          paint={{ 'line-color': r.color, 'line-width': roadW(r.width), 'line-opacity': 0.9 }} />
      ))}

      {/* Ferrocarril */}
      <Layer id={id('rail-net')} type="line" source="omt" source-layer="transportation"
        filter={['all', ['==', ['get', 'class'], 'rail'], ['!', ['has', 'service']]]} layout={vis(L.railNet)}
        paint={{ 'line-color': '#cfd8ea', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.8, 12, 1.8, 16, 3], 'line-opacity': 0.75 }} />
      <Layer id={id('rail-net-dash')} type="line" source="omt" source-layer="transportation"
        filter={['all', ['==', ['get', 'class'], 'rail'], ['!', ['has', 'service']]]} layout={vis(L.railNet)} minzoom={9}
        paint={{ 'line-color': '#0c1424', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.5, 16, 1.6], 'line-dasharray': [3, 3] }} />
      {transit && (
        <Source id="transit" type="geojson" data={transit}>
          <Layer id={id('transit-casing')} type="line" layout={{ ...vis(L.transit), 'line-cap': 'round', 'line-join': 'round' }}
            paint={{ 'line-color': '#0c1424', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 2, 12, 4.5, 16, 8] }} />
          <Layer id={id('transit')} type="line" layout={{ ...vis(L.transit), 'line-cap': 'round', 'line-join': 'round' }}
            paint={{ 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 8, ['match', ['get', 'kind'], 'subway', 1.4, 1], 12, ['match', ['get', 'kind'], 'subway', 3, 2], 16, 6],
              'line-dasharray': ['match', ['get', 'kind'], 'tram', ['literal', [2, 1]], ['literal', [1, 0]]] }} />
          <Layer id={id('transit-label')} type="symbol" minzoom={11.5} layout={{ ...vis(L.transit), 'symbol-placement': 'line', 'symbol-spacing': 280, 'text-field': ['get', 'ref'], 'text-font': ['Noto Sans Regular'], 'text-size': 11 }}
            paint={{ 'text-color': '#fff', 'text-halo-color': ['get', 'color'], 'text-halo-width': 2.2 }} />
        </Source>
      )}
      <Source id="hsr" type="geojson" data={p.hsr}>
        <Layer id={id('hsr-glow')} type="line" layout={{ ...vis(L.hsr), 'line-cap': 'round' }} paint={{ 'line-color': '#ff3d7f', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 6, 12, 14], 'line-opacity': 0.18, 'line-blur': 4 }} />
        <Layer id={id('hsr')} type="line" layout={{ ...vis(L.hsr), 'line-cap': 'round', 'line-join': 'round' }} paint={{ 'line-color': '#ff6fa3', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.8, 12, 3.5] }} />
      </Source>

      {/* Red eléctrica (OpenInfraMap) */}
      <Layer id={id('power-lines')} type="line" source="oim" source-layer="power_line" layout={{ ...vis(L.powerLines), 'line-cap': 'round' }}
        filter={['!', ['to-boolean', ['get', 'construction']]]}
        paint={{
          'line-color': ['step', kv, VOLTAGE_STOPS[0][1], 66, VOLTAGE_STOPS[1][1], 132, VOLTAGE_STOPS[2][1], 220, VOLTAGE_STOPS[3][1], 380, VOLTAGE_STOPS[4][1]],
          'line-width': ['interpolate', ['linear'], ['zoom'], 4, ['step', kv, 0.3, 132, 0.6, 220, 0.9, 380, 1.4], 10, ['step', kv, 0.8, 132, 1.4, 220, 2, 380, 3]],
          'line-opacity': 0.9,
        }} />
      <Layer id={id('substations')} type="circle" source="oim" source-layer="power_substation_point" layout={vis(L.substations)}
        paint={{ 'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, ['step', kv, 1, 220, 2, 380, 2.8], 10, 5], 'circle-color': '#0c1424', 'circle-stroke-color': ['step', kv, '#4cc9f0', 220, '#f72585', 380, '#ffbe0b'], 'circle-stroke-width': 1.3 }} />
      <Layer id={id('plants')} type="circle" source="oim" source-layer="power_plant_point" layout={vis(L.plants)}
        paint={{
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, ['max', 1.5, ['*', 0.09, ['sqrt', ['to-number', ['get', 'output'], 1]]]], 10, ['max', 4, ['*', 0.35, ['sqrt', ['to-number', ['get', 'output'], 1]]]]],
          'circle-color': ['match', ['get', 'source'], ...Object.entries(PLANT_COLORS).flat(), '#cccccc'] as unknown as ExpressionSpecification,
          'circle-opacity': 0.85, 'circle-stroke-color': '#0c1424', 'circle-stroke-width': 0.6,
        }} />

      {/* Bosques e incendios (EFFIS). Siempre montadas para conservar el orden de capas;
          MapLibre no pide teselas de una fuente cuyas capas están ocultas. */}
      <Source id="effis-fuel" type="raster" tiles={effisTiles('fuel_map')} tileSize={256} attribution={EFFIS_ATTR}>
        <Layer id={id('effis-fuel')} type="raster" layout={vis(p.forest.fuel)} paint={{ 'raster-opacity': 0.8 }} />
      </Source>
      <Source id="effis-fwi" type="raster" tiles={effisTiles('mf010.fwi', p.forest.fwi ?? undefined)} tileSize={256} attribution={EFFIS_ATTR}>
        <Layer id={id('effis-fwi')} type="raster" layout={vis(!!p.forest.fwi)} paint={{ 'raster-opacity': p.forest.fuel ? 0.55 : 0.72, 'raster-resampling': 'nearest' }} />
      </Source>
      <Source id="effis-burnt" type="raster" tiles={effisTiles(p.forest.burnt === 'season' || !p.forest.burnt ? 'modis.ba.season' : `modis.ba.${p.forest.burnt}`)} tileSize={256} attribution={EFFIS_ATTR}>
        <Layer id={id('effis-burnt')} type="raster" layout={vis(!!p.forest.burnt)} paint={{ 'raster-opacity': 0.9 }} />
      </Source>

      {p.water && <WaterMapLayers w={p.water} id={id} />}

      {/* Máscara: todo lo que no es España queda en penumbra */}
      <Source id="mask" type="geojson" data={p.mask}>
        <Layer id={id('mask')} type="fill" paint={{ 'fill-color': '#070d1a', 'fill-opacity': 0.78 }} />
      </Source>
      <Source id="ccaa-lines" type="geojson" data={p.ccaaGeo}>
        <Layer id={id('ccaa-line')} type="line" paint={{ 'line-color': p.choropleth ? 'rgba(255,255,255,0.3)' : 'rgba(160,180,220,0.35)', 'line-width': 0.8, 'line-dasharray': p.choropleth ? [1] : [3, 2] }} />
        <Layer id={id('ccaa-sel')} type="line" filter={['==', ['get', 'code'], sel]} paint={{ 'line-color': '#ffffff', 'line-width': 2.2 }} />
      </Source>

      {/* Focos activos por satélite (NASA FIRMS): tamaño = potencia radiativa (FRP), color = antigüedad */}
      <Source id="fires" type="geojson" data={p.forest.fires ?? EMPTY_FC} attribution='<a href="https://firms.modaps.eosdis.nasa.gov/">NASA FIRMS</a>'>
        <Layer id={id('fires-glow')} type="circle" layout={vis(!!p.forest.fires)}
          paint={{ 'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, ['+', 5, ['*', 1.6, ['sqrt', ['get', 'frp']]]], 11, ['+', 12, ['*', 3, ['sqrt', ['get', 'frp']]]]],
            'circle-color': ['get', 'color'], 'circle-opacity': ['interpolate', ['linear'], ['get', 'age'], 0, 0.35, 24, 0.12, 120, 0.05], 'circle-blur': 0.8 }} />
        <Layer id={id('fires')} type="circle" layout={vis(!!p.forest.fires)}
          paint={{ 'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, ['+', 1.8, ['*', 0.45, ['sqrt', ['get', 'frp']]]], 11, ['+', 4, ['*', 1.1, ['sqrt', ['get', 'frp']]]]],
            'circle-color': ['get', 'color'], 'circle-stroke-color': '#1a0505', 'circle-stroke-width': 0.6,
            'circle-opacity': ['match', ['get', 'conf'], 'baja', 0.5, 0.95] }} />
      </Source>

      {p.incidents && L.traffic && (
        <>
          <Source id="inc-lines" type="geojson" data={p.incidents.lines}>
            <Layer id={id('inc-line-glow')} type="line" layout={{ 'line-cap': 'round' }} paint={{ 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 5, 12, 14], 'line-opacity': 0.25, 'line-blur': 3 }} />
            <Layer id={id('inc-line')} type="line" layout={{ 'line-cap': 'round' }} paint={{ 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.6, 12, 5] }} />
          </Source>
          <Source id="inc" type="geojson" data={p.incidents.points}>
            <Layer id={id('inc-halo')} type="circle" filter={['==', ['get', 'big'], 1]} paint={{ 'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 9, 12, 18], 'circle-color': ['get', 'color'], 'circle-opacity': 0.22, 'circle-blur': 0.5 }} />
            <Layer id={id('inc')} type="circle" paint={{ 'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, ['case', ['==', ['get', 'big'], 1], 4.5, 2.6], 12, ['case', ['==', ['get', 'big'], 1], 8, 5]], 'circle-color': ['get', 'color'], 'circle-stroke-color': '#0c1424', 'circle-stroke-width': 1 }} />
          </Source>
        </>
      )}
      <Source id="ports" type="geojson" data={pt}>
        <Layer id={id('ports')} type="circle" layout={vis(L.ports)} paint={{ 'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 4.5, 10, 8], 'circle-color': '#2b7de9', 'circle-stroke-color': '#bfe0ff', 'circle-stroke-width': 1.4 }} />
        <Layer id={id('ports-label')} type="symbol" layout={{ ...vis(L.ports), 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 10.5, 'text-offset': [0, 1.2], 'text-anchor': 'top', 'text-optional': true }} minzoom={6}
          paint={{ 'text-color': '#bfe0ff', 'text-halo-color': '#070d1a', 'text-halo-width': 1.4 }} />
      </Source>
      <Source id="ap" type="geojson" data={ap}>
        <Layer id={id('ap-halo')} type="circle" layout={vis(L.airports)} paint={{ 'circle-radius': ['*', ['get', 'r'], 1.8], 'circle-color': '#9b8cff', 'circle-opacity': 0.15, 'circle-blur': 0.6 }} />
        <Layer id={id('ap')} type="circle" layout={vis(L.airports)} paint={{ 'circle-radius': ['get', 'r'], 'circle-color': '#8f7bff', 'circle-opacity': 0.88, 'circle-stroke-color': '#e9e5ff', 'circle-stroke-width': 1.2 }} />
        <Layer id={id('ap-label')} type="symbol" layout={{ ...vis(L.airports), 'text-field': ['get', 'iata'], 'text-font': ['Noto Sans Regular'], 'text-size': 10, 'text-allow-overlap': false }}
          paint={{ 'text-color': '#ffffff', 'text-halo-color': '#3b2fa0', 'text-halo-width': 1 }} />
      </Source>

      {/* Nombres de ciudades */}
      <Layer id={id('places')} type="symbol" source="omt" source-layer="place" layout={{ ...vis(L.places), 'text-field': ['coalesce', ['get', 'name:es'], ['get', 'name']], 'text-font': ['Noto Sans Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], 5, 10, 10, 13], 'text-optional': true }}
        filter={['in', ['get', 'class'], ['literal', ['city', 'town']]]}
        paint={{ 'text-color': '#c9d3e6', 'text-halo-color': '#070d1a', 'text-halo-width': 1.5, 'text-opacity': 0.85 }} />
    </>
  );
}

/** Capa deck.gl de trenes en movimiento: interpola cada tren entre dos lecturas del GTFS-RT. */
function TrainsOverlay({ trains, show, onHover }: { trains: Train[]; show: { C: boolean; LD: boolean }; onHover: (t: Train | null, x: number, y: number) => void }) {
  const overlay = useControl(() => new MapboxOverlay({ interleaved: false, layers: [] }));
  useEffect(() => {
    let raf = 0, last = 0;
    const data = trains.filter((t) => show[t.kind]);
    const tick = (now: number) => {
      if (now - last > 40) {
        last = now;
        const pulse = 0.5 + 0.5 * Math.sin(now / 300);
        overlay.setProps({
          layers: [
            new ScatterplotLayer<Train>({
              id: 'trains-halo', data, radiusUnits: 'pixels', getRadius: (t) => (t.kind === 'LD' ? 9 : 7) + pulse * 3,
              getPosition: (t) => trainPos(t, now), getFillColor: (t) => (t.kind === 'LD' ? [255, 111, 163, 60] : [94, 230, 214, 50]),
              updateTriggers: { getPosition: now, getRadius: now },
            }),
            new ScatterplotLayer<Train>({
              id: 'trains', data, radiusUnits: 'pixels', getRadius: (t) => (t.kind === 'LD' ? 4.5 : 3.5), pickable: true,
              getPosition: (t) => trainPos(t, now), getFillColor: (t) => (t.kind === 'LD' ? [255, 111, 163, 255] : [94, 230, 214, 255]),
              stroked: true, getLineColor: [7, 13, 26, 255], lineWidthUnits: 'pixels', getLineWidth: 1,
              updateTriggers: { getPosition: now },
              onHover: (info) => onHover((info.object as Train) ?? null, info.x, info.y),
            }),
          ],
        });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [overlay, trains, show, onHover]);
  return null;
}

export function MapView(p: Props) {
  const ref = useRef<MapRef>(null);
  const [hover, setHover] = useState<{ code: string; x: number; y: number } | null>(null);
  const [tip, setTip] = useState<{ html: React.ReactNode; x: number; y: number } | null>(null);
  const [trainTip, setTrainTip] = useState<{ html: React.ReactNode; x: number; y: number } | null>(null);
  const show = useMemo(() => ({ C: p.layers.liveC, LD: p.layers.liveLD }), [p.layers.liveC, p.layers.liveLD]);
  const onTrainHover = useMemo(() => (t: Train | null, x: number, y: number) => {
    setTrainTip(t ? { x, y, html: <><span>{t.kind === 'LD' ? 'Larga/Media distancia · AV' : `Cercanías · línea ${t.line}`}</span><b>Tren {t.label}</b><em>{STATUS[t.status] ?? t.status}</em></> } : null);
  }, []);

  // Encuadre pedido por la sección Agua (embalse o cuenca seleccionados)
  const focus = p.water?.focus;
  useEffect(() => {
    const m = ref.current;
    if (!m || !focus) return;
    if ('center' in focus) m.flyTo({ center: focus.center, zoom: Math.max(m.getZoom(), focus.zoom), duration: 1200 });
    else m.fitBounds([[focus.bounds[0], focus.bounds[1]], [focus.bounds[2], focus.bounds[3]]], { padding: 60, maxZoom: 9, duration: 1200 });
  }, [focus]);

  const interactive = [...(p.water ? WATER_INTERACTIVE : []), ...(p.forest.fires ? ['fires'] : []), ...(p.incidents && p.layers.traffic ? ['inc'] : []), 'ccaa-fill', 'ap', 'ports', 'plants', 'substations', 'power-lines', ...(p.layers.transit ? ['transit'] : [])];
  type Evt = { features?: { layer: { id: string }; properties: Record<string, unknown> }[]; point: { x: number; y: number } };
  const onMove = (e: Evt) => {
    const fs = e.features ?? [];
    const f = fs[0];
    if (!f) { setHover(null); setTip(null); return; }
    const lid = f.layer.id, pr = f.properties;
    const wt = p.water ? waterTip(lid, pr) : null;
    if (wt) setTip({ x: e.point.x, y: e.point.y, html: wt });
    else if (lid === 'fires') {
      const t = new Date(Number(pr.t));
      setTip({ x: e.point.x, y: e.point.y, html: <><span>Foco activo · {String(pr.sensor)}</span><b>{fmt(Number(pr.frp), 1)} MW de potencia radiativa</b>
        <em>{t.toLocaleString('es-ES', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })} ({Number(pr.age) < 1 ? 'hace menos de 1 h' : `hace ${fmt(Number(pr.age), 0)} h`}) · {pr.night ? 'pasada nocturna' : 'pasada diurna'} · confianza {String(pr.conf)}</em></> });
    } else if (lid === 'inc') setTip({ x: e.point.x, y: e.point.y, html: <><span>DGT · {String(pr.road || 'Vía')}{pr.km ? ` · km ${String(pr.km)}` : ''}</span><b>{String(pr.what)}</b><em>{String(pr.place)}{pr.severity ? ` · gravedad ${es(String(pr.severity))}` : ''}</em></> });
    else if (lid === 'transit') setTip({ x: e.point.x, y: e.point.y, html: <><span>{({ subway: 'Metro', light_rail: 'Metro ligero', tram: 'Tranvía' } as Record<string, string>)[String(pr.kind)]} · {String(pr.network)}</span><b>{pr.ref ? `Línea ${String(pr.ref)}` : String(pr.name)}</b>{pr.ref && pr.name ? <em>{String(pr.name)}</em> : null}</> });
    else if (lid === 'ap') setTip({ x: e.point.x, y: e.point.y, html: <><span>Aeropuerto · {String(pr.iata)}</span><b>{String(pr.name)}</b>{AIRPORTS.find((a) => a.iata === pr.iata)?.pax ? <em>{fmt(AIRPORTS.find((a) => a.iata === pr.iata)!.pax! / 1e6, 1)} M pasajeros en 2025</em> : null}</> });
    else if (lid === 'ports') setTip({ x: e.point.x, y: e.point.y, html: <><span>Puerto de interés general</span><b>{String(pr.name)}</b></> });
    else if (lid === 'plants') setTip({ x: e.point.x, y: e.point.y, html: <><span>Central · {String(pr.source ?? '¿?')}</span><b>{String(pr.name ?? 'Sin nombre')}</b>{pr.output ? <em>{fmt(Number(pr.output), 0)} MW</em> : null}</> });
    else if (lid === 'substations') setTip({ x: e.point.x, y: e.point.y, html: <><span>Subestación</span><b>{String(pr.name ?? 'Sin nombre')}</b>{pr.voltage ? <em>{fmt(Number(pr.voltage), 0)} kV</em> : null}</> });
    else if (lid === 'power-lines') setTip({ x: e.point.x, y: e.point.y, html: <><span>Línea eléctrica</span><b>{pr.voltage ? `${String(pr.voltage)} kV` : 'Tensión desconocida'}</b>{pr.operator ? <em>{String(pr.operator)}</em> : null}</> });
    else setTip(null);
    const c = fs.find((x) => x.layer.id === 'ccaa-fill');
    setHover(c && p.choropleth && lid === 'ccaa-fill' ? { code: String(c.properties.code), x: e.point.x, y: e.point.y } : null);
  };

  return (
    <div className="map-wrap">
      <MapGL ref={ref} initialViewState={{ longitude: -3.6, latitude: 39.9, zoom: 5.15 }} mapStyle={STYLE}
        style={{ position: 'absolute', inset: 0 }} interactiveLayerIds={interactive} onMouseMove={onMove}
        onMouseLeave={() => { setHover(null); setTip(null); }} attributionControl={{ compact: true }}
        onClick={(e) => {
          const w = p.water && e.features?.find((x) => x.layer.id === 'emb');
          if (w) { p.water!.onPick(String(w.properties.id)); return; }
          const f = e.features?.find((x) => x.layer.id === 'ccaa-fill'); p.onSelect(f ? String(f.properties.code) : null);
        }}
        maxBounds={[-24, 24, 14, 48]} minZoom={4} maxZoom={18}
        onError={(e) => console.error('[map]', e.error?.message ?? e)}
        onLoad={(e) => { if (import.meta.env.DEV) (window as unknown as { __map: unknown }).__map = e.target; }}>
        <Content p={p} />
        <TrainsOverlay trains={p.trains} show={show} onHover={onTrainHover} />
        {p.choropleth && Object.entries(LABELS).filter(([c]) => c !== '05').map(([c, [lon, lat]]) => (
          <Marker key={c} longitude={lon} latitude={lat} anchor="center">
            <div className={`ccaa-label ${p.selected === c ? 'on' : ''}`} onClick={() => p.onSelect(c)}>
              <span>{p.choropleth!.names[c]}</span><b>{fmt(p.choropleth!.values[c], p.choropleth!.decimals)}</b>
            </div>
          </Marker>
        ))}
        <Marker longitude={-0.79} latitude={37.72} anchor="center">
          <button className="mm-beacon" onClick={(e) => { e.stopPropagation(); p.onOpenMarMenor(); }} title="Abrir la vista del Mar Menor"><i /><i /><span>Mar Menor</span></button>
        </Marker>
      </MapGL>

      <div className="inset">
        <div className="inset-title">Canarias</div>
        <MapGL initialViewState={{ longitude: -15.75, latitude: 28.45, zoom: 5.4 }} mapStyle={STYLE} style={{ position: 'absolute', inset: 0 }}
          attributionControl={false} interactiveLayerIds={['i-ccaa-fill']} dragPan={false} scrollZoom={false} doubleClickZoom={false} dragRotate={false} touchZoomRotate={false}
          onClick={(e) => p.onSelect(e.features?.length ? '05' : null)}>
          <Content p={p} inset />
          {p.choropleth && (
            <Marker longitude={-15.9} latitude={29.2} anchor="center">
              <div className={`ccaa-label ${p.selected === '05' ? 'on' : ''}`}><span>Canarias</span><b>{fmt(p.choropleth.values['05'], p.choropleth.decimals)}</b></div>
            </Marker>
          )}
        </MapGL>
      </div>

      {hover && p.choropleth && (
        <div className="hover-tip" style={{ left: hover.x + 14, top: hover.y + 14 }}>
          <span>{p.choropleth.names[hover.code]}</span><b>{fmt(p.choropleth.values[hover.code], p.choropleth.decimals, p.choropleth.unit)}</b>
        </div>
      )}
      {trainTip && <div className="hover-tip" style={{ left: trainTip.x + 14, top: trainTip.y + 14 }}>{trainTip.html}</div>}
      {tip && !hover && !trainTip && <div className="hover-tip" style={{ left: tip.x + 14, top: tip.y + 14 }}>{tip.html}</div>}
    </div>
  );
}
