"""Reserva hídrica: embalses de España con su serie semanal desde 1988.

Fuente de los datos: MITECO, Boletín Hidrológico semanal, base histórica BD-Embalses
(https://www.miteco.gob.es/es/agua/temas/evaluacion-de-los-recursos-hidricos/boletin-hidrologico.html).
El MITECO publica el boletín los martes (datos del propio martes) y regenera el .zip
el mismo día, así que la ingesta corre los martes por la tarde y se reintenta el miércoles.

Ubicación de cada embalse: OpenStreetMap (Overpass), emparejando por nombre dentro de su
cuenca. Las coordenadas se guardan en pipeline/state/embalses_coords.json: solo se vuelve a
preguntar a Overpass por los embalses que aún no tienen posición, y una corrección manual
en ese fichero se respeta.

Genera:
  app/public/data/embalses.json            resumen: España, cuencas, embalses (último dato)
  app/public/data/embalses/<id>.json       serie semanal completa de cada embalse

Uso:  python pipeline/build_embalses.py [--no-download] [--force]
  Sin --force, si el .zip del MITECO no ha cambiado desde la última ejecución
  (cabecera Last-Modified, guardada en pipeline/state/embalses_source.json) no hace nada:
  así la ingesta puede reintentarse varios días sin generar commits vacíos.
Requiere: pip install access-parser
"""
from __future__ import annotations

import io
import json
import re
import statistics
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
import zipfile
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "embalses"
RAW.mkdir(parents=True, exist_ok=True)
STATE = ROOT / "pipeline" / "state" / "embalses_coords.json"
SRC_STATE = ROOT / "pipeline" / "state" / "embalses_source.json"
OUT = ROOT / "app" / "public" / "data" / "embalses.json"
OUT_DIR = ROOT / "app" / "public" / "data" / "embalses"

ZIP_URL = ("https://www.miteco.gob.es/content/dam/miteco/es/agua/temas/evaluacion-de-los-recursos-hidricos/"
           "boletin-hidrologico/Historico-de-embalses/BD-Embalses.zip")
SOURCE = {"name": "MITECO · Boletín Hidrológico (BD-Embalses)",
          "url": "https://www.miteco.gob.es/es/agua/temas/evaluacion-de-los-recursos-hidricos/boletin-hidrologico.html"}
OVERPASS = "https://overpass-api.de/api/interpreter"
UA = {"User-Agent": "espana-infra-map/1.0 (datos abiertos)"}

# Nombre limpio de cada ámbito (el .mdb viene en cp1252 y algunos lectores lo rompen)
# y caja aproximada [lon0, lat0, lon1, lat1] para desambiguar homónimos en OSM.
CUENCAS = {
    "mino-sil": ("Miño-Sil", [-9.0, 41.8, -6.2, 43.6]),
    "galicia-costa": ("Galicia Costa", [-9.4, 42.0, -7.2, 43.8]),
    "cantabrico-occidental": ("Cantábrico Occidental", [-7.6, 42.7, -3.5, 43.7]),
    "cantabrico-oriental": ("Cantábrico Oriental", [-3.8, 42.8, -1.6, 43.5]),
    "pais-vasco": ("Cuencas Internas del País Vasco", [-3.5, 42.8, -1.7, 43.5]),
    "duero": ("Duero", [-7.2, 40.2, -2.0, 43.2]),
    "ebro": ("Ebro", [-4.8, 40.0, 2.5, 43.3]),
    "cataluna": ("Cuencas Internas de Cataluña", [0.4, 40.4, 3.4, 42.6]),
    "tajo": ("Tajo", [-7.6, 39.2, -1.4, 41.4]),
    "guadiana": ("Guadiana", [-7.6, 37.4, -1.9, 40.0]),
    "jucar": ("Júcar", [-2.6, 38.2, 0.6, 40.9]),
    "segura": ("Segura", [-3.2, 37.2, -0.5, 38.9]),
    "guadalquivir": ("Guadalquivir", [-6.8, 36.8, -1.9, 38.8]),
    "tinto-odiel": ("Tinto, Odiel y Piedras", [-7.5, 37.1, -6.2, 38.2]),
    "guadalete-barbate": ("Guadalete-Barbate", [-6.3, 36.0, -5.1, 37.0]),
    "mediterranea-andaluza": ("Cuenca Mediterránea Andaluza", [-5.7, 36.0, -1.6, 37.6]),
}


