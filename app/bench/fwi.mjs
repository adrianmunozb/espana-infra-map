import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';

const [baseline, optimized = 'dist', count = '3'] = process.argv.slice(2);
const samples = Number(count);
assert(baseline && Number.isInteger(samples) && samples > 0, 'Usage: node bench/fwi.mjs BASELINE [dist] [samples]');
const builds = [baseline, optimized].map((path) => resolve(path));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.geojson': 'application/json' };
const server = createServer(async (req, res) => {
  const [, build, ...components] = new URL(req.url, 'http://localhost').pathname.split('/');
  const root = builds[Number(build)];
  if (!root) return res.writeHead(404).end();
  const path = resolve(root, components.join('/') || 'index.html');
  if (!path.startsWith(root + sep)) return res.writeHead(403).end();
  try {
    const body = await readFile(path);
    res.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + server.address().port;
const day = new Date();
const today = day.toISOString().slice(0, 10);
day.setUTCDate(day.getUTCDate() + 1);
const tomorrow = day.toISOString().slice(0, 10);
const wms = (url) => new URL(url).searchParams.get('LAYERS') === 'mf010.fwi';
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] });
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    for (const [index] of builds.entries()) {
      const results = [];
      for (let sample = 0; sample < samples; sample++) {
        const context = await browser.newContext({ viewport, deviceScaleFactor: 1, ignoreHTTPSErrors: true });
        try {
          // Keep the real EFFIS network path. Isolate other live services.
          await context.route('**/*', (route) => {
            const url = route.request().url();
            if (url.startsWith(origin + '/') || wms(url)) return route.continue();
            if (url === 'https://tiles.openfreemap.org/planet') {
              return route.fulfill({ json: { tilejson: '3.0.0', tiles: ['https://bench.invalid/{z}/{x}/{y}.pbf'] } });
            }
            return route.fulfill({ status: url.endsWith('.pbf') ? 204 : 404 });
          });
          const page = await context.newPage();
          const requests = [];
          let bundleRequests = 0;
          page.on('request', (request) => {
            if (wms(request.url())) requests.push(request.url());
            if (request.url().endsWith('/data/fwi.json')) bundleRequests++;
          });
          await page.goto(`${origin}/${index}/#economia`);
          await page.evaluate(() => {
            window.fwiMaps = () => [...document.querySelectorAll('.maplibregl-map')].map((container) => {
              const fiber = Object.keys(container).find((key) => key.startsWith('__reactFiber'));
              for (let node = container[fiber]; node; node = node.return) {
                for (let hook = node.memoizedState; hook; hook = hook.next) {
                  const ref = hook.memoizedState?.current;
                  if (ref?.map?.getMap) return ref.map.getMap();
                }
              }
              return null;
            });
            window.fwiReady = (date, sample) => {
              const maps = window.fwiMaps();
              return maps.length === 2 && maps.every((map, index) => {
                const source = sample ? 'effis-fwi-' + date : 'effis-fwi';
                const layer = (index ? 'i-' : '') + source;
                const manager = map?.style?.tileManagers[source];
                return map?.getLayer(layer) && map.getLayoutProperty(layer, 'visibility') !== 'none'
                  && map.getPaintProperty(layer, 'raster-opacity') > 0
                  && (sample || manager?.getSource().tiles?.[0]?.includes('TIME=' + date))
                  && manager?.getRenderableIds().length > 0 && map.isSourceLoaded(source);
              });
            };
            window.measureFwi = (date, sample, click) => new Promise((done, reject) => {
              const start = performance.now();
              const timeout = setTimeout(() => reject(new Error('FWI did not render for ' + date)), 20000);
              const check = () => {
                if (!window.fwiReady(date, sample)) return requestAnimationFrame(check);
                clearTimeout(timeout);
                done(performance.now() - start);
              };
              click();
              requestAnimationFrame(check);
            });
          });
          await page.waitForFunction(() => {
            const maps = window.fwiMaps();
            return maps.length === 2 && maps.every((map) => map?.getSource('effis-fwi') && map.loaded());
          });
          const click = await page.evaluate(({ today, index }) => window.measureFwi(today, index,
            () => document.querySelector('a[href="#bosques"]').click()), { today, index });
          const initialRequests = requests.length;
          if (process.env.FWI_SCREENSHOTS && sample === 0) {
            await page.screenshot({ path: resolve(process.env.FWI_SCREENSHOTS, `fwi-${index}-${viewport.width}.png`) });
          }
          const dateChange = await page.evaluate(({ tomorrow, index }) => window.measureFwi(tomorrow, index,
            () => [...document.querySelectorAll('button')].find((button) => button.textContent === 'Mañana').click()), { tomorrow, index });
          if (index) {
            assert.equal(requests.length, 0, 'Prepared dates must make no WMS requests');
            assert.equal(bundleRequests, 1, 'The map must reuse the preloaded forecast bundle');
            await page.evaluate(() => {
              const input = document.querySelector('input[type=date]');
              Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '2025-07-14');
              input.dispatchEvent(new Event('input', { bubbles: true }));
              input.dispatchEvent(new Event('change', { bubbles: true }));
            });
            await page.waitForFunction(() => window.fwiReady('2025-07-14', false));
          }
          results.push({ click, dateChange, initialRequests });
        } finally {
          await context.close();
        }
      }
      const median = (key) => results.map((item) => item[key]).sort((a, b) => a - b)[Math.floor(results.length / 2)];
      console.log(JSON.stringify({ viewport, build: index ? 'optimized' : 'baseline',
        p50: { click: median('click'), dateChange: median('dateChange'), initialRequests: median('initialRequests') }, results }));
    }
  }
} finally {
  await browser?.close();
  server.close();
}
