"""Genera las capas geográficas de la app:

  app/public/data/ccaa.geojson      comunidades autónomas (código INE)
  app/public/data/hsr.geojson       líneas de alta velocidad (OSM)
  app/public/data/motorways.geojson autovías/autopistas (OSM, o Natural Earth si OSM no está)
  app/public/data/rail.geojson      ferrocarril principal (OSM, opcional)
  app/public/data/marmenor.geojson  laguna del Mar Menor reconstruida desde la costa OSM
  app/public/data/infra.json        km de red por comunidad (indicadores de infraestructura)

Uso:  python pipeline/build_geo.py
"""
from __future__ import annotations

import glob
import json
import math
from pathlib import Path

from shapely import STRtree
from shapely.geometry import LineString, Point, box, mapping, shape
from shapely.ops import polygonize, unary_union

ROOT = Path(__file__).resolve().parents[3]  # bench/py/baseline -> raíz del repo (único cambio respecto al original)
RAW = ROOT / "data" / "raw"
OUT = ROOT / "app" / "public" / "data"
OUT.mkdir(parents=True, exist_ok=True)

NAME_TO_CODE = {
    "Andalucia": "01", "Aragon": "02", "Asturias": "03", "Baleares": "04", "Canarias": "05",
    "Cantabria": "06", "Castilla-Leon": "07", "Castilla-La Mancha": "08", "Cataluña": "09",
    "Valencia": "10", "Extremadura": "11", "Galicia": "12", "Madrid": "13", "Murcia": "14",
    "Navarra": "15", "Pais Vasco": "16", "La Rioja": "17", "Ceuta": "18", "Melilla": "19",
}

R = 6371.0


def rnd(geom, nd=5):
    """Redondea coordenadas para aligerar el GeoJSON."""
    def r(c):
        if isinstance(c[0], (list, tuple)):
            return [r(x) for x in c]
        return [round(c[0], nd), round(c[1], nd)]
    g = mapping(geom)
    return {"type": g["type"], "coordinates": r(g["coordinates"])}


def write(name, feats):
    p = OUT / name
    p.write_text(json.dumps({"type": "FeatureCollection", "features": feats}, ensure_ascii=False, separators=(",", ":")),
                 encoding="utf-8")
    print(f"-> {name}: {len(feats)} features, {p.stat().st_size/1e6:.2f} MB")


def lines_from_overpass(paths, keep=lambda t: True):
    out = []
    for p in paths:
        d = json.loads(Path(p).read_text(encoding="utf-8"))
        for e in d["elements"]:
            if e["type"] != "way" or "geometry" not in e or not keep(e.get("tags", {})):
                continue
            coords = [(q["lon"], q["lat"]) for q in e["geometry"]]
            if len(coords) >= 2:
                out.append((LineString(coords), e.get("tags", {})))
    return out


def route_km_by_region(lines, regions, cell_km=0.3):
    """Longitud aproximada de RUTA (no de vía): muestrea puntos cada ~100 m y
    cuenta celdas de ~300 m únicas, así las dobles vías/calzadas no cuentan doble."""
    tree = STRtree([g for _, g in regions])
    codes = [c for c, _ in regions]
    seen: dict[tuple[int, int], str | None] = {}
    lat0 = 40.0
    dlat = cell_km / 111.0
    dlon = cell_km / (111.0 * math.cos(math.radians(lat0)))
    step = 0.1 / 111.0
    for ln, _ in lines:
        n = max(2, int(ln.length / step))
        for i in range(n + 1):
            pt = ln.interpolate(i / n, normalized=True)
            key = (int(pt.x / dlon), int(pt.y / dlat))
            if key in seen:
                continue
            hit = None
            for idx in tree.query(pt):
                if regions[idx][1].contains(pt):
                    hit = codes[idx]
                    break
            seen[key] = hit
    km: dict[str, float] = {}
    for c in seen.values():
        if c:
            km[c] = km.get(c, 0) + cell_km
    return km


