"""Metro, metro ligero y tranvía de España (relaciones route=subway|light_rail|tram de OSM).

Entrada:  data/raw/transit/transit_routes.json  (Overpass, `out geom`)
Salida:   app/public/data/transit.geojson  — una línea por ruta (deduplicando ida/vuelta),
          con color oficial (`colour`), número de línea, red y tipo.

Uso:  python pipeline/build_transit.py
"""
from __future__ import annotations

import json
import re
from pathlib import Path

from shapely.geometry import LineString, MultiLineString, mapping
from shapely.ops import linemerge

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "data" / "raw" / "transit" / "transit_routes.json"
OUT = ROOT / "app" / "public" / "data" / "transit.geojson"

DEFAULT = {"subway": "#4f8cff", "light_rail": "#38bdf8", "tram": "#a78bfa"}
HEX = re.compile(r"^#?[0-9a-fA-F]{6}$|^#?[0-9a-fA-F]{3}$")
NAMED = {"red": "#e53935", "blue": "#1e63d6", "green": "#2e9d4f", "yellow": "#f5c400", "orange": "#f57c00",
         "purple": "#7b3fa0", "brown": "#8d5a2b", "pink": "#e87aa4", "grey": "#9e9e9e", "gray": "#9e9e9e",
         "black": "#555555", "lightblue": "#5fb7e5", "lightgreen": "#8bc34a"}


def colour(tags: dict, route: str) -> str:
    c = (tags.get("colour") or tags.get("color") or "").strip()
    if HEX.match(c):
        return c if c.startswith("#") else "#" + c
    return NAMED.get(c.lower(), DEFAULT[route])


def main():
    data = json.loads(SRC.read_text(encoding="utf-8"))
    seen: dict[tuple, dict] = {}
    for el in data["elements"]:
        if el.get("type") != "relation":
            continue
        t = el.get("tags", {})
        route = t.get("route")
        if route not in DEFAULT:
            continue
        segs = []
        for m in el.get("members", []):
            if m.get("type") == "way" and m.get("role", "") in ("", "forward", "backward", "main") and m.get("geometry"):
                pts = [(round(g["lon"], 5), round(g["lat"], 5)) for g in m["geometry"]]
                if len(pts) > 1:
                    segs.append(LineString(pts))
        if not segs:
            continue
        geom = linemerge(MultiLineString(segs)).simplify(0.00004, preserve_topology=False)
        ref = t.get("ref", "")
        net = t.get("network") or t.get("operator") or ""
        key = (route, net, ref or t.get("name", ""))
        props = {"kind": route, "ref": ref, "name": t.get("name", ""), "network": net, "color": colour(t, route)}
        # ida y vuelta comparten clave: nos quedamos con la más larga
        if key in seen and seen[key]["len"] >= geom.length:
            continue
        seen[key] = {"len": geom.length, "props": props, "geom": geom}

    feats = [{"type": "Feature", "properties": v["props"], "geometry": mapping(v["geom"])} for v in seen.values()]
    OUT.write_text(json.dumps({"type": "FeatureCollection", "features": feats}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    by = {}
    for f in feats:
        by[f["properties"]["kind"]] = by.get(f["properties"]["kind"], 0) + 1
    nets = sorted({f["properties"]["network"] for f in feats if f["properties"]["kind"] == "subway"})
    print(f"-> {OUT.name} ({OUT.stat().st_size / 1e3:.0f} kB)  {by}")
    print("   redes de metro:", nets)


if __name__ == "__main__":
    main()
