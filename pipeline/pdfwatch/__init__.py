"""Vigilante de PDFs: detecta documentos nuevos en las webs oficiales y extrae sus tablas
de forma determinista. Para añadir una fuente nueva, crea un módulo con un `SOURCE`
(ver core.Source e ieo_marmenor.py) y añádelo a SOURCES.
"""
from .ieo_marmenor import SOURCE as IEO_MARMENOR

SOURCES = {s.id: s for s in [IEO_MARMENOR]}
