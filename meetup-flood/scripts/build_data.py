"""Turn the raw Overpass JSON into a compact network the web page can load.

Outputs:
  web/data/network.b64.txt - road nodes, edges and edge geometry
                         (little-endian binary, gzipped, then base64)
  web/data/meta.json    - layout of the decoded network, rail lines, boundary, river

Coordinates are projected to metres around Bangkok (equirectangular,
good enough at city scale) and stored as integers.
"""
import json
import math
import struct
from collections import defaultdict
from pathlib import Path

from shapely.geometry import LineString, MultiPolygon, Polygon, mapping, shape
from shapely.ops import linemerge, polygonize, unary_union

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
OUT = ROOT / "web" / "data"
OUT.mkdir(parents=True, exist_ok=True)

LAT0, LON0 = 13.75, 100.55
M_PER_DEG_LAT = 110_574.0
M_PER_DEG_LON = 111_320.0 * math.cos(math.radians(LAT0))

# Road classes, in the order the web page knows them.
CLASSES = [
    "motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link",
    "secondary", "secondary_link", "tertiary", "tertiary_link", "unclassified", "residential",
]
CLASS_ID = {c: i for i, c in enumerate(CLASSES)}


def proj(lon, lat):
    return ((lon - LON0) * M_PER_DEG_LON, (lat - LAT0) * M_PER_DEG_LAT)


def load(name):
    return json.loads((RAW / f"{name}.json").read_text())["elements"]


# ---------------------------------------------------------------- boundary
def build_boundary():
    rel = load("boundary")[0]
    lines = []
    for m in rel["members"]:
        if m["type"] == "way" and m.get("role", "outer") in ("outer", "") and "geometry" in m:
            lines.append(LineString([proj(p["lon"], p["lat"]) for p in m["geometry"]]))
    polys = list(polygonize(linemerge(lines)))
    poly = unary_union(polys)
    if isinstance(poly, Polygon):
        poly = MultiPolygon([poly])
    return poly


# ---------------------------------------------------------------- roads
def oneway_dir(tags, hw):
    ow = tags.get("oneway")
    if ow in ("yes", "true", "1"):
        return 1
    if ow == "-1":
        return -1
    if ow == "no":
        return 0
    if hw in ("motorway",) or tags.get("junction") in ("roundabout", "circular"):
        return 1
    return 0


def build_roads(boundary):
    ways = [w for w in load("roads") if w["type"] == "way" and "geometry" in w]
    coord = {}
    use = defaultdict(int)
    for w in ways:
        for nid, p in zip(w["nodes"], w["geometry"]):
            coord[nid] = (p["lon"], p["lat"])
        for i, nid in enumerate(w["nodes"]):
            use[nid] += 2 if i in (0, len(w["nodes"]) - 1) else 1

    node_index = {}
    nodes = []

    def nidx(osm_id):
        if osm_id not in node_index:
            node_index[osm_id] = len(nodes)
            nodes.append(proj(*coord[osm_id]))
        return node_index[osm_id]

    edges = []  # (u, v, length, cls, oneway, geom)
    for w in ways:
        tags = w.get("tags", {})
        hw = tags["highway"]
        cls = CLASS_ID[hw]
        ow = oneway_dir(tags, hw)
        ids = w["nodes"]
        start = 0
        for i in range(1, len(ids)):
            if use[ids[i]] > 1 or i == len(ids) - 1:
                seg = ids[start:i + 1]
                pts = [proj(*coord[n]) for n in seg]
                length = LineString(pts).length if len(pts) > 1 else 0.0
                if length > 0.5:
                    simp = list(LineString(pts).simplify(4.0).coords)
                    u, v = nidx(seg[0]), nidx(seg[-1])
                    if ow == -1:
                        u, v, simp = v, u, simp[::-1]
                    edges.append((u, v, length, cls, 1 if ow else 0, simp))
                start = i

    # keep the largest weakly connected component
    parent = list(range(len(nodes)))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for u, v, *_ in edges:
        ru, rv = find(u), find(v)
        if ru != rv:
            parent[ru] = rv
    sizes = defaultdict(int)
    for i in range(len(nodes)):
        sizes[find(i)] += 1
    main = max(sizes, key=sizes.get)
    keep = [i for i in range(len(nodes)) if find(i) == main]
    remap = {old: new for new, old in enumerate(keep)}
    nodes = [nodes[i] for i in keep]
    edges = [(remap[u], remap[v], l, c, o, g) for u, v, l, c, o, g in edges if u in remap]
    print(f"roads: {len(nodes)} nodes, {len(edges)} edges")
    return nodes, edges


