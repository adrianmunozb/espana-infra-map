import { useMemo } from 'react';
import type { FeatureCollection } from 'geojson';
import { MenuSection, Toggle } from './ui';
import { fmt } from './charts';
import {
  BURNT_YEARS, FIRE_AGE, FIRE_POLL_MS, FUEL_CLASSES, FWI_CLASSES, addDays, ccaaOf, isoDay, type FirmsState,
} from './fires';

// Sección «Bosques e incendios» (fase 1): todo en directo, sin ingesta propia.
//   · Peligro meteorológico de incendio (FWI) de EFFIS: hoy y 3 días de previsión, archivo desde 2018
//   · Mapa de combustibles de EFFIS (modelos de Rothermel)
//   · Áreas quemadas de EFFIS por temporada (MODIS/VIIRS)
//   · Focos activos de NASA FIRMS (VIIRS + MODIS), últimas 24 h a 5 días

export interface ForestState {
  fires: boolean; fireHours: number;
  fwi: boolean; fwiDate: string;
  fuel: boolean;
  burnt: boolean; burntYear: string; // 'season' o un año
}
const today = () => isoDay(new Date());
export const FOREST_DEFAULT: ForestState = { fires: true, fireHours: 24, fwi: true, fwiDate: today(), fuel: false, burnt: false, burntYear: 'season' };

const BURNT_COLOR = '#8e5cc9';
const WINDOWS: [number, string][] = [[24, '24 h'], [48, '48 h'], [120, '5 días']];
const dayLabel = (iso: string, i: number) => i === 0 ? 'Hoy' : i === 1 ? 'Mañana'
  : new Date(iso + 'T12:00:00Z').toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric' });

export function ForestMenu({ st, set, firms, nFires }: { st: ForestState; set: (f: (s: ForestState) => ForestState) => void; firms: FirmsState; nFires: number }) {
  const t0 = today();
  const flip = (k: 'fires' | 'fwi' | 'fuel' | 'burnt') => set((s) => ({ ...s, [k]: !s[k] }));
  const fireHint = !st.fires ? 'NASA FIRMS · VIIRS y MODIS' : firms.noKey ? 'Falta la clave gratuita de FIRMS'
    : firms.error && !firms.fires.length ? 'Sin conexión con FIRMS' : firms.updated ? `${nFires} detecciones en la ventana` : 'Cargando…';
  return (
    <>
      <MenuSection title="Fuego activo por satélite" icon="🛰️">
        <Toggle on={st.fires} onClick={() => flip('fires')} color="#ff5a1f" label="Focos de calor detectados" hint={fireHint} />
        {st.fires && (
          <div className="chips">
            {WINDOWS.map(([h, l]) => <button key={h} className={st.fireHours === h ? 'on' : ''} style={{ ['--c' as string]: '#ff5a1f' }} onClick={() => set((s) => ({ ...s, fireHours: h }))}>Últimas {l}</button>)}
          </div>
        )}
        <p className="note">Varias pasadas al día de los satélites Suomi NPP, NOAA-20 y NOAA-21 (VIIRS, 375 m) y Terra/Aqua (MODIS, 1 km). Tamaño del punto = potencia del fuego.</p>
      </MenuSection>
      <MenuSection title="Peligro de incendio" icon="🔥">
        <Toggle on={st.fwi} onClick={() => flip('fwi')} color="#d97010" label="Índice meteorológico de peligro (FWI)" hint="EFFIS · previsión a 3 días" />
        {st.fwi && <>
          <div className="chips">
            {[0, 1, 2, 3].map((i) => {
              const d = addDays(t0, i);
              return <button key={d} className={st.fwiDate === d ? 'on' : ''} style={{ ['--c' as string]: '#d97010' }} onClick={() => set((s) => ({ ...s, fwiDate: d }))}>{dayLabel(d, i)}</button>;
            })}
          </div>
          <label className="date-pick">Otra fecha (archivo desde 2018)
            <input type="date" min="2018-01-01" max={addDays(t0, 3)} value={st.fwiDate} onChange={(e) => e.target.value && set((s) => ({ ...s, fwiDate: e.target.value }))} />
          </label>
        </>}
      </MenuSection>
      <MenuSection title="Áreas quemadas" icon="⬛">
        <Toggle on={st.burnt} onClick={() => flip('burnt')} color={BURNT_COLOR} label="Superficie quemada" hint="EFFIS · incendios de unas 30 ha o más" />
        {st.burnt && (
          <div className="chips">
            {['season', ...BURNT_YEARS].map((y) => (
              <button key={y} className={st.burntYear === y ? 'on' : ''} style={{ ['--c' as string]: BURNT_COLOR }} onClick={() => set((s) => ({ ...s, burntYear: y }))}>
                {y === 'season' ? `Temporada ${t0.slice(0, 4)}` : y}
              </button>
            ))}
          </div>
        )}
      </MenuSection>
      <MenuSection title="Vegetación" icon="🌲">
        <Toggle on={st.fuel} onClick={() => flip('fuel')} color="#10c040" label="Mapa de combustibles forestales" hint="EFFIS · modelos de Rothermel (2017)" />
        <p className="note">Qué tipo de vegetación arde en cada sitio: pastos, matorral u hojarasca de bosque. El Mapa Forestal de España del MITECO se añadirá cuando su servicio WMS vuelva a responder.</p>
      </MenuSection>
    </>
  );
}

