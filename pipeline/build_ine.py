"""Descarga indicadores oficiales del INE (API JSON Tempus3) por comunidad autónoma
y genera app/public/data/ine.json.

API: https://servicios.ine.es/wstempus/js/ES/DATOS_TABLA/{id}?nult=N
Cada serie del INE trae un nombre tipo "Andalucía. Dato base. ...". Aquí se
filtra por texto y se asigna a la comunidad correspondiente.

Uso:  python pipeline/build_ine.py
"""
from __future__ import annotations

import json
import re
import time
import unicodedata
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "data" / "raw" / "ine"
CACHE.mkdir(parents=True, exist_ok=True)
OUT = ROOT / "app" / "public" / "data" / "ine.json"

API = "https://servicios.ine.es/wstempus/js/ES/DATOS_TABLA/{}?nult={}"

# Código INE de CCAA -> (nombre corto, superficie km², patrones de nombre INE)
CCAA = {
    "01": ("Andalucía", 87599, ["andalucia"]),
    "02": ("Aragón", 47720, ["aragon"]),
    "03": ("Asturias", 10604, ["asturias"]),
    "04": ("Illes Balears", 4992, ["balears", "baleares"]),
    "05": ("Canarias", 7447, ["canarias"]),
    "06": ("Cantabria", 5321, ["cantabria"]),
    "07": ("Castilla y León", 94226, ["castilla y leon"]),
    "08": ("Castilla-La Mancha", 79461, ["castilla - la mancha", "castilla-la mancha", "castilla la mancha"]),
    "09": ("Cataluña", 32091, ["cataluna"]),
    "10": ("C. Valenciana", 23255, ["comunitat valenciana", "comunidad valenciana"]),
    "11": ("Extremadura", 41634, ["extremadura"]),
    "12": ("Galicia", 29575, ["galicia"]),
    "13": ("Madrid", 8028, ["madrid, comunidad de", "comunidad de madrid", "madrid (comunidad de)"]),
    "14": ("Región de Murcia", 11314, ["murcia, region de", "region de murcia", "murcia (region de)"]),
    "15": ("Navarra", 10391, ["navarra"]),
    "16": ("País Vasco", 7234, ["pais vasco"]),
    "17": ("La Rioja", 5045, ["rioja"]),
    "18": ("Ceuta", 19, ["ceuta"]),
    "19": ("Melilla", 13, ["melilla"]),
}
NATIONAL = ["total nacional", "nacional"]

# FK_Periodo del INE -> sufijo de periodo
MONTHS = {i: i for i in range(1, 13)}
QUARTERS = {19: 1, 20: 2, 21: 3, 22: 4}


def norm(s: str) -> str:
    s = unicodedata.normalize("NFD", s)
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    return re.sub(r"\s+", " ", s.lower()).strip()


def get_table(tid: int, nult: int) -> list[dict]:
    path = CACHE / f"{tid}_{nult}.json"
    if path.exists() and time.time() - path.stat().st_mtime < 86400 * 7:
        return json.loads(path.read_text(encoding="utf-8"))
    print(f"  INE tabla {tid} (nult={nult})", flush=True)
    req = urllib.request.Request(API.format(tid, nult), headers={"User-Agent": "espana-infra-map/1.0"})
    with urllib.request.urlopen(req, timeout=120) as r:
        body = r.read().decode("utf-8")
    data = json.loads(body)
    path.write_text(body, encoding="utf-8")
    return data


def region_of(name: str) -> str | None:
    """Devuelve el código CCAA si la serie EMPIEZA por el nombre de una comunidad,
    'ES' si es el total nacional y None si es otra cosa (provincia, etc.)."""
    head = norm(name.split(". ")[0]) if ". " in name else norm(name)
    head = re.sub(r"^\d+\s*", "", head)
    for code, (_, _, pats) in CCAA.items():
        if any(head == p or head.startswith(p) for p in pats):
            # 'Ceuta'/'Melilla' también son provincias; coinciden igual.
            return code
    if head in NATIONAL:
        return "ES"
    return None


def region_anywhere(name: str) -> str | None:
    """Para tablas donde la región va en medio del nombre (p.ej. EPA)."""
    parts = [norm(p) for p in name.split(".")]
    for p in parts:
        p = re.sub(r"^\d+\s*", "", p.strip())
        if p in NATIONAL:
            return "ES"
        for code, (_, _, pats) in CCAA.items():
            if any(p == pat or p.startswith(pat) for pat in pats):
                return code
    return None


def period(x: dict) -> tuple[str, float]:
    """Etiqueta legible + clave numérica ordenable."""
    y, fk = x["Anyo"], x.get("FK_Periodo")
    if fk in QUARTERS:
        q = QUARTERS[fk]
        return f"{y}T{q}", y + (q - 1) / 4
    if fk in MONTHS:
        return f"{y}-{fk:02d}", y + (fk - 1) / 12
    return str(y), float(y)


