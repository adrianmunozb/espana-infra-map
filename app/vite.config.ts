import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Renfe publica las posiciones GTFS-RT sin cabeceras CORS, así que en desarrollo
// las servimos a través de un proxy local: /renfe/* -> https://gtfsrt.renfe.com/*
export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    proxy: {
      '/renfe': { target: 'https://gtfsrt.renfe.com', changeOrigin: true, rewrite: (p) => p.replace(/^\/renfe/, '') },
      '/dgt': { target: 'https://nap.dgt.es', changeOrigin: true, rewrite: (p) => p.replace(/^\/dgt/, '') },
    },
  },
  preview: {
    proxy: {
      '/renfe': { target: 'https://gtfsrt.renfe.com', changeOrigin: true, rewrite: (p) => p.replace(/^\/renfe/, '') },
      '/dgt': { target: 'https://nap.dgt.es', changeOrigin: true, rewrite: (p) => p.replace(/^\/dgt/, '') },
    },
  },
});
