"""Benchmarks de la ingesta (pipeline/ en Python): versión original frente a la actual.

La versión original de cada script está congelada en bench/py/baseline/ (copia del
commit 74f22aa). Cada benchmark mide las dos con los mismos datos de data/raw (sin red),
comprueba que el resultado es idéntico y guarda los tiempos en bench/results/ingesta.json.

Uso:  python bench/py/run_bench.py            (todos)
      python bench/py/run_bench.py geo-km sat  (algunos)
"""
from __future__ import annotations

import importlib.util
import json
import shutil
import statistics
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "data" / "raw"
DATA = ROOT / "app" / "public" / "data"
RESULTS = ROOT / "bench" / "results" / "ingesta.json"
sys.path.insert(0, str(ROOT / "pipeline"))


def load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def baseline(name: str):
    return load(f"baseline_{name}", ROOT / "bench" / "py" / "baseline" / f"{name}.py")


def timed(fn, repeat: int, before=None) -> list[float]:
    out = []
    for _ in range(repeat):
        if before:
            before()
        t = time.perf_counter()
        fn()
        out.append(time.perf_counter() - t)
    return out


class Quiet:
    """Silencia los print de los scripts mientras se mide."""
    def __enter__(self):
        self.old = sys.stdout
        sys.stdout = open(Path(tempfile.gettempdir()) / "bench_stdout.txt", "w", encoding="utf-8")

    def __exit__(self, *a):
        sys.stdout.close()
        sys.stdout = self.old


def result(id_, title, area, scenario, base_t, opt_t, equal, extra=None):
    b, o = statistics.median(base_t), statistics.median(opt_t)
    r = {"id": id_, "title": title, "area": area, "scenario": scenario,
         "baseline_ms": round(b * 1e3, 3), "optimized_ms": round(o * 1e3, 3), "speedup": round(b / o, 1),
         "baseline_runs": len(base_t), "optimized_runs": len(opt_t), "equal": equal}
    if extra:
        r.update(extra)
    print(f"  {id_:10s} {r['baseline_ms']:>10.1f} ms -> {r['optimized_ms']:>8.2f} ms   x{r['speedup']:<7} idéntico={equal}", flush=True)
    return r


# --------------------------------------------------------------------------- benchmarks

def bench_geo_km():
    """Km de red por comunidad (route_km_by_region) para la alta velocidad y las autovías."""
    import build_geo as new
    old = baseline("build_geo")
    regions = new.load_regions(RAW / "comm.geojson")
    hsr = new.lines_from_overpass([RAW / "hsr.json"], keep=lambda t: t.get("service") in (None, ""))
    mw = new.ne_lines(RAW / "ne_10m_roads.geojson", regions, 0.05, keep=lambda p: p["type"] == "Major Highway")

    def run(mod):
        return [list(mod.route_km_by_region(hsr, regions).items()),
                list(mod.route_km_by_region(mw, regions, cell_km=0.4).items())]
    equal = run(old) == run(new)
    return result("geo-km", "Km de red por comunidad (AV + autovías)", "Ingesta · build_geo",
                  f"{len(hsr)} vías de AV y {len(mw)} tramos de autovía muestreados cada 100 m",
                  timed(lambda: run(old), 3), timed(lambda: run(new), 15), equal)


def bench_geo_clip():
    """Recorte a España de las redes de Natural Earth (autovías y ferrocarril)."""
    import build_geo as new
    from shapely.geometry import shape
    from shapely.ops import unary_union
    regions = new.load_regions(RAW / "comm.geojson")
    roads = [shape(f["geometry"]) for f in json.loads((RAW / "ne_10m_roads.geojson").read_text(encoding="utf-8"))["features"]
             if f["properties"]["type"] == "Major Highway"]
    rails = [shape(f["geometry"]) for f in json.loads((RAW / "ne_10m_railroads.geojson").read_text(encoding="utf-8"))["features"]]

    def run_old():  # tal como estaba en build_geo.main()
        spain = unary_union([g for _, g in regions]).buffer(0.05)
        a = [g.intersects(spain) for g in roads]
        spain = unary_union([g for _, g in regions]).buffer(0.02)
        b = [g.intersects(spain) for g in rails]
        return a, b

    def run_new():
        return new.near(roads, regions, 0.05).tolist(), new.near(rails, regions, 0.02).tolist()
    equal = run_old() == run_new()
    return result("geo-clip", "Recorte a España de las redes de Natural Earth", "Ingesta · build_geo",
                  f"{len(roads)} autovías y {len(rails)} tramos de ferrocarril del mundo frente a las 19 comunidades",
                  timed(run_old, 2), timed(run_new, 10), equal)


