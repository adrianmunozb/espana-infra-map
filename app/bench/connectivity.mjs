import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';

const profiles = {
  desktop: { width: 1440, height: 900, latency: 0, rate: -1 },
  mobile: { width: 390, height: 844, latency: 80, rate: 1_600_000 / 8 },
};
const [directory = 'dist', profileName = 'mobile', count = '5'] = process.argv.slice(2);
const profile = profiles[profileName];
const samples = Number(count);
assert(profile && Number.isInteger(samples) && samples > 0, 'Usage: node bench/connectivity.mjs [dist] [desktop|mobile] [samples]');
const root = resolve(directory);
const files = new Map();
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.geojson': 'application/json', '.pbf': 'application/x-protobuf' };
const server = createServer(async (req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const path = resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!path.startsWith(root + sep)) return res.writeHead(403).end();
  try {
    if (!files.has(path)) files.set(path, readFile(path).then((bytes) => ({
      bytes: gzipSync(bytes),
      type: types[extname(path)] ?? 'application/octet-stream',
    })));
    const { bytes, type } = await files.get(path);
    res.writeHead(200, { 'Content-Type': type, 'Content-Encoding': 'gzip', 'Content-Length': bytes.length });
    res.end(bytes);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] });
  const results = [];
  for (let i = 0; i <= samples; i++) {
    const context = await browser.newContext({ viewport: { width: profile.width, height: profile.height }, deviceScaleFactor: 1 });
    try {
      // Isolate this app's data and rendering from basemap and live feeds.
      await context.route('**/*', (route) => {
        const url = route.request().url();
        if (url.startsWith(origin + '/')) return route.continue();
        if (url === 'https://tiles.openfreemap.org/planet') {
          return route.fulfill({ json: { tilejson: '3.0.0', tiles: ['https://bench.invalid/{z}/{x}/{y}.pbf'] } });
        }
        return route.fulfill({ status: url.endsWith('.pbf') ? 204 : 404 });
      });
      const page = await context.newPage();
      const coverageResponses = [];
      page.on('response', (response) => {
        if (/\/data\/(conectividad\.geojson|connectivity\/)/.test(response.url())) coverageResponses.push(response);
      });
      const cdp = await context.newCDPSession(page);
      await page.goto(origin + '/#economia');
      await page.evaluate(() => {
        // Discover the MapLibre instances through the React adapter without instrumenting either build.
        window.coverageMaps = () => [...document.querySelectorAll('.maplibregl-map')].map((container) => {
          const fiber = Object.keys(container).find((key) => key.startsWith('__reactFiber'));
          for (let node = container[fiber]; node; node = node.return) {
            for (let hook = node.memoizedState; hook; hook = hook.next) {
              const value = hook.memoizedState?.current;
              if (value?.map?.getMap) return value.map.getMap();
            }
          }
          return null;
        });
      });
      await page.waitForFunction(() => window.coverageMaps().filter((map) => map?.getLayer('ccaa-fill') || map?.getLayer('i-ccaa-fill')).length === 2);
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false, latency: profile.latency, downloadThroughput: profile.rate, uploadThroughput: profile.rate,
      });
      await page.evaluate(() => {
        window.measureCoverage = () => {
          window.coverageBenchmark = new Promise((done, reject) => {
            const start = performance.now();
            let firstMap;
            let map;
            let data;
            const check = () => {
              if (document.querySelector('[role="alert"]')) return reject(new Error('Coverage failed to load'));
              if (!map) {
                const maps = window.coverageMaps();
                const painted = maps.map((instance, index) => {
                  const layer = index ? 'i-coverage-fill' : 'coverage-fill';
                  if (!instance?.getLayer(layer)) return false;
                  const point = instance.project(index ? [-16.52, 28.28] : [-3.7, 40.4]);
                  if (instance.queryRenderedFeatures(point, { layers: [layer] }).length) return true;
                  return instance.isSourceLoaded('coverage') && instance.queryRenderedFeatures(undefined, { layers: [layer] }).length > 0;
                });
                if (!firstMap && painted[0]) firstMap = performance.now() - start;
                if (painted.length === 2 && painted.every(Boolean) && maps.every((instance) => instance.isSourceLoaded('coverage'))) {
                  map = performance.now() - start;
                }
              }
              if (!data && document.querySelector('.coverage-values dd') && !document.querySelector('.coverage-search input:disabled')) {
                data = performance.now() - start;
              }
              window.coverageProgress = { firstMap, map, data };
              if (map && data) return done({ firstMap, map, data, ready: Math.max(map, data) });
              requestAnimationFrame(check);
            };
            document.querySelector('a[href="#conectividad"]').click();
            requestAnimationFrame(check);
          });
        };
        window.measureCoverage();
      });
      async function waitForCoverage() {
        try {
          await page.waitForFunction(() => window.coverageBenchmark, undefined, { timeout: 60_000 });
        } catch (error) {
          console.error(await page.evaluate(() => window.coverageProgress));
          throw error;
        }
        return page.evaluate(() => window.coverageBenchmark);
      }
      const result = await waitForCoverage();
      const resources = await Promise.all(coverageResponses.map(async (response) => {
        assert(response.ok(), `HTTP ${response.status()} for ${response.url()}`);
        return Number(await response.headerValue('content-length'));
      }));
      await page.locator('a[href="#economia"]').click();
      await page.waitForFunction(() => document.querySelector('a[href="#economia"][aria-current="page"]') &&
        window.coverageMaps().every((map, index) => {
          const layer = index ? 'i-coverage-fill' : 'coverage-fill';
          return !map.getLayer(layer) || map.getPaintProperty(layer, 'fill-opacity') === 0;
        }));
      coverageResponses.length = 0;
      await page.evaluate(() => window.measureCoverage());
      const revisit = await waitForCoverage();
      if (i) results.push({
        ...result, bytes: resources.reduce((sum, size) => sum + size, 0), requests: resources.length,
        revisit: revisit.ready, revisitRequests: coverageResponses.length,
      });
      if (i === samples && process.env.COVERAGE_VERIFY) {
        await cdp.send('Network.emulateNetworkConditions', {
          offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
        });
        if (profileName === 'mobile') await page.getByRole('button', { name: 'Capas', exact: true }).click();
        await page.getByRole('button', { name: '5G', exact: true }).click();
        const search = page.getByRole('searchbox', { name: 'Buscar municipio' });
        await search.fill('38038');
        await page.getByRole('button', { name: /Santa Cruz de Tenerife/ }).click();
        await page.waitForFunction(() => window.coverageMaps()[0].getCenter().lng < -15);
        await page.locator('.inset').getByText('Canarias', { exact: true }).waitFor();
        const insetPoint = await page.evaluate(() => {
          const inset = window.coverageMaps()[1];
          const point = inset.project([-16.25, 28.46]);
          const rect = inset.getCanvas().getBoundingClientRect();
          return { x: rect.x + point.x, y: rect.y + point.y };
        });
        await page.mouse.click(insetPoint.x, insetPoint.y);
        await page.getByRole('heading', { name: 'Santa Cruz de Tenerife', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Cerrar detalle' }).click();
        await page.getByRole('heading', { name: 'Municipios con menos cobertura' }).waitFor();
      }
    } finally {
      await context.close();
    }
  }
  const percentile = (key, p) => {
    const values = results.map((item) => item[key]).sort((a, b) => a - b);
    return Math.round(values[Math.ceil(values.length * p) - 1]);
  };
  const metrics = ['firstMap', 'map', 'data', 'ready', 'revisit', 'bytes', 'requests', 'revisitRequests'];
  const summary = Object.fromEntries(metrics.map((key) => [key, { p50: percentile(key, .5), p95: percentile(key, .95) }]));
  console.log(JSON.stringify({ profile: profileName, samples, summary, results }, null, 2));
} finally {
  await browser?.close();
  server.close();
}
