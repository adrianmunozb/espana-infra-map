import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';

const source = new URL('../public/data/conectividad.geojson', import.meta.url);
const target = new URL('../public/data/connectivity/', import.meta.url);
const metadata = new URL('../src/connectivity.generated.json', import.meta.url);
const input = await readFile(source);
const script = await readFile(new URL(import.meta.url));
const hash = createHash('sha256').update(input).update(script).digest('hex').slice(0, 16);
const tileRoot = new URL(hash + '/', target);
try {
  const cached = JSON.parse(await readFile(metadata));
  await readFile(new URL('municipalities.json', tileRoot));
  if (cached.version === hash) process.exit(0);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const minzoom = 3;
const maxzoom = 10;
const metrics = ['ftth', 'gigabit', 'mobile', 'band'];
const thresholds = [50, 80, 95, 99];
const { date, national, features } = JSON.parse(input);
const bounds = [Infinity, Infinity, -Infinity, -Infinity];
const municipalities = [];

function extend(bounds, x, y) {
  bounds[0] = Math.min(bounds[0], x);
  bounds[1] = Math.min(bounds[1], y);
  bounds[2] = Math.max(bounds[2], x);
  bounds[3] = Math.max(bounds[3], y);
}

for (const { geometry, properties } of features) {
  const { code, name, province } = properties;
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  for (const [outer] of polygons) for (const [x, y] of outer) extend(box, x, y);
  extend(bounds, box[0], box[1]);
  extend(bounds, box[2], box[3]);
  municipalities.push([code, name, province, ...metrics.map((metric) => properties[metric]), box]);
}

const collection = { type: 'FeatureCollection', features: features.map(({ geometry, properties }) => ({
  type: 'Feature',
  geometry,
  properties: {
    code: properties.code,
    ...Object.fromEntries(metrics.flatMap((metric) => properties[metric] == null ? [] : [
      [metric, thresholds.filter((cutoff) => properties[metric] >= cutoff).length],
    ])),
  },
})) };
const index = new GeoJSONVT(collection, { maxZoom: maxzoom, tolerance: 3, extent: 4096, buffer: 64 });
const tileKeys = [];
function tileX(lon, zoom) {
  return Math.floor((lon + 180) / 360 * 2 ** zoom);
}
function tileY(lat, zoom) {
  return Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** zoom);
}

for (let z = minzoom; z <= maxzoom; z++) {
  for (let x = tileX(bounds[0], z); x <= tileX(bounds[2], z); x++) {
    const tiles = [];
    for (let y = tileY(bounds[3], z); y <= tileY(bounds[1], z); y++) {
      const tile = index.getTile(z, x, y);
      if (!tile?.features.length) continue;
      const key = `${z}/${x}/${y}`;
      tileKeys.push(key);
      tiles.push([key, fromGeojsonVt({ municipalities: tile }, { version: 2 })]);
    }
    if (tiles.length) {
      await mkdir(new URL(`${z}/${x}/`, tileRoot), { recursive: true });
      await Promise.all(tiles.map(([key, pbf]) => writeFile(new URL(key + '.pbf', tileRoot), pbf)));
    }
  }
}
await writeFile(new URL('municipalities.json', tileRoot), JSON.stringify(municipalities));
await writeFile(metadata, JSON.stringify({ date, national, bounds, minzoom, maxzoom, version: hash, tileKeys }));
const outputRoot = await realpath(target);
for (const entry of await readdir(outputRoot, { withFileTypes: true })) {
  if (!entry.isDirectory() || !/^[a-f0-9]{16}$/.test(entry.name) || entry.name === hash) continue;
  const previous = await realpath(join(outputRoot, entry.name));
  if (dirname(previous) !== outputRoot) throw new Error('Invalid coverage output directory');
  await rm(previous, { recursive: true });
}
console.log(`Coverage data generated in ${fileURLToPath(tileRoot)}`);