def collect(tid: int, nult: int, must: list[str], locate=region_of, scale: float = 1.0, exclude: list[str] | None = None):
    out: dict[str, list] = {}
    for s in get_table(tid, nult):
        n = norm(s["Nombre"])
        if not all(norm(m) in n for m in must):
            continue
        if exclude and any(norm(e) in n for e in exclude):
            continue
        code = locate(s["Nombre"])
        if not code or code in out:
            continue
        pts = []
        for x in s["Data"]:
            if x.get("Valor") is None or x.get("Secreto"):
                continue
            label, key = period(x)
            pts.append([label, round(x["Valor"] * scale, 3), key])
        pts.sort(key=lambda p: p[2])
        out[code] = [[p[0], p[1]] for p in pts]
    return out


def annual_sum(series: dict[str, list]) -> dict[str, list]:
    """Suma meses -> años completos (12 meses)."""
    res = {}
    for code, pts in series.items():
        acc: dict[str, list] = {}
        for lab, v in pts:
            acc.setdefault(lab[:4], []).append(v)
        res[code] = [[y, round(sum(v), 1)] for y, v in sorted(acc.items()) if len(v) == 12]
    return res


def indicator(id_, label, unit, group, table, series, *, decimals=1, higher_better=True, note=None, op=None):
    return {
        "id": id_, "label": label, "unit": unit, "group": group, "decimals": decimals,
        "higherIsBetter": higher_better, "note": note,
        "source": {"name": f"INE{(' · ' + op) if op else ''} · tabla {table}",
                   "url": f"https://www.ine.es/jaxiT3/Tabla.htm?t={table}"},
        "series": series,
    }


