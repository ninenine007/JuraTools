"""Alternative to fetch_osm.py: read a downloaded .osm.pbf extract instead of
calling the Overpass API. Writes the same data/raw/*.json files.

Usage: python scripts/pbf_to_raw.py path/to/extract.osm.pbf
"""
import json
import sys
from pathlib import Path

import numpy as np
import osmium
import shapely
from shapely.geometry import LineString
from shapely.ops import linemerge, polygonize, unary_union

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
RAW.mkdir(parents=True, exist_ok=True)

ROAD_TYPES = {
    "motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link",
    "secondary", "secondary_link", "tertiary", "tertiary_link", "unclassified", "residential",
}
RAIL_ROUTES = {"subway", "light_rail", "monorail", "train"}


def is_bangkok(tags):
    return tags.get("admin_level") == "4" and (
        tags.get("name:en") == "Bangkok" or tags.get("name") == "กรุงเทพมหานคร")


def is_water_rel(tags):
    return tags.get("water") == "river" or tags.get("waterway") == "riverbank"


class Pass1(osmium.SimpleHandler):
    """Relations: find the boundary, rail routes and river polygons."""

    def __init__(self):
        super().__init__()
        self.boundary = None
        self.rail = []
        self.water = []
        self.need_ways = set()
        self.need_nodes = set()

    def relation(self, r):
        tags = dict(r.tags)
        members = [{"type": {"n": "node", "w": "way", "r": "relation"}[m.type], "ref": m.ref, "role": m.role}
                   for m in r.members]
        rec = {"type": "relation", "id": r.id, "tags": tags, "members": members}
        if is_bangkok(tags) and tags.get("boundary") == "administrative":
            self.boundary = rec
            self.need_ways.update(m["ref"] for m in members if m["type"] == "way")
        elif tags.get("route") in RAIL_ROUTES:
            self.rail.append(rec)
            self.need_nodes.update(m["ref"] for m in members if m["type"] == "node")
        elif is_water_rel(tags):
            self.water.append(rec)
            self.need_ways.update(m["ref"] for m in members if m["type"] == "way")


class Pass2(osmium.SimpleHandler):
    def __init__(self, p1):
        super().__init__()
        self.p1 = p1
        self.geom = {}
        self.roads = []
        self.water_ways = []
        self.nodes = []

    def node(self, n):
        if n.id in self.p1.need_nodes:
            self.nodes.append({"type": "node", "id": n.id, "lat": n.location.lat, "lon": n.location.lon,
                               "tags": dict(n.tags)})

    def way(self, w):
        try:
            pts = [{"lat": nd.location.lat, "lon": nd.location.lon} for nd in w.nodes]
        except osmium.InvalidLocationError:
            return
        if w.id in self.p1.need_ways:
            self.geom[w.id] = pts
        tags = w.tags
        hw = tags.get("highway")
        if hw in ROAD_TYPES:
            self.roads.append({"type": "way", "id": w.id, "nodes": [nd.ref for nd in w.nodes],
                               "geometry": pts, "tags": dict(tags)})
        elif tags.get("water") == "river" or tags.get("waterway") == "riverbank":
            self.water_ways.append({"type": "way", "id": w.id, "geometry": pts, "tags": dict(tags)})


def with_geometry(rel, geom):
    for m in rel["members"]:
        if m["type"] == "way" and m["ref"] in geom:
            m["geometry"] = geom[m["ref"]]
    return rel


def main(pbf):
    p1 = Pass1()
    p1.apply_file(pbf)
    if p1.boundary is None:
        sys.exit("Bangkok boundary (admin_level 4) not found in this extract.")
    p2 = Pass2(p1)
    p2.apply_file(pbf, locations=True)

    boundary = with_geometry(p1.boundary, p2.geom)
    lines = [LineString([(p["lon"], p["lat"]) for p in m["geometry"]])
             for m in boundary["members"] if m.get("geometry") and m["role"] in ("outer", "")]
    poly = unary_union(list(polygonize(linemerge(lines))))
    if poly.is_empty:
        sys.exit("Bangkok boundary is incomplete in this extract (the file must contain the whole city).")
    print(f"boundary area: {poly.area:.4f} deg²")

    # roads with any node inside Bangkok (like Overpass 'area' queries)
    keep = []
    for w in p2.roads:
        xs = np.array([p["lon"] for p in w["geometry"]])
        ys = np.array([p["lat"] for p in w["geometry"]])
        if shapely.contains_xy(poly, xs, ys).any():
            keep.append(w)
    water = [with_geometry(r, p2.geom) for r in p1.water] + p2.water_ways

    def dump(name, elements):
        (RAW / f"{name}.json").write_text(json.dumps({"elements": elements}))
        print(f"{name}: {len(elements)} elements")

    dump("boundary", [boundary])
    dump("roads", keep)
    dump("rail", p1.rail + p2.nodes)
    dump("water", water)


if __name__ == "__main__":
    main(sys.argv[1])
