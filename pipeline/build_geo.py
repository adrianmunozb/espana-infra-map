"""Genera las capas geográficas de la app:

  app/public/data/ccaa.geojson      comunidades autónomas (código INE)
  app/public/data/hsr.geojson       líneas de alta velocidad (OSM)
  app/public/data/motorways.geojson autovías/autopistas (OSM, o Natural Earth si OSM no está)
  app/public/data/rail.geojson      ferrocarril principal (OSM, opcional)
  app/public/data/marmenor.geojson  laguna del Mar Menor reconstruida desde la costa OSM
  app/public/data/infra.json        km de red por comunidad (indicadores de infraestructura)

Cada paso guarda su resultado en data/raw/.cache, con una clave que depende de sus
ficheros de entrada (tamaño y fecha) y del código de este script: si nada ha cambiado
se reutiliza y los ficheros de salida idénticos no se reescriben.

Uso:  python pipeline/build_geo.py            (--no-cache para recalcularlo todo)
"""
from __future__ import annotations

import glob
import hashlib
import json
import math
import os
import pickle
import sys
from pathlib import Path

import numpy as np
import shapely
from shapely import STRtree
from shapely.geometry import LineString, Point, box, mapping, shape
from shapely.ops import polygonize, unary_union

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
OUT = ROOT / "app" / "public" / "data"
CACHE = RAW / ".cache"
USE_CACHE = True

NAME_TO_CODE = {
    "Andalucia": "01", "Aragon": "02", "Asturias": "03", "Baleares": "04", "Canarias": "05",
    "Cantabria": "06", "Castilla-Leon": "07", "Castilla-La Mancha": "08", "Cataluña": "09",
    "Valencia": "10", "Extremadura": "11", "Galicia": "12", "Madrid": "13", "Murcia": "14",
    "Navarra": "15", "Pais Vasco": "16", "La Rioja": "17", "Ceuta": "18", "Melilla": "19",
}

R = 6371.0


# --------------------------------------------------------------------------- caché de pasos

def _key(*paths) -> str:
    """Clave de un paso: código de este script + nombre, tamaño y fecha de cada entrada."""
    h = hashlib.sha1(Path(__file__).read_bytes())
    for p in paths:
        p = Path(p)
        st = p.stat() if p.exists() else None
        h.update(f"{p.name}:{st.st_size if st else -1}:{st.st_mtime_ns if st else -1};".encode())
    return h.hexdigest()[:16]


def memo(name: str, key: str, fn):
    if not USE_CACHE:
        return fn()
    f = CACHE / f"{name}-{key}.pkl"
    if f.exists():
        try:
            return pickle.loads(f.read_bytes())
        except Exception:  # noqa: BLE001  caché corrupta: se recalcula
            pass
    val = fn()
    CACHE.mkdir(parents=True, exist_ok=True)
    for old in CACHE.glob(f"{name}-*.pkl"):
        old.unlink(missing_ok=True)
    f.write_bytes(pickle.dumps(val, protocol=pickle.HIGHEST_PROTOCOL))
    return val


# --------------------------------------------------------------------------- utilidades

def rnd(geom, nd=5):
    """Redondea coordenadas para aligerar el GeoJSON."""
    g = mapping(geom)
    t, c = g["type"], g["coordinates"]
    if t == "Point":
        return {"type": t, "coordinates": [round(c[0], nd), round(c[1], nd)]}
    if t in ("LineString", "MultiPoint", "LinearRing"):
        return {"type": t, "coordinates": [[round(p[0], nd), round(p[1], nd)] for p in c]}
    if t in ("Polygon", "MultiLineString"):
        return {"type": t, "coordinates": [[[round(p[0], nd), round(p[1], nd)] for p in r] for r in c]}
    if t == "MultiPolygon":
        return {"type": t, "coordinates": [[[[round(p[0], nd), round(p[1], nd)] for p in r] for r in pg] for pg in c]}

    def r(x):  # cualquier otro caso: recorrido genérico
        if isinstance(x[0], (list, tuple)):
            return [r(y) for y in x]
        return [round(x[0], nd), round(x[1], nd)]
    return {"type": t, "coordinates": r(c)}


def fc_text(feats) -> str:
    return json.dumps({"type": "FeatureCollection", "features": feats}, ensure_ascii=False, separators=(",", ":"))


