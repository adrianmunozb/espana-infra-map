import { MAP_LOCALE, markButtonContainer } from './ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Map as MapGL, Source, Layer, Marker, NavigationControl, type MapRef } from '@vis.gl/react-maplibre';
import type { StyleSpecification } from 'maplibre-gl';
import type { FeatureCollection, MultiPolygon, Polygon, Position } from 'geojson';
import { loadIeo, loadSat, satImage, type IeoData, type IeoPoint, type Point, type SatData, type SatVar, type ZoneKey } from './data';
import { loadRisk, riskLevel, type RiskDay, type RiskLevel } from './anoxia';
import { LineChart, Sparkline, fmt } from './charts';
import { riskWindow, zoneHistory, zoneLights, zoneSeries, type Light } from './mmStats';

// Ortofoto PNOA del Instituto Geográfico Nacional (CC BY 4.0 scne.es)
const PNOA: StyleSpecification = {
  version: 8,
  sources: {
    pnoa: {
      type: 'raster', tileSize: 256, maxzoom: 19, scheme: 'tms',
      tiles: ['https://tms-pnoa-ma.idee.es/1.0.0/pnoa-ma/{z}/{x}/{y}.jpeg'],
      attribution: 'Ortofoto PNOA © <a href="https://www.scne.es">IGN / SCNE</a> (CC BY 4.0) · Calidad del agua: Copernicus Sentinel-2 (ESA)',
    },
  },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#0c3147' } },
    { id: 'pnoa', type: 'raster', source: 'pnoa', paint: { 'raster-saturation': -0.55, 'raster-brightness-max': 0.7, 'raster-contrast': 0.05 } },
  ],
  sky: { 'sky-color': '#0a1c2e', 'horizon-color': '#1d4f6e', 'fog-color': '#0a1c2e', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.4 },
};

const VIEW = { longitude: -0.79, latitude: 37.725, zoom: 10.9, pitch: 0, bearing: 0 };
const ZONE_ORDER: ZoneKey[] = ['norte', 'centro', 'albujon', 'sur'];
const ZONE_HINT: Record<ZoneKey, string> = {
  norte: 'Junto a las encañizadas y las salinas. Poco profunda; aquí se concentraron las mortandades de peces de 2019 y 2021.',
  centro: 'La zona más abierta y profunda de la laguna, frente a la gola del Estacio.',
  albujon: 'Donde la Rambla del Albujón vierte el agua del Campo de Cartagena: la principal entrada de nitratos y sedimentos.',
  sur: 'Ribera de Los Urrutias y Los Nietos. Recibe las ramblas de la antigua sierra minera.',
};
const VAR_INFO: Record<SatVar, { label: string; short: string; unit: string; dec: number; low: string; high: string; what: string }> = {
  ndci: {
    label: 'Clorofila', short: 'Índice de clorofila (NDCI)', unit: '', dec: 2, low: 'Agua clara', high: 'Más fitoplancton',
    what: 'Mide cuánto fitoplancton hay en el agua. Sube cuando llegan nutrientes (nitratos y fosfatos de la agricultura) y es la señal de la eutrofización que provocó la «sopa verde» de 2016.',
  },
  turb: {
    label: 'Turbidez', short: 'Turbidez estimada', unit: 'FNU', dec: 1, low: 'Transparente', high: 'Turbia',
    what: 'Indica cuánta luz deja pasar el agua. Con el agua turbia la luz no llega al fondo y mueren las praderas marinas. Sube con las algas, los sedimentos que arrastran las ramblas tras las lluvias y el viento.',
  },
};

type Tab = 'estado' | 'satelite' | 'agua';
const RISK_LIGHT: Record<RiskLevel, Light> = { bajo: 'verde', moderado: 'ambar', alto: 'rojo' };
const ZONE_STATUS: Record<Light, string> = { verde: 'Habitual', ambar: 'Más alto de lo habitual', rojo: 'Muy por encima de lo habitual' };

const toPts = (s: IeoPoint[], f: (p: IeoPoint) => number | null): Point[] => s.filter((p) => f(p) != null).map((p) => [p.date, f(p) as number]);

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const fmtDate = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;