# ---------------------------------------------------------------- rail
# Rough service assumptions (minutes, km/h). Waits are half the headway.
RAIL_FAMILIES = {
    "metro":   {"speed": 34, "dwell": 0.5, "wait_off": 3.0, "wait_rush": 2.0},
    "monorail": {"speed": 32, "dwell": 0.5, "wait_off": 4.0, "wait_rush": 2.5},
    "airport": {"speed": 50, "dwell": 0.7, "wait_off": 6.0, "wait_rush": 5.0},
    "red":     {"speed": 50, "dwell": 0.7, "wait_off": 8.0, "wait_rush": 6.0},
}


def classify_rail(tags):
    route = tags.get("route")
    name = " ".join(tags.get(k, "") for k in ("name", "name:en", "network", "operator", "ref")).lower()
    if route == "train":
        if "airport" in name or "แอร์พอร์ต" in name:
            return "airport"
        if "red" in name or "สายสีแดง" in name or "srt dark red" in name:
            return "red"
        return None  # long-distance / commuter trains are left out
    if route == "monorail":
        return "monorail"
    return "metro"


def build_rail(nodes_xy):
    els = load("rail")
    nodes = {e["id"]: e for e in els if e["type"] == "node"}
    rels = [e for e in els if e["type"] == "relation"]
    lines = {}
    for r in rels:
        tags = r.get("tags", {})
        fam = classify_rail(tags)
        if fam is None:
            continue
        stops = []
        for m in r["members"]:
            if m["type"] == "node" and m.get("role", "").startswith("stop") and m["ref"] in nodes:
                n = nodes[m["ref"]]
                nt = n.get("tags", {})
                x, y = proj(n["lon"], n["lat"])
                nm = nt.get("name:en") or nt.get("name") or ""
                if stops and math.hypot(stops[-1]["x"] - x, stops[-1]["y"] - y) < 50:
                    continue
                stops.append({"x": round(x), "y": round(y), "name": nm,
                              "th": nt.get("name:th") or nt.get("name") or ""})
        if len(stops) < 2:
            continue
        key = tags.get("ref") or tags.get("colour") or tags.get("name:en") or tags.get("name")
        lines.setdefault(key, []).append({
            "name": tags.get("name:en") or tags.get("name", key),
            "colour": tags.get("colour", "#ffffff"),
            "family": fam,
            "stops": stops,
        })

    # snap each stop to the nearest walkable road node
    import numpy as np
    from scipy.spatial import cKDTree

    tree = cKDTree(np.array(nodes_xy))
    out = []
    for key, variants in lines.items():
        for v in variants:
            for s in v["stops"]:
                d, i = tree.query([s["x"], s["y"]])
                s["node"] = int(i)
                s["snap"] = round(float(d))
            # stations outside the road network (beyond Bangkok) split the line
            run = []
            for s in v["stops"] + [None]:
                if s is not None and s["snap"] <= 800:
                    run.append(s)
                    continue
                if len(run) >= 2:
                    out.append({**v, "key": key, "stops": run})
                run = []
    print(f"rail: {len(out)} route variants in {len(lines)} lines")
    return out


# ---------------------------------------------------------------- water
def build_water(boundary):
    polys = []
    for e in load("water"):
        try:
            if e["type"] == "way" and "geometry" in e:
                pts = [proj(p["lon"], p["lat"]) for p in e["geometry"]]
                if len(pts) > 3 and pts[0] == pts[-1]:
                    polys.append(Polygon(pts))
            elif e["type"] == "relation":
                lines = [LineString([proj(p["lon"], p["lat"]) for p in m["geometry"]])
                         for m in e["members"]
                         if m["type"] == "way" and m.get("role") == "outer" and "geometry" in m]
                polys.extend(polygonize(linemerge(lines)))
        except Exception as exc:
            print("water skip", e.get("id"), exc)
    water = unary_union([p.buffer(0) for p in polys]).intersection(boundary.buffer(200))
    return water.simplify(8)


