import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FeatureCollection } from 'geojson';
import { AENA_SOURCE, AIRPORTS, GROUPS, PORTS, loadAll, type Indicator, type Point } from './data';
import { ALL_OFF, FOREST_OFF, MapView, PLANT_COLORS, ROAD_CLASSES, VOLTAGE_STOPS, type Choropleth, type InfraLayers } from './MapView';
import { MarMenor } from './MarMenor';
import { MenuSection, Toggle } from './ui';
import { ForestLegend, ForestMenu, ForestPanel, FOREST_DEFAULT, type ForestState } from './Forest';
import { firesGeo, useFirms } from './fires';
import { AguaLegend, AguaMenu, AguaPanel, WATER_DEFAULT, embalsesGeo, focusFor, loadEmbalses, type ColorBy, type EmbalsesData, type WaterLayers, type WaterMapProps } from './Agua';
import { LineChart, RAMP, Sparkline, fmt } from './charts';
import { POLL_MS, useRenfeLive } from './trains';
import { DGT_POLL_MS, INC_CATS, incidentsGeo, useDgt, type IncCat } from './dgt';

type Loaded = Awaited<ReturnType<typeof loadAll>>;
type Section = 'economia' | 'infra' | 'energia' | 'bosques' | 'agua' | 'mar-menor';

const MOB_COLORS: Record<string, string> = {
  'Alta velocidad': '#ff6fa3', 'Tren larga distancia': '#ffb454', 'Tren media distancia': '#ffd98a',
  'Cercanías tren': '#5ee6d6', 'Metro': '#7aa7ff', 'Avión (interior)': '#a08cff', 'Barco': '#4fd1e8',
  'Autobús urbano': '#9aa6bf', 'Autobús interurbano': '#c3cbe0',
};

const PRESETS: { id: string; label: string; icon: string; layers: Partial<InfraLayers> }[] = [
  { id: 'trenes', label: 'Solo trenes', icon: '🚆', layers: { hsr: true, railNet: true, transit: true, liveC: true, liveLD: true } },
  { id: 'carreteras', label: 'Solo carreteras', icon: '🛣️', layers: { traffic: true, motorway: true, trunk: true, primary: true, secondary: true, tertiary: true, minor: true, track: true } },
  { id: 'aire-mar', label: 'Aeropuertos y puertos', icon: '✈️', layers: { airports: true, ports: true } },
  { id: 'electrica', label: 'Red eléctrica', icon: '⚡', layers: { powerLines: true, substations: true, plants: true } },
  { id: 'todo', label: 'Todo junto', icon: '🗺️', layers: { hsr: true, railNet: true, motorway: true, trunk: true, primary: true, airports: true, ports: true, powerLines: true, liveLD: true } },
];

function latest(series: Record<string, Point[]>) {
  const vals: Record<string, number> = {};
  let period = '';
  for (const [c, pts] of Object.entries(series)) {
    const p = pts.at(-1);
    if (p) { vals[c] = p[1]; if (c !== 'ES' && p[0] > period) period = p[0]; }
  }
  return { vals, period };
}
function rangeOf(vals: Record<string, number>): [number, number] {
  const v = Object.entries(vals).filter(([c]) => !['ES', '18', '19'].includes(c)).map(([, x]) => x);
  return v.length ? [Math.min(...v), Math.max(...v)] : [0, 1];
}

function useSection(): [Section, (s: Section) => void] {
  const read = () => {
    const h = location.hash.slice(1);
    return (['economia', 'infra', 'energia', 'bosques', 'agua', 'mar-menor'].includes(h) ? h : 'infra') as Section;
  };
  const [s, setS] = useState<Section>(read);
  useEffect(() => {
    const f = () => setS(read());
    addEventListener('hashchange', f);
    return () => removeEventListener('hashchange', f);
  }, []);
  return [s, (x) => { location.hash = x; }];
}