def write_text(name: str, text: str, n: int | None = None):
    """Escribe un fichero de salida solo si su contenido cambia."""
    p = OUT / name
    data = text.replace("\n", os.linesep).encode("utf-8")  # igual que write_text en modo texto
    if not (p.exists() and p.stat().st_size == len(data) and p.read_bytes() == data):
        p.write_bytes(data)
    if n is not None:
        print(f"-> {name}: {n} features, {len(data)/1e6:.2f} MB")
    else:
        print(f"-> {name}")


def write(name, feats):
    write_text(name, fc_text(feats), len(feats))


def lines_from_overpass(paths, keep=lambda t: True):
    """Vías de un volcado Overpass (`out geom`) como [(LineString, tags)], creadas en bloque."""
    tags, coords, sizes = [], [], []
    for p in paths:
        d = json.loads(Path(p).read_text(encoding="utf-8"))
        for e in d["elements"]:
            if e["type"] != "way" or "geometry" not in e or not keep(e.get("tags", {})):
                continue
            g = e["geometry"]
            if len(g) >= 2:
                coords.extend((q["lon"], q["lat"]) for q in g)
                sizes.append(len(g))
                tags.append(e.get("tags", {}))
    if not sizes:
        return []
    geoms = shapely.linestrings(np.asarray(coords, dtype=float), indices=np.repeat(np.arange(len(sizes)), sizes))
    return list(zip(geoms.tolist(), tags))


def near(geoms, regions, dist: float) -> np.ndarray:
    """Máscara de las geometrías a menos de `dist` grados de alguna región.

    Equivale a `g.intersects(unary_union(regiones).buffer(dist))` sin construir la unión
    ni el buffer de toda la costa (lo más caro del script): consulta un STRtree con
    el predicado `dwithin`, que usa la distancia exacta."""
    tree = STRtree([g for _, g in regions])
    hit = np.zeros(len(geoms), dtype=bool)
    if len(geoms):
        idx = tree.query(np.asarray(geoms, dtype=object), predicate="dwithin", distance=dist)
        hit[idx[0]] = True
    return hit


_POOL = None


