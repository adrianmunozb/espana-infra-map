// Proxy con caché para feeds públicos sin cabeceras CORS (Renfe GTFS-RT, DGT DATEX II).
//
// Tres niveles, para que el origen reciba ~1 petición por TTL aunque haya muchos usuarios:
//   1. memoria del isolate (gratis, sobrevive entre peticiones del mismo isolate)
//   2. Cache API de Cloudflare (compartida en el data center)
//   3. fetch al origen
// Solo se sirven rutas de una lista blanca: no es un proxy abierto.

interface Ctx {
  request: Request;
  params: Record<string, string | string[]>;
  waitUntil(p: Promise<unknown>): void;
}

interface Entry { body: ArrayBuffer; type: string; at: number }
const mem = new Map<string, Entry>();

export function makeProxy(opts: { origin: string; allow: string[]; ttl: number; type: string }) {
  return async (ctx: Ctx): Promise<Response> => {
    const raw = ctx.params.path;
    const path = Array.isArray(raw) ? raw.join('/') : raw ?? '';
    if (!opts.allow.includes(path)) return new Response('Not found', { status: 404 });
    const upstream = `${opts.origin}/${path}`;
    const now = Date.now();

    const hit = mem.get(upstream);
    if (hit && now - hit.at < opts.ttl * 1000) return reply(hit, 'mem');

    const cache = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
    const key = new Request(upstream);
    if (cache) {
      const c = await cache.match(key);
      if (c) {
        const e = { body: await c.arrayBuffer(), type: c.headers.get('Content-Type') ?? opts.type, at: Number(c.headers.get('X-Fetched-At')) || now };
        mem.set(upstream, e);
        return reply(e, 'edge');
      }
    }

    try {
      const up = await fetch(upstream, { headers: { 'User-Agent': 'espana-infra-map/1.0', Accept: '*/*' } });
      if (!up.ok) throw new Error(`HTTP ${up.status}`);
      const e: Entry = { body: await up.arrayBuffer(), type: opts.type, at: now };
      mem.set(upstream, e);
      if (cache) {
        ctx.waitUntil(cache.put(key, new Response(e.body, {
          headers: { 'Content-Type': e.type, 'Cache-Control': `public, max-age=${opts.ttl}`, 'X-Fetched-At': String(now) },
        })));
      }
      return reply(e, 'origin');
    } catch (err) {
      // Origen caído: mejor un dato algo viejo (hasta 30 min) que nada
      if (hit && now - hit.at < 30 * 60 * 1000) return reply(hit, 'stale');
      return new Response(`Upstream error: ${String(err)}`, { status: 502 });
    }
  };
}

function reply(e: Entry, src: string): Response {
  return new Response(e.body, {
    headers: {
      'Content-Type': e.type,
      'Cache-Control': 'no-store',
      'X-Proxy-Cache': src,
      'X-Data-Age': String(Math.round((Date.now() - e.at) / 1000)),
    },
  });
}
