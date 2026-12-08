# Meetup Flood: where should friends meet in Bangkok?

An interactive night map of Bangkok. Press **+ Add friend** and tap the map, or
search a place, station or mall, to place 2 to 6 friends; coloured
“floods” spread from each of them along real roads, expressways and urban rail,
and every road takes the colour of the friend who can reach it first. The page
then marks two meeting points:

- **A · Fairest**: keeps the longest single trip as short as possible.
- **B · Least total travel**: keeps the sum of everyone’s trips smallest.

Each friend has their own transport ticks: own car, taxi / Grab, motorbike taxi,
BTS / MRT / rail (incl. Airport Rail Link and SRT Red Lines) and walk. Modes
chain at stations only, e.g. motorbike taxi → BTS → walk, or park and ride
(own car is only used before the train). Stations and ~2,000 landmarks (malls,
universities, hospitals, parks, major temples, markets, attractions) are
labelled and searchable in English and Thai. An Off-peak / Rush hour switch
changes the speed assumptions (see “How travel time is worked out” on the page).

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
python3 scripts/pbf_landmarks.py path/to/thailand-latest.osm.pbf   # search + labels
# Option 2: straight from the Overpass API
python3 scripts/fetch_osm.py

python3 scripts/build_data.py   # writes web/data/network.b64.txt and meta.json
```

`data/raw/` (the intermediate JSON) is git-ignored.

## Files

| Path | What it does |
| --- | --- |
| `scripts/pbf_to_raw.py` | Pulls Bangkok’s boundary, roads, rail routes and river out of an `.osm.pbf` |
| `scripts/pbf_landmarks.py` | Pulls named landmarks and area names for search and labels |
| `scripts/fetch_osm.py` | Same, via the Overpass API |
| `scripts/build_data.py` | Builds the road graph, snaps stations to roads, writes the compact binary |
| `web/index.html` | The page: graph building, Dijkstra per friend and mode (direct, station access, rail, station egress), canvas animation |

Travel times are estimates from road types and typical headways, not live
traffic or timetables. Map data © OpenStreetMap contributors (ODbL).
