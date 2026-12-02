// /firms/<SENSOR>/5 -> NASA FIRMS, API de área (focos activos de los últimos 5 días sobre España)
//
// La API pide una clave gratuita (MAP_KEY, https://firms.modaps.eosdis.nasa.gov/api/map_key/).
// Se guarda como variable de entorno FIRMS_MAP_KEY en Cloudflare Pages y nunca llega al navegador.
// Caché de 15 min: FIRMS actualiza cada pocas horas por pasada de satélite, así que
// el origen recibe como mucho 4 sensores × 4 peticiones por hora, haya los usuarios que haya.
import { makeProxy } from '../_lib/proxy';

// Península, Baleares, Canarias, Ceuta y Melilla (oeste, sur, este, norte). Igual que en vite.config.ts.
export const FIRMS_BBOX = '-18.5,27.4,4.6,44.1';
const SENSORS = ['VIIRS_SNPP_NRT', 'VIIRS_NOAA20_NRT', 'VIIRS_NOAA21_NRT', 'MODIS_NRT'];

export const onRequestGet = makeProxy({
  origin: 'https://firms.modaps.eosdis.nasa.gov/api/area/csv',
  allow: SENSORS.map((s) => `${s}/5`),
  ttl: 900,
  type: 'text/csv; charset=utf-8',
  upstream: (path, env) => {
    const key = env.FIRMS_MAP_KEY;
    if (typeof key !== 'string' || !key) return null;
    const [sensor, days] = path.split('/');
    return `https://firms.modaps.eosdis.nasa.gov/api/area/csv/${key}/${sensor}/${FIRMS_BBOX}/${days}`;
  },
  // Con una clave mala o agotada FIRMS responde 200 con un texto de error en vez de CSV
  check: (body) => new TextDecoder().decode(body.slice(0, 16)).startsWith('latitude'),
});
