"""Calidad del agua del Mar Menor desde Sentinel-2 (Copernicus, ESA).

Para cada mes desde abril de 2018 (inicio del archivo L2A armonizado en AWS)
elige la escena más despejada sobre la laguna, calcula:

  * Índice de clorofila NDCI = (B05 - B04) / (B05 + B04)
    (Mishra & Mishra 2012; usado en el Mar Menor por Zhan et al. 2022, Limnetica)
  * Turbidez estimada (FNU) con el algoritmo de banda única de Nechad et al. (2016)
    sobre la reflectancia de 665 nm: T = A·ρ / (1 − ρ/C), A = 366.14, C = 0.19563

y genera:

  app/public/data/sat/<fecha>_chl.png   mapa coloreado (PNG con transparencia)
  app/public/data/sat/<fecha>_turb.png
  app/public/data/marmenor_sat.json     índice de escenas, esquinas de la imagen,
                                         escalas de color y medianas por zona

Fuente: catálogo STAC abierto de Element 84 (colección sentinel-2-c1-l2a, tesela 30SXG),
sin registro. Las píxeles nubosas, con sombra o que no son agua (capa SCL) se descartan.

Uso:  python pipeline/build_marmenor_sat.py         (requiere rasterio, shapely, pillow, requests)
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

import numpy as np
import rasterio
import requests
from PIL import Image
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.transform import from_origin
from rasterio.windows import from_bounds
from shapely.geometry import Point, box, shape
from shapely.ops import transform as shp_transform

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "app" / "public" / "data"
SAT = OUT / "sat"
CACHE = ROOT / "data" / "raw" / "s2"
SAT.mkdir(parents=True, exist_ok=True)
CACHE.mkdir(parents=True, exist_ok=True)

STAC = "https://earth-search.aws.element84.com/v1/search"
COLLECTION = "sentinel-2-c1-l2a"
TILE = "MGRS-30SXG"
RES = 20  # m
START = (2018, 4)

os.environ.setdefault("AWS_NO_SIGN_REQUEST", "YES")
os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
os.environ.setdefault("CPL_VSIL_CURL_ALLOWED_EXTENSIONS", ".tif")
os.environ.setdefault("GDAL_HTTP_MAX_RETRY", "4")
os.environ.setdefault("GDAL_HTTP_RETRY_DELAY", "2")

from rasterio.warp import transform as _wt


class _T:
    """Transformación de coordenadas con el PROJ que trae rasterio (sin pyproj)."""
    def __init__(self, src, dst):
        self.src, self.dst = src, dst

    def transform(self, x, y):
        scalar = np.isscalar(x)
        xs, ys = _wt(self.src, self.dst, np.atleast_1d(x).tolist(), np.atleast_1d(y).tolist())
        return (xs[0], ys[0]) if scalar else (np.array(xs), np.array(ys))


TO_UTM = _T("EPSG:4326", "EPSG:32630")
TO_LL = _T("EPSG:32630", "EPSG:4326")

# Escalas fijas para que todos los meses sean comparables.
NDCI_RANGE = (-0.20, 0.25)
TURB_RANGE = (0.0, 15.0)  # FNU
CLEAR_SIGNAL = 0.008  # suma de reflectancias B04+B05 por debajo de la cual el agua se trata como clara
CHL_STOPS = ["#163a73", "#1f6fa3", "#22a7a3", "#5fcf6b", "#c9e04a", "#ffd23f"]
TURB_STOPS = ["#123c66", "#2f7aa0", "#8fb7a4", "#d9c48a", "#b9803c", "#6e3d12"]


def lagoon_utm():
    gj = json.loads((OUT / "marmenor.geojson").read_text(encoding="utf-8"))
    lag = next(f for f in gj["features"] if f["properties"].get("kind") == "lagoon")
    g = shp_transform(lambda x, y, z=None: TO_UTM.transform(x, y), shape(lag["geometry"]))
    return g


LAGOON = lagoon_utm()
WATER = LAGOON.buffer(-150)  # evita la orilla y los bajos arenosos (el fondo claro falsea la señal)
minx, miny, maxx, maxy = LAGOON.bounds
X0, Y1 = np.floor((minx - 200) / RES) * RES, np.ceil((maxy + 200) / RES) * RES
X1, Y0 = np.ceil((maxx + 200) / RES) * RES, np.floor((miny - 200) / RES) * RES
W, H = int((X1 - X0) / RES), int((Y1 - Y0) / RES)
TRANSFORM = from_origin(X0, Y1, RES, RES)
MASK = rasterize([(WATER, 1)], out_shape=(H, W), transform=TRANSFORM, dtype="uint8").astype(bool)


def ll(x, y):
    lon, lat = TO_LL.transform(x, y)
    return [round(lon, 6), round(lat, 6)]


CORNERS = [ll(X0, Y1), ll(X1, Y1), ll(X1, Y0), ll(X0, Y0)]  # TL, TR, BR, BL


def utm_geom_from_ll(g):
    return shp_transform(lambda x, y, z=None: TO_UTM.transform(x, y), g)


# Zonas de la laguna (cortes por latitud + entorno de la desembocadura del Albujón)
def lat_band(lat0, lat1):
    return utm_geom_from_ll(box(-1.2, lat0, -0.5, lat1))


ALBUJON = utm_geom_from_ll(Point(-0.853, 37.7205)).buffer(2500)
ZONES = {
    "norte": ("Cubeta norte", WATER.intersection(lat_band(37.765, 38.0)).difference(ALBUJON)),
    "centro": ("Cubeta central", WATER.intersection(lat_band(37.69, 37.765)).difference(ALBUJON)),
    "sur": ("Cubeta sur", WATER.intersection(lat_band(37.5, 37.69)).difference(ALBUJON)),
    "albujon": ("Desembocadura del Albujón", WATER.intersection(ALBUJON)),
}
ZONE_MASKS = {k: rasterize([(g, 1)], out_shape=(H, W), transform=TRANSFORM, dtype="uint8").astype(bool) & MASK
              for k, (_, g) in ZONES.items()}


def month_iter():
    y, m = START
    today = date.today()
    while (y, m) <= (today.year, today.month):
        yield y, m
        m += 1
        if m == 13:
            y, m = y + 1, 1


def search(y, m):
    nxt = (y + (m == 12), 1 if m == 12 else m + 1)
    body = {
        "collections": [COLLECTION],
        "datetime": f"{y:04d}-{m:02d}-01T00:00:00Z/{nxt[0]:04d}-{nxt[1]:02d}-01T00:00:00Z",
        "query": {"grid:code": {"eq": TILE}, "eo:cloud_cover": {"lt": 60}},
        "sortby": [{"field": "properties.eo:cloud_cover", "direction": "asc"}],
        "limit": 6,
    }
    r = requests.post(STAC, json=body, timeout=60)
    r.raise_for_status()
    return r.json()["features"]


def read_band(href, resampling):
    with rasterio.open(href) as src:
        win = from_bounds(X0, Y0, X1, Y1, src.transform)
        return src.read(1, window=win, out_shape=(H, W), resampling=resampling, boundless=True, fill_value=0)


def refl(item, key):
    a = item["assets"][key]
    rb = a["raster:bands"][0]
    raw = read_band(a["href"], Resampling.average).astype("float32")
    out = raw * rb.get("scale", 1e-4) + rb.get("offset", 0.0)
    out[raw == 0] = np.nan
    return out


def process_item(item):
    scl = read_band(item["assets"]["scl"]["href"], Resampling.nearest)
    clear = MASK & (scl == 6)
    frac = clear.sum() / MASK.sum()
    if frac < 0.6:
        return frac, None
    # Corrección simple de brillo solar y efecto atmosférico residual: el agua no refleja
    # en el SWIR (2,2 µm), así que lo que se mide ahí se resta a las demás bandas.
    sw = refl(item, "swir22")
    b04, b05 = refl(item, "red") - sw, refl(item, "rededge1") - sw
    with np.errstate(invalid="ignore", divide="ignore"):
        ndci = np.clip((b05 - b04) / (b05 + b04), -0.5, 0.5)
        # En agua muy clara apenas hay señal en el rojo y el red-edge y el cociente se vuelve
        # ruido. Ahí la clorofila es baja: se asigna el mínimo de la escala ("agua clara").
        ndci[(b04 + b05) < CLEAR_SIGNAL] = NDCI_RANGE[0]
        rho = np.clip(b04, 0, 0.18)
        turb = 366.14 * rho / (1 - rho / 0.19563)
    ndci[~clear] = np.nan
    turb[~clear] = np.nan
    # Descarta brillo solar/espuma: reflectancia roja muy alta
    bad = (sw > 0.08) | (b04 < -0.005)
    ndci[bad] = np.nan
    turb[bad] = np.nan
    return frac, (ndci.astype("float16"), turb.astype("float16"))


def do_month(ym):
    y, m = ym
    key = f"{y:04d}-{m:02d}"
    cached = CACHE / f"{key}.npz"
    if cached.exists():
        z = np.load(cached, allow_pickle=False)
        if str(z["date"]) == "":
            return None
        return {"date": str(z["date"]), "id": str(z["id"]), "clear": float(z["clear"]), "ndci": z["ndci"], "turb": z["turb"]}
    try:
        items = search(y, m)
    except Exception as e:  # red caída: no cachear, se reintentará
        print(f"  {key}: error STAC {e}", file=sys.stderr)
        return None
    best = None
    for it in items:
        try:
            frac, arrs = process_item(it)
        except Exception as e:
            print(f"  {key}: error leyendo {it['id']}: {e}", file=sys.stderr)
            continue
        if arrs is not None and (best is None or frac > best[0]):
            best = (frac, it, arrs)
        if best and best[0] >= 0.92:
            break
    if best is None:
        np.savez_compressed(cached, date=np.array(""), id=np.array(""), clear=np.array(0.0),
                            ndci=np.zeros((1, 1), "float16"), turb=np.zeros((1, 1), "float16"))
        print(f"  {key}: sin escena despejada")
        return None
    frac, it, (ndci, turb) = best
    d = it["properties"]["datetime"][:10]
    np.savez_compressed(cached, date=np.array(d), id=np.array(it["id"]), clear=np.array(frac), ndci=ndci, turb=turb)
    print(f"  {key}: {it['id']} despejado {frac:.0%}")
    return {"date": d, "id": it["id"], "clear": float(frac), "ndci": ndci, "turb": turb}


def hex2rgb(h):
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


def palette(stops, n=64):
    cs = np.array([hex2rgb(s) for s in stops], dtype=float)
    t = np.linspace(0, len(stops) - 1, n)
    i = np.clip(np.floor(t).astype(int), 0, len(stops) - 2)
    f = (t - i)[:, None]
    return (cs[i] * (1 - f) + cs[i + 1] * f).round().astype(np.uint8)


def png_palette(stops, n=64) -> list[int]:
    flat = [0, 0, 0] + palette(stops, n).flatten().tolist()
    return flat + [0] * (768 - len(flat))


def pixels(arr, rng, n=64):
    """Índices de paleta de la imagen (0 = transparente)."""
    a = arr.astype("float32")
    valid = np.isfinite(a)
    idx = np.clip(((a - rng[0]) / (rng[1] - rng[0]) * (n - 1)).round(), 0, n - 1)
    return np.where(valid, idx + 1, 0).astype(np.uint8)


def save_png(idx, stops, path):
    img = Image.fromarray(idx, mode="P")
    img.putpalette(png_palette(stops))
    img.save(path, optimize=True, transparency=0)


def to_png(arr, rng, stops, path):
    save_png(pixels(arr, rng), stops, path)


# Índices planos de cada zona: las medianas se calculan solo sobre esos píxeles en lugar
# de recorrer la imagen entera con una máscara booleana por zona.
MASK_IDX = np.flatnonzero(MASK)
ZONE_IDX = {k: np.flatnonzero(zm) for k, zm in ZONE_MASKS.items()}
ZONE_N = {k: int(zm.sum()) for k, zm in ZONE_MASKS.items()}


def zstats(arr):
    flat = arr.reshape(-1)
    out = {}
    for k, ix in ZONE_IDX.items():
        v = flat[ix].astype("float32")
        v = v[np.isfinite(v)]
        out[k] = None if v.size < 0.3 * ZONE_N[k] else round(float(np.median(v)), 3)
    v = flat[MASK_IDX].astype("float32")
    v = v[np.isfinite(v)]
    out["laguna"] = round(float(np.median(v)), 3) if v.size else None
    return out


# Índice de lo ya procesado (data/raw/s2/index.json, viaja con la caché de las escenas):
# por mes, el hash del .npz, sus medianas y el hash de cada PNG. Si el .npz no cambia y
# los PNG del repositorio son los que se generaron, el mes no se vuelve a leer; si cambia
# pero la imagen resultante es idéntica píxel a píxel, el PNG no se reescribe (sin
# commits de imágenes que solo cambian de bytes).
INDEX = CACHE / "index.json"


def _sha(b: bytes) -> str:
    return hashlib.sha1(b).hexdigest()


def _version() -> str:
    h = hashlib.sha1(Path(__file__).read_bytes())
    h.update((OUT / "marmenor.geojson").read_bytes())
    return h.hexdigest()[:16]


def _from_npz(raw: bytes):
    z = np.load(io.BytesIO(raw), allow_pickle=False)
    if str(z["date"]) == "":
        return None
    return {"date": str(z["date"]), "id": str(z["id"]), "clear": float(z["clear"]), "ndci": z["ndci"], "turb": z["turb"]}


def _png_ok(stem, sums) -> bool:
    for suf in ("chl", "turb"):
        p = SAT / f"{stem}_{suf}.png"
        if not p.exists() or _sha(p.read_bytes()) != sums.get(suf):
            return False
    return True


def _drop_pngs(stem):
    for suf in ("chl", "turb"):
        (SAT / f"{stem}_{suf}.png").unlink(missing_ok=True)


def process_month(ym, prev: dict | None):
    """Devuelve la entrada del índice para el mes (o None si no se pudo descargar)."""
    key = f"{ym[0]:04d}-{ym[1]:02d}"
    cached = CACHE / f"{key}.npz"
    if cached.exists():
        raw = cached.read_bytes()
        h = _sha(raw)
        if prev and prev.get("npz") == h:
            sc = prev.get("scene")
            if sc is None:
                if prev.get("discard"):
                    _drop_pngs(prev["discard"])
                return prev
            if _png_ok(sc["date"], prev["png"]):
                return prev
        r = _from_npz(raw)
    else:
        r = do_month(ym)
        if not cached.exists():
            return None  # error de red: se reintentará
        h = _sha(cached.read_bytes())
    if r is None:
        return {"npz": h, "scene": None}
    stem = r["date"]
    ndci, turb = r["ndci"].copy(), r["turb"].copy()
    ndci[~MASK] = np.nan
    turb[~MASK] = np.nan
    zn, zt = zstats(ndci), zstats(turb)
    # Control de calidad: escenas sin suficientes píxeles válidos en la laguna.
    if zt["laguna"] is None or zn["laguna"] is None:
        print(f"  {stem}: descartada por control de calidad")
        _drop_pngs(stem)
        return {"npz": h, "scene": None, "discard": stem}
    pix, sums = {}, {}
    for suf, arr, rng, stops in (("chl", ndci, NDCI_RANGE, CHL_STOPS), ("turb", turb, TURB_RANGE, TURB_STOPS)):
        idx = pixels(arr, rng)
        pix[suf] = _sha(idx.tobytes() + bytes(png_palette(stops)))
        path = SAT / f"{stem}_{suf}.png"
        old = (prev or {}).get("png", {}).get(suf)
        if (prev or {}).get("pix", {}).get(suf) == pix[suf] and path.exists() and _sha(path.read_bytes()) == old:
            sums[suf] = old
            continue
        save_png(idx, stops, path)
        sums[suf] = _sha(path.read_bytes())
    scene = {"date": r["date"], "id": r["id"], "clear": round(r["clear"], 3), "ndci": zn, "turb": zt}
    return {"npz": h, "scene": scene, "pix": pix, "png": sums}


def main():
    months = list(month_iter())
    print(f"Rejilla {W}×{H} px a {RES} m · {len(months)} meses")
    ver = _version()
    try:
        index = json.loads(INDEX.read_text(encoding="utf-8"))
        prev = index.get("months", {}) if index.get("version") == ver else {}
    except (OSError, ValueError):
        prev = {}
    with ThreadPoolExecutor(max_workers=6) as ex:
        entries = list(ex.map(lambda ym: process_month(ym, prev.get(f"{ym[0]:04d}-{ym[1]:02d}")), months))
    done = {}
    scenes = []
    for ym, e in zip(months, entries):
        if e is None:
            continue
        done[f"{ym[0]:04d}-{ym[1]:02d}"] = e
        if e["scene"] is not None:
            scenes.append(e["scene"])
    INDEX.write_text(json.dumps({"version": ver, "months": done}, separators=(",", ":")), encoding="utf-8")
    zones_ll = {k: {"name": n, "geometry": json.loads(json.dumps(
        shp_transform(lambda x, y, z=None: TO_LL.transform(x, y), g.simplify(40)).__geo_interface__))}
        for k, (n, g) in ZONES.items()}
    meta = {
        "source": {
            "name": "Copernicus Sentinel-2 L2A (ESA), colección sentinel-2-c1-l2a vía Element 84 Earth Search",
            "url": "https://element84.com/earth-search/",
        },
        "method": {
            "ndci": "NDCI = (B05 − B04)/(B05 + B04), índice relativo de clorofila-a (Mishra & Mishra 2012), tras restar la banda SWIR de 2,2 µm. Donde la señal es mínima (agua muy clara) se asigna el valor más bajo de la escala.",
            "turb": "Turbidez estimada con Nechad et al. (2016) a 665 nm, en FNU.",
        },
        "resolution_m": RES,
        "corners": CORNERS,
        "ranges": {"ndci": NDCI_RANGE, "turb": TURB_RANGE},
        "stops": {"ndci": CHL_STOPS, "turb": TURB_STOPS},
        "zones": zones_ll,
        "scenes": sorted(scenes, key=lambda s: s["date"]),
    }
    text = json.dumps(meta, ensure_ascii=False, separators=(",", ":"))
    out = OUT / "marmenor_sat.json"
    if not (out.exists() and out.read_text(encoding="utf-8") == text):
        out.write_text(text, encoding="utf-8")
    print(f"OK: {len(scenes)} escenas -> {out}")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--test":
        START = (2025, 7)
        for ym in [(2018, 6), (2019, 10), (2021, 8), (2023, 7), (2025, 7)]:
          r = do_month(ym)
          if r:
            for nm, a in (("ndci", r["ndci"]), ("turb", r["turb"])):
                v = a.astype("float32")[MASK]
                v = v[np.isfinite(v)]
                print("   ", nm, np.percentile(v, [2, 25, 50, 75, 98]).round(3))
            (CACHE / f"{ym[0]:04d}-{ym[1]:02d}.npz").unlink()
    else:
        main()