export default function App() {
  const [data, setData] = useState<Loaded | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [section, setSection] = useSection();
  const [indId, setIndId] = useState('pibpc');
  const [infraColor, setInfraColor] = useState<string>('none');
  const [energyColor, setEnergyColor] = useState<string>('renov');
  const [sel, setSel] = useState<string | null>(null);
  const [layers, setLayers] = useState<InfraLayers>({ ...ALL_OFF, ...PRESETS[0].layers });
  const [preset, setPreset] = useState<string | null>('trenes');
  const [mobSel, setMobSel] = useState<string[]>(['Alta velocidad', 'Tren larga distancia', 'Avión (interior)']);

  useEffect(() => { loadAll().then(setData).catch((e) => setErr(String(e))); }, []);

  // En Energía la red eléctrica se ve siempre; en Economía el mapa va limpio.
  const effLayers = useMemo<InfraLayers>(() => {
    if (section === 'economia') return { ...ALL_OFF, places: false };
    if (section === 'energia') return { ...ALL_OFF, powerLines: true, substations: true, plants: true };
    if (section === 'bosques') return { ...ALL_OFF, places: layers.places };
    if (section === 'agua') return { ...ALL_OFF, places: layers.places };
    return layers;
  }, [section, layers]);
  // Agua: embalses (MITECO) se cargan aparte para no frenar el arranque
  const [emb, setEmb] = useState<EmbalsesData | null>(null);
  useEffect(() => { if (section === 'agua' && !emb) loadEmbalses().then(setEmb); }, [section, emb]);
  const [wLayers, setWLayers] = useState<WaterLayers>(WATER_DEFAULT);
  const [colorBy, setColorBy] = useState<ColorBy>('pct');
  const [cuenca, setCuenca] = useState<string | null>(null);
  const [embSel, setEmbSel] = useState<string | null>(null);
  const embPoints = useMemo(() => emb ? embalsesGeo(emb, colorBy, cuenca) : null, [emb, colorBy, cuenca]);
  const waterFocus = useMemo(() => focusFor(emb, embSel, cuenca), [emb, embSel, cuenca]);
  const waterView = useMemo<WaterMapProps | null>(() => section !== 'agua' || !embPoints ? null : {
    layers: wLayers, points: embPoints, selected: embSel, focus: waterFocus, onPick: (id) => setEmbSel((s) => (s === id ? null : id)),
  }, [section, wLayers, embPoints, embSel, waterFocus]);
  const live = useRenfeLive(section === 'infra' && (layers.liveC || layers.liveLD));
  const dgt = useDgt(section === 'infra' && layers.traffic);
  const [incOn, setIncOn] = useState<Record<IncCat, boolean>>({ retencion: true, accidente: true, corte: true, meteo: true, obstaculo: true, obras: true, otros: false });
  const [forest, setForest] = useState<ForestState>(FOREST_DEFAULT);
  const firms = useFirms(section === 'bosques' && forest.fires);
  const fireFc = useMemo(() => firesGeo(firms.fires, forest.fireHours), [firms.fires, forest.fireHours]);
  const forestView = useMemo(() => section !== 'bosques' ? FOREST_OFF : {
    fuel: forest.fuel, fwi: forest.fwi ? forest.fwiDate : null, burnt: forest.burnt ? forest.burntYear : null, fires: forest.fires ? fireFc : null,
  }, [section, forest, fireFc]);
  const incGeo = useMemo(() => (dgt.items.length ? incidentsGeo(dgt.items, incOn) : null), [dgt.items, incOn]);

  const names = useMemo(() => Object.fromEntries((data?.ine.ccaa ?? []).map((c) => [c.code, c.name])), [data]);

  const econInd = data?.ine.indicators.find((i) => i.id === indId);
  const infraInd = data?.ine.indicators.find((i) => i.id === infraColor);

  const choropleth = useMemo<Choropleth | null>(() => {
    if (!data) return null;
    let series: Record<string, Point[]> | undefined, decimals = 1, unit = '';
    if (section === 'economia' && econInd) ({ series } = econInd), decimals = econInd.decimals, unit = econInd.unit;
    if (section === 'infra' && infraInd) ({ series } = infraInd), decimals = infraInd.decimals, unit = infraInd.unit;
    if (section === 'energia' && data.ree && energyColor !== 'none') {
      series = energyColor === 'renov' ? data.ree.renewableShare : data.ree.generation;
      decimals = energyColor === 'renov' ? 1 : 0; unit = energyColor === 'renov' ? '%' : 'GWh';
    }
    if (!series) return null;
    const { vals } = latest(series);
    return { values: vals, range: rangeOf(vals), decimals, unit, names };
  }, [data, section, econInd, infraInd, energyColor, names]);

  const toggle = useCallback((k: keyof InfraLayers) => { setPreset(null); setLayers((l) => ({ ...l, [k]: !l[k] })); }, []);
  const applyPreset = (id: string) => { const p = PRESETS.find((x) => x.id === id)!; setPreset(id); setLayers({ ...ALL_OFF, places: layers.places, ...p.layers }); };

  if (err) return <div className="splash">No se pudieron cargar los datos: {err}</div>;
  if (!data) return <div className="splash"><div className="loader" />Cargando datos del INE…</div>;

  if (section === 'mar-menor') {
    return <MarMenor geo={data.marmenor as FeatureCollection} onBack={() => setSection('infra')} />;
  }

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden><circle cx="16" cy="16" r="14" fill="none" stroke="#5cc8a8" strokeWidth="2" /><path d="M5 19 L12 12 L18 17 L27 9" stroke="#ff6fa3" strokeWidth="2.4" fill="none" strokeLinecap="round" /><circle cx="12" cy="12" r="2.2" fill="#ffcf7a" /><circle cx="18" cy="17" r="2.2" fill="#ffcf7a" /></svg>
          <div><b>España en Red</b><span>Infraestructuras, energía y economía</span></div>
        </div>
        <nav className="sections">
          {([['infra', 'Infraestructuras'], ['energia', 'Energía'], ['economia', 'Economía'], ['bosques', 'Bosques e incendios'], ['agua', 'Agua']] as [Section, string][]).map(([s, l]) => (
            <button key={s} className={`tab ${section === s ? 'on' : ''}`} onClick={() => { setSel(null); setSection(s); }}>{l}</button>
          ))}
          <button className="tab mm-tab" onClick={() => setSection('mar-menor')}><span className="dot" />Mar Menor</button>
        </nav>
        {section === 'infra' && (
          <div className="presets">
            {PRESETS.map((p) => (
              <button key={p.id} className={preset === p.id ? 'on' : ''} onClick={() => applyPreset(p.id)}><span>{p.icon}</span>{p.label}</button>
            ))}
            <button onClick={() => setSection('agua')}><span>💧</span>Ríos y embalses</button>
          </div>
        )}
      </header>

      <aside className="side">
        {section === 'infra' && <InfraMenu layers={layers} toggle={toggle} infraColor={infraColor} setInfraColor={setInfraColor} inds={data.ine.indicators.filter((i) => i.group === 'infraestructura')} live={live} dgt={dgt} incOn={incOn} setIncOn={setIncOn} />}
        {section === 'economia' && <EconMenu inds={data.ine.indicators.filter((i) => i.group !== 'infraestructura')} indId={indId} setIndId={setIndId} />}
        {section === 'energia' && <EnergyMenu color={energyColor} setColor={setEnergyColor} hasRee={!!data.ree} />}
        {section === 'bosques' && <ForestMenu st={forest} set={setForest} firms={firms} nFires={fireFc.features.length} />}
        {section === 'agua' && <AguaMenu layers={wLayers} setLayers={setWLayers} colorBy={colorBy} setColorBy={setColorBy} cuenca={cuenca} setCuenca={(c) => { setEmbSel(null); setCuenca(c); }} data={emb} />}
      </aside>

      <main className="center">
        <MapView ccaaGeo={data.ccaaGeo} hsr={data.hsr} mask={data.mask} choropleth={choropleth} layers={effLayers}
          trains={live.trains} incidents={incGeo} forest={forestView} water={waterView} selected={sel} onSelect={setSel} onOpenMarMenor={() => setSection('mar-menor')} />
        {choropleth && (
          <div className="legend">
            <div className="legend-title">{section === 'economia' ? econInd?.label : section === 'infra' ? infraInd?.label : energyColor === 'renov' ? `Generación renovable ${data.ree?.year}` : `Generación eléctrica ${data.ree?.year}`} <span>({choropleth.unit})</span></div>
            <div className="legend-bar" style={{ background: `linear-gradient(90deg, ${RAMP.join(',')})` }} />
            <div className="legend-ticks"><span>{fmt(choropleth.range[0], choropleth.decimals)}</span><span>{fmt(choropleth.range[1], choropleth.decimals)}</span></div>
          </div>
        )}
        {section === 'infra' && <InfraLegend layers={layers} />}
        {section === 'infra' && layers.powerLines && <PowerLegend />}
        {section === 'energia' && <PowerLegend />}
        {section === 'bosques' && <ForestLegend st={forest} />}
        {section === 'agua' && wLayers.embalses && <AguaLegend colorBy={colorBy} />}
      </main>

      <aside className="panel">
        {section === 'economia' && econInd && (sel
          ? <RegionPanel code={sel} name={names[sel]} inds={data.ine.indicators.filter((i) => i.group !== 'infraestructura')} current={econInd} onClose={() => setSel(null)} onPick={setIndId} />
          : <RankingCard ind={econInd} names={names} onSel={setSel} />)}
        {section === 'infra' && <InfraPanel data={data} layers={layers} live={live} dgt={dgt} incOn={incOn} names={names} mobSel={mobSel} setMobSel={setMobSel} onSel={setSel} sel={sel} />}
        {section === 'energia' && <EnergyPanel data={data} names={names} sel={sel} onSel={setSel} />}
        {section === 'bosques' && <ForestPanel st={forest} firms={firms} fires={fireFc} ccaaGeo={data.ccaaGeo} names={names} />}
        {section === 'agua' && <AguaPanel data={emb} cuenca={cuenca} setCuenca={(c) => { setEmbSel(null); setCuenca(c); }} selected={embSel} setSelected={setEmbSel} />}
        <button className="mm-cta" onClick={() => setSection('mar-menor')}>
          <span className="eyebrow">Especial</span><b>Mar Menor</b>
          <span>Calidad del agua por satélite, zona a zona, y cámaras en directo →</span>
        </button>
      </aside>
    </div>
  );
}

