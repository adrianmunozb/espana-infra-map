import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Map as MapGL, Source, Layer, Marker, NavigationControl, useControl, type MapRef, type MapLayerMouseEvent } from '@vis.gl/react-maplibre';
import { MapboxOverlay } from '@deck.gl/mapbox';
import { ScatterplotLayer } from '@deck.gl/layers';
import { FREIGHT_COLORS, FREIGHT_GEO, FREIGHT_LABELS } from './freight';
import { BOUNDARY_CREDIT, COVERAGE_COLORS, COVERAGE_NO_DATA, COVERAGE_TILES, formatCoverage, registerCoverageProtocol, type CoverageMap } from './Connectivity';
import type { CameraOptions, LngLatBoundsLike, StyleSpecification, ExpressionSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { FeatureCollection } from 'geojson';
import { AIRPORTS, PORTS } from './data';
import { MAP_LOCALE, markButtonContainer } from './ui';
import { fmt, rampColor } from './charts';
import { STATUS, trainPos, type Train } from './trains';
import { es } from './dgt';
import { EFFIS_ATTR, effisTiles } from './fires';
import type { FwiForecast } from './fwi';
import { WATER_INTERACTIVE, WaterMapLayers, waterTip, type WaterMapProps } from './Agua';

const mapLib = import('maplibre-gl').then((library) => {
  registerCoverageProtocol(library.addProtocol);
  return library;
});

// ---------------------------------------------------------------------------
// Estado de capas
export interface InfraLayers {
  traffic: boolean;
  hsr: boolean; railNet: boolean; transit: boolean; liveC: boolean; liveLD: boolean;
  motorway: boolean; trunk: boolean; primary: boolean; secondary: boolean; tertiary: boolean; minor: boolean; track: boolean;
  airports: boolean; ports: boolean; freight: boolean;
  powerLines: boolean; substations: boolean; plants: boolean;
  places: boolean;
}
export const ALL_OFF: InfraLayers = {
  traffic: false, hsr: false, railNet: false, transit: false, liveC: false, liveLD: false,
  motorway: false, trunk: false, primary: false, secondary: false, tertiary: false, minor: false, track: false,
  airports: false, ports: false, freight: false, powerLines: false, substations: false, plants: false, places: true,
};

export const ROAD_CLASSES: { key: keyof InfraLayers; label: string; classes: string[]; color: string; width: number; fromZoom: number }[] = [
  { key: 'motorway', label: 'Autopistas y autovías', classes: ['motorway'], color: '#ff9f43', width: 1.6, fromZoom: 4 },
  { key: 'trunk', label: 'Vías rápidas y nacionales principales', classes: ['trunk'], color: '#ff6b6b', width: 1.3, fromZoom: 5 },
  { key: 'primary', label: 'Carreteras primarias', classes: ['primary'], color: '#ffd166', width: 1.1, fromZoom: 7 },
  { key: 'secondary', label: 'Carreteras secundarias', classes: ['secondary'], color: '#e9e4a6', width: 0.9, fromZoom: 9 },
  { key: 'tertiary', label: 'Carreteras terciarias / comarcales', classes: ['tertiary'], color: '#a9c1de', width: 0.8, fromZoom: 11 },
  { key: 'minor', label: 'Calles y vías locales', classes: ['minor'], color: '#7f8ca6', width: 0.6, fromZoom: 12 },
  { key: 'track', label: 'Caminos, pistas y vías de servicio', classes: ['path', 'service', 'track'], color: '#5d6a80', width: 0.5, fromZoom: 13 },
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
    omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '© <a href="https://openmaptiles.org/">OpenMapTiles</a> · © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' },
    oim: { type: 'vector', tiles: ['https://openinframap.org/tiles/{z}/{x}/{y}.pbf'], maxzoom: 17 },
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
  fwiForecast?: FwiForecast | null;
  burnt: string | null;   // 'season' (temporada actual) o un año 2016…2025
  fires: FeatureCollection | null;
}
export const FOREST_OFF: ForestView = { fuel: false, fwi: null, burnt: null, fires: null };
const EMPTY_FC: FeatureCollection = { type: 'FeatureCollection', features: [] };

export interface Choropleth { values: Record<string, number>; range: [number, number]; decimals: number; unit: string; names: Record<string, string> }

interface Props {
  transport: boolean;
  regionNames: Record<string, string>;
  coverage?: CoverageMap | null;
  freightSelection: string | null;
  onFreightPick: (id: string) => void;
  ccaaGeo: FeatureCollection; hsr: FeatureCollection; mask: FeatureCollection;
  choropleth: Choropleth | null; layers: InfraLayers; trains: Train[];
  incidents: { points: FeatureCollection; lines: FeatureCollection } | null;
  forest: ForestView;
  water?: WaterMapProps | null; // sección Agua (Agua.tsx)
  selected: string | null; onSelect: (c: string | null) => void; onOpenMarMenor: () => void;
}