def main() -> None:
    inds = []

    pib = collect(82284, 30, ["dato base", "producto interior bruto"], scale=1 / 1000)
    inds.append(indicator("pib", "PIB", "M€", "economia", 82284, pib, decimals=0, op="Contabilidad Regional"))

    pibpc = collect(82285, 30, ["dato base", "per capita"])
    inds.append(indicator("pibpc", "PIB per cápita", "€", "economia", 82285, pibpc, decimals=0, op="Contabilidad Regional"))

    crec = collect(82286, 30, ["tasa de variacion interanual", "producto interior bruto"])
    if crec:
        inds.append(indicator("crec", "Crecimiento real del PIB", "%", "economia", 82286, crec, op="Contabilidad Regional",
                              note="Tasa de variación interanual en volumen"))

    pob = collect(80113, 30, ["dato base", "cifras de poblacion"], scale=1000)
    inds.append(indicator("pob", "Población", "hab.", "sociedad", 80113, pob, decimals=0, op="Contabilidad Regional"))

    dens = {}
    for code, pts in pob.items():
        if code in CCAA:
            dens[code] = [[p, round(v / CCAA[code][1], 1)] for p, v in pts]
    inds.append(indicator("dens", "Densidad de población", "hab/km²", "sociedad", 80113, dens, op="Población / superficie"))

    paro = collect(14506, 84, ["tasa de paro", "ambos sexos", "total"], locate=region_anywhere,
                   exclude=["menores", "de 25 a 54", "55 y mas"])
    inds.append(indicator("paro", "Tasa de paro", "%", "empleo", 14506, paro, higher_better=False, op="EPA"))

    ipc = collect(76150, 15, ["indice general", "variacion anual"])
    inds.append(indicator("ipc", "Inflación (IPC)", "%", "precios", 76150, ipc, higher_better=False, op="IPC media anual"))

    renta = collect(49146, 20, ["renta neta media por hogar"])
    inds.append(indicator("renta", "Renta neta media por hogar", "€", "sociedad", 49146, renta, decimals=0, op="ECV"))

    arope = collect(67989, 20, ["total", "arope"])
    inds.append(indicator("arope", "Riesgo de pobreza o exclusión (AROPE)", "%", "sociedad", 67989, arope,
                          higher_better=False, op="ECV"))

    ipv = collect(80271, 20, ["variacion anual", "general"])
    inds.append(indicator("ipv", "Precio de la vivienda (var. anual)", "%", "vivienda", 80271, ipv, higher_better=False, op="IPV"))

    vt = collect(46141, 30, ["porcentaje de viviendas turisticas"])
    inds.append(indicator("vt", "Viviendas turísticas sobre total", "%", "turismo", 46141, vt, decimals=2, higher_better=False, op="VTE"))

    hot_m = collect(2074, 156, ["viajeros", "total"], exclude=["residentes"])
    hot = annual_sum(hot_m)
    inds.append(indicator("hotel", "Viajeros en hoteles", "viajeros/año", "turismo", 2074, hot, decimals=0, op="EOH"))

    noch_m = collect(2074, 156, ["pernoctaciones", "total"], exclude=["residentes"])
    noch = annual_sum(noch_m)
    inds.append(indicator("pernoct", "Pernoctaciones hoteleras", "noches/año", "turismo", 2074, noch, decimals=0, op="EOH"))

    # ---- Movilidad nacional (mensual, miles de viajeros) ----
    mov_raw = get_table(49359, 120)
    wanted = {
        "Alta Velocidad": "Alta velocidad",
        "Ferrocarril: Cercanías": "Cercanías tren",
        "Ferrocarril: Larga distancia": "Tren larga distancia",
        "Ferrocarril: Media distancia": "Tren media distancia",
        "Urbano por metro": "Metro",
        "Transporte urbano regular por autobús": "Autobús urbano",
        "Interurbano por autobús regular": "Autobús interurbano",
        "aéreo": "Avión (interior)",
        "marítimo": "Barco",
    }
    mov = {}
    for s in mov_raw:
        name = s["Nombre"]
        if "Viajeros transportados" not in name:
            continue
        for k, lab in wanted.items():
            if norm(name).startswith(norm(k)) or (k in ("aéreo", "marítimo") and norm(k) in norm(name.split(".")[0])):
                if lab in mov:
                    continue
                pts = sorted((period(x) + (x["Valor"],) for x in s["Data"] if x.get("Valor") is not None), key=lambda p: p[1])
                mov[lab] = [[p[0], p[2]] for p in pts]
    print("  movilidad:", list(mov))

    # ---- Mar Menor ----
    muni_raw = get_table(2883, 30)
    ribera = {
        "Cartagena": "Cartagena", "San Javier": "San Javier", "San Pedro del Pinatar": "San Pedro del Pinatar",
        "Alcázares, Los": "Los Alcázares", "Torre-Pacheco": "Torre-Pacheco", "Unión, La": "La Unión",
        "Fuente Álamo de Murcia": "Fuente Álamo", "Murcia": "Murcia (capital)",
    }
    muni = {}
    for s in muni_raw:
        parts = s["Nombre"].split(". ")
        if len(parts) < 3 or parts[1] != "Total":
            continue
        nm = parts[0]
        if nm in ribera and ribera[nm] not in muni:
            pts = sorted(((x["Anyo"], x["Valor"]) for x in s["Data"] if x.get("Valor") is not None))
            muni[ribera[nm]] = [[str(y), v] for y, v in pts]
    print("  municipios:", list(muni))

    cc_raw = get_table(2039, 156)
    cc = {"viajeros": {}, "pernoctaciones": {}}
    for s in cc_raw:
        n = s["Nombre"]
        if "Costa Cálida" not in n:
            continue
        kind = "viajeros" if ". Viajeros." in n else "pernoctaciones" if ". Pernoctaciones." in n else None
        if not kind:
            continue
        for x in s["Data"]:
            if x.get("Valor") is None:
                continue
            lab, _ = period(x)
            cc[kind][lab] = cc[kind].get(lab, 0) + x["Valor"]
    costa = {k: [[p, v] for p, v in sorted(d.items())] for k, d in cc.items()}

    murcia_pt = get_table(2078, 156)
    cart = {}
    for s in murcia_pt:
        n = s["Nombre"]
        if ". Cartagena." in n and ". Viajeros." in n:
            for x in s["Data"]:
                if x.get("Valor") is None:
                    continue
                lab, _ = period(x)
                cart[lab] = cart.get(lab, 0) + x["Valor"]

    out = {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": "Instituto Nacional de Estadística (INE) — API JSON Tempus3",
        "ccaa": [{"code": c, "name": v[0], "areaKm2": v[1]} for c, v in CCAA.items()],
        "indicators": inds,
        "mobility": {
            "unit": "miles de viajeros/mes",
            "source": {"name": "INE · Estadística de Transporte de Viajeros · tabla 49359",
                       "url": "https://www.ine.es/jaxiT3/Tabla.htm?t=49359"},
            "series": mov,
        },
        "marMenor": {
            "municipios": muni,
            "municipiosSource": {"name": "INE · Padrón municipal · tabla 2883", "url": "https://www.ine.es/jaxiT3/Tabla.htm?t=2883"},
            "costaCalida": costa,
            "cartagenaViajeros": [[p, v] for p, v in sorted(cart.items())],
            "turismoSource": {"name": "INE · Encuesta de Ocupación Hotelera · zonas (2039) y puntos turísticos (2078)",
                              "url": "https://www.ine.es/jaxiT3/Tabla.htm?t=2039"},
        },
    }
    for ind in inds:
        n = len([c for c in ind["series"] if c != "ES"])
        last = ind["series"].get("ES", [["-", None]])[-1] if ind["series"].get("ES") else None
        print(f"  {ind['id']:8s} ccaa={n:2d} nacional={last}")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    # Si los datos no cambian, conserva la fecha anterior: así una ejecución sin
    # novedades no genera commit (ni redespliegue).
    if OUT.exists():
        try:
            prev = json.loads(OUT.read_text(encoding="utf-8"))
            new = json.loads(json.dumps(out, ensure_ascii=False))
            if {**prev, "generatedAt": None} == {**new, "generatedAt": None}:
                out["generatedAt"] = prev.get("generatedAt", out["generatedAt"])
        except ValueError:
            pass
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"-> {OUT} ({OUT.stat().st_size/1e3:.0f} kB)")


if __name__ == "__main__":
    main()