// =========================== Menús laterales ===========================

function InfraMenu({ layers: L, toggle, infraColor, setInfraColor, inds, live, dgt, incOn, setIncOn }: {
  layers: InfraLayers; toggle: (k: keyof InfraLayers) => void; infraColor: string; setInfraColor: (s: string) => void; inds: Indicator[];
  live: ReturnType<typeof useRenfeLive>; dgt: ReturnType<typeof useDgt>;
  incOn: Record<IncCat, boolean>; setIncOn: (f: (s: Record<IncCat, boolean>) => Record<IncCat, boolean>) => void;
}) {
  const count = (c: IncCat) => dgt.items.filter((i) => i.cat === c).length;
  const nC = live.trains.filter((t) => t.kind === 'C').length, nLD = live.trains.filter((t) => t.kind === 'LD').length;
  return (
    <>
      <MenuSection title="Ferrocarril" icon="🚆">
        <Toggle on={L.liveLD} onClick={() => toggle('liveLD')} color="#ff6fa3" label="Trenes en circulación · LD, MD y AV" hint={L.liveLD ? `${nLD} trenes ahora mismo` : 'Tiempo real (Renfe)'} />
        <Toggle on={L.liveC} onClick={() => toggle('liveC')} color="#5ee6d6" label="Trenes en circulación · Cercanías" hint={L.liveC ? `${nC} trenes ahora mismo` : 'Tiempo real (Renfe)'} />
        <Toggle on={L.hsr} onClick={() => toggle('hsr')} color="#ff6fa3" label="Líneas de alta velocidad" />
        <Toggle on={L.railNet} onClick={() => toggle('railNet')} color="#cfd8ea" dashed label="Red ferroviaria completa" hint="Convencional, ancho métrico" />
        <Toggle on={L.transit} onClick={() => toggle('transit')} color="#7aa7ff" label="Metro, metro ligero y tranvía" hint="Madrid, Barcelona, Bilbao, Valencia, Sevilla… con su color de línea" />
      </MenuSection>
      <MenuSection title="Carreteras" icon="🛣️">
        <Toggle on={L.traffic} onClick={() => toggle('traffic')} color="#ff2d55" label="Tráfico e incidencias en tiempo real"
          hint={L.traffic ? (dgt.error ? 'Sin conexión con la DGT' : dgt.items.length ? `${dgt.items.length} incidencias activas (DGT)` : 'Cargando DGT…') : 'DGT: retenciones, accidentes, cortes, obras'} />
        {L.traffic && (
          <div className="inc-cats">
            {(Object.keys(INC_CATS) as IncCat[]).map((c) => (
              <button key={c} className={incOn[c] ? 'on' : ''} style={{ ['--c' as string]: INC_CATS[c].color }} onClick={() => setIncOn((st) => ({ ...st, [c]: !st[c] }))}>
                <i />{INC_CATS[c].label}<b>{count(c)}</b>
              </button>
            ))}
          </div>
        )}
        {ROAD_CLASSES.map((r) => (
          <Toggle key={r.key} on={L[r.key]} onClick={() => toggle(r.key)} color={r.color} label={r.label} hint={r.fromZoom > 6 ? `Aparece desde zoom ${r.fromZoom}` : undefined} />
        ))}
        <p className="note">Red viaria completa de OpenStreetMap: al acercarte aparecen todas las carreteras, calles y pistas.</p>
      </MenuSection>
      <MenuSection title="Aeropuertos y puertos" icon="✈️">
        <Toggle on={L.airports} onClick={() => toggle('airports')} color="#8f7bff" label="Aeropuertos de Aena" hint="Tamaño = pasajeros 2025" />
        <Toggle on={L.ports} onClick={() => toggle('ports')} color="#2b7de9" label="Puertos del Estado" />
      </MenuSection>
      <MenuSection title="Red eléctrica" icon="⚡" defaultOpen={false}>
        <Toggle on={L.powerLines} onClick={() => toggle('powerLines')} color="#f72585" label="Líneas de alta tensión" />
        <Toggle on={L.substations} onClick={() => toggle('substations')} color="#ffbe0b" label="Subestaciones" />
        <Toggle on={L.plants} onClick={() => toggle('plants')} color="#ffb703" label="Centrales de generación" />
      </MenuSection>
      <MenuSection title="Comparar comunidades" icon="📊" defaultOpen={false}>
        <button className={`ind ${infraColor === 'none' ? 'on' : ''}`} onClick={() => setInfraColor('none')}>Sin colorear</button>
        {inds.map((i) => <button key={i.id} className={`ind ${infraColor === i.id ? 'on' : ''}`} onClick={() => setInfraColor(i.id)}>{i.label}<small>{i.unit}</small></button>)}
      </MenuSection>
      <MenuSection title="Mapa" icon="🧭" defaultOpen={false}>
        <Toggle on={L.places} onClick={() => toggle('places')} color="#c9d3e6" label="Nombres de ciudades" />
      </MenuSection>
    </>
  );
}