def parallel_ranges(total, fn, parts=4, min_chunk=20000):
    """Ejecuta fn(a, b) sobre trozos de [0, total) en hilos (numpy suelta el GIL)."""
    global _POOL
    k = max(1, min(parts, total // min_chunk))
    if k == 1:
        fn(0, total)
        return
    if _POOL is None:
        from concurrent.futures import ThreadPoolExecutor
        _POOL = ThreadPoolExecutor(parts)
    bounds = np.linspace(0, total, k + 1).astype(int)
    list(_POOL.map(lambda i: fn(int(bounds[i]), int(bounds[i + 1])), range(k)))


def interpolate_samples(geoms, n):
    """Coordenadas de `line_interpolate_point(g, i/n, normalized=True)` para i = 0..n de
    cada línea, en bloque y con las mismas operaciones de coma flotante que GEOS
    (LengthLocationMap.getLocationForward + pointAlongSegmentByFraction), así que el
    resultado es bit a bit el mismo. GEOS recorre la línea desde el principio para cada
    punto (coste cuadrático en las líneas largas); aquí, como las distancias objetivo
    crecen con i, basta con saber en qué muestra empieza cada segmento."""
    coords, own = shapely.get_coordinates(geoms, return_index=True)
    X, Y = coords[:, 0], coords[:, 1]
    m = len(geoms)
    nv = np.bincount(own, minlength=m)
    cstart = np.cumsum(nv) - nv
    nseg = nv - 1
    cnt = n + 1

    # Longitud acumulada de cada línea sumando en el mismo orden que GEOS: las líneas se
    # agrupan por número de segmentos (como mucho el doble dentro de un grupo) y cada
    # grupo es una matriz con una fila por línea.
    segl = np.sqrt(np.diff(X) ** 2 + np.diff(Y) ** 2)
    sidx = np.flatnonzero(np.diff(own) == 0)  # segmentos dentro de una misma línea
    segl = segl[sidx]
    sstart = np.cumsum(nseg) - nseg  # primer segmento de cada línea
    cum = np.empty(segl.size)
    order = np.argsort(nseg, kind="stable")
    sn = nseg[order]
    i = 0
    while i < m:
        j = int(np.searchsorted(sn, max(1, sn[i]) * 2, side="right"))
        rows = order[i:j]
        K = int(sn[j - 1])
        i = j
        if K == 0:
            continue
        col = np.arange(K)
        valid = col[None, :] < nseg[rows][:, None]
        at = sstart[rows][:, None] + col[None, :]
        mat = np.where(valid, segl[np.where(valid, at, 0)], 0.0)
        cum[at[valid]] = np.cumsum(mat, axis=1)[valid]
    L = cum[sstart + nseg - 1]
    segline = np.repeat(np.arange(m), nseg)

    # B[j] = primera muestra k con (k/n)*L >= cum[j]: estimación y ajuste exacto
    nn, LL = n[segline], L[segline]
    with np.errstate(invalid="ignore", divide="ignore"):
        B = np.ceil(cum / LL * nn)
    B = np.clip(np.nan_to_num(B, nan=0.0), 0, nn + 1).astype(np.int64)
    while True:
        dec = (B > 0) & ((B - 1) / nn * LL >= cum)
        inc = (B <= nn) & (B / nn * LL < cum)
        if not (dec.any() or inc.any()):
            break
        B = B - dec + inc

    # una casilla por segmento más una final por línea (muestras más allá del final),
    # en el orden de la línea: segmento 0, 1, ..., casilla final
    ns_tot = segl.size
    nslot = ns_tot + m
    seg_pos = np.arange(ns_tot) + segline
    end_pos = sstart + nseg + np.arange(m)
    endB = np.empty(nslot, dtype=np.int64)
    endB[seg_pos], endB[end_pos] = B, cnt  # muestras acumuladas al cerrar cada casilla
    prevB = np.empty(nslot, dtype=np.int64)
    prevB[1:] = endB[:-1]
    prevB[end_pos - nseg] = 0  # primera casilla de cada línea
    counts = endB - prevB
    v0 = np.empty(nslot, dtype=np.int64)
    v0[seg_pos] = sidx
    v0[end_pos] = cstart + nseg
    v1 = v0.copy()
    v1[seg_pos] += 1
    before = np.zeros(nslot)
    before[seg_pos[1:]] = cum[:-1]
    before[end_pos - nseg] = 0.0
    before[end_pos] = 0.0
    sl = np.ones(nslot)
    sl[seg_pos] = segl
    x0, y0, x1, y1 = X[v0], Y[v0], X[v1], Y[v1]
    dx, dy = x1 - x0, y1 - y0
    s_n = np.repeat(n, nseg + 1)
    s_L = np.repeat(L, nseg + 1)
    kshift = prevB - (np.cumsum(counts) - counts)  # k de la muestra = índice global + kshift

    total = int(cnt.sum())
    slot = np.repeat(np.arange(nslot), counts)
    ox = np.empty(total)
    oy = np.empty(total)

    def fill(a, b):
        sid = slot[a:b]
        k = np.arange(a, b) + kshift[sid]
        tgt = k / s_n[sid] * s_L[sid]
        f = (tgt - before[sid]) / sl[sid]
        X0, Y0 = x0[sid], y0[sid]
        ox[a:b] = X0 + f * dx[sid]
        oy[a:b] = Y0 + f * dy[sid]
        fix = np.flatnonzero((f <= 0) | (f >= 1) | (tgt <= 0))
        if len(fix):
            q = sid[fix]
            low = (f[fix] <= 0) | (tgt[fix] <= 0)
            ox[a + fix] = np.where(low, x0[q], x1[q])
            oy[a + fix] = np.where(low, y0[q], y1[q])

    parallel_ranges(total, fill)
    return ox, oy


def route_km_by_region(lines, regions, cell_km=0.3):
    """Longitud aproximada de RUTA (no de vía): muestrea puntos cada ~100 m y
    cuenta celdas de ~300 m únicas, así las dobles vías/calzadas no cuentan doble.

    Versión vectorizada: los puntos de muestreo salen de `interpolate_samples` (mismas
    coordenadas que `interpolate` punto a punto), cada celda se resuelve con su primer
    punto en el mismo orden que el recorrido original y la comunidad de cada celda se
    consulta en bloque con `contains_xy` tras un filtro por recuadro."""
    if not lines:
        return {}
    geoms = np.asarray([ln for ln, _ in lines], dtype=object)
    codes = [c for c, _ in regions]
    lat0 = 40.0
    dlat = cell_km / 111.0
    dlon = cell_km / (111.0 * math.cos(math.radians(lat0)))
    step = 0.1 / 111.0

    n = np.maximum(2, (shapely.length(geoms) / step).astype(np.int64))
    x, y = interpolate_samples(geoms, n)
    kx = np.trunc(x / dlon).astype(np.int64)
    ky = np.trunc(y / dlat).astype(np.int64)
    key = ((kx + (1 << 30)) << 31) | (ky + (1 << 30))
    keep = np.flatnonzero(np.r_[True, key[1:] != key[:-1]])  # los vecinos suelen caer en la misma celda
    _, fi = np.unique(key[keep], return_index=True)
    first = np.sort(keep[fi])  # primera aparición de cada celda, en el orden del bucle original
    cx, cy = x[first], y[first]

    rgeoms = [g for _, g in regions]
    hit = np.full(len(first), -1, dtype=np.int64)
    nhit = np.zeros(len(first), dtype=np.int64)
    for ri, g in enumerate(rgeoms):
        x0, y0, x1, y1 = g.bounds
        idx = np.flatnonzero((cx >= x0) & (cx <= x1) & (cy >= y0) & (cy <= y1))
        if not len(idx):
            continue
        shapely.prepare(g)
        inside = idx[shapely.contains_xy(g, cx[idx], cy[idx])]
        nhit[inside] += 1
        hit[inside] = np.where(hit[inside] < 0, ri, hit[inside])
    multi = np.flatnonzero(nhit > 1)
    if len(multi):  # solapes en las fronteras: el orden exacto del original
        tree = STRtree(rgeoms)
        for q in multi.tolist():
            pt = Point(cx[q], cy[q])
            hit[q] = next(i for i in tree.query(pt) if rgeoms[i].contains(pt))

    km: dict[str, float] = {}
    h = hit[hit >= 0]
    if len(h):
        uniq, firstpos, counts = np.unique(h, return_index=True, return_counts=True)
        acc = np.cumsum(np.full(int(counts.max()), cell_km))  # suma repetida, igual que km += cell_km
        for k in np.argsort(firstpos):
            km[codes[uniq[k]]] = float(acc[counts[k] - 1])
    return km


# --------------------------------------------------------------------------- pasos

def load_regions(path):
    comm = json.loads(Path(path).read_text(encoding="utf-8"))
    regions = []
    for f in comm["features"]:
        code = NAME_TO_CODE[f["properties"]["name"]]
        regions.append((code, shape(f["geometry"]).buffer(0)))
    return regions


def ne_lines(path, regions, dist, keep=lambda p: True):
    """Partes de las líneas de Natural Earth que tocan España (con margen `dist`)."""
    ne = json.loads(Path(path).read_text(encoding="utf-8"))
    gs = [shape(f["geometry"]) for f in ne["features"] if keep(f["properties"])]
    mask = near(gs, regions, dist)
    out = []
    for g, ok in zip(gs, mask):
        if ok:
            for part in getattr(g, "geoms", [g]):
                out.append((part, {}))
    return out


def step_hsr(regions):
    hsr = lines_from_overpass([RAW / "hsr.json"], keep=lambda t: t.get("service") in (None, ""))
    feats = []
    for ln, t in hsr:
        sp = t.get("maxspeed", "")
        feats.append({"type": "Feature", "properties": {
            "name": t.get("name", ""), "speed": int(sp) if sp.isdigit() else None},
            "geometry": rnd(ln.simplify(0.0003), 4)})
    return len(hsr), fc_text(feats), len(feats), route_km_by_region(hsr, regions)


def step_motorways(regions, tiles):
    if len(tiles) >= 13:
        mw = lines_from_overpass(tiles)
        src = "OpenStreetMap (highway=motorway)"
        tol = 0.0006
    else:
        mw = ne_lines(RAW / "ne_10m_roads.geojson", regions, 0.05, keep=lambda p: p["type"] == "Major Highway")
        src = "Natural Earth 1:10M (Major Highway)"
        tol = 0.001
    feats = [{"type": "Feature", "properties": {"ref": t.get("ref", "")}, "geometry": rnd(ln.simplify(tol), 4)} for ln, t in mw]
    return len(mw), src, fc_text(feats), len(feats), route_km_by_region(mw, regions, cell_km=0.4)


def step_rail(regions, rtiles):
    if rtiles:
        rl = lines_from_overpass(rtiles, keep=lambda t: t.get("highspeed") != "yes" and not t.get("service"))
        feats = [{"type": "Feature", "properties": {}, "geometry": rnd(ln.simplify(0.0008), 4)} for ln, _ in rl]
        return fc_text(feats), len(feats), {"rail_km": route_km_by_region(rl, regions)}
    rl = ne_lines(RAW / "ne_10m_railroads.geojson", regions, 0.02)
    feats = [{"type": "Feature", "properties": {}, "geometry": rnd(ln.simplify(0.001), 4)} for ln, _ in rl]
    return fc_text(feats), len(feats), {"rail_source": "Natural Earth 1:10M"}


def step_marmenor():
    d = json.loads((RAW / "mm_coast.json").read_text(encoding="utf-8"))
    coast = [LineString([(p["lon"], p["lat"]) for p in e["geometry"]]) for e in d["elements"] if e["type"] == "way"]
    bb = box(-0.98, 37.52, -0.64, 37.90)
    faces = list(polygonize(unary_union(coast + [bb.exterior])))
    c = Point(-0.80, 37.73)
    water = [p for p in faces if p.contains(c)][0]
    r = 0.0015  # "apertura" morfológica: corta las golas (canales de ~100 m)
    opened = water.buffer(-r).buffer(r)
    parts = list(getattr(opened, "geoms", [opened]))
    lagoon = [p for p in parts if p.contains(c)][0]
    lagoon = water.intersection(lagoon.buffer(r * 0.6))
    if lagoon.geom_type != "Polygon":
        lagoon = max(lagoon.geoms, key=lambda g: g.area)
    area_km2 = lagoon.area * (111.32 ** 2) * math.cos(math.radians(37.7))
    islands = [{"type": "Feature", "properties": {"kind": "island"},
                "geometry": rnd(LineString(i.coords).simplify(0.00005), 5)} for i in lagoon.interiors]
    # Anillos interiores (degradado ilustrativo de "profundidad" hacia el centro)
    rings = []
    for i, dist_m in enumerate([250, 600, 1100, 1800, 2700]):
        g = lagoon.buffer(-dist_m / 111_000)
        if g.is_empty:
            break
        rings.append({"type": "Feature", "properties": {"kind": "ring", "level": i + 1},
                      "geometry": rnd(g.simplify(0.0002), 5)})
    feats = [
        *rings,
        {"type": "Feature", "properties": {"kind": "lagoon", "areaKm2": round(area_km2, 1)},
         "geometry": rnd(lagoon.simplify(0.00005), 5)},
        {"type": "Feature", "properties": {"kind": "shore"},
         "geometry": rnd(LineString(lagoon.exterior.coords).simplify(0.00005), 5)},
        *islands,
    ]
    return area_km2, len(lagoon.interiors), fc_text(feats), len(feats)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    comm_p = RAW / "comm.geojson"
    k_comm = _key(comm_p)
    _regions = None

    def regions():
        nonlocal _regions
        if _regions is None:
            _regions = memo("regions", k_comm, lambda: load_regions(comm_p))
        return _regions

    # ---------- CCAA ----------
    text, n = memo("ccaa", k_comm, lambda: (fc_text([
        {"type": "Feature", "id": int(code), "properties": {"code": code},
         "geometry": rnd(g.simplify(0.004, preserve_topology=True), 4)} for code, g in regions()]), len(regions())))
    write_text("ccaa.geojson", text, n)

    infra: dict[str, object] = {}

    # ---------- Alta velocidad ----------
    nways, text, n, km = memo("hsr", _key(comm_p, RAW / "hsr.json"), lambda: step_hsr(regions()))
    print("HSR ways:", nways)
    write_text("hsr.geojson", text, n)
    print("  km AV total ≈", round(sum(km.values())))
    infra["hsr_km"] = km

    # ---------- Autovías ----------
    tiles = sorted(glob.glob(str(RAW / "osm_tiles" / "motorway_*.json")))
    src_in = tiles if len(tiles) >= 13 else [RAW / "ne_10m_roads.geojson"]
    nmw, src, text, n, km = memo("motorways", _key(comm_p, *src_in), lambda: step_motorways(regions(), tiles))
    print("Motorway lines:", nmw, src)
    write_text("motorways.geojson", text, n)
    infra["motorway_km"] = km
    infra["motorway_source"] = src
    print("  km autovía total ≈", round(sum(km.values())))

    # ---------- Ferrocarril principal ----------
    rtiles = sorted(glob.glob(str(RAW / "osm_tiles" / "rail_*.json")))
    text, n, extra = memo("rail", _key(comm_p, *(rtiles or [RAW / "ne_10m_railroads.geojson"])),
                          lambda: step_rail(regions(), rtiles))
    write_text("rail.geojson", text, n)
    infra.update(extra)

    write_text("infra.json", json.dumps(infra, ensure_ascii=False, indent=1))

    # ---------- Mar Menor ----------
    area_km2, nisl, text, n = memo("marmenor", _key(RAW / "mm_coast.json"), step_marmenor)
    print(f"Mar Menor ≈ {area_km2:.1f} km², islas: {nisl}")
    write_text("marmenor.geojson", text, n)


if __name__ == "__main__":
    if "--no-cache" in sys.argv:
        USE_CACHE = False
    main()
