import { useEffect, useMemo, useState } from 'react';
import { fmt } from './charts';
import { MenuSection } from './ui';
import manifest from './connectivity.generated.json';

export const COVERAGE_METRICS = {
  ftth: { label: 'Fibra óptica', basis: 'hogares' },
  gigabit: { label: 'Banda ancha de 1 Gbps', basis: 'hogares' },
  mobile: { label: '5G', basis: 'población' },
  band: { label: '5G de 3,5 GHz', basis: 'población' },
} as const;

export type CoverageMetric = keyof typeof COVERAGE_METRICS;
type CoverageValues = Partial<Record<CoverageMetric, number>>;
type Bounds = [number, number, number, number];
export type Municipality = { code: string; name: string; province: string; bounds: Bounds } & CoverageValues;
type CoverageRow = [string, string, string, number | null, number | null, number | null, number | null, Bounds];
type CoverageData = { municipalities: Municipality[]; byCode: Map<string, Municipality> };
export type CoverageMap = {
  data: CoverageData | null;
  metric: CoverageMetric;
  selected: string | null;
  focus: { bounds: Bounds } | null;
  onPick: (code: string) => void;
};

const METRICS = Object.keys(COVERAGE_METRICS) as CoverageMetric[];
export const COVERAGE_COLORS = ['#d58452', '#a28c68', '#6b9b8a', '#459e96', '#217d76'] as const;
export const COVERAGE_NO_DATA = '#3a4557';
const COVERAGE_LABELS = ['< 50 %', '50 a <80 %', '80 a <95 %', '95 a <99 %', '99–100 %'];
const COVERAGE_DATE = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const SOURCE = 'https://conectemos.digital.gob.es/es/areas-de-interes/banda-ancha/informacion-de-cobertura';
export const BOUNDARY_CREDIT = 'Obra derivada de BDLJE CC-BY 4.0 ign.es';
const coverageBase = new URL(`${import.meta.env.BASE_URL}data/connectivity/${manifest.version}/`, document.baseURI).href;
const availableTiles = new Set(manifest.tileKeys);
const COVERAGE_PROTOCOL = 'municipal-coverage';
export function registerCoverageProtocol(addProtocol: typeof import('maplibre-gl').addProtocol) {
  addProtocol(COVERAGE_PROTOCOL, async ({ url }, controller) => {
    const key = url.slice(COVERAGE_PROTOCOL.length + 3);
    if (!availableTiles.has(key)) return { data: new ArrayBuffer(0) };
    const response = await fetch(coverageBase + key + '.pbf', { signal: controller.signal });
    if (!response.ok) throw new Error(`Tesela de cobertura: ${response.status}`);
    return { data: await response.arrayBuffer() };
  });
}

export const COVERAGE_TILES = {
  tiles: [`${COVERAGE_PROTOCOL}://{z}/{x}/{y}`],
  bounds: manifest.bounds as Bounds,
  minzoom: manifest.minzoom,
  maxzoom: manifest.maxzoom,
};

let coverageRequest: Promise<CoverageData> | undefined;
export function useCoverage(enabled: boolean) {
  const [data, setData] = useState<CoverageData | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled || data) return;
    let active = true;
    coverageRequest ??= fetch(coverageBase + 'municipalities.json', { priority: 'low' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Cobertura no disponible');
        const rows = await response.json() as CoverageRow[];
        if (!Array.isArray(rows) || !rows.length) throw new Error('Datos de cobertura incompletos');
        const municipalities = rows.map(([code, name, province, ftth, gigabit, mobile, band, bounds]) => ({
          code, name, province, bounds, ftth: ftth ?? undefined, gigabit: gigabit ?? undefined,
          mobile: mobile ?? undefined, band: band ?? undefined,
        }));
        return { municipalities, byCode: new Map(municipalities.map((municipality) => [municipality.code, municipality])) };
      })
      .catch((cause) => { coverageRequest = undefined; throw cause; });

    coverageRequest.then(
      (result) => { if (active) { setData(result); setError(false); } },
      () => { if (active) setError(true); },
    );
    return () => { active = false; };
  }, [enabled, data, attempt]);

  return { data, error, retry: () => { setError(false); setAttempt((value) => value + 1); } };
}

export function formatCoverage(value: number | undefined) {
  if (value === undefined) return 'Sin datos';
  if (value > 99.99 && value < 100) return '> 99,99 %';
  return fmt(value, 2, '%');
}

function searchText(value: string) {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es');
}

