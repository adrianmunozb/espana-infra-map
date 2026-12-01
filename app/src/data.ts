// Tipos, carga de datos y catálogos estáticos (aeropuertos, puertos, Mar Menor).

import type { MultiPolygon, Polygon } from 'geojson';

export type Point = [string, number]; // [periodo, valor]

export interface Indicator {
  id: string;
  label: string;
  unit: string;
  group: string;
  decimals: number;
  higherIsBetter: boolean;
  note?: string | null;
  source: { name: string; url: string };
  series: Record<string, Point[]>; // código CCAA o 'ES' -> serie
}

export interface Ccaa {
  code: string;
  name: string;
  areaKm2: number;
}

export interface IneData {
  generatedAt: string;
  ccaa: Ccaa[];
  indicators: Indicator[];
  mobility: { unit: string; source: { name: string; url: string }; series: Record<string, Point[]> };
  marMenor: {
    municipios: Record<string, Point[]>;
    municipiosSource: { name: string; url: string };
    costaCalida: { viajeros: Point[]; pernoctaciones: Point[] };
    cartagenaViajeros: Point[];
    turismoSource: { name: string; url: string };
  };
}

export interface InfraData {
  hsr_km: Record<string, number>;
  motorway_km: Record<string, number>;
  motorway_source: string;
  rail_km?: Record<string, number>;
}

export interface ReeData {
  year: number;
  source: { name: string; url: string };
  generation: Record<string, Point[]>; // GWh/año
  renewableShare: Record<string, Point[]>; // %
  mix: Record<string, Record<string, { gwh: number; color: string }>>;
}

export const GROUPS: Record<string, string> = {
  infraestructura: 'Infraestructura',
  economia: 'Economía',
  empleo: 'Empleo',
  sociedad: 'Sociedad',
  precios: 'Precios',
  vivienda: 'Vivienda',
  turismo: 'Turismo',
};

export async function loadAll() {
  const base = import.meta.env.BASE_URL + 'data/';
  const get = (f: string) => fetch(base + f).then((r) => {
    if (!r.ok) throw new Error(`${f}: ${r.status}`);
    return r.json();
  });
  const [ine, infra, ccaaGeo, hsr, marmenor, mask, ree] = await Promise.all([
    get('ine.json'), get('infra.json'), get('ccaa.geojson'), get('hsr.geojson'),
    get('marmenor.geojson'), get('mask.geojson'), get('ree.json').catch(() => null),
  ]);
  const data = ine as IneData;
  data.indicators = [...infraIndicators(infra as InfraData, data), ...data.indicators];
  return { ine: data, infra: infra as InfraData, ccaaGeo, hsr, marmenor, mask, ree: ree as ReeData | null };
}

/** Indicadores de infraestructura derivados de la geometría (km de ruta por CCAA). */
function infraIndicators(infra: InfraData, ine: IneData): Indicator[] {
  const pob = ine.indicators.find((i) => i.id === 'pob');
  const lastPob = (c: string) => pob?.series[c]?.at(-1)?.[1] ?? NaN;
  const mk = (id: string, label: string, unit: string, f: (c: Ccaa) => number, src: string, decimals = 1): Indicator => {
    const series: Record<string, Point[]> = {};
    for (const c of ine.ccaa) {
      const v = f(c);
      if (Number.isFinite(v)) series[c.code] = [['2026', Math.round(v * 10 ** decimals) / 10 ** decimals]];
    }
    return {
      id, label, unit, group: 'infraestructura', decimals, higherIsBetter: true,
      note: 'Longitud de ruta calculada sobre la geometría (dobles vías y calzadas cuentan una vez).',
      source: { name: src, url: 'https://www.openstreetmap.org/copyright' }, series,
    };
  };
  const hsr = (c: Ccaa) => infra.hsr_km[c.code] ?? 0;
  const mw = (c: Ccaa) => infra.motorway_km[c.code] ?? 0;
  return [
    mk('hsr_dens', 'Alta velocidad por superficie', 'km/1.000 km²', (c) => (hsr(c) / c.areaKm2) * 1000, 'OpenStreetMap (railway=rail + highspeed=yes)'),
    mk('hsr_km', 'Red de alta velocidad', 'km', hsr, 'OpenStreetMap (railway=rail + highspeed=yes)', 0),
    mk('hsr_pc', 'Alta velocidad por habitante', 'km/100.000 hab.', (c) => (hsr(c) / lastPob(c.code)) * 1e5, 'OSM + INE población', 2),
    mk('mw_dens', 'Autovías por superficie', 'km/1.000 km²', (c) => (mw(c) / c.areaKm2) * 1000, infra.motorway_source),
    mk('mw_km', 'Red de autovías principales', 'km', mw, infra.motorway_source, 0),
  ];
}