const vis = (on: boolean) => ({ visibility: on ? 'visible' : 'none' }) as const;
const FREIGHT_POINTS = ['freight-nodes', 'freight-labels'];
const FREIGHT_INTERACTIVE = [...FREIGHT_POINTS, 'freight-corridors'];
const ROAD_KIND: Record<string, string> = {
  motorway: 'Autopista o autovía', trunk: 'Vía rápida o carretera nacional', primary: 'Carretera primaria',
  secondary: 'Carretera secundaria', tertiary: 'Carretera comarcal', minor: 'Calle o vía local',
  service: 'Vía de servicio', track: 'Pista', path: 'Sendero',
  footway: 'Camino peatonal', pedestrian: 'Vía peatonal', cycleway: 'Vía ciclista', steps: 'Escaleras', bridleway: 'Camino ecuestre',
};
const TRANSIT_KIND: Record<string, string> = { subway: 'Metro', light_rail: 'Metro ligero', tram: 'Tranvía' };
const CROSSING_KIND: Record<string, string> = { bridge: 'Puente', tunnel: 'Túnel', ford: 'Vado' };
const PLANT_KIND: Record<string, string> = {
  solar: 'Solar', wind: 'Eólica', hydro: 'Hidráulica', nuclear: 'Nuclear', gas: 'Gas', coal: 'Carbón',
  oil: 'Fuelóleo', biomass: 'Biomasa', biogas: 'Biogás', waste: 'Residuos', diesel: 'Diésel',
};
function detailCard(title: string, context?: string, detail?: string) {
  return <><b>{title}</b>{context && <span>{context}</span>}{detail && <em>{detail}</em>}</>;
}
const joinDetail = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ');
const featureText = (value: unknown) => typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
const coordinates = (lng: number, lat: number) => `${fmt(lat, 3)}°, ${fmt(lng, 3)}°`;
const airportByCode = new Map(AIRPORTS.map((a) => [a.iata, a]));

function layerCard(layer: string, p: Record<string, unknown>, location: string, roadName = '') {
  const name = featureText(p['name:es']) || featureText(p.name);
  const ref = featureText(p.ref);
  const voltage = p.voltage ? `${featureText(p.voltage)} kV` : undefined;
  const crossing = CROSSING_KIND[featureText(p.brunnel)];
  if (layer.startsWith('road-')) {
    const category = ROAD_KIND[featureText(p.subclass)] ?? ROAD_KIND[featureText(p.class)] ?? 'Vía';
    const title = roadName || name || ref;
    return detailCard(title || category, joinDetail(title ? category : undefined, crossing, location));
  }
  switch (layer) {
    case 'hsr': return detailCard(name || 'Línea de alta velocidad', joinDetail(name ? 'Alta velocidad' : undefined, location),
      Number(p.speed) > 0 ? `Velocidad máxima señalada: ${fmt(Number(p.speed), 0)} km/h` : undefined);
    case 'rail-net': return detailCard(roadName || name || ref || 'Vía ferroviaria', joinDetail('Red ferroviaria', crossing, location));
    case 'transit':
    case 'transit-label': {
      const kind = TRANSIT_KIND[featureText(p.kind)] ?? 'Transporte urbano';
      return detailCard(name || (ref ? `Línea ${ref}` : kind), joinDetail(kind, featureText(p.network), location));
    }
    case 'inc':
    case 'inc-line': return detailCard(featureText(p.what) || 'Incidencia de tráfico',
      joinDetail('DGT', featureText(p.road), p.km ? `km ${featureText(p.km)}` : undefined, featureText(p.place) || location),
      p.severity ? `Gravedad: ${es(featureText(p.severity))}` : undefined);
    case 'ap':
    case 'ap-label': {
      const code = featureText(p.iata);
      const pax = airportByCode.get(code)?.pax;
      return detailCard(name, joinDetail('Aeropuerto', code, location), pax ? `${fmt(pax / 1e6, 1)} M pasajeros en 2025` : undefined);
    }
    case 'ports':
    case 'ports-label': return detailCard(name, joinDetail('Puerto de interés general', location));
    case 'freight-nodes':
    case 'freight-labels':
    case 'freight-corridors': return detailCard(name, FREIGHT_LABELS[p.kind as keyof typeof FREIGHT_LABELS], featureText(p.detail));
    case 'plants': return detailCard(name || 'Central de generación', joinDetail('Central eléctrica', PLANT_KIND[featureText(p.source)], location),
      Number(p.output) > 0 ? `${fmt(Number(p.output), 0)} MW` : undefined);
    case 'substations': return detailCard(name || 'Subestación eléctrica', joinDetail(name ? 'Subestación eléctrica' : undefined, location), voltage);
    case 'power-lines': return detailCard(name || ref || 'Línea eléctrica', joinDetail(name || ref ? 'Línea eléctrica' : undefined, location),
      joinDetail(voltage, featureText(p.operator)));
    case 'places': return detailCard(name || 'Localidad', joinDetail(name ? 'Localidad' : undefined, location));
    default: return null;
  }
}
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