export function CoverageMenu({ data, metric, setMetric, onLocate }: {
  data: CoverageData | null;
  metric: CoverageMetric;
  setMetric: (metric: CoverageMetric) => void;
  onLocate: (municipality: Municipality) => void;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const term = searchText(query.trim());
  const hasQuery = open && !!term;
  const index = useMemo(() => data && hasQuery ? data.municipalities.map((municipality) => ({
    municipality,
    name: searchText(municipality.name),
    text: searchText(`${municipality.name} ${municipality.province} ${municipality.code}`),
  })) : [], [data, hasQuery]);
  const parts = term.split(/\s+/);
  const matches = term
    ? index.filter((item) => parts.every((part) => item.text.includes(part)))
      .sort((a, b) => Number(b.name.startsWith(term)) - Number(a.name.startsWith(term)) || a.name.localeCompare(b.name, 'es'))
      .slice(0, 8)
    : [];

  return (
    <>
      <MenuSection title="Cobertura">
        {METRICS.map((key) => (
          <button key={key} type="button" className="ind" aria-pressed={metric === key} onClick={() => setMetric(key)}>
            {COVERAGE_METRICS[key].label}
          </button>
        ))}
      </MenuSection>
      <div className="coverage-search">
        <label className="preset-picker">Buscar municipio
          <input className="agua-search" type="search" value={query} disabled={!data}
            onChange={(event) => { setQuery(event.target.value); setOpen(true); }}
            onFocus={() => setOpen(true)}
            onKeyDown={(event) => { if (event.key === 'Escape') setOpen(false); }} />
        </label>
        {open && term && (matches.length ? (
          <ul className="coverage-results" aria-label="Municipios encontrados">
            {matches.map(({ municipality }) => {
              const { code, name, province } = municipality;
              return <li key={code}><button type="button" className="ind" onClick={() => {
                setQuery(name);
                setOpen(false);
                onLocate(municipality);
              }}><span>{name}</span><small>{province}</small></button></li>;
            })}
          </ul>
        ) : <p className="empty" role="status">No se encontraron municipios.</p>)}
      </div>
    </>
  );
}

export function CoverageLegend({ metric }: { metric: CoverageMetric }) {
  const { label, basis } = COVERAGE_METRICS[metric];
  return <div className="map-legend coverage-legend">
    <strong>{label} · % de {basis}</strong>
    {COVERAGE_LABELS.map((range, i) => <span key={range}><i className="dot" style={{ background: COVERAGE_COLORS[i] }} />{range}</span>)}
    <span><i className="dot" style={{ background: COVERAGE_NO_DATA }} />Sin datos</span>
  </div>;
}

export function CoveragePanel({ coverage, metric, selected, onPick, onClear }: {
  coverage: ReturnType<typeof useCoverage>;
  metric: CoverageMetric;
  selected: Municipality | undefined;
  onPick: (municipality: Municipality) => void;
  onClear: () => void;
}) {
  const { data, error, retry } = coverage;
  const lowest = useMemo(() => (data?.municipalities ?? [])
    .filter((municipality) => municipality[metric] !== undefined)
    .sort((a, b) => a[metric]! - b[metric]! || a.name.localeCompare(b.name, 'es'))
    .slice(0, 8), [data, metric]);

  const values = selected ?? manifest.national;
  return <>
    <section className="card coverage-data">
      <div className="card-head">
        <h2>{selected?.name ?? 'España'}</h2>
        {selected ? <button type="button" className="back" onClick={onClear}>Cerrar detalle</button> : null}
      </div>
      {selected && selected.province !== selected.name && <p className="muted">{selected.province}</p>}
      <dl className="coverage-values">
        {METRICS.map((key) => <div key={key} data-active={key === metric}>
          <dt>{COVERAGE_METRICS[key].label}<small>% de {COVERAGE_METRICS[key].basis}</small></dt>
          <dd>{formatCoverage(values[key])}</dd>
        </div>)}
      </dl>
      <p className="src"><a href={SOURCE}>SETELECO</a> · <time dateTime={manifest.date}>{COVERAGE_DATE.format(new Date(manifest.date))}</time></p>
    </section>
    {error && <section className="card">
      <p role="alert">No se pudieron cargar los datos municipales.</p>
      <button className="back" type="button" onClick={retry}>Volver a intentar</button>
    </section>}
    {!data && !error && <p className="empty" role="status">Cargando municipios…</p>}
    {data && !selected && <section className="card coverage-data">
      <div className="card-head"><h2>Municipios con menos cobertura</h2></div>
      <ul className="coverage-ranking">
        {lowest.map((municipality) => {
          const { code, name, province } = municipality;
          return <li key={code}><button type="button" className="ind" onClick={() => onPick(municipality)}>
            <span>{name}<small>{province}</small></span><b>{formatCoverage(municipality[metric])}</b>
          </button></li>;
        })}
      </ul>
    </section>}
  </>;
}