function hexToRgb(h: string) { return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); }
function colorAt(stops: string[], t: number) {
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x)), f = x - i;
  const a = hexToRgb(stops[i]), b = hexToRgb(stops[i + 1]);
  return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * f)).join(',')})`;
}

/** Centro aproximado de una zona (centro del recuadro de su polígono mayor). */
function zoneCenter(g: Polygon | MultiPolygon): [number, number] {
  const rings: Position[][] = g.type === 'Polygon' ? [g.coordinates[0]] : g.coordinates.map((p) => p[0]);
  const ring = rings.reduce((a, b) => (b.length > a.length ? b : a));
  const xs = ring.map((c) => c[0]), ys = ring.map((c) => c[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}
function zoneBounds(g: Polygon | MultiPolygon): [[number, number], [number, number]] {
  const pts = (g.type === 'Polygon' ? g.coordinates : g.coordinates.flat()).flat();
  const xs = pts.map((c) => c[0]), ys = pts.map((c) => c[1]);
  return [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]];
}

/** Silueta SVG de la laguna, proyectada desde el GeoJSON real. */

export function MarMenor({ geo, onBack }: { geo: FeatureCollection; onBack: () => void }) {
  const ref = useRef<MapRef>(null);
  const [sat, setSat] = useState<SatData | null>(null);
  const [satErr, setSatErr] = useState<string | null>(null);
  const [v, setV] = useState<SatVar | 'none'>('ndci');
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [zone, setZone] = useState<ZoneKey | null>(null);
  const [tilt, setTilt] = useState(false);
  const [tab, setTab] = useState<Tab>('estado');
  const [showData, setShowData] = useState(false);
  const [ieo, setIeo] = useState<IeoData | null>(null);
  const [risk, setRisk] = useState<RiskDay[] | null>(null);
  const [riskErr, setRiskErr] = useState<string | null>(null);
  const lagoon = geo.features.find((f) => f.properties?.kind === 'lagoon');
  const area = lagoon?.properties?.areaKm2 as number | undefined;

  useEffect(() => {
    loadSat().then((d) => { setSat(d); setIdx(d.scenes.length - 1); }).catch((e) => setSatErr(String(e)));
    loadIeo().then((d) => {
      setIeo(d);
      loadRisk(d.series.chl).then(setRisk).catch((e) => setRiskErr(String(e)));
    }).catch((e) => setRiskErr(String(e)));
  }, []);

  const scenes = sat?.scenes ?? [];
  const scene = scenes[idx];
  const sv: SatVar = v === 'none' ? 'ndci' : v;
  const info = VAR_INFO[sv];

  // Reproducción automática de la serie
  useEffect(() => {
    if (!playing || v === 'none' || tab !== 'satelite' || !scenes.length) return;
    const t = setInterval(() => setIdx((i) => (i + 1) % scenes.length), 900);
    return () => clearInterval(t);
  }, [playing, scenes.length, tab, v]);

  // Precarga de las imágenes vecinas para que la animación no parpadee
  useEffect(() => {
    if (!scenes.length || v === 'none') return;
    [idx + 1, idx + 2, idx - 1].forEach((i) => { const s = scenes[(i + scenes.length) % scenes.length]; if (s) new Image().src = satImage(s.date, v); });
  }, [idx, v, scenes]);

  const zonesFC = useMemo<FeatureCollection | null>(() => sat && ({
    type: 'FeatureCollection',
    features: ZONE_ORDER.map((k) => ({ type: 'Feature', properties: { key: k, name: sat.zones[k].name }, geometry: sat.zones[k].geometry })),
  }), [sat]);

  const valColor = (x: number | null | undefined) => {
    if (x == null || !sat) return '#55666e';
    const [lo, hi] = sat.ranges[sv];
    return colorAt(sat.stops[sv], (x - lo) / (hi - lo));
  };
  // Series, historias ordenadas y centros de zona: una vez por conjunto de escenas, no en cada render
  const seriesBy = useMemo(() => zoneSeries(scenes, sv, [...ZONE_ORDER, 'laguna']), [scenes, sv]);
  const series = (k: ZoneKey | 'laguna'): Point[] => seriesBy.get(k)!;
  const hist = useMemo(() => zoneHistory(scenes, ZONE_ORDER), [scenes]);
  const lights = useMemo(() => zoneLights(hist, scene, ZONE_ORDER), [hist, scene]);
  const centers = useMemo(() => sat && Object.fromEntries(ZONE_ORDER.map((k) => [k, zoneCenter(sat.zones[k].geometry)])) as Record<ZoneKey, [number, number]>, [sat]);

  // Encaja la laguna entera en la parte del mapa que no tapa el panel
  const overview = (duration = 1800) => {
    const m = ref.current?.getMap();
    if (!m) return;
    m.fitBounds([[-0.885, 37.632], [-0.715, 37.835]], {
      padding: 36, pitch: tilt ? 50 : 0, bearing: tilt ? -18 : 0, duration,
    });
  };

  const onLoad = () => overview(0);

  const focusZone = (k: ZoneKey) => {
    if (!sat) return;
    const same = zone === k;
    setZone(same ? null : k);
    const m = ref.current?.getMap();
    if (window.matchMedia('(max-width: 760px)').matches) setShowData(false);
    if (same) overview(1400);
    else m?.fitBounds(zoneBounds(sat.zones[k].geometry), { padding: 42, duration: 1400, maxZoom: 13 });
  };

  const step = (d: number) => { setPlaying(false); setIdx((i) => Math.min(scenes.length - 1, Math.max(0, i + d))); };
  // Semáforo de cada zona: valor de la imagen elegida frente a toda la historia de esa zona
  const zoneLight = (k: ZoneKey) => lights[k];

  const todayIso = new Date().toISOString().slice(0, 10);
  const rw = useMemo(() => (risk ? riskWindow(risk, todayIso) : null), [risk, todayIso]);
  const riskToday = rw?.today ?? null;
  const riskNext = rw?.next ?? [];
  const riskMonthly = useMemo<Point[]>(() => {
    if (!risk) return [];
    const m = new Map<string, number>();
    risk.filter((d) => !d.forecast).forEach((d) => {
      const k = d.date.slice(0, 7);
      m.set(k, Math.max(m.get(k) ?? 0, d.score));
    });
    return [...m.entries()].map(([k, v]) => [k, Math.round(v * 100)]);
  }, [risk]);

  const chlLast = ieo?.series.chl.at(-1);
  const oxyLast = ieo?.series.oxy_fondo.at(-1);
  const chlLight: Light = !ieo || !chlLast ? 'verde' : chlLast.mean <= ieo.thresholds.chl.bueno ? 'verde' : 'ambar';
  const oxyMin = oxyLast?.min ?? oxyLast?.mean;
  const oxyLight: Light = !ieo || oxyMin == null ? 'verde' : oxyMin < ieo.thresholds.oxy.anoxia ? 'rojo' : oxyMin < ieo.thresholds.oxy.hipoxia ? 'ambar' : 'verde';
  const flat = (pts: Point[], val: number): Point[] => pts.map((p) => [p[0], val]);

  const years = scenes.length ? `${scenes[0].date.slice(0, 4)}–${scenes.at(-1)!.date.slice(0, 4)}` : '—';

  return (
    <div className="mm" data-workspace={showData ? 'datos' : 'mapa'}>
      <header className="mm-header">
        <h1>Mar Menor</h1>
        <button className="back" onClick={onBack}><span aria-hidden>←</span> Mapa de España</button>
      </header>
      <nav className="workspace-nav" aria-label="Vistas del Mar Menor">
        <button aria-pressed={!showData} aria-controls="lagoon-map" onClick={() => setShowData(false)}>Mapa</button>
        <button aria-pressed={showData} aria-controls="lagoon-data" onClick={() => setShowData(true)}>Datos</button>
      </nav>
      <main className="mm-map" id="lagoon-map" aria-label="Mapa del Mar Menor">
      <MapGL ref={ref} initialViewState={VIEW} mapStyle={PNOA} style={{ position: 'absolute', inset: 0 }}
        onLoad={onLoad} maxPitch={70} locale={MAP_LOCALE} attributionControl={{ compact: true }}>
        <NavigationControl position="top-left" />
        {sat && scene && v !== 'none' && (
          <Source id="sat" type="image" url={satImage(scene.date, v)} coordinates={sat.corners as [[number, number], [number, number], [number, number], [number, number]]}>
            <Layer id="sat-layer" type="raster" paint={{ 'raster-opacity': 0.92, 'raster-fade-duration': 0, 'raster-resampling': 'linear' }} />
          </Source>
        )}
        <Source id="mm" type="geojson" data={geo}>
          <Layer id="mm-water" type="fill" filter={['==', ['get', 'kind'], 'lagoon']} paint={{ 'fill-color': '#0b2a3d', 'fill-opacity': v === 'none' ? 0.15 : 0 }} />
          <Layer id="mm-shore" type="line" filter={['==', ['get', 'kind'], 'shore']} paint={{ 'line-color': '#d9fffb', 'line-width': 1.2, 'line-opacity': 0.75 }} />
          <Layer id="mm-islands" type="line" filter={['==', ['get', 'kind'], 'island']} paint={{ 'line-color': '#d9fffb', 'line-width': 1, 'line-opacity': 0.6 }} />
        </Source>
        {zonesFC && (
          <Source id="zones" type="geojson" data={zonesFC}>
            <Layer id="zones-line" type="line" paint={{
              'line-color': ['case', ['==', ['get', 'key'], zone ?? ''], '#ffffff', 'rgba(255,255,255,0.55)'],
              'line-width': ['case', ['==', ['get', 'key'], zone ?? ''], 2.4, 1],
              'line-dasharray': [2, 2],
            }} />
          </Source>
        )}
        {sat && scene && ZONE_ORDER.map((k) => {
          const [lon, lat] = centers![k];
          const val = scene[sv][k];
          return (
            <Marker ref={markButtonContainer} key={k} longitude={lon} latitude={lat} anchor="center">
              <button className={`zone-chip l-${zoneLight(k).light}`} aria-pressed={zone === k} aria-describedby={`zone-state-${k}`} onClick={(e) => { e.stopPropagation(); focusZone(k); }}>
                <i style={{ background: valColor(val) }} />
                <span>{sat.zones[k].name}</span>
                <span className="sr-only" id={`zone-state-${k}`}>{ZONE_STATUS[zoneLight(k).light]}</span>
                {v !== 'none' && <b>{fmt(val, info.dec)}</b>}
              </button>
            </Marker>
          );
        })}
      </MapGL>

        <div className="mm-controls">
          <button aria-pressed={tilt} onClick={() => {
            const next = !tilt;
            setTilt(next);
            ref.current?.getMap().easeTo({ pitch: next ? 50 : 0, bearing: next ? -18 : 0, duration: 700 });
          }}>Vista 3D</button>
          <button onClick={() => { setZone(null); overview(600); }}>Vista general</button>
        </div>
      </main>

      <aside className="mm-panel" id="lagoon-data" aria-label="Datos del Mar Menor">

        <div className="mm-stats">
          <div><b>{area ? fmt(area, 0) : '≈135'}</b><span>km² de laguna</span></div>
          <div><b>≤7</b><span>m de profundidad máx.</span></div>
          <div><b>{scenes.length || '—'}</b><span>imágenes sin nubes ({years})</span></div>
          <div><b>{sat?.resolution_m ?? 20}</b><span>m por píxel</span></div>
        </div>

        <nav className="mm-tabs" aria-label="Datos del Mar Menor">
          {([['estado', 'Estado ahora'], ['satelite', 'Satélite'], ['agua', 'Medidas en el agua']] as [Tab, string][]).map(([t, l]) => (
            <button key={t} className={tab === t ? 'on' : ''} aria-pressed={tab === t} onClick={() => { setPlaying(false); setTab(t); }}>{l}</button>
          ))}
        </nav>

        {satErr && <div className="callout" role="status">No se pudieron cargar las imágenes de satélite.</div>}

        {tab === 'estado' && (
          <>
            <section className={`risk-card l-${riskToday ? RISK_LIGHT[riskLevel(riskToday.score)] : 'verde'}`}>
              <div className="rk-head">
                <span className="risk-title">Riesgo de falta de oxígeno · indicador experimental</span>
                {riskToday ? (
                  <>
                    <b className="rk-level">{riskLevel(riskToday.score)}</b>
                    <div className="rk-bar"><i style={{ width: `${Math.max(3, riskToday.score * 100)}%` }} /></div>
                    <span className="rk-date">{fmtDate(riskToday.date)} · {Math.round(riskToday.score * 100)} / 100</span>
                  </>
                ) : <span className="muted" role="status">{riskErr ? 'No hay estimación de riesgo disponible.' : 'Calculando con la meteorología…'}</span>}
              </div>
              {riskToday && (
                <ul className="rk-drivers">
                  <li><span>Mayor lluvia de 3 días (últimos 45 días)</span><b>{fmt(riskToday.rainEvent, 0, 'mm')}</b></li>
                  <li><span>Temperatura media (7 días)</span><b>{fmt(riskToday.temp7, 1, '°C')}</b></li>
                  <li><span>Viento medio (5 días)</span><b>{fmt(riskToday.wind5, 0, 'km/h')}</b></li>
                  <li><span>Clorofila-a (último dato IEO)</span><b>{fmt(riskToday.chl, 1, 'mg/m³')}</b></li>
                </ul>
              )}
              {riskNext.length > 0 && (
                <div className="rk-next">
                  <span>Próximos días (previsión)</span>
                  <div>
                    {riskNext.map((d) => (
                      <i key={d.date} className={`l-${RISK_LIGHT[riskLevel(d.score)]}`} title={`${fmtDate(d.date)}: ${riskLevel(d.score)} (${Math.round(d.score * 100)})`}>
                        <em>{Number(d.date.slice(8, 10))}</em>
                      </i>
                    ))}
                  </div>
                </div>
              )}
              <p className="rk-note">Combina lo que precedió a las mortandades de 2019 y 2021: lluvias torrenciales en el Campo de Cartagena, calor y calma, y mucho fitoplancton. Aplicado a 2016–2026 marca riesgo alto en ago.–oct. de 2019 y en agosto de 2021 (los episodios reales) y solo 3 días de falsa alarma (agosto de 2017). No es una predicción oficial.</p>
            </section>

            <section className="lights">
              <div className={`light l-${chlLight}`}>
                <span>Clorofila-a en el agua</span>
                <b>{fmt(chlLast?.mean, 1)} <small>mg/m³</small></b>
                <em>{chlLast ? `${chlLast.period} · ${chlLast.mean <= (ieo?.thresholds.chl.muy_bueno ?? 0) ? 'muy buen estado' : chlLast.mean <= (ieo?.thresholds.chl.bueno ?? 0) ? 'buen estado' : `por encima del límite de buen estado (${fmt(ieo?.thresholds.chl.bueno, 1)})`}` : '—'}</em>
              </div>
              <div className={`light l-${oxyLight}`}>
                <span>Oxígeno en el fondo (mínimo)</span>
                <b>{fmt(oxyMin, 1)} <small>mg/l</small></b>
                <em>{oxyLast ? `${oxyLast.period} · ${oxyLight === 'verde' ? 'sin hipoxia' : oxyLight === 'ambar' ? 'hipoxia' : 'anoxia'}` : '—'}</em>
              </div>
            </section>

            {sat && scene && (
              <section className="zones">
                <h3>Zonas según el satélite <small>Imagen del {fmtDate(scene.date)}, comparada con toda la historia de cada zona ({years})</small></h3>
                <ul>
                  {ZONE_ORDER.map((k) => {
                    const zl = zoneLight(k);
                    return (
                      <li key={k}><button className="zone-action" aria-pressed={zone === k} onClick={() => focusZone(k)}>
                        <i className={`dot l-${zl.light}`} />
                        <span className="zn">
                          <b>{sat.zones[k].name}</b>
                          <span className="zs">{ZONE_STATUS[zl.light]}</span>
                          {zone === k && <span className="zone-note">{ZONE_HINT[k]}</span>}
                        </span>
                        <span className="zv wide">
                          <small>Clorofila {fmt(scene.ndci[k], 2)}{zl.pc != null && ` · p${Math.round(zl.pc * 100)}`}</small>
                          <small>Turbidez {fmt(scene.turb[k], 1, 'FNU')}{zl.pt != null && ` · p${Math.round(zl.pt * 100)}`}</small>
                        </span>
                      </button></li>
                    );
                  })}
                </ul>
                <p className="src">pXX = percentil: qué parte de las imágenes de esa zona tuvo un valor igual o menor. Verde hasta p60, ámbar hasta p85 y rojo por encima. La fecha se cambia en la pestaña Satélite.</p>
              </section>
            )}
          </>
        )}

        {tab === 'satelite' && (
          <>
            <nav className="mm-tabs sub" aria-label="Capa del satélite">
              {(['ndci', 'turb', 'none'] as const).map((t) => (
                <button key={t} className={v === t ? 'on' : ''} aria-pressed={v === t} onClick={() => { setPlaying(false); setV(t); }}>{t === 'none' ? 'Sin capa' : VAR_INFO[t].label}</button>
              ))}
            </nav>

            {!scene && !satErr && <p className="muted" role="status">{sat ? 'No hay imágenes disponibles.' : 'Cargando imágenes de satélite…'}</p>}
            {scene && (
              <section className="sat-time">
                <div className="sat-date">
                  <b>{fmtDate(scene.date)}</b>
                  <span>Sentinel-2 · {fmt(scene.clear * 100, 0, '%')} de la laguna sin nubes</span>
                </div>
                <div className="sat-ctrl">
                  <button onClick={() => step(-1)} disabled={idx === 0} aria-label="Imagen anterior">‹</button>
                  <button className="play" disabled={v === 'none' || scenes.length < 2} onClick={() => setPlaying((p) => !p)}>{playing ? 'Pausar' : 'Reproducir'}</button>
                  <button onClick={() => step(1)} disabled={idx === scenes.length - 1} aria-label="Imagen siguiente">›</button>
                </div>
                <input type="range" min={0} max={scenes.length - 1} value={idx} onChange={(e) => { setPlaying(false); setIdx(Number(e.target.value)); }} aria-label="Fecha de la imagen" aria-valuetext={fmtDate(scene.date)} />
                <div className="sat-years"><span>{scenes[0].date.slice(0, 4)}</span><span>{scenes.at(-1)!.date.slice(0, 4)}</span></div>
              </section>
            )}

            {sat && v !== 'none' && (
              <section className="sat-legend">
                <div className="lg-title">{info.short}{info.unit && ` (${info.unit})`}</div>
                <div className="lg-bar" style={{ background: `linear-gradient(90deg, ${sat.stops[sv].join(',')})` }} />
                <div className="lg-ends">
                  <span>{info.low} · {fmt(sat.ranges[sv][0], info.dec)}</span>
                  <span>{fmt(sat.ranges[sv][1], info.dec)}{sv === 'turb' ? '+' : ''} · {info.high}</span>
                </div>
                <p className="muted">{info.what}</p>
              </section>
            )}

            {sat && scene && (
              <section className="zones">
                <h3>Por zonas <small>mediana de cada zona en esta imagen</small></h3>
                <ul>
                  {ZONE_ORDER.map((k) => {
                    const val = scene[sv][k];
                    const lag = scene[sv].laguna;
                    const diff = val != null && lag != null ? val - lag : null;
                    return (
                      <li key={k}><button className="zone-action spark-row" aria-pressed={zone === k} onClick={() => focusZone(k)}>
                        <i style={{ background: valColor(val) }} />
                        <span className="zn"><b>{sat.zones[k].name}</b></span>
                        <span className="zv">{fmt(val, info.dec)}<small>{diff == null ? '' : `${diff >= 0 ? '+' : ''}${fmt(diff, info.dec)} vs laguna`}</small></span>
                        <Sparkline points={series(k)} color="#5ee6d6" />
                      </button></li>
                    );
                  })}
                </ul>
              </section>
            )}

            {sat && scenes.length > 1 && (
              <section className="sat-chart">
                <h3>Toda la laguna, {years}</h3>
                <LineChart area decimals={info.dec} unit={info.unit} height={140}
                  series={[{ name: info.short, color: '#5ee6d6', points: series('laguna') }]} />
              </section>
            )}

            <div className="callout">
              <b>Cómo leerlo.</b> El problema de fondo del Mar Menor es el exceso de nutrientes que llega desde el Campo de Cartagena (por la Rambla del Albujón y por el acuífero). Si la clorofila y la turbidez suben, sobre todo tras lluvias fuertes, el fondo se queda sin luz y puede quedarse sin oxígeno, como en las mortandades de 2019 y 2021.
            </div>
            <p className="src"><b>Método.</b> {sat?.method.ndci} {sat?.method.turb} Se descartan los píxeles con nubes, sombras o que no son agua, y una franja de 150 m junto a la orilla, donde los bajos de arena falsean la señal. Son <b>estimaciones orientativas</b>: contrástalas con las medidas del IEO.{sat && <> Fuente: <a href={sat.source.url} target="_blank" rel="noreferrer">{sat.source.name}</a>.</>}</p>
          </>
        )}

        {tab === 'agua' && !ieo && <p className="muted" role="status">{riskErr ? 'No se pudieron cargar las medidas del IEO.' : 'Cargando medidas…'}</p>}

        {tab === 'agua' && ieo && (
          <>
            <p className="muted">{ieo.note} Cada punto es una estación del año.</p>
            <section>
              <h3>Clorofila-a a 4 m <small>mg/m³ · umbral del RD 817/2015</small></h3>
              <LineChart decimals={1} unit="mg/m³" height={150} series={[
                { name: 'Clorofila-a (media)', color: '#5fcf6b', points: toPts(ieo.series.chl, (p) => p.mean) },
                { name: 'Límite de buen estado (1,8)', color: '#ffcf7a', dashed: true, points: flat(toPts(ieo.series.chl, (p) => p.mean), ieo.thresholds.chl.bueno) },
              ]} />
            </section>
            <section>
              <h3>Oxígeno disuelto en el fondo <small>mg/l · mínimo de cada estación del año</small></h3>
              <LineChart decimals={1} unit="mg/l" height={150} series={[
                { name: 'Mínimo en el fondo', color: '#7ab8ff', points: toPts(ieo.series.oxy_fondo, (p) => p.min) },
                { name: 'Hipoxia (< 4)', color: '#ffcf7a', dashed: true, points: flat(toPts(ieo.series.oxy_fondo, (p) => p.min), ieo.thresholds.oxy.hipoxia) },
                { name: 'Anoxia (< 2)', color: '#ff7a6f', dashed: true, points: flat(toPts(ieo.series.oxy_fondo, (p) => p.min), ieo.thresholds.oxy.anoxia) },
              ]} />
            </section>
            <section>
              <h3>Temperatura del agua en el fondo <small>°C · media de cada estación del año</small></h3>
              <LineChart decimals={1} unit="°C" height={130} series={[{ name: 'Temperatura fondo', color: '#ff9f6b', points: toPts(ieo.series.temp_fondo, (p) => p.mean) }]} />
            </section>
            {riskMonthly.length > 0 && (
              <section>
                <h3>Indicador de riesgo, 2016–hoy <small>máximo de cada mes (0–100) · alto desde 60</small></h3>
                <LineChart area decimals={0} height={130} series={[
                  { name: 'Riesgo', color: '#ff8f6b', points: riskMonthly },
                  { name: 'Umbral alto', color: '#ff7a6f', dashed: true, points: flat(riskMonthly, 60) },
                ]} />
                <p className="src">Comprobación con episodios reales: la DANA del 12–13 de septiembre de 2019 (unos 220 mm en tres días) mantiene el riesgo alto hasta la anoxia y mortandad del 12 de octubre (en agosto de 2019 el IEO ya midió hipoxia en el fondo, 0,6 mg/l). En agosto de 2021, calor y calma con 8,4 mg/m³ de clorofila-a coinciden con la segunda mortandad. Los veranos de 2023–2025, igual de calurosos pero con poca clorofila, quedan en riesgo bajo. Falsa alarma: 3 días de agosto de 2017, sin mortandad. Ojo: para el histórico se usa la clorofila medida en esa misma estación del año, que en tiempo real se conoce con retraso.</p>
              </section>
            )}
            <p className="src">
              Fuente: <a href={ieo.source.url} target="_blank" rel="noreferrer">{ieo.source.name}</a>. {ieo.thresholds.chl.source}. <a href={ieo.thresholds.oxy.url} target="_blank" rel="noreferrer">{ieo.thresholds.oxy.source}</a>. Meteorología: <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a> (reanálisis ERA5 y previsión).
            </p>
          </>
        )}
      </aside>


    </div>
  );
}