# Embalses grandes que OSM no tiene con un nombre reconocible: posición aproximada de la presa.
MANUAL = {
    "guadalquivir--brena-ii-la": [-5.045, 37.822], "guadalete-barbate--guadalcacin-ii": [-5.683, 36.625],
    "mino-sil--bao": [-7.085, 42.168], "ebro--ribarroja": [0.47, 41.25], "guadiana--torre-de-abrahan": [-4.245, 39.405],
    "cataluna--sau": [2.40, 41.97], "mediterranea-andaluza--cuevas-de-almanzora": [-1.88, 37.31],
    "ebro--ullivarri": [-2.58, 42.93], "guadiana--villar-del-rey": [-6.85, 39.13], "ebro--canon-de-santolea": [-0.30, 40.78],
    "ebro--caspe": [-0.08, 41.20], "mediterranea-andaluza--conde-guadalhorce": [-4.80, 36.92],
    "mino-sil--chandrexa": [-7.30, 42.22], "ebro--eugui": [-1.51, 42.98],
}


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s.replace("�", "")).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"[^a-z0-9 ]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    s = re.sub(r"^(embalse|presa|pantano|azud|contraembalse|encoro|panta|pantano|embassament|reservoir|lago)( (de|del|da|do|dos|das|d))? ", "", s)
    s = re.sub(r" (la|el|los|las|l|o|a|os|as)$", "", s)  # "Breña II, La"
    s = re.sub(r"^(la|el|los|las|l|lo|o|a|os|as) ", "", s)
    s = re.sub(r"^(nª sª|n s|ntra sra|nuestra senora) (de )?", "nuestra senora de ", s)
    return s.strip()


def cuenca_id(raw: str) -> str:
    n = norm(raw)
    for k, (label, _) in CUENCAS.items():
        if norm(label) == n or norm(label).replace(" ", "") == n.replace(" ", ""):
            return k
    for key, k in [("mi", "mino-sil"), ("galicia", "galicia-costa"), ("occidental", "cantabrico-occidental"),
                   ("oriental", "cantabrico-oriental"), ("vasco", "pais-vasco"), ("catalu", "cataluna"),
                   ("tinto", "tinto-odiel"), ("guadalete", "guadalete-barbate"), ("mediterr", "mediterranea-andaluza"),
                   ("car", "jucar")]:
        if key in n:
            return k
    raise ValueError(f"ámbito desconocido: {raw!r}")


def slug(s: str) -> str:
    return norm(s).replace(" ", "-") or "x"


# ---------------------------------------------------------------------------
def remote_stamp() -> str | None:
    try:
        req = urllib.request.Request(ZIP_URL, method="HEAD", headers=UA)
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.headers.get("Last-Modified") or r.headers.get("ETag")
    except Exception as exc:  # noqa: BLE001
        print("  no se pudo consultar la cabecera del .zip:", exc)
        return None


def download() -> Path:
    mdb = RAW / "BD-Embalses.mdb"
    print("  descargando BD-Embalses.zip…")
    req = urllib.request.Request(ZIP_URL, headers=UA)
    with urllib.request.urlopen(req, timeout=300) as r:
        blob = r.read()
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        name = next(n for n in z.namelist() if n.lower().endswith(".mdb"))
        mdb.write_bytes(z.read(name))
    return mdb


def read_mdb(mdb: Path):
    from access_parser import AccessParser  # pip install access-parser

    db = AccessParser(str(mdb))
    table = next(t for t in db.catalog if t.startswith("T_Datos Embalses"))
    print("  leyendo", table, "(tarda ~1-2 min)…")
    t = db.parse_table(table)
    num = lambda v: float(str(v).replace(".", "").replace(",", ".")) if str(v).strip() not in ("", "None") else None  # noqa: E731
    rows = []
    for f, a, e, tot, act, el in zip(t["FECHA"], t["AMBITO_NOMBRE"], t["EMBALSE_NOMBRE"], t["AGUA_TOTAL"], t["AGUA_ACTUAL"], t["ELECTRICO_FLAG"]):
        rows.append((str(f)[:10], cuenca_id(str(a)), str(e).strip(), num(tot), num(act), str(el).startswith("1")))
    return rows


