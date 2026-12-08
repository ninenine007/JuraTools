"""Extract searchable places and landmarks for Bangkok from an .osm.pbf extract.

Writes data/raw/landmarks.json: a list of
  {"cat", "name", "name_en", "name_th", "lat", "lon", "area", "wiki"}
build_data.py keeps the ones inside Bangkok.

Usage: python scripts/pbf_landmarks.py path/to/extract.osm.pbf
"""
import json
import math
import sys
from pathlib import Path

import osmium

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
BBOX = (100.30, 13.45, 100.95, 14.05)  # west, south, east, north


def category(t):
    if t.get("shop") in ("mall", "department_store"):
        return "mall"
    if t.get("amenity") in ("university", "college"):
        return "university"
    if t.get("amenity") == "hospital":
        return "hospital"
    if t.get("leisure") == "park":
        return "park"
    if t.get("amenity") == "place_of_worship" and t.get("religion") == "buddhist":
        return "temple"
    if t.get("amenity") == "marketplace":
        return "market"
    if t.get("tourism") in ("attraction", "museum", "zoo", "theme_park"):
        return "attraction"
    if t.get("place") in ("suburb", "quarter", "neighbourhood"):
        return "place"
    return None


def in_bbox(lon, lat):
    return BBOX[0] <= lon <= BBOX[2] and BBOX[1] <= lat <= BBOX[3]


def ring_stats(pts):
    """Centroid (lon, lat) and area in m² of a closed ring of (lon, lat)."""
    lat0 = pts[0][1]
    kx, ky = 111_320 * math.cos(math.radians(lat0)), 110_574
    a = cx = cy = 0.0
    for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
        x1, y1, x2, y2 = x1 * kx, y1 * ky, x2 * kx, y2 * ky
        c = x1 * y2 - x2 * y1
        a += c
        cx += (x1 + x2) * c
        cy += (y1 + y2) * c
    if abs(a) < 1e-6:
        lon = sum(p[0] for p in pts) / len(pts)
        lat = sum(p[1] for p in pts) / len(pts)
        return lon, lat, 0.0
    return cx / (3 * a) / kx, cy / (3 * a) / ky, abs(a) / 2


def record(t, cat, lon, lat, area):
    name = t.get("name") or t.get("name:en") or t.get("name:th")
    if not name:
        return None
    return {"cat": cat, "name": name, "name_en": t.get("name:en", ""), "name_th": t.get("name:th", ""),
            "lat": round(lat, 6), "lon": round(lon, 6), "area": round(area), "wiki": "wikidata" in t}


class Pass1(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.rels = []
        self.need = set()

    def relation(self, r):
        t = dict(r.tags)
        cat = category(t)
        if cat and t.get("type") == "multipolygon":
            ways = [m.ref for m in r.members if m.type == "w" and m.role in ("outer", "")]
            self.rels.append((t, cat, ways))
            self.need.update(ways)


class Pass2(osmium.SimpleHandler):
    def __init__(self, need):
        super().__init__()
        self.need = need
        self.geom = {}
        self.out = []

    def node(self, n):
        t = n.tags
        cat = category(t)
        if cat and in_bbox(n.location.lon, n.location.lat):
            r = record(dict(t), cat, n.location.lon, n.location.lat, 0)
            if r:
                self.out.append(r)

    def way(self, w):
        try:
            pts = [(nd.location.lon, nd.location.lat) for nd in w.nodes]
        except osmium.InvalidLocationError:
            return
        if not pts or not in_bbox(*pts[0]):
            return
        if w.id in self.need:
            self.geom[w.id] = pts
        t = w.tags
        cat = category(t)
        if cat and len(pts) > 3 and pts[0] == pts[-1]:
            lon, lat, area = ring_stats(pts)
            r = record(dict(t), cat, lon, lat, area)
            if r:
                self.out.append(r)


def main(pbf):
    p1 = Pass1()
    p1.apply_file(pbf)
    p2 = Pass2(p1.need)
    p2.apply_file(pbf, locations=True)
    out = p2.out
    for t, cat, ways in p1.rels:
        rings = [p2.geom[w] for w in ways if w in p2.geom]
        if not rings:
            continue
        best = max((ring_stats(r) for r in rings if len(r) > 3), key=lambda s: s[2], default=None)
        if best:
            area = sum(ring_stats(r)[2] for r in rings if len(r) > 3)
            rec = record(t, cat, best[0], best[1], area)
            if rec:
                out.append(rec)
    (RAW / "landmarks.json").write_text(json.dumps(out, ensure_ascii=False))
    from collections import Counter
    print(len(out), Counter(r["cat"] for r in out))


if __name__ == "__main__":
    main(sys.argv[1])
