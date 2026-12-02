"""Prepare four national EFFIS Fire Weather Index maps for the site."""

import base64
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from io import BytesIO
from math import asinh, radians, tan
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

from PIL import Image

WMS = "https://maps.effis.emergency.copernicus.eu/effis"
DEST = Path(__file__).resolve().parents[1] / "app/public/data/fwi.json"
# Same bounds as the interactive map, including the Canarias inset.
WEST, SOUTH, EAST, NORTH = -24, 24, 14, 48
SIZE = (768, 609)
MAX_BYTES = 100_000


def mercator(lon, lat):
    return 6378137 * radians(lon), 6378137 * asinh(tan(radians(lat)))


def download(day):
    bbox = (*mercator(WEST, SOUTH), *mercator(EAST, NORTH))
    query = urlencode({
        "SERVICE": "WMS", "VERSION": "1.3.0", "REQUEST": "GetMap",
        "STYLES": "", "CRS": "EPSG:3857", "BBOX": ",".join(map(str, bbox)),
        "WIDTH": SIZE[0], "HEIGHT": SIZE[1], "FORMAT": "image/png",
        "TRANSPARENT": "true", "LAYERS": "mf010.fwi", "TIME": day,
    })
    try:
        with urlopen(f"{WMS}?{query}", timeout=15) as response:
            data = response.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            raise ValueError("response exceeds the size limit")
        with Image.open(BytesIO(data)) as image:
            if image.format != "PNG" or image.size != SIZE or not image.convert("RGBA").getbbox():
                raise ValueError("expected a non-empty PNG")
        return "data:image/png;base64," + base64.b64encode(data).decode("ascii")
    except (OSError, ValueError, SyntaxError) as error:
        print(f"{day}: {error}")
        return None


def main():
    issued = datetime.now(timezone.utc).date()
    days = [(issued + timedelta(days=offset)).isoformat() for offset in range(4)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        images = {day: image for day, image in zip(days, pool.map(download, days)) if image}
    if not images:
        raise SystemExit("EFFIS returned no usable forecasts")
    bundle = {
        "issued": issued.isoformat(),
        "coordinates": [[WEST, NORTH], [EAST, NORTH], [EAST, SOUTH], [WEST, SOUTH]],
        "images": images,
    }
    tmp = DEST.with_suffix(".tmp")
    tmp.write_text(json.dumps(bundle, separators=(",", ":")) + "\n", encoding="utf-8")
    tmp.replace(DEST)
    print(f"{len(images)} days, {DEST.stat().st_size} bytes")


if __name__ == "__main__":
    main()