# ---------------------------------------------------------------------------
def overpass_candidates():
    cache = RAW / "osm_res.json"
    if not cache.exists() or time.time() - cache.stat().st_mtime > 30 * 86400:
        print("  Overpass: embalses y presas con nombre…")
        q = ('[out:json][timeout:180];area["ISO3166-1"="ES"][admin_level=2]->.es;'
             '(nwr["water"="reservoir"]["name"](area.es);nwr["landuse"="reservoir"]["name"](area.es);'
             'nwr["waterway"="dam"]["name"](area.es););out tags center qt;')
        req = urllib.request.Request(OVERPASS, data=urllib.parse.urlencode({"data": q}).encode(), headers=UA)
        with urllib.request.urlopen(req, timeout=300) as r:
            cache.write_bytes(r.read())
    els = json.loads(cache.read_text(encoding="utf-8"))["elements"]
    out = defaultdict(list)
    for e in els:
        c = e.get("center") or {"lat": e.get("lat"), "lon": e.get("lon")}
        if c["lat"] is None:
            continue
        tags = e.get("tags", {})
        kind = 0 if tags.get("water") == "reservoir" or tags.get("landuse") == "reservoir" else 1
        for k in ("name", "name:es", "alt_name", "official_name"):
            for n in str(tags.get(k, "")).split(";"):
                if n.strip():
                    out[norm(n)].append((kind, e["type"] != "node", c["lon"], c["lat"]))
    return out


def locate(reservoirs: dict[str, dict], coords: dict[str, list]):
    missing = [r for r in reservoirs.values() if r["id"] not in coords]
    if not missing:
        return
    try:
        cand = overpass_candidates()
    except Exception as exc:  # noqa: BLE001  (Overpass caído: se reintenta en la próxima ejecución)
        print("  Overpass no disponible, sigo sin ubicar los nuevos:", exc)
        cand = {}
    for r in missing:
        if r["id"] in MANUAL:
            coords[r["id"]] = MANUAL[r["id"]]
            continue
        box = CUENCAS[r["cuenca"]][1]
        raw = r["name"].replace("San. ", "Santo ")
        variants = {raw, re.sub(r"\(.*?\)", "", raw), *re.findall(r"\((.*?)\)", raw)}
        variants |= {p for v in list(variants) for p in re.split(r"\s*[-/]\s*|\s+[yóo]\s+", v)}
        names = {norm(v) for v in variants if len(norm(v)) > 3}
        hits = [h for n in names for h in cand.get(n, [])]
        inbox = [h for h in hits if box[0] - 0.3 <= h[2] <= box[2] + 0.3 and box[1] - 0.3 <= h[3] <= box[3] + 0.3]
        if inbox:
            best = sorted(inbox, key=lambda h: (h[0], not h[1]))[0]
            coords[r["id"]] = [round(best[2], 4), round(best[3], 4)]
    print(f"  ubicados {sum(r['id'] in coords for r in reservoirs.values())}/{len(reservoirs)} embalses")


# ---------------------------------------------------------------------------
def pct(a, b):
    return round(100 * a / b, 1) if a is not None and b else None