def bench_geo_rerun():
    """build_geo.py completo, re-ejecución sin cambios en data/raw."""
    import build_geo as new
    old = baseline("build_geo")
    tmp = Path(tempfile.mkdtemp(prefix="bench_geo_"))
    oa, ob, cache = tmp / "a", tmp / "b", tmp / "cache"
    oa.mkdir(); ob.mkdir()
    old.OUT, new.OUT, new.CACHE = oa, ob, cache
    with Quiet():
        base_t = timed(old.main, 2)
        new.USE_CACHE = False
        cold_t = timed(new.main, 1)
        new.USE_CACHE = True
        new.main()  # llena la caché
        opt_t = timed(new.main, 10)
    files = sorted(p.name for p in oa.iterdir())
    equal = files == sorted(p.name for p in ob.iterdir()) and all((oa / f).read_bytes() == (ob / f).read_bytes() for f in files)
    shutil.rmtree(tmp, ignore_errors=True)
    return result("geo-rerun", "build_geo.py completo (re-ejecución)", "Ingesta · build_geo",
                  "Segunda ejecución con data/raw sin cambios (caché de pasos en data/raw/.cache)",
                  base_t, opt_t, equal, {"cold_ms": round(statistics.median(cold_t) * 1e3, 1),
                                         "cold_speedup": round(statistics.median(base_t) / statistics.median(cold_t), 1)})


def bench_sat():
    """Post-proceso de Sentinel-2 en la ejecución programada (lunes y jueves)."""
    tmp = Path(tempfile.mkdtemp(prefix="bench_sat_"))
    cache_a, cache_b = tmp / "s2a", tmp / "s2b"
    shutil.copytree(RAW / "s2", cache_a, ignore=shutil.ignore_patterns("index.json"))
    shutil.copytree(RAW / "s2", cache_b, ignore=shutil.ignore_patterns("index.json"))
    keys = sorted(p.stem for p in cache_a.glob("*.npz"))
    months = [(int(k[:4]), int(k[5:7])) for k in keys]
    old = baseline("build_marmenor_sat")
    import build_marmenor_sat as new
    for mod, cache, name in ((old, cache_a, "a"), (new, cache_b, "b")):
        out = tmp / f"out_{name}"
        (out / "sat").mkdir(parents=True)
        shutil.copy(DATA / "marmenor.geojson", out / "marmenor.geojson")
        mod.OUT, mod.SAT, mod.CACHE = out, out / "sat", cache
        mod.month_iter = lambda: iter(months)  # solo meses con escena descargada: sin red
    new.INDEX = cache_b / "index.json"

    def invalidate_last_two():
        # En el CI se borran y se vuelven a descargar los dos últimos meses: su .npz cambia.
        idx = json.loads(new.INDEX.read_text(encoding="utf-8"))
        for k in keys[-2:]:
            idx["months"][k]["npz"] = "redescargado"
        new.INDEX.write_text(json.dumps(idx), encoding="utf-8")

    with Quiet():
        base_t = timed(old.main, 2)
        cold_t = timed(new.main, 1)  # sin índice ni PNG previos
        opt_t = timed(new.main, 8, before=invalidate_last_two)
    oa, ob = tmp / "out_a", tmp / "out_b"
    pngs = sorted(p.name for p in (oa / "sat").glob("*.png"))
    equal = ((oa / "marmenor_sat.json").read_bytes() == (ob / "marmenor_sat.json").read_bytes()
             and pngs == sorted(p.name for p in (ob / "sat").glob("*.png"))
             and all((oa / "sat" / f).read_bytes() == (ob / "sat" / f).read_bytes() for f in pngs))
    shutil.rmtree(tmp, ignore_errors=True)
    return result("sat", "Satélite Mar Menor: medianas por zona y 170 mapas PNG", "Ingesta · build_marmenor_sat",
                  f"Ejecución programada: {len(months)} meses en caché, los 2 últimos recién descargados",
                  base_t, opt_t, equal, {"cold_ms": round(statistics.median(cold_t) * 1e3, 1),
                                         "cold_speedup": round(statistics.median(base_t) / statistics.median(cold_t), 1)})


BENCHES = {"geo-km": bench_geo_km, "geo-clip": bench_geo_clip, "geo-rerun": bench_geo_rerun, "sat": bench_sat}


def main():
    want = [a for a in sys.argv[1:] if not a.startswith("-")] or list(BENCHES)
    prev = {}
    if RESULTS.exists():
        prev = {r["id"]: r for r in json.loads(RESULTS.read_text(encoding="utf-8"))["results"]}
    print("Benchmarks de ingesta (mediana de varias ejecuciones):")
    for k in want:
        prev[k] = BENCHES[k]()
    RESULTS.parent.mkdir(parents=True, exist_ok=True)
    ordered = [prev[k] for k in BENCHES if k in prev]
    RESULTS.write_text(json.dumps({"generatedAt": time.strftime("%Y-%m-%d %H:%M"), "python": sys.version.split()[0],
                                   "results": ordered}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"-> {RESULTS.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
