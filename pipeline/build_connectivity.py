"""Build the municipal connectivity layer from SETELECO and IGN.

Actions: python pipeline/build_connectivity.py
Offline: python pipeline/build_connectivity.py COVERAGE.xlsx MUNICIPALITIES.geojson
Requires openpyxl and Shapely 2.1 or later.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from collections import defaultdict
from datetime import date
from html.parser import HTMLParser
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory
from urllib.error import HTTPError
from urllib.parse import unquote, urljoin, urlsplit
from urllib.request import Request, urlopen

import shapely
from openpyxl import load_workbook
from shapely.geometry import mapping, shape

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "app/public/data/conectividad.geojson"
STATE = ROOT / "pipeline/state/conectividad_source.json"
SOURCE_URL = "https://conectemos.digital.gob.es/es/areas-de-interes/banda-ancha/informacion-de-cobertura"
# Obra derivada de BDLJE CC-BY 4.0 ign.es
BOUNDARIES_URL = (
    "https://raw.githubusercontent.com/sergiovelayos/delitos/"
    "a4f5a5c7d09ab4ceebe18f5dd2374e0a9020a894/data/mapas/municipios.geojson"
)
INDICATORS = {
    "ftth": "FTTH",
    "gigabit": "Cob. 1Gbps descarga condiciones máxima demanda",
    "mobile": "5G",
    "band": "5G-Banda 3,5GHz",
}
WORKBOOK_NAME = re.compile(
    r"cobertura[\W_]+banda[\W_]+ancha.*?(20\d{2})[-_](20\d{2})(?:\D.*)?\.xlsx$",
    re.IGNORECASE,
)
MAX_DOWNLOAD = 32 * 1024 * 1024


class WorkbookLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.workbooks = set()

    def handle_starttag(self, tag, attrs):
        if tag != "a":
            return
        href = dict(attrs).get("href")
        if not href:
            return
        url = urljoin(SOURCE_URL, href)
        parts = urlsplit(url)
        if parts.scheme != "https" or parts.netloc not in {"conectemos.digital.gob.es", "digital.gob.es"}:
            return
        match = WORKBOOK_NAME.search(unquote(Path(parts.path).name))
        if match and 2021 <= int(match[1]) <= int(match[2]):
            self.workbooks.add((int(match[2]), url))


def download(url, validators=None):
    headers = {"User-Agent": "EspanaInfraMap/1.0"}
    for header, value in (validators or {}).items():
        if value:
            headers[header] = value

    try:
        with urlopen(Request(url, headers=headers), timeout=30) as response:
            payload = response.read(MAX_DOWNLOAD + 1)
            if len(payload) > MAX_DOWNLOAD:
                raise ValueError(f"Download exceeds {MAX_DOWNLOAD} bytes: {url}")
            return payload, dict(
                etag=response.headers.get("ETag"),
                lastModified=response.headers.get("Last-Modified"),
            )
    except HTTPError as error:
        if error.code == 304 and validators:
            return None, {}
        raise


def discover_workbook():
    page, _ = download(SOURCE_URL)
    parser = WorkbookLinks()
    parser.feed(page.decode("utf-8-sig"))
    if not parser.workbooks:
        raise ValueError(f"No compatible coverage workbook found on {SOURCE_URL}")
    return max(parser.workbooks)


def atomic_write(path, payload):
    if path.exists() and path.read_bytes() == payload:
        return
    with NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        temporary = Path(handle.name)
        try:
            handle.write(payload)
            handle.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def sheet_columns(headers):
    labels = {" ".join(label.casefold().split()): key for key, label in INDICATORS.items()}
    years = defaultdict(dict)
    for index, header in enumerate(headers):
        text = " ".join(str(header or "").casefold().split())
        period = re.fullmatch(r"(.+?)\s*\(junio (20\d{2})\)", text)
        if period and period[1] in labels:
            key = labels[period[1]]
            if key in years[int(period[2])]:
                raise ValueError(f"Duplicate indicator column: {header}")
            years[int(period[2])][key] = index
    return years


def coverage_values(row, columns, context):
    values = {}
    for key, col in columns.items():
        value = row[col]
        if not isinstance(value, (int, float)) or not -0.00001 <= value <= 1.00001:
            raise ValueError(f"{context}: unexpected {key} value {value!r}")
        values[key] = round(max(0, min(1, value)) * 100, 4)
    return values


def read_coverage(path, expected_year=None):
    workbook = load_workbook(path, read_only=True, data_only=True)
    try:
        national_rows = workbook["Nacional_%hogar"].values
        municipal_rows = workbook["Municipio_%hogar"].values
        national_headers = next(national_rows)
        municipal_headers = next(municipal_rows)
        national_years = sheet_columns(national_headers)
        municipal_years = sheet_columns(municipal_headers)
        year = expected_year or max(national_years.keys() | municipal_years.keys())
        national_columns = national_years.get(year, {})
        municipal_columns = municipal_years.get(year, {})
        if national_columns.keys() != INDICATORS.keys() or municipal_columns.keys() != INDICATORS.keys():
            raise ValueError(f"Coverage columns for June {year} are incomplete")

        national = coverage_values(next(national_rows), national_columns, "España")
        code_index = municipal_headers.index("CMUN")
        name_index = municipal_headers.index("Municipio")
        province_index = municipal_headers.index("Provincia")
        municipalities = {}
        for row in municipal_rows:
            code = str(row[code_index]).zfill(5)
            if not re.fullmatch(r"[0-9]{5}", code):
                continue
            if code in municipalities:
                raise ValueError(f"Duplicate municipality {code}")
            name, province = row[name_index], row[province_index]
            if not name or not province:
                raise ValueError(f"Missing municipality or province name for {code}")
            municipalities[code] = {"code": code, "name": name, "province": province,
                                    **coverage_values(row, municipal_columns, code)}
        if len(municipalities) < 8000:
            raise ValueError(f"Unexpected municipality count: {len(municipalities)}")
        return date(year, 6, 30).isoformat(), national, municipalities
    finally:
        workbook.close()


def read_boundaries(path, municipality_codes):
    shapes = defaultdict(list)
    source = json.loads(path.read_text(encoding="utf-8-sig"))
    for feature in source["features"]:
        code = str(feature["properties"]["NATCODE"])[-5:]
        shapes[code].append(shape(feature["geometry"]))
    missing = municipality_codes - shapes.keys()
    if missing:
        raise ValueError(f"Missing boundaries for {len(missing)} municipalities: {sorted(missing)}")
    codes = sorted(shapes)
    geometries = [shapely.union_all(shapes[code]) for code in codes]
    simplified = shapely.coverage_simplify(geometries, 0.0016)
    return dict(zip(codes, simplified, strict=True))


def build(workbook, boundaries=None, expected_year=None):
    period, national, municipalities = read_coverage(workbook, expected_year)
    if boundaries is None:
        boundaries = workbook.with_name("municipalities.geojson")
        payload, _ = download(BOUNDARIES_URL)
        boundaries.write_bytes(payload)
    shapes = read_boundaries(boundaries, municipalities.keys())
    features = []
    for code, props in sorted(municipalities.items()):
        geometry = shapely.set_precision(shapes[code], 0.00001)
        if geometry.geom_type not in {"Polygon", "MultiPolygon"} or geometry.is_empty or not geometry.is_valid:
            raise ValueError(f"Invalid municipality boundary for {code}")
        features.append({"type": "Feature", "geometry": mapping(geometry), "properties": props})

    output = {"type": "FeatureCollection", "date": period, "national": national, "features": features}
    payload = (json.dumps(output, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode()
    return period, payload, len(features)


def ingest():
    previous = json.loads(STATE.read_bytes()) if STATE.exists() else {}
    year, url = discover_workbook()
    if previous.get("date", "") > f"{year}-06-30":
        raise ValueError(f"Source points to an older edition: {url}")

    existing_output = OUT.read_bytes().replace(b"\r\n", b"\n") if OUT.exists() else b""
    output_intact = hashlib.sha256(existing_output).hexdigest() == previous.get("outputSha256")
    validators = {}
    if output_intact and url == previous.get("url"):
        validators = {key: value for key, value in {
            "If-None-Match": previous.get("etag"),
            "If-Modified-Since": previous.get("lastModified"),
        }.items() if value}

    payload, response_headers = download(url, validators)
    if payload is None:
        print("Sin cambios en el XLSX de SETELECO (HTTP 304)")
        return
    fingerprint = hashlib.sha256(payload).hexdigest()
    if output_intact and url == previous.get("url") and fingerprint == previous.get("sha256"):
        print("Sin cambios en el XLSX de SETELECO (SHA-256)")
        return

    with TemporaryDirectory() as directory:
        workbook = Path(directory) / "coverage.xlsx"
        workbook.write_bytes(payload)
        period, output, total = build(workbook, expected_year=year)
    state = {
        "date": period, "url": url, **response_headers, "sha256": fingerprint,
        "outputSha256": hashlib.sha256(output).hexdigest(),
    }
    atomic_write(OUT, output)
    atomic_write(STATE, (json.dumps(state, ensure_ascii=False, indent=2) + "\n").encode())
    print(f"{period}: {total} municipios, {len(output):,} bytes")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbook", nargs="?", type=Path)
    parser.add_argument("boundaries", nargs="?", type=Path)
    args = parser.parse_args()
    if args.workbook is None:
        ingest()
    elif args.boundaries is None:
        parser.error("the offline build requires both input files")
    else:
        period, output, total = build(args.workbook, args.boundaries)
        atomic_write(OUT, output)
        print(f"{period}: {total} municipios, {len(output):,} bytes")


if __name__ == "__main__":
    main()
