// Proxy con caché para feeds públicos sin cabeceras CORS (Renfe GTFS-RT, DGT DATEX II)
// o que necesitan una clave que no debe llegar al navegador (NASA FIRMS).
//
// Tres niveles, para que el origen reciba ~1 petición por TTL aunque haya muchos usuarios:
//   1. memoria del isolate (gratis, sobrevive entre peticiones del mismo isolate)
//   2. Cache API de Cloudflare (compartida en el data center)
//   3. fetch al origen
// Solo se sirven rutas de una lista blanca: no es un proxy abierto.

interface Ctx {
  request: Request;
  params: Record<string, string | string[]>;
  env?: Record<string, unknown>;
  waitUntil(p: Promise<unknown>): void;
}

interface Opts {
  origin: string; allow: string[]; ttl: number; type: string;
  /** URL real del origen (p. ej. para meter una clave secreta). null = falta configuración (503). */
  upstream?: (path: string, env: Record<string, unknown>) => string | null;
  /** Comprueba que la respuesta es válida antes de cachearla (algunos orígenes dan 200 con un error). */
  check?: (body: ArrayBuffer) => boolean;
}

interface Entry { body: ArrayBuffer; type: string; at: number }
const mem = new Map<string, Entry>();

export function makeProxy(opts: Opts) {
  return async (ctx: Ctx): Promise<Response> => {
    const raw = ctx.params.path;
    const path = Array.isArray(raw) ? raw.join('/') : raw ?? '';
    if (!opts.allow.includes(path)) return new Response('Not found', { status: 404 });
    // La clave de caché nunca incluye secretos: es siempre origen + ruta pública
    const id = `${opts.origin}/${path}`;
    const upstream = opts.upstream ? opts.upstream(path, ctx.env ?? {}) : id;
    if (!upstream) return new Response('Proxy sin configurar', { status: 503 });
    const now = Date.now();

    const hit = mem.get(id);
    if (hit && now - hit.at < opts.ttl * 1000) return reply(hit, 'mem');

    const cache = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
    const key = new Request(id);
    if (cache) {
      const c = await cache.match(key);
      if (c) {
        const e = { body: await c.arrayBuffer(), type: c.headers.get('Content-Type') ?? opts.type, at: Number(c.headers.get('X-Fetched-At')) || now };
        mem.set(id, e);
        return reply(e, 'edge');
      }
    }

    try {
      const up = await fetch(upstream, { headers: { 'User-Agent': 'espana-infra-map/1.0', Accept: '*/*' } });
      if (!up.ok) throw new Error(`HTTP ${up.status}`);
      const e: Entry = { body: await up.arrayBuffer(), type: opts.type, at: now };
      if (opts.check && !opts.check(e.body)) throw new Error('respuesta no válida del origen');
      mem.set(id, e);
      if (cache) {
        ctx.waitUntil(cache.put(key, new Response(e.body, {
          headers: { 'Content-Type': e.type, 'Cache-Control': `public, max-age=${opts.ttl}`, 'X-Fetched-At': String(now) },
        })));
      }
      return reply(e, 'origin');
    } catch (err) {
      // Origen caído: mejor un dato algo viejo (hasta 30 min, o 2 TTL) que nada
      if (hit && now - hit.at < Math.max(30 * 60, 2 * opts.ttl) * 1000) return reply(hit, 'stale');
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
