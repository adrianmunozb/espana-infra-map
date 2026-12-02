import { useEffect, useRef, useState } from 'react';

// Posiciones en tiempo real de Renfe (GTFS-RT, datos abiertos de Renfe).
// En desarrollo se leen a través del proxy de Vite (/renfe -> gtfsrt.renfe.com).
const FEEDS = { C: 'renfe/vehicle_positions.json', LD: 'renfe/vehicle_positions_LD.json' } as const;
export const POLL_MS = 15000;

export type TrainKind = keyof typeof FEEDS;
export interface Train {
  id: string; kind: TrainKind; label: string; line: string; status: string;
  from: [number, number]; to: [number, number]; t0: number;
}

export interface GtfsEntity {
  id: string;
  vehicle: {
    position?: { latitude: number; longitude: number };
    currentStatus?: string;
    vehicle?: { id?: string; label?: string };
    trip?: { tripId?: string };
  };
}

export const STATUS: Record<string, string> = {
  STOPPED_AT: 'Parado en estación', INCOMING_AT: 'Llegando a estación', IN_TRANSIT_TO: 'En marcha',
};

/** Nuevo estado de los trenes a partir de una lectura de los feeds (posición interpolada → nueva). */
export function mergeTrains(prev: Map<string, Train>, entities: { k: TrainKind; e: GtfsEntity }[], now: number): Map<string, Train> {
  const next = new Map<string, Train>();
  for (const { k, e } of entities) {
    const p = e.vehicle.position;
    if (!p) continue;
    const pos: [number, number] = [p.longitude, p.latitude];
    const old = prev.get(e.id);
    // Posición actual interpolada del tren anterior -> nuevo destino
    let from = pos;
    if (old) {
      const f = Math.min(1, (now - old.t0) / POLL_MS);
      from = [old.from[0] + (old.to[0] - old.from[0]) * f, old.from[1] + (old.to[1] - old.from[1]) * f];
      // saltos absurdos (cambio de servicio) -> sin animación
      if (Math.abs(from[0] - pos[0]) + Math.abs(from[1] - pos[1]) > 0.3) from = pos;
    }
    const label = e.vehicle.vehicle?.label ?? e.id;
    const line = k === 'C' ? (label.split('-')[0] || 'Cercanías') : 'LD/MD/AV';
    next.set(e.id, { id: e.id, kind: k, label, line, status: e.vehicle.currentStatus ?? '', from, to: pos, t0: now });
  }
  return next;
}

export interface TrainStats { nC: number; nLD: number; moving: number; lines: [string, number][] }

/** Recuentos del menú y del panel en una pasada (antes, cinco `filter` por render). */
export function trainStats(trains: Train[]): TrainStats {
  let nC = 0, nLD = 0, moving = 0;
  const m = new Map<string, number>();
  for (const t of trains) {
    if (t.kind === 'C') { nC++; m.set(t.line, (m.get(t.line) ?? 0) + 1); } else if (t.kind === 'LD') nLD++;
    if (t.status === 'IN_TRANSIT_TO') moving++;
  }
  const lines: [string, number][] = [];
  for (const e of m) { // las 10 líneas con más trenes, empates en orden de aparición
    let k = lines.length;
    while (k > 0 && e[1] > lines[k - 1][1]) k--;
    if (k < 10) { lines.splice(k, 0, e); if (lines.length > 10) lines.pop(); }
  }
  return { nC, nLD, moving, lines };
}