// ---------------------------------------------------------------------------
// Aeropuertos. Pasajeros 2025: nota de prensa de Aena (13-ene-2026), solo se
// publican cifras de los 8 mayores. 'record' = récord histórico en 2025 según Aena.
export interface Airport { iata: string; name: string; lon: number; lat: number; pax?: number; change?: number; record?: boolean }
export const AENA_SOURCE = {
  name: 'Aena · nota de prensa «Los aeropuertos del Grupo Aena superan los 384,8 millones de pasajeros en 2025» (13/01/2026)',
  url: 'https://www.aena.es/es/prensa/los-aeropuertos-del-grupo-aena-superan-los-3848-millones-de-pasajeros---en-2025.html',
};
export const AIRPORTS: Airport[] = [
  { iata: 'MAD', name: 'Adolfo Suárez Madrid-Barajas', lon: -3.5668, lat: 40.4936, pax: 68179054, change: 3, record: true },
  { iata: 'BCN', name: 'Josep Tarradellas Barcelona-El Prat', lon: 2.0785, lat: 41.2971, pax: 57483036, change: 4.4, record: true },
  { iata: 'PMI', name: 'Palma de Mallorca', lon: 2.7388, lat: 39.5517, pax: 33806427, change: 1.5, record: true },
  { iata: 'AGP', name: 'Málaga-Costa del Sol', lon: -4.4991, lat: 36.6749, pax: 26760549, change: 7.4, record: true },
  { iata: 'ALC', name: 'Alicante-Elche Miguel Hernández', lon: -0.5582, lat: 38.2822, pax: 19950394, change: 8.5, record: true },
  { iata: 'LPA', name: 'Gran Canaria', lon: -15.3866, lat: 27.9319, pax: 15826553, change: 4, record: true },
  { iata: 'TFS', name: 'Tenerife Sur', lon: -16.5725, lat: 28.0445, pax: 13969678, change: 1.7, record: true },
  { iata: 'VLC', name: 'Valencia', lon: -0.4816, lat: 39.4893, pax: 11847527, change: 9.6, record: true },
  { iata: 'SVQ', name: 'Sevilla', lon: -5.8931, lat: 37.418, record: true },
  { iata: 'IBZ', name: 'Ibiza', lon: 1.3731, lat: 38.8729, record: true },
  { iata: 'ACE', name: 'César Manrique-Lanzarote', lon: -13.6052, lat: 28.9455, record: true },
  { iata: 'TFN', name: 'Tenerife Norte-Ciudad de La Laguna', lon: -16.3415, lat: 28.4827, record: true },
  { iata: 'BIO', name: 'Bilbao', lon: -2.9106, lat: 43.3011, record: true },
  { iata: 'FUE', name: 'Fuerteventura', lon: -13.8638, lat: 28.4527, record: true },
  { iata: 'MAH', name: 'Menorca', lon: 4.2186, lat: 39.8626, record: true },
  { iata: 'OVD', name: 'Asturias', lon: -6.0346, lat: 43.5636, record: true },
  { iata: 'SPC', name: 'La Palma', lon: -17.7556, lat: 28.6265, record: true },
  { iata: 'MLN', name: 'Melilla', lon: -2.9563, lat: 35.2798, record: true },
  { iata: 'BJZ', name: 'Badajoz', lon: -6.8213, lat: 38.8913, record: true },
  { iata: 'ODB', name: 'Córdoba', lon: -4.8489, lat: 37.842, record: true },
  { iata: 'SCQ', name: 'Santiago-Rosalía de Castro', lon: -8.4152, lat: 42.8963 },
  { iata: 'GRX', name: 'F. García Lorca Granada-Jaén', lon: -3.7774, lat: 37.1887 },
  { iata: 'RMU', name: 'Región de Murcia (Corvera)', lon: -1.125, lat: 37.803 },
  { iata: 'ZAZ', name: 'Zaragoza', lon: -1.0416, lat: 41.6662 },
  { iata: 'VGO', name: 'Vigo', lon: -8.6268, lat: 42.2318 },
  { iata: 'SDR', name: 'Santander-Seve Ballesteros', lon: -3.82, lat: 43.4271 },
  { iata: 'XRY', name: 'Jerez', lon: -6.0601, lat: 36.7446 },
  { iata: 'LCG', name: 'A Coruña', lon: -8.3773, lat: 43.3021 },
  { iata: 'REU', name: 'Reus', lon: 1.1672, lat: 41.1474 },
  { iata: 'GRO', name: 'Girona-Costa Brava', lon: 2.7605, lat: 41.901 },
  { iata: 'VIT', name: 'Vitoria', lon: -2.7245, lat: 42.8828 },
  { iata: 'LEI', name: 'Almería', lon: -2.37, lat: 36.8439 },
  { iata: 'SLM', name: 'Salamanca', lon: -5.5018, lat: 40.9521 },
  { iata: 'VLL', name: 'Valladolid', lon: -4.8519, lat: 41.7061 },
];

