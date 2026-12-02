"""Piezas comunes del vigilante de PDFs: descubrir enlaces, descargar, sacar el texto
y localizar tablas. Todo es determinista: mismas entradas (bytes del PDF) => misma salida.
No hay modelos ni heurísticas probabilísticas; si el formato cambia, la extracción
falla de forma explícita en vez de inventar datos.
"""
from __future__ import annotations

import hashlib
import html
import json
import re
import shutil
import subprocess
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parent.parent.parent
RAW = ROOT / "data" / "raw" / "pdf"
STATE = ROOT / "pipeline" / "state" / "pdf_watch.json"
UA = "Mozilla/5.0 (EspanaInfraMap data pipeline)"


class NoMatch(Exception):
    """El PDF no contiene las tablas que busca la fuente (no es un error: p. ej. otro tipo de informe)."""


class Rejected(Exception):
    """Se extrajeron datos pero no superan las comprobaciones: no se publican."""


# ---------------------------------------------------------------- red

def fetch(url: str, timeout: int = 60) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def pdf_links(page_url: str, pattern: re.Pattern[str] | None = None) -> list[str]:
    """Enlaces a .pdf de una página HTML, absolutos, sin duplicados y en el orden en que aparecen."""
    body = fetch(page_url).decode("utf-8", errors="replace")
    out: list[str] = []
    for href in re.findall(r'href\s*=\s*["\']([^"\']+?\.pdf)(?:[?#][^"\']*)?["\']', body, flags=re.I):
        url = urllib.parse.urljoin(page_url, html.unescape(href))
        if pattern and not pattern.search(urllib.parse.unquote(url)):
            continue
        if url not in out:
            out.append(url)
    return out


def download(url: str, source_id: str) -> Path:
    """Descarga el PDF a data/raw/pdf/<fuente>/ (caché local: si ya está, no se vuelve a bajar)."""
    folder = RAW / source_id
    folder.mkdir(parents=True, exist_ok=True)
    name = re.sub(r"[^\w.\-]+", "_", urllib.parse.unquote(url.rsplit("/", 1)[-1]))
    path = folder / name
    if not path.exists() or path.stat().st_size == 0:
        data = fetch(url, timeout=180)
        if not data.startswith(b"%PDF"):
            raise ValueError(f"{url} no devuelve un PDF")
        path.write_bytes(data)
    return path


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


# ---------------------------------------------------------------- texto

def pdf_text(pdf: Path, mode: str = "raw") -> str:
    """Texto del PDF. `mode` = raw (orden del flujo, mejor para tablas de una columna)
    o layout (conserva columnas). Usa pdftotext (poppler) y, si no está, pypdf."""
    if shutil.which("pdftotext"):
        out = subprocess.run(["pdftotext", f"-{mode}", "-enc", "UTF-8", str(pdf), "-"],
                             capture_output=True, check=True).stdout
        return out.decode("utf-8", errors="replace")
    from pypdf import PdfReader
    kw = {"extraction_mode": "layout"} if mode == "layout" else {}
    return "\f".join(p.extract_text(**kw) or "" for p in PdfReader(str(pdf)).pages)


NUM = re.compile(r"^(?:---|-|–|n\.?d\.?|-?\d+(?:[.,]\d+)?)$", re.I)


def to_num(tok: str) -> float | None:
    """'2,4' -> 2.4; '---', '-', 'n.d.' -> None."""
    t = tok.strip()
    if re.fullmatch(r"---|-|–|n\.?d\.?", t, flags=re.I):
        return None
    return float(t.replace(",", "."))


def find_line(lines: list[str], *patterns: str) -> int:
    """Índice de la primera línea que cumple todos los patrones (regex, sin distinguir mayúsculas)."""
    rx = [re.compile(p, re.I) for p in patterns]
    for i, ln in enumerate(lines):
        if all(r.search(ln) for r in rx):
            return i
    raise NoMatch(f"no hay ninguna línea con {patterns}")


# ---------------------------------------------------------------- estado

def load_state() -> dict[str, Any]:
    if STATE.exists():
        return json.loads(STATE.read_text(encoding="utf-8"))
    return {}


def save_state(state: dict[str, Any]) -> None:
    STATE.parent.mkdir(parents=True, exist_ok=True)
    STATE.write_text(json.dumps(state, ensure_ascii=False, indent=1, sort_keys=True) + "\n", encoding="utf-8")


def now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------- definición de una fuente

@dataclass
class Source:
    """Una familia de PDFs publicada en una o varias páginas web.

    extract(pdf, url)  -> dict con los datos (lanza NoMatch si el PDF no es de este tipo)
    rank(data)         -> clave ordenable: el mayor gana (p. ej. último periodo con dato)
    validate(new, old) -> lanza Rejected si `new` no es fiable frente a lo ya publicado
    output             -> JSON que lee la web
    """
    id: str
    name: str
    pages: list[str]
    link_filter: re.Pattern[str]
    output: Path
    extract: Callable[[Path, str], dict[str, Any]]
    rank: Callable[[dict[str, Any]], tuple]
    validate: Callable[[dict[str, Any], dict[str, Any] | None], None] = lambda new, old: None
    notes: list[str] = field(default_factory=list)