def main() -> None:
    # ---------- CCAA ----------
    comm = json.loads((RAW / "comm.geojson").read_text(encoding="utf-8"))
    regions = []
    feats = []
    for f in comm["features"]:
        code = NAME_TO_CODE[f["properties"]["name"]]
        g = shape(f["geometry"]).buffer(0)
        regions.append((code, g))
        feats.append({"type": "Feature", "id": int(code), "properties": {"code": code},
                      "geometry": rnd(g.simplify(0.004, preserve_topology=True), 4)})
    write("ccaa.geojson", feats)

    infra: dict[str, dict] = {}

    # ---------- Alta velocidad ----------
    hsr = lines_from_overpass([RAW / "hsr.json"], keep=lambda t: t.get("service") in (None, "") )
    print("HSR ways:", len(hsr))
    feats = []
    for ln, t in hsr:
        sp = t.get("maxspeed", "")
        feats.append({"type": "Feature", "properties": {
            "name": t.get("name", ""), "speed": int(sp) if sp.isdigit() else None},
            "geometry": rnd(ln.simplify(0.0003), 4)})
    write("hsr.geojson", feats)
    km = route_km_by_region(hsr, regions)
    print("  km AV total ≈", round(sum(km.values())))
    infra["hsr_km"] = km

    # ---------- Autovías ----------
    tiles = sorted(glob.glob(str(RAW / "osm_tiles" / "motorway_*.json")))
    if len(tiles) >= 13:
        mw = lines_from_overpass(tiles)
        src = "OpenStreetMap (highway=motorway)"
        tol = 0.0006
    else:
        ne = json.loads((RAW / "ne_10m_roads.geojson").read_text(encoding="utf-8"))
        spain = unary_union([g for _, g in regions]).buffer(0.05)
        mw = []
        for f in ne["features"]:
            if f["properties"]["type"] != "Major Highway":
                continue
            g = shape(f["geometry"])
            if g.intersects(spain):
                for part in getattr(g, "geoms", [g]):
                    mw.append((part, {}))
        src = "Natural Earth 1:10M (Major Highway)"
        tol = 0.001
    print("Motorway lines:", len(mw), src)
    write("motorways.geojson", [{"type": "Feature", "properties": {"ref": t.get("ref", "")},
                                  "geometry": rnd(ln.simplify(tol), 4)} for ln, t in mw])
    infra["motorway_km"] = route_km_by_region(mw, regions, cell_km=0.4)
    infra["motorway_source"] = src
    print("  km autovía total ≈", round(sum(infra["motorway_km"].values())))

    # ---------- Ferrocarril principal ----------
    rtiles = sorted(glob.glob(str(RAW / "osm_tiles" / "rail_*.json")))
    if rtiles:
        rl = lines_from_overpass(rtiles, keep=lambda t: t.get("highspeed") != "yes" and not t.get("service"))
        write("rail.geojson", [{"type": "Feature", "properties": {}, "geometry": rnd(ln.simplify(0.0008), 4)} for ln, _ in rl])
        infra["rail_km"] = route_km_by_region(rl, regions)
    else:
        nr = json.loads((RAW / "ne_10m_railroads.geojson").read_text(encoding="utf-8"))
        spain = unary_union([g for _, g in regions]).buffer(0.02)
        rl = []
        for f in nr["features"]:
            g = shape(f["geometry"])
            if g.intersects(spain):
                for part in getattr(g, "geoms", [g]):
                    rl.append((part, {}))
        write("rail.geojson", [{"type": "Feature", "properties": {}, "geometry": rnd(ln.simplify(0.001), 4)} for ln, _ in rl])
        infra["rail_source"] = "Natural Earth 1:10M"

    (OUT / "infra.json").write_text(json.dumps(infra, ensure_ascii=False, indent=1), encoding="utf-8")
    print("-> infra.json")

    # ---------- Mar Menor ----------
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
    print(f"Mar Menor ≈ {area_km2:.1f} km², islas: {len(lagoon.interiors)}")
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
    write("marmenor.geojson", [
        *rings,
        {"type": "Feature", "properties": {"kind": "lagoon", "areaKm2": round(area_km2, 1)},
         "geometry": rnd(lagoon.simplify(0.00005), 5)},
        {"type": "Feature", "properties": {"kind": "shore"},
         "geometry": rnd(LineString(lagoon.exterior.coords).simplify(0.00005), 5)},
        *islands,
    ])


if __name__ == "__main__":
    main()