function Content({ p, canarias, preview, coverageParked }: { p: Props; canarias?: boolean; preview?: boolean; coverageParked: boolean }) {
  const L = p.layers;
  const transit = useTransit(L.transit);
  const sel = p.selected ?? '__';
  const [lastCoverage, setLastCoverage] = useState(p.coverage);
  useEffect(() => { if (p.coverage) setLastCoverage(p.coverage); }, [p.coverage]);
  const coverage = p.coverage ?? lastCoverage;
  // La opacidad conserva las teselas preparadas. Oculta la fuente si la cámara se mueve fuera de la sección.
  const coverageVisibility = vis(!!p.coverage || !coverageParked);
  const coverageOpacity = p.coverage ? 1 : 0;
  const immediate = { duration: 0 };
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
  const id = (s: string) => (canarias ? 'i-' : '') + s;
  const showLand = (canarias || preview) && !p.coverage;
  const { fwi, fwiForecast } = p.forest;
  const liveFwi = !!fwi && fwiForecast !== undefined && !fwiForecast?.images[fwi];
  const fwiPaint = { 'raster-opacity': p.forest.fuel ? 0.55 : 0.72, 'raster-resampling': 'nearest' } as const;
  const roadW = (w: number): ExpressionSpecification => ['interpolate', ['exponential', 1.5], ['zoom'], 5, w * 0.6, 10, w * 1.4, 14, w * 4, 18, w * 14];
  const namedClasses = ROAD_CLASSES.filter(({ key }) => L[key]).flatMap(({ classes }) => classes);
  if (L.railNet) namedClasses.push('rail');

  return (
    <>
      <Source id="ccaa" type="geojson" data={p.ccaaGeo}>
        <Layer id={id('ccaa-fill')} type="fill" paint={{
          'fill-color': !p.choropleth && showLand ? '#233b53' : fill,
          'fill-opacity': p.choropleth ? ['case', ['==', ['get', 'code'], sel], 0.9, 0.7]
            : showLand ? ['case', ['==', ['get', 'code'], sel], 1, 0.72] : 0,
        }} />
      </Source>

      {coverage && (
        <Source id="coverage" type="vector" {...COVERAGE_TILES} attribution={BOUNDARY_CREDIT}>
          <Layer id={id('coverage-fill')} type="fill" source-layer="municipalities" layout={coverageVisibility} paint={{
            'fill-color': ['match', ['get', coverage.metric], 0, COVERAGE_COLORS[0], 1, COVERAGE_COLORS[1],
              2, COVERAGE_COLORS[2], 3, COVERAGE_COLORS[3], 4, COVERAGE_COLORS[4], COVERAGE_NO_DATA],
            'fill-opacity': 0.87 * coverageOpacity,
            'fill-opacity-transition': immediate,
          }} />
          <Layer id={id('coverage-boundary')} type="line" source-layer="municipalities" layout={coverageVisibility} minzoom={5.5}
            paint={{ 'line-width': 0.55, 'line-color': '#15232c', 'line-opacity': 0.65 * coverageOpacity, 'line-opacity-transition': immediate }} />
          <Layer id={id('coverage-selected')} type="line" source-layer="municipalities" layout={vis(coverageVisibility.visibility === 'visible' && !!coverage.selected)} filter={['==', ['get', 'code'], coverage.selected ?? '__']}
            paint={{ 'line-color': '#fff', 'line-width': 2.2, 'line-opacity': coverageOpacity, 'line-opacity-transition': immediate }} />
        </Source>
      )}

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
      {p.transport && namedClasses.length > 0 && (
        <Layer id={id('route-names')} type="line" source="omt" source-layer="transportation_name"
          filter={['in', ['get', 'class'], ['literal', namedClasses]]}
          paint={{ 'line-width': 2, 'line-opacity': 0 }} />
      )}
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
      <Layer id={id('power-lines')} type="line" source="oim" source-layer="power_line" layout={{ ...vis(L.powerLines && !p.transport), 'line-cap': 'round' }}
        filter={['!', ['to-boolean', ['get', 'construction']]]}
        paint={{
          'line-color': ['step', kv, VOLTAGE_STOPS[0][1], 66, VOLTAGE_STOPS[1][1], 132, VOLTAGE_STOPS[2][1], 220, VOLTAGE_STOPS[3][1], 380, VOLTAGE_STOPS[4][1]],
          'line-width': ['interpolate', ['linear'], ['zoom'], 4, ['step', kv, 0.3, 132, 0.6, 220, 0.9, 380, 1.4], 10, ['step', kv, 0.8, 132, 1.4, 220, 2, 380, 3]],
          'line-opacity': 0.9,
        }} />
      <Layer id={id('substations')} type="circle" source="oim" source-layer="power_substation_point" layout={vis(L.substations && !p.transport)}
        paint={{ 'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, ['step', kv, 1, 220, 2, 380, 2.8], 10, 5], 'circle-color': '#0c1424', 'circle-stroke-color': ['step', kv, '#4cc9f0', 220, '#f72585', 380, '#ffbe0b'], 'circle-stroke-width': 1.3 }} />
      <Layer id={id('plants')} type="circle" source="oim" source-layer="power_plant_point" layout={vis(L.plants && !p.transport)}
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
      <Source id="effis-fwi" type="raster" tiles={effisTiles('mf010.fwi', liveFwi ? fwi : undefined)} tileSize={256} attribution={EFFIS_ATTR}>
        <Layer id={id('effis-fwi')} type="raster" layout={vis(liveFwi)} paint={fwiPaint} />
      </Source>
      {fwiForecast && Object.entries(fwiForecast.images).map(([day, url]) => (
        <Source key={day} id={`effis-fwi-${day}`} type="image" url={url} coordinates={fwiForecast.coordinates}>
          <Layer id={id(`effis-fwi-${day}`)} beforeId={id('effis-fwi')} type="raster"
            paint={{ ...fwiPaint, 'raster-opacity': fwi === day ? fwiPaint['raster-opacity'] : 0,
              'raster-opacity-transition': immediate, 'raster-fade-duration': 0 }} />
        </Source>
      ))}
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
      {!canarias && L.freight && <Source id="freight" type="geojson" data={FREIGHT_GEO}>
        <Layer id="freight-corridors" type="line" filter={['==', ['geometry-type'], 'LineString']}
          paint={{
            'line-color': FREIGHT_COLORS.corridor, 'line-dasharray': [2, 2], 'line-width': 2.5,
            'line-opacity': p.freightSelection ? ['case', ['any',
              ['==', ['get', 'id'], p.freightSelection],
              ['==', ['get', 'port'], p.freightSelection],
              ['==', ['get', 'terminal'], p.freightSelection],
            ], 1, 0.45] : 0.9,
          }} />
        <Layer id="freight-nodes" type="circle" filter={['==', ['geometry-type'], 'Point']}
          paint={{
            'circle-color': ['match', ['get', 'kind'], 'port', FREIGHT_COLORS.port, FREIGHT_COLORS.terminal],
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 5.5, 8, 7.5],
            'circle-stroke-width': ['case', ['==', ['get', 'id'], p.freightSelection ?? ''], 2.5, 1.5],
            'circle-stroke-color': ['case', ['==', ['get', 'id'], p.freightSelection ?? ''], '#fff', '#111c2c'],
          }} />
        <Layer id="freight-labels" type="symbol" filter={['==', ['geometry-type'], 'Point']} minzoom={6}
          layout={{ 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-anchor': 'bottom', 'text-offset': [0, -0.75], 'text-optional': true }}
          paint={{ 'text-color': '#f1f7df', 'text-halo-color': '#0c1625', 'text-halo-width': 1.4 }} />
      </Source>}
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
    if (!data.length) {
      overlay.setProps({ layers: [] });
      return;
    }
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const tick = (now: number) => {
      if (now - last > 40) {
        last = now;
        const pulse = motion.matches ? 0 : 0.5 + 0.5 * Math.sin(now / 300);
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

const PENINSULA_BOUNDS: LngLatBoundsLike = [[-9.6, 35.1], [4.6, 44]];
const CANARIAS_BOUNDS: LngLatBoundsLike = [[-18.2, 27.5], [-13.3, 29.5]];
const PREVIEW_FIT = { padding: { left: 8, right: 8, top: 28, bottom: 8 }, duration: 0 };
const MAIN_FIT = { padding: 22, maxZoom: 5.6, duration: 0 };
const CANARIAS_MAIN_FIT = { ...MAIN_FIT, padding: 32, maxZoom: 7 };

function MapPreview({ name, value, onClick }: { name: string; value?: string; onClick: (event: React.MouseEvent<HTMLButtonElement>) => void }) {
  return (
    <button type="button" className="map-preview-button" aria-label={`Ampliar mapa de ${name}`} onClick={onClick}>
      <span className="map-preview-title">{name}{value && <b>{value}</b>}
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M9 3h4v4m0-4L8 8M7 13H3V9m0 4 5-5" />
        </svg>
      </span>
    </button>
  );
}

export function MapView(p: Props) {
  const ref = useRef<MapRef>(null);
  const canariasRef = useRef<MapRef>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const transition = useRef<ViewTransition | null>(null);
  const cameras = useRef<{ peninsula?: CameraOptions; canarias?: CameraOptions }>({});
  const [canariasPrimary, setCanariasPrimary] = useState(false);
  const [canariasReady, setCanariasReady] = useState(false);
  const [coverageParked, setCoverageParked] = useState(false);
  const showingCoverage = !!p.coverage;
  useEffect(() => { if (showingCoverage) setCoverageParked(false); }, [showingCoverage]);
  const [hover, setHover] = useState<{ code: string; x: number; y: number } | null>(null);
  const [tip, setTip] = useState<{ html: React.ReactNode; x: number; y: number; freight?: boolean } | null>(null);
  const [trainTip, setTrainTip] = useState<{ html: React.ReactNode; x: number; y: number } | null>(null);
  const show = useMemo(() => ({ C: p.layers.liveC, LD: p.layers.liveLD }), [p.layers.liveC, p.layers.liveLD]);
  const onTrainHover = useMemo(() => (t: Train | null, x: number, y: number) => {
    setTrainTip(t ? { x, y, html: detailCard(`Tren ${t.label}`,
      t.kind === 'LD' ? 'Larga o media distancia / alta velocidad' : joinDetail('Cercanías', t.line !== 'Cercanías' ? `Línea ${t.line}` : undefined),
      joinDetail(STATUS[t.status], coordinates(...t.to))) } : null);
  }, []);
  function clearTips() {
    setHover(null);
    setTip(null);
    setTrainTip(null);
  }

  function rememberCamera() {
    const map = (canariasPrimary ? canariasRef : ref).current;
    if (!map) return;
    map.stop();
    cameras.current[canariasPrimary ? 'canarias' : 'peninsula'] = {
      center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch(),
    };
  }

  useLayoutEffect(() => {
    const primary = (canariasPrimary ? canariasRef : ref).current;
    const preview = (canariasPrimary ? ref : canariasRef).current;
    primary?.resize();
    preview?.resize();
    const camera = cameras.current[canariasPrimary ? 'canarias' : 'peninsula'];
    if (camera) primary?.jumpTo(camera);
    else if (canariasPrimary) primary?.fitBounds(CANARIAS_BOUNDS, CANARIAS_MAIN_FIT);
    else primary?.fitBounds(PENINSULA_BOUNDS, MAIN_FIT);
    preview?.fitBounds(canariasPrimary ? PENINSULA_BOUNDS : CANARIAS_BOUNDS, PREVIEW_FIT);
  }, [canariasPrimary]);

  function swapMaps(event: React.MouseEvent<HTMLButtonElement>) {
    const container = wrap.current;
    if (!container) return;
    const moveFocus = event.detail === 0;
    transition.current?.skipTransition();
    const update = () => {
      if (!container.isConnected) return;
      rememberCamera();
      flushSync(() => {
        clearTips();
        setCanariasPrimary(!canariasPrimary);
      });
      if (moveFocus) container.querySelector<HTMLButtonElement>('.map-preview-button')?.focus({ preventScroll: true });
    };

    if (!canariasReady || !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      update();
      return;
    }

    container.dataset.swapping = '';
    const current = document.startViewTransition(update);
    transition.current = current;
    const finish = () => {
      if (transition.current !== current) return;
      transition.current = null;
      delete container.dataset.swapping;
    };
    void current.finished.then(finish, finish);
  }

  useEffect(clearTips, [p.layers, p.transport, p.choropleth]);
  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape') clearTips(); };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, []);

  // Encuadre pedido por la sección Agua (embalse o cuenca seleccionados)
  const focus = p.water?.focus;
  const lastWaterFocus = useRef<typeof focus>(null);
  useEffect(() => {
    if (!focus) { lastWaterFocus.current = null; return; }
    if (lastWaterFocus.current === focus) return;
    const latitude = 'center' in focus ? focus.center[1] : (focus.bounds[1] + focus.bounds[3]) / 2;
    const inCanarias = latitude < 30;
    if (inCanarias !== canariasPrimary) {
      rememberCamera();
      clearTips();
      setCanariasPrimary(inCanarias);
      return;
    }
    const m = (inCanarias ? canariasRef : ref).current;
    if (!m) return;
    lastWaterFocus.current = focus;
    if ('center' in focus) m.flyTo({ center: focus.center, zoom: Math.max(m.getZoom(), focus.zoom), duration: 1200 });
    else m.fitBounds([[focus.bounds[0], focus.bounds[1]], [focus.bounds[2], focus.bounds[3]]], { padding: 60, maxZoom: 9, duration: 1200 });
  }, [focus, canariasPrimary]);

  const coverageFocus = p.coverage?.focus;
  const lastCoverageFocus = useRef<typeof coverageFocus>(null);
  useEffect(() => {
    if (!coverageFocus) { lastCoverageFocus.current = null; return; }
    if (lastCoverageFocus.current === coverageFocus) return;
    const inCanarias = (coverageFocus.bounds[1] + coverageFocus.bounds[3]) / 2 < 30;
    if (inCanarias !== canariasPrimary) {
      rememberCamera();
      clearTips();
      setCanariasPrimary(inCanarias);
      return;
    }
    const map = (inCanarias ? canariasRef : ref).current;
    if (!map) return;
    lastCoverageFocus.current = coverageFocus;
    map.fitBounds(coverageFocus.bounds, { padding: 48, maxZoom: 10, duration: 0 });
  }, [coverageFocus, canariasPrimary]);

  const routeLayers = p.transport ? [
    ...ROAD_CLASSES.filter(({ key }) => p.layers[key]).map(({ key }) => 'road-' + key),
    ...(p.layers.railNet ? ['rail-net'] : []), ...(p.layers.hsr ? ['hsr'] : []),
    ...(p.layers.transit ? ['transit'] : []),
    ...(p.incidents && p.layers.traffic ? ['inc-line'] : []),
    ...(p.layers.freight ? ['freight-corridors'] : []),
  ] : [];
  const assetLayers = [
    ...(p.layers.airports ? ['ap', 'ap-label'] : []), ...(p.layers.ports ? ['ports', 'ports-label'] : []),
    ...(!p.transport && p.layers.plants ? ['plants'] : []), ...(!p.transport && p.layers.substations ? ['substations'] : []),
    ...(p.layers.transit ? ['transit-label'] : []), ...(p.incidents && p.layers.traffic ? ['inc'] : []),
  ];
  const regionalLayers = [...assetLayers, ...routeLayers, ...(p.transport && p.layers.places ? ['places'] : []), 'ccaa-fill'];
  const interactive = [...regionalLayers, ...(p.coverage ? ['coverage-fill'] : []), ...(p.water ? WATER_INTERACTIVE : []),
    ...(p.forest.fires ? ['fires'] : []), ...(!p.transport && p.layers.powerLines ? ['power-lines'] : []),
    ...(p.layers.freight ? FREIGHT_POINTS : [])];
  const insetInteractive = interactive.filter((layer) => !FREIGHT_INTERACTIVE.includes(layer)).map((layer) => 'i-' + layer);
  const onMove = (e: MapLayerMouseEvent, inset = false) => {
    const fs = e.features ?? [];
    const prefix = inset ? 'i-' : '';
    const community = fs.find(({ layer }) => layer.id === prefix + 'ccaa-fill');
    const place = fs.find(({ layer }) => layer.id === prefix + 'places');
    let f = fs.find(({ layer }) => FREIGHT_POINTS.includes(layer.id))
      ?? fs.find(({ layer }) => layer.id !== prefix + 'places' && layer.id !== prefix + 'ccaa-fill');
    // Thin lines stay easy to inspect without widening their strokes.
    if (p.transport && !f) {
      const { x, y } = e.point;
      const layers = routeLayers.map((layer) => prefix + layer).filter((layer) => e.target.getLayer(layer));
      if (layers.length) f = e.target.queryRenderedFeatures([[x - 3, y - 3], [x + 3, y + 3]], { layers })[0];
    }
    f ??= place ?? community;
    if (!f) { setHover(null); setTip(null); return; }
    const { x, y } = e.point;
    const bounds = inset ? e.target.getContainer().getBoundingClientRect() : null;
    const outer = inset ? wrap.current?.getBoundingClientRect() : null;
    const position = bounds && outer ? { x: x + bounds.left - outer.left, y: y + bounds.top - outer.top } : { x, y };
    const lid = f.layer.id.slice(prefix.length), pr = f.properties;
    let html: React.ReactNode;
    const wt = p.water ? waterTip(lid, pr) : null;
    if (lid === 'coverage-fill' && p.coverage) {
      const municipality = p.coverage.data?.byCode.get(String(pr.code));
      html = municipality ? <><span>{municipality.name}</span><b>{formatCoverage(municipality[p.coverage.metric])}</b></> : null;
    } else if (wt) html = wt;
    else if (lid === 'fires') {
      const t = new Date(Number(pr.t));
      html = <><span>Foco activo · {String(pr.sensor)}</span><b>{fmt(Number(pr.frp), 1)} MW de potencia radiativa</b>
        <em>{t.toLocaleString('es-ES', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })} ({Number(pr.age) < 1 ? 'hace menos de 1 h' : `hace ${fmt(Number(pr.age), 0)} h`}) · {pr.night ? 'pasada nocturna' : 'pasada diurna'} · confianza {String(pr.conf)}</em></>;
    } else if (lid !== 'ccaa-fill') {
      const namesLayer = prefix + 'route-names';
      const named = (lid.startsWith('road-') || lid === 'rail-net') && e.target.getLayer(namesLayer)
        ? e.target.queryRenderedFeatures(e.point, { layers: [namesLayer] }).find(({ properties }) =>
          properties.class === pr.class && (!properties.subclass || properties.subclass === pr.subclass))?.properties : undefined;
      const roadName = named ? (lid === 'road-motorway' && featureText(named.ref))
        || featureText(named['name:es']) || featureText(named.name) || featureText(named.ref) : '';
      const location = p.transport ? p.regionNames[featureText(community?.properties.code)]
        || (inset ? p.regionNames['05'] : '')
        || coordinates(e.lngLat.lng, e.lngLat.lat) : '';
      html = layerCard(lid, pr, location, roadName);
    }
    setTip(html ? { ...position, html, freight: FREIGHT_INTERACTIVE.includes(lid) } : null);
    setHover(community && p.choropleth && lid === 'ccaa-fill' ? { ...position, code: String(community.properties.code) } : null);
  };

  const tipPosition = (point: { x: number; y: number }) => {
    const canvas = wrap.current;
    return {
      left: Math.max(8, Math.min(point.x + 12, (canvas?.clientWidth ?? 300) - 234)),
      top: point.y,
      transform: canvas && point.y > canvas.clientHeight / 2 ? 'translateY(calc(-100% - 8px))' : 'translateY(12px)',
    };
  };
  const visibleTip = !tip?.freight || p.layers.freight ? tip : null;

  return (
    <div ref={wrap} className="map-wrap" data-coverage={p.coverage ? true : undefined} onMouseLeave={clearTips}>
      <div className="region-map" data-region="peninsula" data-preview={canariasPrimary || undefined}>
        <div className="region-map-canvas" inert={canariasPrimary}>
          <MapGL ref={ref} initialViewState={{ bounds: PENINSULA_BOUNDS, fitBoundsOptions: MAIN_FIT }}
            mapLib={mapLib} mapStyle={STYLE} locale={MAP_LOCALE}
            style={{ position: 'absolute', inset: 0 }} interactiveLayerIds={interactive} cursor={visibleTip && (p.coverage || visibleTip.freight) ? 'pointer' : undefined} onMouseMove={onMove}
            onMouseLeave={clearTips} attributionControl={{ compact: true }}
            onMoveStart={() => { if (!canariasPrimary) { clearTips(); if (!showingCoverage) setCoverageParked(true); } }}
            onResize={(e) => { if (canariasPrimary) e.target.fitBounds(PENINSULA_BOUNDS, PREVIEW_FIT); }}
            onClick={(e) => {
              if (p.layers.freight) {
                const picked = e.features?.find(({ layer }) => FREIGHT_POINTS.includes(layer.id))
                  ?? e.features?.find(({ layer }) => layer.id === 'freight-corridors');
                if (picked) { p.onFreightPick(String(picked.properties.id)); return; }
              }
              if (p.coverage) {
                const municipality = e.features?.find(({ layer }) => layer.id === 'coverage-fill');
                if (municipality) p.coverage.onPick(String(municipality.properties.code));
                return;
              }
              const w = p.water && e.features?.find((x) => x.layer.id === 'emb');
              if (w) { p.water!.onPick(String(w.properties.id)); return; }
              const f = e.features?.find((x) => x.layer.id === 'ccaa-fill'); p.onSelect(f ? String(f.properties.code) : null);
            }}
            maxBounds={canariasPrimary ? undefined : [-24, 24, 14, 48]} minZoom={canariasPrimary ? 0 : 3.5} maxZoom={18}
            onError={(e) => console.error('[map]', e.error?.message ?? e)}
            onLoad={(e) => { if (import.meta.env.DEV) (window as unknown as { __map: unknown }).__map = e.target; }}>
            <NavigationControl position="top-left" />
            <Content p={p} preview={canariasPrimary} coverageParked={coverageParked} />
            {!canariasPrimary && <TrainsOverlay trains={p.trains} show={show} onHover={onTrainHover} />}
            {!canariasPrimary && p.choropleth && Object.entries(LABELS).filter(([c]) => c !== '05').map(([c, [lon, lat]]) => (
              <Marker ref={markButtonContainer} key={c} longitude={lon} latitude={lat} anchor="center">
                <button className="ccaa-label" aria-pressed={p.selected === c} onClick={(event) => { event.stopPropagation(); p.onSelect(c); }}>
                  <span>{p.choropleth!.names[c]}</span><b>{fmt(p.choropleth!.values[c], p.choropleth!.decimals)}</b>
                </button>
              </Marker>
            ))}
            {!canariasPrimary && !p.coverage && <Marker ref={markButtonContainer} longitude={-0.79} latitude={37.72} anchor="center">
              <button className="mm-beacon" onClick={(e) => { e.stopPropagation(); p.onOpenMarMenor(); }} title="Abrir la vista del Mar Menor"><i aria-hidden /><span>Mar Menor</span></button>
            </Marker>}
          </MapGL>
        </div>
        {canariasPrimary && <MapPreview name="Península y Baleares" onClick={swapMaps} />}
      </div>

      <div className="region-map" data-region="canarias" data-preview={!canariasPrimary || undefined}>
        <div className="region-map-canvas" inert={!canariasPrimary}>
          <MapGL ref={canariasRef} initialViewState={{ bounds: CANARIAS_BOUNDS, fitBoundsOptions: PREVIEW_FIT }} mapLib={mapLib} mapStyle={STYLE} style={{ position: 'absolute', inset: 0 }}
            attributionControl={{ compact: true }} locale={MAP_LOCALE} interactiveLayerIds={insetInteractive}
            cursor={visibleTip && p.coverage ? 'pointer' : undefined} onMouseMove={(e) => onMove(e, true)} onMouseLeave={clearTips}
            onLoad={(e) => {
              if (canariasPrimary && !cameras.current.canarias && !lastWaterFocus.current && !lastCoverageFocus.current) {
                e.target.fitBounds(CANARIAS_BOUNDS, CANARIAS_MAIN_FIT);
              }
              setCanariasReady(true);
            }}
            onMoveStart={() => { if (canariasPrimary) clearTips(); }}
            onResize={(e) => { if (!canariasPrimary) e.target.fitBounds(CANARIAS_BOUNDS, PREVIEW_FIT); }}
            onClick={(e) => {
              if (p.coverage) {
                const municipality = e.features?.find(({ layer }) => layer.id === 'i-coverage-fill');
                if (municipality) p.coverage.onPick(String(municipality.properties.code));
                return;
              }
              const reservoir = p.water && e.features?.find(({ layer }) => layer.id === 'i-emb');
              if (reservoir) { p.water!.onPick(String(reservoir.properties.id)); return; }
              const region = e.features?.find(({ layer }) => layer.id === 'i-ccaa-fill');
              p.onSelect(region ? String(region.properties.code) : null);
            }}>
            <NavigationControl position="top-left" />
            <Content p={p} canarias coverageParked={false} />
            {p.choropleth && canariasPrimary && (
              <Marker ref={markButtonContainer} longitude={LABELS['05'][0]} latitude={LABELS['05'][1]} anchor="center">
                <button type="button" className="ccaa-label" aria-pressed={p.selected === '05'} onClick={(event) => { event.stopPropagation(); p.onSelect('05'); }}>
                  <span>Canarias</span><b>{fmt(p.choropleth.values['05'], p.choropleth.decimals)}</b>
                </button>
              </Marker>
            )}
          </MapGL>
        </div>
        {!canariasReady && <div className="region-map-loading" role="status" aria-label="Cargando mapa de Canarias" aria-hidden={!canariasPrimary}><i /></div>}
        {!canariasPrimary && <MapPreview name="Canarias" value={p.choropleth ? fmt(p.choropleth.values['05'], p.choropleth.decimals) : undefined} onClick={swapMaps} />}
      </div>

      {!trainTip && hover && p.choropleth && (
        <div className="hover-tip" role="tooltip" style={tipPosition(hover)}>
          <span>{p.choropleth.names[hover.code]}</span><b>{fmt(p.choropleth.values[hover.code], p.choropleth.decimals, p.choropleth.unit)}</b>
        </div>
      )}
      {trainTip && <div className="hover-tip" role="tooltip" style={tipPosition(trainTip)}>{trainTip.html}</div>}
      {visibleTip && !hover && !trainTip && <div className="hover-tip" role="tooltip" style={tipPosition(visibleTip)}>{visibleTip.html}</div>}
    </div>
  );
}
