import { REGIONAL_TRAFFIC } from '../../traffic-feeds';
import { makeProxy } from '../_lib/proxy';

const proxies = new Map(Object.entries(REGIONAL_TRAFFIC).map(([path, feed]) => {
  const root = new RegExp(`<(?:[\\w.-]+:)?${feed.root}[\\s/>]`);
  return [path, makeProxy({
    origin: new URL(feed.upstream).origin,
    allow: [path],
    upstream: () => feed.upstream,
    ttl: 180,
    type: 'application/xml',
    check: (body) => root.test(new TextDecoder().decode(body.slice(0, 2048))),
  })] as const;
}));

export function onRequestGet(ctx: Parameters<ReturnType<typeof makeProxy>>[0]) {
  const path = ctx.params.path;
  const proxy = typeof path === 'string' ? proxies.get(path) : undefined;
  return proxy ? proxy(ctx) : new Response('Not found', { status: 404 });
}