function EconMenu({ inds, indId, setIndId }: { inds: Indicator[]; indId: string; setIndId: (s: string) => void }) {
  return (
    <>
      {Object.entries(GROUPS).filter(([g]) => g !== 'infraestructura').map(([g, title]) => {
        const list = inds.filter((i) => i.group === g);
        if (!list.length) return null;
        const icon = { economia: '💶', empleo: '👷', sociedad: '👥', precios: '🏷️', vivienda: '🏠', turismo: '🏖️' }[g] ?? '•';
        return (
          <MenuSection key={g} title={title} icon={icon}>
            {list.map((i) => (
              <button key={i.id} className={`ind ${i.id === indId ? 'on' : ''}`} onClick={() => setIndId(i.id)}>{i.label}<small>{i.unit}</small></button>
            ))}
          </MenuSection>
        );
      })}
    </>
  );
}

function EnergyMenu({ color, setColor, hasRee }: { color: string; setColor: (s: string) => void; hasRee: boolean }) {
  return (
    <>
      <MenuSection title="Colorear comunidades" icon="📊">
        {!hasRee && <p className="note">Los datos por comunidad de Red Eléctrica aún no están descargados (ejecuta pipeline/build_ree.py).</p>}
        {([['renov', 'Cuota renovable', '%'], ['gen', 'Generación eléctrica', 'GWh'], ['none', 'Sin colorear', '']] as const).map(([id, l, u]) => (
          <button key={id} className={`ind ${color === id ? 'on' : ''}`} onClick={() => setColor(id)}>{l}<small>{u}</small></button>
        ))}
      </MenuSection>
      <MenuSection title="Qué se ve en el mapa" icon="⚡">
        <p className="note">Líneas de transporte y distribución por tensión, subestaciones y centrales de generación (tamaño = potencia) según OpenStreetMap vía OpenInfraMap. Pasa el ratón por encima para ver el detalle.</p>
      </MenuSection>
    </>
  );
}