export function useRenfeLive(enabled: boolean) {
  const store = useRef(new Map<string, Train>());
  const [trains, setTrains] = useState<Train[]>([]);
  const [stats, setStats] = useState<TrainStats>({ nC: 0, nLD: 0, moving: 0, lines: [] });
  const [updated, setUpdated] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = async () => {
      try {
        const now = performance.now();
        const results = await Promise.all((Object.keys(FEEDS) as TrainKind[]).map(async (k) => {
          const r = await fetch(import.meta.env.BASE_URL + FEEDS[k], { cache: 'no-store' });
          if (!r.ok) throw new Error(`Renfe ${k}: HTTP ${r.status}`);
          const j = (await r.json()) as { entity?: GtfsEntity[] };
          return (j.entity ?? []).map((e) => ({ k, e }));
        }));
        if (!alive) return;
        const next = mergeTrains(store.current, results.flat(), now);
        store.current = next;
        const list = [...next.values()];
        setTrains(list);
        setStats(trainStats(list));
        setUpdated(new Date());
        setError(null);
      } catch (err) {
        if (alive) setError(String(err));
      }
    };
    // Sin polling con la pestaña oculta (ahorra peticiones al proxy); al volver, recarga al momento
    const tick = () => { if (!document.hidden) load(); };
    const onVis = () => { if (!document.hidden) load(); };
    load();
    const t = setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', onVis);
    return () => { alive = false; clearInterval(t); document.removeEventListener('visibilitychange', onVis); };
  }, [enabled]);

  return { trains, stats, updated, error };
}

export function trainPos(t: Train, now: number): [number, number] {
  const f = Math.min(1, Math.max(0, (now - t.t0) / POLL_MS));
  return [t.from[0] + (t.to[0] - t.from[0]) * f, t.from[1] + (t.to[1] - t.from[1]) * f];
}

/**
 * Atributos binarios para deck.gl. Con accessors, deck llama a getPosition (que crea un
 * array) por tren, por capa y por fotograma; aquí cada fotograma es un bucle sobre arrays
 * tipados y deck sube el buffer tal cual. Alterna dos buffers porque deck detecta el
 * cambio de un atributo externo por referencia.
 */
export class TrainFrames {
  readonly trains: Train[];
  readonly n: number;
  readonly colors: Uint8Array; readonly haloColors: Uint8Array; readonly radius: Float32Array;
  private fx: Float64Array; private fy: Float64Array; private dx: Float64Array; private dy: Float64Array; private t0: Float64Array;
  private base: Float32Array;
  private bufs: [Float64Array, Float64Array]; private halos: [Float32Array, Float32Array]; private flip = 0;

  constructor(trains: Train[]) {
    this.trains = trains;
    const n = (this.n = trains.length);
    this.fx = new Float64Array(n); this.fy = new Float64Array(n); this.dx = new Float64Array(n); this.dy = new Float64Array(n); this.t0 = new Float64Array(n);
    this.colors = new Uint8Array(n * 4); this.haloColors = new Uint8Array(n * 4);
    this.radius = new Float32Array(n); this.base = new Float32Array(n);
    trains.forEach((t, i) => {
      this.fx[i] = t.from[0]; this.fy[i] = t.from[1];
      this.dx[i] = t.to[0] - t.from[0]; this.dy[i] = t.to[1] - t.from[1];
      this.t0[i] = t.t0;
      const ld = t.kind === 'LD';
      this.colors.set(ld ? [255, 111, 163, 255] : [94, 230, 214, 255], i * 4);
      this.haloColors.set(ld ? [255, 111, 163, 60] : [94, 230, 214, 50], i * 4);
      this.radius[i] = ld ? 4.5 : 3.5;
      this.base[i] = ld ? 9 : 7;
    });
    this.bufs = [new Float64Array(n * 2), new Float64Array(n * 2)];
    this.halos = [new Float32Array(n), new Float32Array(n)];
  }

  /** Posiciones [x0, y0, x1, y1, ...] y radios del halo para el instante `now`. */
  frame(now: number, pulse: number): { positions: Float64Array; halo: Float32Array } {
    const k = (this.flip ^= 1);
    const pos = this.bufs[k], halo = this.halos[k];
    const { fx, fy, dx, dy, t0, base } = this;
    for (let i = 0; i < this.n; i++) {
      const f = Math.min(1, Math.max(0, (now - t0[i]) / POLL_MS));
      pos[2 * i] = fx[i] + dx[i] * f;
      pos[2 * i + 1] = fy[i] + dy[i] * f;
      halo[i] = base[i] + pulse * 3;
    }
    return { positions: pos, halo };
  }
}
