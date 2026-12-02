"""Medidas en el agua del Mar Menor (IEO-CSIC). Atajo de compatibilidad.

La extracción vive ahora en pipeline/pdfwatch/ieo_marmenor.py y la ejecuta el vigilante
de PDFs, que detecta solo los informes nuevos en la web del MITECO:

  python pipeline/watch_pdfs.py --source ieo_marmenor

Uso:  python pipeline/build_marmenor_ieo.py [URL_DEL_INFORME]
      (con URL: procesa ese informe y lo publica aunque no sea el más reciente)
"""
import subprocess
import sys
from pathlib import Path

args = [sys.executable, str(Path(__file__).with_name("watch_pdfs.py")), "--source", "ieo_marmenor"]
if len(sys.argv) > 1:
    args += ["--url", sys.argv[1], "--force"]
sys.exit(subprocess.call(args))
