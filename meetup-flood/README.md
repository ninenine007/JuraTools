# Meetup Flood: where should friends meet in Bangkok?

An interactive night map of Bangkok. Click to place 2 to 6 friends; coloured
“floods” spread from each of them along real roads, expressways and urban rail,
and every road takes the colour of the friend who can reach it first. The page
then marks two meeting points:

- **A · Fairest**: keeps the longest single trip as short as possible.
- **B · Least total travel**: keeps the sum of everyone’s trips smallest.

Each friend uses whichever is faster to each spot: car/taxi (expressways
included) or walking + BTS / MRT / Airport Rail Link / SRT Red Lines. An
Off-peak / Rush hour switch changes the speed assumptions (see “How travel time
is worked out” on the page).

## Run it

```bash
cd meetup-flood/web
python3 -m http.server 8000   # then open http://localhost:8000
```

`web/data/` already holds the built network (Bangkok, OpenStreetMap data of
7 Dec 2026).

## Rebuild the data

Needs Python 3 with `osmium shapely numpy scipy requests`.

```bash
# Option 1: from a downloaded extract (e.g. Geofabrik thailand-latest.osm.pbf)
python3 scripts/pbf_to_raw.py path/to/thailand-latest.osm.pbf
# Option 2: straight from the Overpass API
python3 scripts/fetch_osm.py

python3 scripts/build_data.py   # writes web/data/network.b64.txt and meta.json
```

`data/raw/` (the intermediate JSON) is git-ignored.

## Files

| Path | What it does |
| --- | --- |
| `scripts/pbf_to_raw.py` | Pulls Bangkok’s boundary, roads, rail routes and river out of an `.osm.pbf` |
| `scripts/fetch_osm.py` | Same, via the Overpass API |
| `scripts/build_data.py` | Builds the road graph, snaps stations to roads, writes the compact binary |
| `web/index.html` | The page: graph building, Dijkstra per friend and mode, canvas animation |

Travel times are estimates from road types and typical headways, not live
traffic or timetables. Map data © OpenStreetMap contributors (ODbL).
