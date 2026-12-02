"""Vigila las webs oficiales que publican datos en PDF y, cuando aparece un documento nuevo,
lo descarga, extrae sus tablas de forma determinista y actualiza el JSON que lee la web.

Para cada fuente (pipeline/pdfwatch/):
  1. Lee las páginas donde se publican los PDFs y lista los enlaces que encajan con el filtro.
  2. Los que no figuran en pipeline/state/pdf_watch.json son nuevos: se descargan y se extraen.
     Un PDF sin las tablas buscadas (p. ej. un informe especial) queda como «sin tablas».
  3. De los nuevos con datos, se queda con el más reciente (último periodo con dato). Solo
     se publica si es más nuevo que lo ya publicado y pasa las comprobaciones (rangos,
     periodos, coincidencia con el histórico). Si no las pasa, queda «rechazado» con el motivo
     y no se toca el JSON.
  4. Guarda el estado, para no volver a procesar el mismo documento.

Uso:
  python pipeline/watch_pdfs.py                     # todas las fuentes
  python pipeline/watch_pdfs.py --source ieo_marmenor
  python pipeline/watch_pdfs.py --url URL [--force] # procesa un PDF concreto (--force: aunque no sea más nuevo)
  python pipeline/watch_pdfs.py --dry-run           # solo dice qué haría; no escribe nada
  python pipeline/watch_pdfs.py --reprocess         # vuelve a extraer también los ya vistos
Sale con código 1 si algún documento nuevo se ha rechazado o ha dado error (aviso en GitHub Actions).
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from pdfwatch import SOURCES  # noqa: E402
from pdfwatch.core import NoMatch, Rejected, Source, download, load_state, now, pdf_links, save_state  # noqa: E402


def log(msg: str) -> None:
    print(msg, flush=True)


def run_source(src: Source, state: dict, *, url: str | None, force: bool, dry: bool, reprocess: bool) -> tuple[list[str], list[str]]:
    st = state.setdefault(src.id, {"docs": {}, "current": None})
    docs: dict = st["docs"]
    events, problems = [], []

    if url:
        urls = [url]
    else:
        urls = []
        for page in src.pages:
            found = pdf_links(page, src.link_filter)
            log(f"  {page}: {len(found)} PDFs candidatos")
            urls += [u for u in found if u not in urls]
        if not urls:
            problems.append(f"{src.id}: ninguna página devuelve PDFs (¿ha cambiado la web?)")
            return events, problems
    todo = [u for u in urls if reprocess or url or u not in docs]
    log(f"  nuevos/por procesar: {len(todo)} de {len(urls)}")
    if dry:
        for u in todo:
            log(f"    · {u}")
        return events, problems

    current = json.loads(src.output.read_text(encoding="utf-8")) if src.output.exists() else None
    if current and not st["current"]:  # primer uso: lo ya publicado pasa a ser el documento vigente
        st["current"] = current["source"]["url"]
    candidates = []
    for u in todo:
        rec = {"checked_at": now()}
        try:
            pdf = download(u, src.id)
            data = src.extract(pdf, u)
            rec.update(status="extraído", sha256=data.get("extraction", {}).get("sha256"), rank=list(src.rank(data)))
            candidates.append((src.rank(data), u, data))
            log(f"    ✓ {u}  rank={rec['rank']}")
        except NoMatch as e:
            rec.update(status="sin tablas", reason=str(e))
            log(f"    – {u}  sin tablas ({e})")
        except Exception as e:  # red o PDF dañado: no se guarda, se reintenta en la próxima ejecución
            problems.append(f"{src.id}: error con {u}: {e}")
            log(f"    ✗ {u}  ERROR {e}")
            traceback.print_exc()
            continue
        if u == st["current"] and rec["status"] == "extraído":
            rec["status"] = "publicado"
        docs[u] = {**docs.get(u, {}), **rec}

    if not candidates:
        return events, problems
    best_rank, best_url, best = max(candidates, key=lambda c: c[0])
    cur_rank = src.rank(current) if current else None
    if cur_rank is not None and not force and best_rank <= cur_rank:
        log(f"  nada más reciente que lo publicado ({cur_rank})")
        return events, problems
    try:
        src.validate(best, current)
    except Rejected as e:
        docs[best_url].update(status="rechazado", reason=str(e))
        problems.append(f"{src.id}: {best_url} rechazado: {e}")
        return events, problems
    src.output.write_text(json.dumps(best, ensure_ascii=False, indent=1), encoding="utf-8")
    if st["current"] in docs:
        docs[st["current"]]["status"] = "sustituido"
    docs[best_url]["status"] = "publicado"
    st["current"] = best_url
    events.append(f"{src.id}: publicado {best['source']['name']} (rank {list(best_rank)}, antes {list(cur_rank) if cur_rank else '—'})")
    return events, problems


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--source", choices=sorted(SOURCES), action="append")
    ap.add_argument("--url")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--reprocess", action="store_true")
    a = ap.parse_args()
    if a.url and (not a.source or len(a.source) != 1):
        ap.error("--url necesita indicar una única --source")

    state = load_state()
    events, problems = [], []
    for sid in a.source or sorted(SOURCES):
        src = SOURCES[sid]
        log(f"[{sid}] {src.name}")
        try:
            e, p = run_source(src, state, url=a.url, force=a.force, dry=a.dry_run, reprocess=a.reprocess)
        except Exception as ex:  # una fuente caída no impide revisar las demás
            traceback.print_exc()
            e, p = [], [f"{sid}: {ex}"]
        events += e
        problems += p
    if not a.dry_run:
        save_state(state)

    for e in events:
        log(f"OK  {e}")
    for p in problems:
        log(f"::warning::{p}" if os.environ.get("GITHUB_ACTIONS") else f"AVISO  {p}")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write("### Vigilante de PDFs\n\n")
            f.write("".join(f"- ✅ {e}\n" for e in events) or "- Sin documentos nuevos que publicar\n")
            f.write("".join(f"- ⚠️ {p}\n" for p in problems))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
