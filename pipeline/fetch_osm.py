"""Descarga la red de autovías/autopistas y ferrocarril principal de OpenStreetMap
(Overpass API) en teselas, para no saturar el servidor. Cachea cada tesela en
data/raw/osm_tiles/ y es reanudable: las teselas ya descargadas no se repiten.

Uso:  python pipeline/fetch_osm.py
"""
from __future__ import annotations

import json
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "raw" / "osm_tiles"
OUT.mkdir(parents=True, exist_ok=True)

ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]

# (sur, oeste, norte, este)
PENINSULA = (35.9, -9.6, 43.9, 4.4)
CANARIAS = (27.5, -18.3, 29.5, -13.3)

LAYERS = {
    "motorway": 'way["highway"="motorway"]',
    "rail": 'way["railway"="rail"]["usage"="main"]',
}


def tiles():
    s, w, n, e = PENINSULA
    nx, ny = 4, 3
    dx, dy = (e - w) / nx, (n - s) / ny
    for i in range(nx):
        for j in range(ny):
            yield f"p{i}{j}", (s + j * dy, w + i * dx, s + (j + 1) * dy, w + (i + 1) * dx)
    yield "can", CANARIAS


def fetch(query: str) -> bytes:
    last = None
    for attempt in range(6):
        ep = ENDPOINTS[attempt % len(ENDPOINTS)]
        try:
            data = urllib.parse.urlencode({"data": query}).encode()
            req = urllib.request.Request(ep, data=data, headers={"User-Agent": "espana-infra-map/1.0 (student project)"})
            with urllib.request.urlopen(req, timeout=300) as r:
                return r.read()
        except Exception as exc:  # noqa: BLE001
            last = exc
            wait = 15 * (attempt + 1)
            print(f"   ! {ep} -> {exc}; reintento en {wait}s", flush=True)
            time.sleep(wait)
    raise RuntimeError(last)


def main() -> None:
    for layer, selector in LAYERS.items():
        for name, (s, w, n, e) in tiles():
            path = OUT / f"{layer}_{name}.json"
            if path.exists() and path.stat().st_size > 100:
                continue
            q = f"[out:json][timeout:240];{selector}({s:.3f},{w:.3f},{n:.3f},{e:.3f});out geom qt;"
            print(f"-> {layer} {name}", flush=True)
            body = fetch(q)
            json.loads(body)  # valida
            path.write_bytes(body)
            print(f"   ok {len(body)/1e6:.1f} MB", flush=True)
            time.sleep(3)
    print("DONE")


if __name__ == "__main__":
    main()
