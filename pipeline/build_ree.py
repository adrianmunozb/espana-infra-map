"""Datos de Red Eléctrica (API REData, https://www.ree.es/es/apidatos) por comunidad:
generación anual, % renovable y mix por tecnología. Genera app/public/data/ree.json.

Uso:  python pipeline/build_ree.py
"""
from __future__ import annotations

import json
import time
import urllib.request
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "data" / "raw" / "ree"
CACHE.mkdir(parents=True, exist_ok=True)
OUT = ROOT / "app" / "public" / "data" / "ree.json"
API = "https://apidatos.ree.es/es/datos/{path}?start_date={s}&end_date={e}&time_trunc=year{geo}"

# Código INE -> id geográfico de REE
REE_IDS = {
    "01": 4, "02": 5, "03": 11, "04": 8743, "05": 8742, "06": 6, "07": 8, "08": 7, "09": 9,
    "10": 15, "11": 16, "12": 17, "13": 13, "14": 21, "15": 14, "16": 10, "17": 20, "18": 8744, "19": 8745,
}
Y1 = date.today().year - 1  # último año completo
Y0 = Y1 - 4  # la API limita a 5 años con time_trunc=year


def get(path: str, geo_id: int | None, y0=Y0, y1=Y1):
    key = f"{path.replace('/', '_')}_{geo_id}_{y0}_{y1}.json"
    f = CACHE / key
    if f.exists():
        return json.loads(f.read_text(encoding="utf-8"))
    limit = {8742: "canarias", 8743: "baleares", 8744: "ceuta", 8745: "melilla"}.get(geo_id or 0, "ccaa")
    geo = f"&geo_trunc=electric_system&geo_limit={limit}&geo_ids={geo_id}" if geo_id else ""
    url = API.format(path=path, s=f"{y0}-01-01T00:00", e=f"{y1}-12-31T23:59", geo=geo)
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "espana-infra-map/1.0"})
            with urllib.request.urlopen(req, timeout=60) as r:
                body = r.read().decode("utf-8")
            break
        except Exception as exc:  # noqa: BLE001
            print("   reintento", exc)
            time.sleep(3 * (attempt + 1))
    else:
        return None
    if '"errors"' not in body[:20]:
        f.write_text(body, encoding="utf-8")
    time.sleep(0.4)
    return json.loads(body)


def series(d, name):
    for i in (d or {}).get("included", []):
        if i["type"] == name:
            return {v["datetime"][:4]: v["value"] for v in i["attributes"]["values"]}
    return {}


def main():
    ren: dict[str, list] = {}
    gen: dict[str, list] = {}
    mix: dict[str, dict] = {}
    for code, gid in [("ES", None), *REE_IDS.items()]:
        print("  REE", code)
        d = get("generacion/evolucion-renovable-no-renovable", gid)
        r, n = series(d, "Renovable"), series(d, "No renovable")
        years = sorted(set(r) | set(n))
        gen[code] = [[y, round((r.get(y, 0) + n.get(y, 0)) / 1000, 1)] for y in years]  # GWh
        ren[code] = [[y, round(100 * r.get(y, 0) / ((r.get(y, 0) + n.get(y, 0)) or 1), 1)] for y in years]
        m = get("generacion/estructura-generacion", gid, Y1, Y1)
        mix[code] = {}
        for i in (m or {}).get("included", []):
            if i["type"] == "Generación total":
                continue
            v = i["attributes"]["values"]
            if v and v[0]["value"] > 0:
                mix[code][i["type"]] = {"gwh": round(v[0]["value"] / 1000, 1), "color": i["attributes"].get("color")}
    out = {
        "year": Y1,
        "source": {"name": "Red Eléctrica (REData API)", "url": "https://www.ree.es/es/datos/generacion"},
        "generation": gen, "renewableShare": ren, "mix": mix,
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"-> {OUT.name} ({OUT.stat().st_size/1e3:.0f} kB)")
    for c in ["ES", "14", "09", "13"]:
        print("  ", c, gen[c][-1:], ren[c][-1:], len(mix[c]))


if __name__ == "__main__":
    main()