// =========================== Leyendas ===========================

function InfraLegend({ layers: L }: { layers: InfraLayers }) {
  const items: [string, string, boolean?][] = [];
  if (L.traffic) items.push([INC_CATS.retencion.color, 'Retención (DGT)', true], [INC_CATS.accidente.color, 'Accidente', true], [INC_CATS.corte.color, 'Corte', true], [INC_CATS.obras.color, 'Obras', true]);
  if (L.liveLD) items.push(['#ff6fa3', 'Tren LD/MD/AV en circulación', true]);
  if (L.liveC) items.push(['#5ee6d6', 'Tren de Cercanías en circulación', true]);
  if (L.hsr) items.push(['#ff6fa3', 'Alta velocidad']);
  if (L.railNet) items.push(['#cfd8ea', 'Ferrocarril']);
  if (L.transit) items.push(['#7aa7ff', 'Metro / tranvía']);
  ROAD_CLASSES.forEach((r) => { if (L[r.key]) items.push([r.color, r.label]); });
  if (L.airports) items.push(['#8f7bff', 'Aeropuerto', true]);
  if (L.ports) items.push(['#2b7de9', 'Puerto', true]);
  if (L.powerLines) items.push(['#f72585', 'Alta tensión']);
  if (!items.length) return null;
  return (
    <div className="map-legend">
      {items.map(([c, l, dot]) => <span key={l}><i className={dot ? 'dot' : ''} style={{ background: c }} />{l}</span>)}
    </div>
  );
}

function PowerLegend() {
  return (
    <div className="map-legend">
      <b>Tensión</b>
      {VOLTAGE_STOPS.map(([, c, l]) => <span key={l}><i style={{ background: c }} />{l}</span>)}
      <b>Centrales</b>
      {[['solar', 'Solar'], ['wind', 'Eólica'], ['hydro', 'Hidráulica'], ['nuclear', 'Nuclear'], ['gas', 'Gas']].map(([k, l]) => <span key={k}><i className="dot" style={{ background: PLANT_COLORS[k] }} />{l}</span>)}
    </div>
  );
}

// =========================== Paneles derechos ===========================

function RankingCard({ ind, names, onSel, title }: { ind: Indicator; names: Record<string, string>; onSel: (c: string) => void; title?: string }) {
  const { vals } = latest(ind.series);
  const ranking = Object.entries(vals).filter(([c]) => c !== 'ES').sort((a, b) => b[1] - a[1]);
  const max = Math.max(...ranking.map((r) => r[1]), 0), min = Math.min(0, ...ranking.map((r) => r[1]));
  return (
    <section className="card">
      <div className="card-head"><h2>{title ?? ind.label}</h2><span className="unit">{ind.unit}</span></div>
      {vals.ES != null && <div className="kpi">España: <b>{fmt(vals.ES, ind.decimals, ind.unit)}</b> <small>{ind.series.ES?.at(-1)?.[0]}</small></div>}
      {ind.note && <p className="muted">{ind.note}</p>}
      <ol className="rank">
        {ranking.map(([c, v], i) => (
          <li key={c} onClick={() => onSel(c)} className={c === '14' ? 'murcia' : ''}>
            <span className="pos">{i + 1}</span><span className="nm">{names[c]}</span>
            <span className="bar"><i style={{ width: `${Math.max(2, ((v - min) / (max - min || 1)) * 100)}%` }} /></span>
            <span className="val">{fmt(v, ind.decimals)}</span>
          </li>
        ))}
      </ol>
      <p className="src">Fuente: <a href={ind.source.url} target="_blank" rel="noreferrer">{ind.source.name}</a></p>
    </section>
  );
}