export function ForestLegend({ st }: { st: ForestState }) {
  if (!st.fires && !st.fwi && !st.fuel && !st.burnt) return null;
  return (
    <div className="map-legend forest-legend">
      {st.fires && <><b>Focos · antigüedad</b>{FIRE_AGE.map(([, c, l]) => <span key={l}><i className="dot" style={{ background: c }} />{l}</span>)}</>}
      {st.fwi && <><b>Peligro (FWI) · {new Date(st.fwiDate + 'T12:00:00Z').toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' })}</b>
        {FWI_CLASSES.map(([c, l, r]) => <span key={l}><i className="sq" style={{ background: c }} />{l}<small>{r}</small></span>)}</>}
      {st.burnt && <><b>Quemado</b><span><i className="sq" style={{ background: '#6a3d9a' }} />{st.burntYear === 'season' ? 'Temporada actual' : st.burntYear}</span></>}
      {st.fuel && <><b>Combustible</b>{FUEL_CLASSES.map(([c, l]) => <span key={l}><i className="sq" style={{ background: c }} />{l}</span>)}</>}
    </div>
  );
}

export function ForestPanel({ st, firms, fires, ccaaGeo, names }: {
  st: ForestState; firms: FirmsState; fires: FeatureCollection; ccaaGeo: FeatureCollection; names: Record<string, string>;
}) {
  const win = WINDOWS.find(([h]) => h === st.fireHours)?.[1] ?? `${st.fireHours} h`;
  const stats = useMemo(() => {
    const rows = fires.features.map((f) => {
      const [lon, lat] = (f.geometry as GeoJSON.Point).coordinates;
      return { code: ccaaOf(lon, lat, ccaaGeo), frp: Number(f.properties!.frp), t: Number(f.properties!.t), age: Number(f.properties!.age), sensor: String(f.properties!.sensor) };
    });
    const es = rows.filter((r) => r.code);
    const by = new Map<string, number>();
    es.forEach((r) => by.set(r.code!, (by.get(r.code!) ?? 0) + 1));
    return {
      n: es.length, recent: es.filter((r) => r.age < 3).length,
      frp: es.reduce((s, r) => s + r.frp, 0), max: es.reduce((m, r) => Math.max(m, r.frp), 0),
      ranking: [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8),
      top: [...es].sort((a, b) => b.frp - a.frp).slice(0, 6),
    };
  }, [fires, ccaaGeo]);
  const maxRank = Math.max(1, ...stats.ranking.map(([, n]) => n));

  return (
    <>
      {st.fires && firms.noKey && (
        <section className="card">
          <div className="card-head"><h2>Focos activos (NASA FIRMS)</h2><span className="unit">sin clave</span></div>
          <p className="muted warn">Para ver los focos hace falta una clave gratuita de NASA FIRMS (MAP_KEY). Se pide con un correo en <a href="https://firms.modaps.eosdis.nasa.gov/api/map_key/" target="_blank" rel="noreferrer">firms.modaps.eosdis.nasa.gov/api/map_key</a>.</p>
          <p className="muted">Después: en local, añade <code>FIRMS_MAP_KEY=…</code> a <code>app/.env.local</code> y reinicia el servidor. En producción, créala como variable de entorno cifrada en Cloudflare Pages (Settings → Variables and Secrets).</p>
        </section>
      )}
      {st.fires && !firms.noKey && (
        <section className="card live">
          <div className="card-head"><h2><span className="live-dot fire" />Focos activos · últimas {win}</h2><span className="unit">{firms.updated ? `datos de ${firms.updated.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}` : 'conectando…'}</span></div>
          {firms.error && <p className="muted warn">Alguna fuente no respondió: {firms.error}</p>}
          <div className="big-kpis">
            <div><b style={{ color: '#ff8a3d' }}>{fmt(stats.n, 0)}</b><span>focos en España</span></div>
            <div><b style={{ color: '#fff3a8' }}>{fmt(stats.recent, 0)}</b><span>en las últimas 3 h</span></div>
            <div><b>{fmt(stats.frp, 0)}</b><span>MW de potencia total</span></div>
            <div><b>{fmt(stats.max, 0)}</b><span>MW el foco más intenso</span></div>
          </div>
          {stats.ranking.length > 0 ? <>
            <h3 className="sub">Comunidades con más focos</h3>
            <ul className="inc-bars">
              {stats.ranking.map(([c, n]) => <li key={c}><span>{names[c] ?? c}</span><i><em style={{ width: `${(n / maxRank) * 100}%`, background: '#ff5a1f' }} /></i><b>{n}</b></li>)}
            </ul>
            <h3 className="sub">Focos más intensos</h3>
            <ul className="inc-list">
              {stats.top.map((r, i) => (
                <li key={i} style={{ ['--c' as string]: '#ff5a1f' }}>
                  <b>{names[r.code!] ?? ''}</b><span>{fmt(r.frp, 1)} MW · {r.sensor}</span>
                  <small>{new Date(r.t).toLocaleString('es-ES', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</small>
                </li>
              ))}
            </ul>
          </> : firms.updated && <p className="muted">Ningún foco detectado en España en esta ventana.</p>}
          <p className="src">Fuente: <a href="https://firms.modaps.eosdis.nasa.gov/" target="_blank" rel="noreferrer">NASA FIRMS</a> (VIIRS 375 m y MODIS 1 km, casi en tiempo real), refresco cada {FIRE_POLL_MS / 60000} min. Un foco es un píxel anormalmente caliente: también salen quemas agrícolas, antorchas de refinerías y algunas industrias.</p>
        </section>
      )}
      {st.fwi && (
        <section className="card">
          <div className="card-head"><h2>Peligro meteorológico de incendio</h2><span className="unit">FWI</span></div>
          <p className="muted">El Fire Weather Index combina temperatura, humedad, viento y lluvia acumulada para estimar lo fácil que es que un fuego prenda y se propague. No dice si hay vegetación que arder: para eso, el mapa de combustibles. Mostrando el <b>{new Date(st.fwiDate + 'T12:00:00Z').toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</b>.</p>
          <div className="stack">{FWI_CLASSES.map(([c, l]) => <i key={l} title={l} style={{ width: `${100 / FWI_CLASSES.length}%`, background: c }} />)}</div>
          <p className="src">Fuente: <a href="https://forest-fire.emergency.copernicus.eu/apps/effis_current_situation/" target="_blank" rel="noreferrer">Copernicus EMS · EFFIS</a>, modelo de Météo-France (~10 km), hoy y 3 días de previsión.</p>
        </section>
      )}
      {st.burnt && (
        <section className="card">
          <div className="card-head"><h2>Áreas quemadas</h2><span className="unit">{st.burntYear === 'season' ? 'temporada actual' : st.burntYear}</span></div>
          <p className="muted">Perímetros cartografiados por EFFIS con imágenes MODIS y VIIRS (y Sentinel-2 en los grandes incendios). Solo se detectan incendios de unas 30 ha o más. Acércate para ver la forma de cada incendio.</p>
          <p className="src">Fuente: <a href="https://forest-fire.emergency.copernicus.eu/applications/data-and-services" target="_blank" rel="noreferrer">Copernicus EMS · EFFIS</a>. Las cifras oficiales de España son las de la Estadística General de Incendios Forestales (MITECO).</p>
        </section>
      )}
      {st.fuel && (
        <section className="card">
          <div className="card-head"><h2>Combustibles forestales</h2><span className="unit">EFFIS 2017</span></div>
          <p className="muted">Cada color es un modelo de combustible de Rothermel: describe cómo arde la vegetación. Los pastos (1-3) arden rápido pero con poca energía; el matorral (4-7) da los frentes más intensos; la hojarasca bajo arbolado (8-10) arde más despacio.</p>
          <p className="src">Fuente: <a href="https://forest-fire.emergency.copernicus.eu/" target="_blank" rel="noreferrer">Copernicus EMS · EFFIS</a>, mapa europeo de combustibles (versión 2017).</p>
        </section>
      )}
    </>
  );
}
