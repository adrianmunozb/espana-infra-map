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

interface GtfsEntity {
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

export function useRenfeLive(enabled: boolean) {
  const store = useRef(new Map<string, Train>());
  const [trains, setTrains] = useState<Train[]>([]);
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
        const next = new Map<string, Train>();
        for (const { k, e } of results.flat()) {
          const p = e.vehicle.position;
          if (!p) continue;
          const pos: [number, number] = [p.longitude, p.latitude];
          const prev = store.current.get(e.id);
          // Posición actual interpolada del tren anterior -> nuevo destino
          let from = pos;
          if (prev) {
            const f = Math.min(1, (now - prev.t0) / POLL_MS);
            from = [prev.from[0] + (prev.to[0] - prev.from[0]) * f, prev.from[1] + (prev.to[1] - prev.from[1]) * f];
            // saltos absurdos (cambio de servicio) -> sin animación
            if (Math.abs(from[0] - pos[0]) + Math.abs(from[1] - pos[1]) > 0.3) from = pos;
          }
          const label = e.vehicle.vehicle?.label ?? e.id;
          const line = k === 'C' ? (label.split('-')[0] || 'Cercanías') : 'LD/MD/AV';
          next.set(e.id, { id: e.id, kind: k, label, line, status: e.vehicle.currentStatus ?? '', from, to: pos, t0: now });
        }
        store.current = next;
        setTrains([...next.values()]);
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

  return { trains, updated, error };
}

export function trainPos(t: Train, now: number): [number, number] {
  const f = Math.min(1, Math.max(0, (now - t.t0) / POLL_MS));
  return [t.from[0] + (t.to[0] - t.from[0]) * f, t.from[1] + (t.to[1] - t.from[1]) * f];
}
