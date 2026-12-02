"""Informes IEO-CSIC de seguimiento del Mar Menor (programa BELICH/DMMEM), publicados por el MITECO.

De cada informe se leen las tablas de medias estacionales (estaciones A, B y C):

  * Temperatura (superficie y fondo)    «Tabla N: Valores medios ... de temperatura ...»   8 columnas
  * Clorofila-a a 4 m                   «Tabla N: Valores medios ... de clorofila-a ...»   4 columnas
  * Oxígeno disuelto (superficie/fondo) «Tabla N: Valores medios ... de oxígeno disuelto»  8 columnas

La tabla de salinidad no se usa: en el PDF sus filas aparecen desplazadas a partir de 2019.
Cada informe trae la serie completa desde 2016, así que basta con el más reciente.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from .core import ROOT, NoMatch, Rejected, Source, NUM, find_line, pdf_text, sha256, to_num, now

OUT = ROOT / "app" / "public" / "data" / "marmenor_ieo.json"

SEASON_MONTH = {"Invierno": "02", "Primavera": "05", "Verano": "08", "Otoño": "11"}
TABLES = {  # clave: (palabra en el título de la tabla, nº de columnas numéricas)
    "temp": ("temperatura", 8),
    "chl": ("clorofila-a", 4),
    "oxy": ("oxígeno disuelto", 8),
}
# Rango físicamente plausible de cada serie: un valor fuera indica columnas mal leídas.
# El IEO publica a veces mínimos ligeramente negativos (ruido del sensor, p. ej. -0,10 mg/m³).
RANGES = {"chl": (-0.5, 60), "temp_sup": (5, 40), "temp_fondo": (5, 40), "oxy_sup": (-0.5, 20), "oxy_fondo": (-0.5, 20)}
ROW = re.compile(r"^(?:(20\d\d)\s+)?(Invierno|Primavera|Verano|Otoño|Anual\*?)\s+(.*)$")
MONTHS = "enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre"


def _parse_table(lines: list[str], start: int, ncols: int) -> list[dict[str, Any]]:
    rows, year = [], None
    for ln in lines[start + 1:start + 260]:
        s = ln.strip()
        if rows and re.match(r"^(Tabla|Figura)\s*\d", s):
            break
        if re.fullmatch(r"20\d\d", s):
            year = s
            continue
        m = ROW.match(s)
        if not m:
            continue
        if m.group(1):
            year = m.group(1)
        season = m.group(2).rstrip("*")
        toks = m.group(3).split()
        if season == "Anual" or year is None or len(toks) < ncols or not all(NUM.match(t) for t in toks[:ncols]):
            continue
        rows.append({"period": f"{year} · {season}", "date": f"{year}-{SEASON_MONTH[season]}",
                     "v": [to_num(t) for t in toks[:ncols]]})
    if not rows:
        raise NoMatch("la tabla no tiene filas reconocibles")
    return rows


def _pick(rows, col_mean, col_min, col_max):
    return [{"period": r["period"], "date": r["date"], "mean": r["v"][col_mean],
             "min": r["v"][col_min], "max": r["v"][col_max]}
            for r in rows if r["v"][col_mean] is not None]


def _title(text: str, url: str) -> str:
    head = re.sub(r"\s+", " ", text[:3000])
    m = re.search(rf"IEO-CSIC:\s*((?:{MONTHS})\s+(?:de\s+)?20\d\d)", head, flags=re.I)
    when = m.group(1).lower() if m else url.rsplit("/", 1)[-1]
    return f"Informe IEO-CSIC de resultados del sistema de monitorización del Mar Menor ({when})"


def extract(pdf: Path, url: str) -> dict[str, Any]:
    text = pdf_text(pdf, "raw")
    lines = text.splitlines()
    found = {}
    for key, (word, ncols) in TABLES.items():
        idx = find_line(lines, r"^\s*Tabla\s*\d+:?\s+Valores medios", re.escape(word))
        found[key] = _parse_table(lines, idx, ncols)
    return {
        "source": {"name": _title(text, url), "url": url},
        "note": "Medias estacionales de las estaciones A (norte), B (centro) y C (sur) en los muestreos in situ.",
        "thresholds": {
            "chl": {"muy_bueno": 1.1, "bueno": 1.8,
                    "source": "Real Decreto 817/2015: límites entre estados «muy bueno»/«bueno» (1,1 mg/m³) y «bueno»/«moderado» (1,8 mg/m³) para el Mar Menor"},
            "oxy": {"hipoxia": 4.0, "anoxia": 2.0,
                    "source": "Criterio del IMIDA (CARM) en sus informes de seguimiento: 2–4 mg/l hipoxia, < 2 mg/l anoxia",
                    "url": "https://canalmarmenor.carm.es/wp-content/uploads/2021.09.27-Informe-completo-CTD-IMIDA.pdf"},
        },
        "series": {
            "chl": _pick(found["chl"], 0, 2, 3),          # clorofila-a 4 m (mg/m³)
            "temp_sup": _pick(found["temp"], 0, 2, 3),    # °C
            "temp_fondo": _pick(found["temp"], 4, 6, 7),
            "oxy_sup": _pick(found["oxy"], 0, 2, 3),      # mg/l
            "oxy_fondo": _pick(found["oxy"], 4, 6, 7),
        },
        "extraction": {"sha256": sha256(pdf), "extracted_at": now(), "method": "pdftotext -raw + tablas «Valores medios» (pipeline/pdfwatch/ieo_marmenor.py)"},
    }


def rank(data: dict[str, Any]) -> tuple:
    """Gana el informe cuyo dato más reciente es más nuevo; a igualdad, el que trae más filas."""
    s = data["series"]
    return (min(v[-1]["date"] for v in s.values()), sum(len(v) for v in s.values()))


def validate(new: dict[str, Any], old: dict[str, Any] | None) -> None:
    for key, (lo, hi) in RANGES.items():
        pts = new["series"].get(key) or []
        if len(pts) < 8:
            raise Rejected(f"{key}: solo {len(pts)} estaciones del año")
        bad = [p for p in pts for k in ("mean", "min", "max") if p[k] is not None and not lo <= p[k] <= hi]
        if bad:
            raise Rejected(f"{key}: valor fuera de rango [{lo}, {hi}] en {bad[0]['period']}")
        dates = [p["date"] for p in pts]
        if dates != sorted(dates) or len(set(dates)) != len(dates):
            raise Rejected(f"{key}: periodos desordenados o repetidos")
    if not old:
        return
    for key in RANGES:
        prev = {p["date"]: p["mean"] for p in old["series"].get(key, [])}
        cur = {p["date"]: p["mean"] for p in new["series"][key]}
        lost = sorted(set(prev) - set(cur))
        if len(lost) > 1:
            raise Rejected(f"{key}: desaparecen {len(lost)} periodos ya publicados ({lost[0]}…)")
        # Comprobación anti-desplazamiento de columnas: el histórico debe coincidir en su mayoría.
        # El IEO revisa datos (p. ej. toda la clorofila de 2022, ~75 % de coincidencia) y la última
        # estación de cada informe suele estar incompleta, así que no se comparan las 2 últimas.
        # Una columna desplazada da < 5 % de coincidencias; el umbral del 60 % deja margen a ambos lados.
        common = [d for d in sorted(prev)[:-2] if d in cur]
        same = sum(abs(prev[d] - cur[d]) <= 0.05 for d in common)
        if len(common) >= 8 and same / len(common) < 0.6:
            raise Rejected(f"{key}: solo {same}/{len(common)} valores históricos coinciden con lo publicado")


def load_current() -> dict[str, Any] | None:
    return json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else None


SOURCE = Source(
    id="ieo_marmenor",
    name="Informes IEO-CSIC del Mar Menor (MITECO)",
    pages=["https://www.miteco.gob.es/es/ministerio/planes-estrategias/mar-menor/mejora-conocimiento.html"],
    link_filter=re.compile(r"ieo|belich|programa-de-seguimiento", re.I),
    output=OUT,
    extract=extract,
    rank=rank,
    validate=validate,
)