// Puertos de interés general del Estado (Autoridades Portuarias), solo ubicación.
export interface Port { name: string; lon: number; lat: number }
export const PORTS: Port[] = [
  { name: 'Bahía de Algeciras', lon: -5.43, lat: 36.13 }, { name: 'Valencia', lon: -0.32, lat: 39.44 },
  { name: 'Barcelona', lon: 2.16, lat: 41.35 }, { name: 'Bilbao', lon: -3.08, lat: 43.35 },
  { name: 'Cartagena (Escombreras)', lon: -0.97, lat: 37.565 }, { name: 'Tarragona', lon: 1.23, lat: 41.1 },
  { name: 'Huelva', lon: -6.93, lat: 37.2 }, { name: 'Las Palmas', lon: -15.41, lat: 28.14 },
  { name: 'Castellón', lon: 0.02, lat: 39.97 }, { name: 'Santa Cruz de Tenerife', lon: -16.24, lat: 28.47 },
  { name: 'A Coruña', lon: -8.39, lat: 43.37 }, { name: 'Gijón', lon: -5.7, lat: 43.56 },
  { name: 'Ferrol', lon: -8.25, lat: 43.47 }, { name: 'Vigo', lon: -8.73, lat: 42.24 },
  { name: 'Santander', lon: -3.8, lat: 43.45 }, { name: 'Sevilla', lon: -6.0, lat: 37.36 },
  { name: 'Málaga', lon: -4.42, lat: 36.71 }, { name: 'Almería', lon: -2.47, lat: 36.83 },
  { name: 'Motril', lon: -3.52, lat: 36.72 }, { name: 'Palma (Baleares)', lon: 2.63, lat: 39.56 },
  { name: 'Alicante', lon: -0.49, lat: 38.33 }, { name: 'Avilés', lon: -5.93, lat: 43.58 },
  { name: 'Pasaia', lon: -1.92, lat: 43.32 }, { name: 'Marín y Ría de Pontevedra', lon: -8.69, lat: 42.4 },
  { name: 'Bahía de Cádiz', lon: -6.28, lat: 36.53 }, { name: 'Ceuta', lon: -5.31, lat: 35.89 },
  { name: 'Melilla', lon: -2.93, lat: 35.29 }, { name: 'Vilagarcía de Arousa', lon: -8.77, lat: 42.6 },
];

