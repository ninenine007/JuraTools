"""Download the raw OpenStreetMap data for Bangkok from the Overpass API.

Writes cached JSON files into data/raw/. Re-running skips files that exist.
Data (c) OpenStreetMap contributors, ODbL.
"""
import json
import sys
import time
from pathlib import Path

import requests

OVERPASS = "https://overpass-api.de/api/interpreter"
RAW = Path(__file__).resolve().parent.parent / "data" / "raw"
RAW.mkdir(parents=True, exist_ok=True)

# Bangkok (admin_level 4). Bounding box used for rail lines that leave the city.
BKK_AREA = 'rel["admin_level"="4"]["name:en"="Bangkok"]->.r; .r map_to_area->.a;'
BBOX = "13.45,100.30,14.05,100.95"  # south,west,north,east (generous)

ROAD_TYPES = (
    "motorway|motorway_link|trunk|trunk_link|primary|primary_link|"
    "secondary|secondary_link|tertiary|tertiary_link|unclassified|residential"
)

QUERIES = {
    "boundary": f"""[out:json][timeout:180];
rel["admin_level"="4"]["name:en"="Bangkok"];
out body geom;""",
    "roads": f"""[out:json][timeout:600][maxsize:1073741824];
{BKK_AREA}
way(area.a)["highway"~"^({ROAD_TYPES})$"];
out body geom qt;""",
    "rail": f"""[out:json][timeout:300];
rel({BBOX})["route"~"^(subway|light_rail|monorail|train)$"];
out body;
node(r);
out body qt;""",
    "water": f"""[out:json][timeout:300];
{BKK_AREA}
(
  rel(area.a)["water"="river"];
  way(area.a)["water"="river"];
  rel(area.a)["waterway"="riverbank"];
  way(area.a)["waterway"="riverbank"];
);
out body geom qt;""",
}


def fetch(name: str, query: str) -> None:
    out = RAW / f"{name}.json"
    if out.exists() and out.stat().st_size > 100:
        print(f"[skip] {out.name} exists")
        return
    for attempt in range(5):
        print(f"[get] {name} (attempt {attempt + 1})", flush=True)
        try:
            r = requests.post(OVERPASS, data={"data": query}, timeout=900)
            if r.status_code == 200:
                data = r.json()
                out.write_text(json.dumps(data))
                print(f"[ok] {name}: {len(data.get('elements', []))} elements")
                return
            print(f"  HTTP {r.status_code}: {r.text[:200]}")
        except Exception as exc:  # network hiccup
            print(f"  error: {exc}")
        time.sleep(20 * (attempt + 1))
    sys.exit(f"failed to fetch {name}")


if __name__ == "__main__":
    wanted = sys.argv[1:] or list(QUERIES)
    for key in wanted:
        fetch(key, QUERIES[key])
