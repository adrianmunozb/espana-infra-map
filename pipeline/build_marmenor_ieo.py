"""Medidas en el agua del Mar Menor (IEO-CSIC, programa de seguimiento BELICH/DMMEM).

Descarga el último informe publicado por el MITECO y extrae sus tablas de valores
estacionales (media de las estaciones A, B y C):

  * Temperatura (superficie y fondo)            Tabla «... de temperatura ...»
  * Clorofila-a a 4 m                           Tabla «... de clorofila-a ...»
  * Oxígeno disuelto (superficie y fondo)       Tabla «... de oxígeno disuelto ...»

La tabla de salinidad no se usa: en el PDF sus filas aparecen desplazadas a partir de 2019.

Genera app/public/data/marmenor_ieo.json.

Uso:  python pipeline/build_marmenor_ieo.py [URL_DEL_INFORME]
Requiere `pdftotext` (poppler) o, si no está, la librería pypdf.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "ieo"
OUT = ROOT / "app" / "public" / "data" / "marmenor_ieo.json"
RAW.mkdir(parents=True, exist_ok=True)

REPORT = {
    "name": "Informe IEO-CSIC de resultados del sistema de monitorización del Mar Menor (marzo 2026)",
    "url": "https://www.miteco.gob.es/content/dam/miteco/es/ministerio/planes-estrategias/mar-menor/Informe-IEO-MARZO-2026.pdf",
}

SEASON_MONTH = {"Invierno": "02", "Primavera": "05", "Verano": "08", "Otoño": "11"}
TABLES = {
    "temp": ("temperatura", 8),
    "chl": ("clorofila-a", 4),
    "oxy": ("oxígeno disuelto", 8),
}
ROW = re.compile(r"^(?:(20\d\d)\s+)?(Invierno|Primavera|Verano|Otoño|Anual\*?)\s+(.*)$")
NUM = re.compile(r"^(---|-?\d+(?:[.,]\d+)?)$")


def pdf_text(pdf: Path) -> str:
    if shutil.which("pdftotext"):
        raw = subprocess.run(["pdftotext", "-raw", str(pdf), "-"], capture_output=True, check=True).stdout
        try:
            return raw.decode("utf-8")
        except UnicodeDecodeError:
            return raw.decode("latin-1")
    from pypdf import PdfReader
    return "\n".join(p.extract_text() or "" for p in PdfReader(str(pdf)).pages)


def parse_table(lines: list[str], start: int, ncols: int):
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
        vals = [None if t == "---" else float(t.replace(",", ".")) for t in toks[:ncols]]
        rows.append({"period": f"{year} · {season}", "date": f"{year}-{SEASON_MONTH[season]}", "v": vals})
    return rows


def main():
    url = sys.argv[1] if len(sys.argv) > 1 else REPORT["url"]
    pdf = RAW / url.rsplit("/", 1)[-1]
    if not pdf.exists():
        print(f"Descargando {url}")
        urllib.request.urlretrieve(url, pdf)
    lines = pdf_text(pdf).splitlines()

    found = {}
    for key, (word, ncols) in TABLES.items():
        idx = next((i for i, l in enumerate(lines) if re.match(r"^\s*Tabla\s*\d+:?\s+Valores medios", l) and word in l), None)
        if idx is None:
            sys.exit(f"No encuentro la tabla de {word} en el informe")
        found[key] = parse_table(lines, idx, ncols)
        print(f"  {key}: {len(found[key])} estaciones del año")

    def pick(rows, col_mean, col_min=None, col_max=None):
        out = []
        for r in rows:
            v = r["v"]
            if v[col_mean] is None:
                continue
            out.append({"period": r["period"], "date": r["date"], "mean": v[col_mean],
                        "min": v[col_min] if col_min is not None else None,
                        "max": v[col_max] if col_max is not None else None})
        return out

    data = {
        "source": {"name": REPORT["name"] if url == REPORT["url"] else "Informe IEO-CSIC (MITECO)", "url": url},
        "note": "Medias estacionales de las estaciones A (norte), B (centro) y C (sur) en los muestreos in situ.",
        "thresholds": {
            "chl": {"muy_bueno": 1.1, "bueno": 1.8,
                    "source": "Real Decreto 817/2015: límites entre estados «muy bueno»/«bueno» (1,1 mg/m³) y «bueno»/«moderado» (1,8 mg/m³) para el Mar Menor"},
            "oxy": {"hipoxia": 4.0, "anoxia": 2.0,
                    "source": "Criterio del IMIDA (CARM) en sus informes de seguimiento: 2–4 mg/l hipoxia, < 2 mg/l anoxia",
                    "url": "https://canalmarmenor.carm.es/wp-content/uploads/2021.09.27-Informe-completo-CTD-IMIDA.pdf"},
        },
        "series": {
            "chl": pick(found["chl"], 0, 2, 3),          # clorofila-a 4 m (mg/m³)
            "temp_sup": pick(found["temp"], 0, 2, 3),    # °C
            "temp_fondo": pick(found["temp"], 4, 6, 7),
            "oxy_sup": pick(found["oxy"], 0, 2, 3),      # mg/l
            "oxy_fondo": pick(found["oxy"], 4, 6, 7),
        },
    }
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    last = {k: s[-1]["period"] + f" = {s[-1]['mean']}" for k, s in data["series"].items()}
    print("Último dato:", last)
    print(f"OK -> {OUT}")


if __name__ == "__main__":
    main()
