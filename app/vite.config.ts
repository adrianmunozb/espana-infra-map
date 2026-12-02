import { defineConfig, loadEnv, type ProxyOptions } from 'vite';
import react from '@vitejs/plugin-react';
import { REGIONAL_TRAFFIC } from './traffic-feeds.ts';

// Renfe publica las posiciones GTFS-RT sin cabeceras CORS, así que en desarrollo
// las servimos a través de un proxy local: /renfe/* -> https://gtfsrt.renfe.com/*
// En producción lo hacen las Pages Functions de functions/.
//
// NASA FIRMS necesita una clave gratuita: ponla en app/.env.local como FIRMS_MAP_KEY=...
// (sin prefijo VITE_, así que solo la ve este servidor y nunca llega al navegador).
const FIRMS_BBOX = '-18.5,27.4,4.6,44.1'; // igual que en functions/firms/[[path]].ts

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const key = env.FIRMS_MAP_KEY || 'SIN_CLAVE';
  const proxy: Record<string, ProxyOptions> = {
    '/renfe': { target: 'https://gtfsrt.renfe.com', changeOrigin: true, rewrite: (p) => p.replace(/^\/renfe/, '') },
    '/dgt': { target: 'https://nap.dgt.es', changeOrigin: true, rewrite: (p) => p.replace(/^\/dgt/, '') },
    '/firms': {
      target: 'https://firms.modaps.eosdis.nasa.gov', changeOrigin: true,
      rewrite: (p) => p.replace(/^\/firms\/([A-Z0-9_]+)\/(\d+)$/, `/api/area/csv/${key}/$1/${FIRMS_BBOX}/$2`),
    },
  };
  for (const [region, feed] of Object.entries(REGIONAL_TRAFFIC)) {
    const url = new URL(feed.upstream);
    proxy[`^/traffic/${region}$`] = {
      target: url.origin, changeOrigin: true, rewrite: () => url.pathname,
    };
  }
  return {
    base: './',
    plugins: [react()],
    server: { proxy },
    preview: { proxy },
  };
});