function InfraPanel({ data, layers: L, live, dgt, incOn, names, mobSel, setMobSel, onSel, sel }: {
  data: Loaded; layers: InfraLayers; live: ReturnType<typeof useRenfeLive>; dgt: ReturnType<typeof useDgt>; incOn: Record<IncCat, boolean>; names: Record<string, string>;
  mobSel: string[]; setMobSel: (f: (s: string[]) => string[]) => void; onSel: (c: string | null) => void; sel: string | null;
}) {
  const ind = (id: string) => data.ine.indicators.find((i) => i.id === id)!;
  const rail = L.hsr || L.railNet || L.liveC || L.liveLD || L.transit;
  const roads = ROAD_CLASSES.some((r) => L[r.key]);
  const lines = useMemo(() => {
    const m = new Map<string, number>();
    live.trains.filter((t) => t.kind === 'C').forEach((t) => m.set(t.line, (m.get(t.line) ?? 0) + 1));
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  }, [live.trains]);
  const nC = live.trains.filter((t) => t.kind === 'C').length, nLD = live.trains.filter((t) => t.kind === 'LD').length;
  const moving = live.trains.filter((t) => t.status === 'IN_TRANSIT_TO').length;

  return (
    <>
      {sel && (
        <section className="card region">
          <div className="card-head"><h2>{names[sel]}</h2><button className="x" onClick={() => onSel(null)}>×</button></div>
          <div className="kpis">
            {data.ine.indicators.filter((i) => i.group === 'infraestructura').map((i) => (
              <div key={i.id} className="kpi-row static"><span className="kl">{i.label}</span><span /><span className="kv">{fmt(i.series[sel]?.at(-1)?.[1], i.decimals, i.unit)}</span><span /></div>
            ))}
          </div>
          {sel === '14' && <button className="mm-mini" onClick={() => { location.hash = 'mar-menor'; }}>✦ Ver el especial del Mar Menor →</button>}
        </section>
      )}
      {L.traffic && <TrafficCard dgt={dgt} incOn={incOn} />}
      {(L.liveC || L.liveLD) && (
        <section className="card live">
          <div className="card-head"><h2><span className="live-dot" />Trenes en tiempo real</h2><span className="unit">{live.updated ? `act. ${live.updated.toLocaleTimeString('es-ES')}` : 'conectando…'}</span></div>
          {live.error && <p className="muted warn">No se pudo leer el feed de Renfe: {live.error}</p>}
          <div className="big-kpis">
            <div><b>{fmt(nLD + nC, 0)}</b><span>trenes ahora</span></div>
            <div><b style={{ color: '#ff6fa3' }}>{fmt(nLD, 0)}</b><span>larga/media dist. y AV</span></div>
            <div><b style={{ color: '#5ee6d6' }}>{fmt(nC, 0)}</b><span>Cercanías</span></div>
            <div><b>{fmt(moving, 0)}</b><span>en marcha</span></div>
          </div>
          {lines.length > 0 && <>
            <h3 className="sub">Cercanías: trenes por línea</h3>
            <div className="line-chips">{lines.map(([l, n]) => <span key={l}><b>{l}</b>{n}</span>)}</div>
          </>}
          <p className="src">Posiciones GTFS-RT de <a href="https://data.renfe.com/" target="_blank" rel="noreferrer">Renfe (datos abiertos)</a>, refresco cada {POLL_MS / 1000} s; el movimiento entre lecturas se interpola.</p>
        </section>
      )}
      {(L.powerLines || L.plants || L.substations) && (
        <section className="card">
          <div className="card-head"><h2>Red eléctrica</h2><span className="unit">{data.ree?.year ?? ''}</span></div>
          <p className="muted">Líneas de transporte (220 y 400 kV de Red Eléctrica) y distribución, subestaciones y centrales según OpenStreetMap. Pasa el ratón por una central para ver su potencia.</p>
          {data.ree && <div className="kpi">Generación en España: <b>{fmt(data.ree.generation.ES?.at(-1)?.[1], 0, 'GWh')}</b> · renovable <b>{fmt(data.ree.renewableShare.ES?.at(-1)?.[1], 1, '%')}</b></div>}
          <button className="mm-mini" onClick={() => { location.hash = 'energia'; }}>⚡ Ver la sección Energía (demanda en directo y mix por comunidad) →</button>
        </section>
      )}
      {rail && <RankingCard ind={ind('hsr_dens')} names={names} onSel={onSel} title="Densidad de alta velocidad" />}
      {roads && <RankingCard ind={ind('mw_dens')} names={names} onSel={onSel} title="Densidad de autovías" />}
      {L.airports && (
        <section className="card">
          <div className="card-head"><h2>Aeropuertos con más pasajeros</h2><span className="unit">2025</span></div>
          <ol className="rank">
            {AIRPORTS.filter((a) => a.pax).map((a, i) => (
              <li key={a.iata}>
                <span className="pos">{i + 1}</span><span className="nm">{a.name} <small>{a.iata}</small></span>
                <span className="bar ap"><i style={{ width: `${(a.pax! / 68179054) * 100}%` }} /></span>
                <span className="val">{fmt(a.pax! / 1e6, 1)} M <small className="up">+{fmt(a.change, 1)}%</small></span>
              </li>
            ))}
          </ol>
          <p className="src">Red Aena en España: 321,6 M pasajeros en 2025 (+3,9 %). Fuente: <a href={AENA_SOURCE.url} target="_blank" rel="noreferrer">Aena</a></p>
        </section>
      )}
      {L.ports && !L.airports && (
        <section className="card"><div className="card-head"><h2>Puertos del Estado</h2><span className="unit">{PORTS.length} autoridades</span></div>
          <p className="muted">Puertos de interés general gestionados por las Autoridades Portuarias. Algeciras y Valencia son los mayores del país por tráfico.</p></section>
      )}
      <section className="card">
        <div className="card-head"><h2>Viajeros por modo de transporte</h2><span className="unit">{data.ine.mobility.unit}</span></div>
        <div className="chips">
          {Object.keys(data.ine.mobility.series).map((k) => (
            <button key={k} className={mobSel.includes(k) ? 'on' : ''} style={{ ['--c' as string]: MOB_COLORS[k] ?? '#fff' }}
              onClick={() => setMobSel((s) => s.includes(k) ? s.filter((x) => x !== k) : [...s, k])}>{k}</button>
          ))}
        </div>
        <LineChart decimals={0} unit="mil" height={170} series={mobSel.map((k) => ({ name: k, color: MOB_COLORS[k] ?? '#fff', points: data.ine.mobility.series[k]?.slice(-72) ?? [] }))} />
        <p className="src">Fuente: <a href={data.ine.mobility.source.url} target="_blank" rel="noreferrer">{data.ine.mobility.source.name}</a></p>
      </section>
    </>
  );
}