// ---------------------------------------------------------------------------
// Mar Menor: calidad del agua por satélite (generado por pipeline/build_marmenor_sat.py).
export type SatVar = 'ndci' | 'turb';
export type ZoneKey = 'norte' | 'centro' | 'sur' | 'albujon';
export interface SatScene {
  date: string;
  id: string;
  clear: number;
  ndci: Record<ZoneKey | 'laguna', number | null>;
  turb: Record<ZoneKey | 'laguna', number | null>;
}
export interface SatData {
  source: { name: string; url: string };
  method: Record<SatVar, string>;
  resolution_m: number;
  corners: [number, number][];
  ranges: Record<SatVar, [number, number]>;
  stops: Record<SatVar, string[]>;
  zones: Record<ZoneKey, { name: string; geometry: Polygon | MultiPolygon }>;
  scenes: SatScene[];
}

export async function loadSat(): Promise<SatData> {
  const r = await fetch(import.meta.env.BASE_URL + 'data/marmenor_sat.json');
  if (!r.ok) throw new Error(`marmenor_sat.json: ${r.status}`);
  return r.json();
}

export const satImage = (date: string, v: SatVar) => `${import.meta.env.BASE_URL}data/sat/${date}_${v === 'ndci' ? 'chl' : 'turb'}.png`;

// Medidas en el agua del IEO-CSIC (generado por pipeline/build_marmenor_ieo.py).
export interface IeoPoint { period: string; date: string; mean: number; min: number | null; max: number | null }
export interface IeoData {
  source: { name: string; url: string };
  note: string;
  thresholds: {
    chl: { muy_bueno: number; bueno: number; source: string };
    oxy: { hipoxia: number; anoxia: number; source: string; url: string };
  };
  series: Record<'chl' | 'temp_sup' | 'temp_fondo' | 'oxy_sup' | 'oxy_fondo', IeoPoint[]>;
}
export async function loadIeo(): Promise<IeoData> {
  const r = await fetch(import.meta.env.BASE_URL + 'data/marmenor_ieo.json');
  if (!r.ok) throw new Error(`marmenor_ieo.json: ${r.status}`);
  return r.json();
}

// Webcams públicas que enfocan a la laguna (se enlazan, no se incrustan).
export interface Webcam { name: string; view: string; lon: number; lat: number; url: string; host: string }
export const MM_WEBCAMS: Webcam[] = [
  { name: 'Lo Pagán', view: 'Orilla norte, junto a las encañizadas y las salinas', lon: -0.7868, lat: 37.8185, url: 'https://www.windfinder.com/webcams/mar_menor_lo_pagan', host: 'Windfinder' },
  { name: 'Veneziola (La Manga)', view: 'Orilla de la laguna en el extremo norte de La Manga', lon: -0.7395, lat: 37.7545, url: 'https://www.mangolinkworld.com/webcams/beaches/beach-la-manga.html', host: 'webcam.lamanga.travel vía Mangolink' },
  { name: 'Playa de Los Narejos', view: 'Ribera oeste, con Los Alcázares y La Manga al fondo', lon: -0.8355, lat: 37.7615, url: 'https://www.mangolinkworld.com/webcams/beaches/los-alcazares-beach.html', host: 'Mangolink' },
  { name: 'Los Narejos · Spinosa', view: 'Lámina de agua frente a Los Alcázares (centro de kitesurf)', lon: -0.8372, lat: 37.7565, url: 'https://windy.com/webcams/1793886340', host: 'Windy' },
];

export const IEO_SOURCE = {
  name: 'IEO-CSIC · Proyecto BELICH, informes de seguimiento del Mar Menor (MITECO)',
  url: 'https://belich.ieo.csic.es/publicaciones/',
};