# ---------------------------------------------------------------- landmarks
LANDMARK_CATS = ["mall", "university", "hospital", "park", "temple", "market", "attraction", "place"]


def build_landmarks(boundary):
    path = RAW / "landmarks.json"
    if not path.exists():
        return []
    from shapely import contains_xy
    area = boundary.buffer(300)
    keep, seen = [], {}
    for r in json.loads(path.read_text()):
        x, y = proj(r["lon"], r["lat"])
        if not contains_xy(area, x, y):
            continue
        cat, a, wiki = r["cat"], r["area"], r["wiki"]
        if cat in ("park", "temple") and not (wiki or a >= 20_000):
            continue
        if cat in ("market", "attraction") and not (wiki or a >= 3_000):
            continue
        key = (cat, r["name"])
        if key in seen and math.hypot(seen[key][0] - x, seen[key][1] - y) < 1500:
            continue
        seen[key] = (x, y)
        prio = (3 if wiki else 0) + min(math.log10(a) if a > 10 else 0, 5) + {"mall": 2, "attraction": 1.5, "university": 1}.get(cat, 0)
        en = r["name_en"] or (r["name"] if r["name"].isascii() else "")
        th = r["name_th"] or ("" if r["name"].isascii() else r["name"])
        keep.append([round(x), round(y), LANDMARK_CATS.index(cat), en or th, th, round(prio, 1)])
    keep.sort(key=lambda l: -l[5])
    print(f"landmarks: {len(keep)}")
    return keep


def geom_rings(g):
    """MultiPolygon/Polygon -> list of rings of integer [x, y]."""
    polys = [g] if g.geom_type == "Polygon" else list(getattr(g, "geoms", []))
    rings = []
    for p in polys:
        if p.geom_type != "Polygon" or p.is_empty:
            continue
        for ring in [p.exterior, *p.interiors]:
            rings.append([[round(x), round(y)] for x, y in ring.coords])
    return rings


def main():
    boundary = build_boundary()
    nodes, edges = build_roads(boundary)
    rail = build_rail(nodes)
    water = build_water(boundary)

    # ---- binary network
    N, E = len(nodes), len(edges)
    geom_pts = []
    geom_off = [0]
    for e in edges:
        for x, y in e[5]:
            geom_pts.append((round(x), round(y)))
        geom_off.append(len(geom_pts))
    G = len(geom_pts)

    buf = bytearray()
    layout = {}

    def put(name, fmt, values):
        layout[name] = {"offset": len(buf), "count": len(values), "type": fmt}
        buf.extend(struct.pack(f"<{len(values)}{fmt}", *values))
        while len(buf) % 4:
            buf.append(0)

    put("nodeXY", "i", [int(round(c)) for xy in nodes for c in xy])
    put("edgeU", "I", [e[0] for e in edges])
    put("edgeV", "I", [e[1] for e in edges])
    put("edgeLen", "f", [e[2] for e in edges])
    put("edgeCls", "B", [e[3] for e in edges])
    put("edgeOneway", "B", [e[4] for e in edges])
    put("geomOff", "I", geom_off)
    put("geomXY", "i", [c for p in geom_pts for c in p])
    # gzip + base64 text, so static hosts that only serve text types can serve it
    import base64, gzip
    (OUT / "network.b64.txt").write_bytes(base64.b64encode(gzip.compress(bytes(buf), 9)))

    meta = {
        "origin": {"lat": LAT0, "lon": LON0, "mPerDegLat": M_PER_DEG_LAT, "mPerDegLon": M_PER_DEG_LON},
        "counts": {"nodes": N, "edges": E, "geomPoints": G},
        "layout": layout,
        "classes": CLASSES,
        "railFamilies": RAIL_FAMILIES,
        "rail": rail,
        "landmarkCats": LANDMARK_CATS,
        "landmarks": build_landmarks(boundary),
        "boundary": geom_rings(boundary.simplify(15)),
        "water": geom_rings(water),
        "attribution": "© OpenStreetMap contributors (ODbL)",
    }
    (OUT / "meta.json").write_text(json.dumps(meta, separators=(",", ":")))
    print(f"network {len(buf)/1e6:.1f} MB raw, {(OUT/'network.b64.txt').stat().st_size/1e6:.1f} MB as text, meta.json {(OUT/'meta.json').stat().st_size/1e3:.0f} kB")


if __name__ == "__main__":
    main()