function TrafficCard({ dgt, incOn }: { dgt: ReturnType<typeof useDgt>; incOn: Record<IncCat, boolean> }) {
  const byCat = (Object.keys(INC_CATS) as IncCat[]).map((c) => [c, dgt.items.filter((i) => i.cat === c).length] as const);
  const byCcaa = useMemo(() => {
    const m = new Map<string, number>();
    dgt.items.filter((i) => i.cat !== 'obras' && i.cat !== 'otros').forEach((i) => m.set(i.ccaa || '—', (m.get(i.ccaa || '—') ?? 0) + 1));
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  }, [dgt.items]);
  const hot = dgt.items.filter((i) => (i.cat === 'retencion' || i.cat === 'accidente' || i.cat === 'corte') && incOn[i.cat])
    .sort((a, b) => b.since.localeCompare(a.since)).slice(0, 8);
  const max = Math.max(1, ...byCat.map(([, n]) => n));
  return (
    <section className="card live traffic">
      <div className="card-head"><h2><span className="live-dot" />Tráfico ahora (DGT)</h2><span className="unit">{dgt.updated ? `act. ${dgt.updated.toLocaleTimeString('es-ES')}` : 'conectando…'}</span></div>
      {dgt.error && <p className="muted warn">No se pudo leer la DGT: {dgt.error}</p>}
      <ul className="inc-bars">
        {byCat.filter(([, n]) => n).map(([c, n]) => (
          <li key={c}><span>{INC_CATS[c].icon} {INC_CATS[c].label}</span><i><em style={{ width: `${(n / max) * 100}%`, background: INC_CATS[c].color }} /></i><b>{n}</b></li>
        ))}
      </ul>
      {hot.length > 0 && <>
        <h3 className="sub">Últimas retenciones, accidentes y cortes</h3>
        <ul className="inc-list">
          {hot.map((i) => (
            <li key={i.id} style={{ ['--c' as string]: INC_CATS[i.cat].color }}>
              <b>{i.road || 'Vía'}{i.km ? ` · km ${i.km}` : ''}</b><span>{i.what}</span>
              <small>{i.place}{i.since ? ` · desde ${new Date(i.since).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : ''}</small>
            </li>
          ))}
        </ul>
      </>}
      {byCcaa.length > 0 && <>
        <h3 className="sub">Comunidades con más incidencias (sin contar obras)</h3>
        <div className="line-chips">{byCcaa.map(([c, n]) => <span key={c}><b>{c.includes(', ') ? c.split(', ').reverse().join(' ') : c}</b>{n}</span>)}</div>
      </>}
      <p className="src">Fuente: <a href="https://nap.dgt.es/" target="_blank" rel="noreferrer">DGT · Punto de Acceso Nacional (DATEX II)</a>, refresco cada {DGT_POLL_MS / 60000} min. Cataluña y País Vasco gestionan su propio tráfico, así que apenas aparecen.</p>
    </section>
  );
}

interface DemandPoint { t: string; real?: number; prev?: number }
function useLiveDemand() {
  const [pts, setPts] = useState<DemandPoint[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const d = new Date();
        const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const r = await fetch(`https://apidatos.ree.es/es/datos/demanda/demanda-tiempo-real?start_date=${day}T00:00&end_date=${day}T23:59&time_trunc=hour`);
        const j = await r.json();
        const by = new Map<string, DemandPoint>();
        for (const inc of j.included ?? []) {
          const key = inc.type === 'Real' ? 'real' : inc.type === 'Prevista' ? 'prev' : null;
          if (!key) continue;
          for (const v of inc.attributes.values) {
            const t = v.datetime.slice(11, 16);
            const o: DemandPoint = by.get(t) ?? { t };
            o[key as 'real' | 'prev'] = v.value;
            by.set(t, o);
          }
        }
        if (alive) { setPts([...by.values()].sort((a, b) => a.t.localeCompare(b.t))); setErr(null); }
      } catch (e) { if (alive) setErr(String(e)); }
    };
    load();
    const t = setInterval(load, 5 * 60 * 1000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  return { pts, err };
}

function EnergyPanel({ data, names, sel, onSel }: { data: Loaded; names: Record<string, string>; sel: string | null; onSel: (c: string | null) => void }) {
  const { pts, err } = useLiveDemand();
  const ree = data.ree;
  const lastReal = [...pts].reverse().find((p) => p.real != null);
  const code = sel ?? 'ES';
  const mix = ree ? Object.entries(ree.mix[code] ?? {}).sort((a, b) => b[1].gwh - a[1].gwh) : [];
  const total = mix.reduce((s, [, v]) => s + v.gwh, 0);
  const renInd: Indicator | null = ree ? { id: 'renov', label: 'Cuota renovable', unit: '%', group: 'energia', decimals: 1, higherIsBetter: true, source: ree.source, series: ree.renewableShare } : null;
  return (
    <>
      <section className="card live">
        <div className="card-head"><h2><span className="live-dot" />Demanda eléctrica hoy</h2><span className="unit">MW · península</span></div>
        {err && <p className="muted warn">No se pudo leer REE: {err}</p>}
        {lastReal && <div className="kpi">Ahora ({lastReal.t}): <b>{fmt(lastReal.real, 0, 'MW')}</b></div>}
        <LineChart decimals={0} unit="MW" height={150} series={[
          { name: 'Real', color: '#ffbe0b', points: pts.filter((p) => p.real != null).map((p) => [p.t, p.real!] as Point) },
          { name: 'Prevista', color: '#7aa7ff', points: pts.filter((p) => p.prev != null).map((p) => [p.t, p.prev!] as Point) },
        ]} />
        <p className="src">Fuente: <a href="https://www.ree.es/es/apidatos" target="_blank" rel="noreferrer">Red Eléctrica · REData (demanda en tiempo real)</a>, se actualiza cada 5 min.</p>
      </section>
      {ree && (
        <section className="card">
          <div className="card-head"><h2>Mix de generación {ree.year}</h2>{sel ? <button className="x" onClick={() => onSel(null)}>×</button> : <span className="unit">España</span>}</div>
          <div className="kpi">{sel ? names[sel] : 'España'}: <b>{fmt(total, 0, 'GWh')}</b> · renovable <b>{fmt(ree.renewableShare[code]?.at(-1)?.[1], 1, '%')}</b></div>
          <div className="stack">{mix.map(([k, v]) => <i key={k} title={`${k}: ${fmt((v.gwh / total) * 100, 1)} %`} style={{ width: `${(v.gwh / total) * 100}%`, background: v.color }} />)}</div>
          <ul className="mix">{mix.slice(0, 9).map(([k, v]) => <li key={k}><i style={{ background: v.color }} />{k}<span>{fmt((v.gwh / total) * 100, 1)} %</span></li>)}</ul>
          <p className="src">Pulsa una comunidad en el mapa para ver su mix. Fuente: <a href={ree.source.url} target="_blank" rel="noreferrer">{ree.source.name}</a></p>
        </section>
      )}
      {renInd && <RankingCard ind={renInd} names={names} onSel={onSel} title={`Generación renovable por comunidad (${ree!.year})`} />}
    </>
  );
}

function RegionPanel({ code, name, inds, current, onClose, onPick }: {
  code: string; name: string; inds: Indicator[]; current: Indicator; onClose: () => void; onPick: (id: string) => void;
}) {
  const rankOf = (i: Indicator) => Object.entries(latest(i.series).vals).filter(([c]) => c !== 'ES').sort((a, b) => b[1] - a[1]).findIndex(([c]) => c === code) + 1;
  const hist = current.series[code] ?? [];
  const nat = current.series.ES ?? [];
  const comparable = !['M€', 'hab.'].includes(current.unit) && !['hotel', 'pernoct'].includes(current.id);
  return (
    <section className="card region">
      <div className="card-head"><h2>{name}</h2><button className="x" onClick={onClose} aria-label="Cerrar">×</button></div>
      {code === '14' && <button className="mm-mini" onClick={() => { location.hash = 'mar-menor'; }}>✦ Ver el especial del Mar Menor →</button>}
      {hist.length > 1 && (
        <>
          <h3 className="sub">{current.label} <span>({current.unit})</span></h3>
          <LineChart area decimals={current.decimals} unit={current.unit}
            series={[{ name, color: '#5cc8a8', points: hist.slice(-40) }, ...(nat.length && comparable ? [{ name: 'España', color: '#9aa6bf', points: nat.slice(-40) }] : [])]} />
        </>
      )}
      <div className="kpis">
        {inds.map((i) => {
          const pts = i.series[code];
          if (!pts?.length) return null;
          return (
            <button key={i.id} className={`kpi-row ${i.id === current.id ? 'on' : ''}`} onClick={() => onPick(i.id)}>
              <span className="kl">{i.label}<small>{pts.at(-1)![0]}</small></span>
              <Sparkline points={pts.slice(-20)} />
              <span className="kv">{fmt(pts.at(-1)![1], i.decimals, i.unit)}</span>
              <span className="kr" title="Posición entre las 19 comunidades y ciudades autónomas">#{rankOf(i)}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