def main():
    mdb = RAW / "BD-Embalses.mdb"
    stamp = None
    if "--no-download" not in sys.argv or not mdb.exists():
        stamp = remote_stamp()
        prev = json.loads(SRC_STATE.read_text(encoding="utf-8")) if SRC_STATE.exists() else {}
        if stamp and stamp == prev.get("lastModified") and OUT.exists() and "--force" not in sys.argv:
            print(f"  BD-Embalses sin cambios ({stamp}): nada que hacer")
            return
        mdb = download()
    rows = read_mdb(mdb)
    found = sorted({r[0] for r in rows})
    # Rejilla semanal regular (martes) desde la primera fecha: así las series son arrays sin fechas
    d0 = date.fromisoformat(found[0])
    dates = [(d0 + timedelta(weeks=k)).isoformat() for k in range((date.fromisoformat(found[-1]) - d0).days // 7 + 1)]
    assert set(found) <= set(dates), "hay fechas fuera de la rejilla semanal"
    last = dates[-1]
    di = {d: i for i, d in enumerate(dates)}
    print(f"  {len(rows)} filas, {len(dates)} semanas, último dato {last}")

    # Por embalse
    res: dict[str, dict] = {}
    ids: dict[tuple[str, str], str] = {}
    for d, cu, name, tot, act, el in rows:
        rid = ids.get((cu, name))
        if rid is None:  # dos nombres distintos que dan el mismo slug no se mezclan
            rid = base = f"{cu}--{slug(name)}"
            n = 2
            while rid in ids.values():
                rid, n = f"{base}-{n}", n + 1
            ids[(cu, name)] = rid
        r = res.setdefault(rid, {"id": rid, "name": name, "cuenca": cu, "cap": tot, "hydro": el, "v": {}})
        if d == last or tot and (r["cap"] is None):
            r["cap"] = tot
        r["hydro"] = r["hydro"] or el
        if act is not None:
            r["v"][d] = act
    # Solo los que siguen en el boletín actual
    active = {k: r for k, r in res.items() if last in r["v"]}

    coords = json.loads(STATE.read_text(encoding="utf-8")) if STATE.exists() else {}
    locate(active, coords)
    STATE.parent.mkdir(parents=True, exist_ok=True)
    STATE.write_text(json.dumps(dict(sorted(coords.items())), ensure_ascii=False, indent=0), encoding="utf-8")

    # Agregados semanales (España y cuencas). Cada semana suma los embalses con dato esa semana.
    agg_v: dict[str, list[float]] = defaultdict(lambda: [0.0] * len(dates))
    agg_c: dict[str, list[float]] = defaultdict(lambda: [0.0] * len(dates))
    for d, cu, name, tot, act, el in rows:
        if act is None or not tot:
            continue
        i = di[d]
        for k in ("ES", cu):
            agg_v[k][i] += act
            agg_c[k][i] += tot

    def stats(key: str):
        v, c = agg_v[key], agg_c[key]
        p = [pct(v[i], c[i]) for i in range(len(dates))]
        i = len(dates) - 1
        # misma semana del año: la fecha más cercana hace 52 semanas, y media de los 10 años previos
        same = lambda k: i - 52 * k if i - 52 * k >= 0 else None  # noqa: E731
        ago = [p[same(k)] for k in range(1, 11) if same(k) is not None and p[same(k)] is not None]
        return {
            "cap": round(c[i]), "now": round(v[i]), "pct": p[i],
            "weekAgo": p[i - 1], "yearAgo": p[same(1)] if same(1) is not None else None,
            "avg10": round(statistics.mean(ago), 1) if ago else None,
            # Series semanales alineadas con 'start' (un valor por martes, null si no hay dato)
            "pctSeries": p,
            "hm3": [round(v[k]) if c[k] else None for k in range(len(dates))],
        }

    spain = stats("ES")
    cuencas = []
    for cu in CUENCAS:
        if cu not in agg_v:
            continue
        s = stats(cu)
        s.pop("hm3")
        cuencas.append({"id": cu, "name": CUENCAS[cu][0], "n": sum(r["cuenca"] == cu for r in active.values()), **s})

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for old in OUT_DIR.glob("*.json"):
        if old.stem not in active:
            old.unlink()
    items = []
    d0 = dates[0]
    for r in sorted(active.values(), key=lambda r: -(r["cap"] or 0)):
        v = r["v"]
        first = next(i for i, d in enumerate(dates) if d in v)
        # Serie compacta: valores semanales (hm³) desde 'start', null si falta la semana
        (OUT_DIR / f"{r['id']}.json").write_text(json.dumps({
            "id": r["id"], "start": dates[first], "step": "7d",
            "v": [round(v[d]) if d in v else None for d in dates[first:]],
        }, separators=(",", ":")), encoding="utf-8")
        i = len(dates) - 1
        y1 = v.get(dates[i - 52]) if i >= 52 else None
        ago = [v.get(dates[i - 52 * k]) for k in range(1, 11) if i - 52 * k >= 0]
        ago = [x for x in ago if x is not None]
        items.append({
            "id": r["id"], "name": r["name"], "cuenca": r["cuenca"], "cap": r["cap"], "now": v[last],
            "pct": pct(v[last], r["cap"]), "weekAgo": v.get(dates[i - 1]), "yearAgo": y1,
            "avg10": round(statistics.mean(ago)) if ago else None, "hydro": r["hydro"],
            "lonlat": coords.get(r["id"]),
        })

    OUT.write_text(json.dumps({
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "lastDate": last, "start": d0, "weeks": len(dates), "source": SOURCE,
        "spain": spain, "cuencas": cuencas, "embalses": items,
    }, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"  escrito {OUT.relative_to(ROOT)} ({OUT.stat().st_size // 1024} KB) y {len(items)} series")
    print(f"  España {last}: {spain['now']} / {spain['cap']} hm³ = {spain['pct']} %")
    if stamp:
        SRC_STATE.write_text(json.dumps({"lastModified": stamp, "lastDate": last}, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
