#!/usr/bin/env python3
"""
Offline geodata pipeline for the NYIT New York City (Manhattan) campus + surroundings.

Inputs (data-raw/):
  osm/manhattan-bbox.osm.json   OpenStreetMap extract (ODbL)
  dem/manhattan-3dep-257.tif    USGS 3DEP elevation, EPSG:32618 GeoTIFF (public domain)

Output:
  public/world/manhattan.json   compact scene-space world file (same schema as campus.json)

Scene convention: UTM 18N meters relative to ORIGIN; east -> +X, north -> -Z, up -> +Y.
Requires: numpy, pyproj, Pillow. Deterministic (seeded RNG).
"""
from __future__ import annotations

import base64
import json
import math
import random
import re
from datetime import date
from pathlib import Path

import numpy as np
from PIL import Image
from pyproj import Transformer

ROOT = Path(__file__).resolve().parent.parent
OSM = ROOT / "data-raw/osm/manhattan-bbox.osm.json"
DEM = ROOT / "data-raw/dem/manhattan-3dep-257.tif"
OUT = ROOT / "public/world/manhattan.json"

rng = random.Random(20261218)
to_utm = Transformer.from_crs(4326, 32618, always_xy=True)

# ---------------------------------------------------------------- helpers
CSS_COLORS = {
    "white": "#f0eee9",
    "ivory": "#f2efe4",
    "cream": "#ece5d5",
    "beige": "#d8ccb8",
    "tan": "#cbb99d",
    "sand": "#d6c5a7",
    "buff": "#d4c09e",
    "yellow": "#dfd1a7",
    "light_brown": "#b89b7c",
    "brown": "#8d6e56",
    "dark_brown": "#634c3c",
    "maroon": "#7b3f36",
    "red": "#a34f3d",
    "terracotta": "#b46046",
    "orange": "#c2764c",
    "pink": "#c9a69d",
    "lightgray": "#c8cacc",
    "lightgrey": "#c8cacc",
    "silver": "#bfc5cc",
    "gray": "#989ca0",
    "grey": "#989ca0",
    "darkgray": "#666b70",
    "darkgrey": "#666b70",
    "charcoal": "#464b52",
    "black": "#2b3036",
    "blue": "#4c6680",
    "lightblue": "#7e9bb5",
    "darkblue": "#2c4159",
    "green": "#5d746b",
    "lightgreen": "#8aa396",
    "gold": "#c7ad78",
    "bronze": "#7a634c",
    "limestone": "#dfd7c8",
    "sandstone": "#c9b394",
    "brick": "#a85c45",
}


def norm_color(val: str | None) -> str | None:
    if not val:
        return None
    s = val.strip().lower().replace(" ", "").replace("-", "_")
    if s in CSS_COLORS:
        return CSS_COLORS[s]
    if re.fullmatch(r"#[0-9a-f]{6}", s):
        return s
    if re.fullmatch(r"#[0-9a-f]{3}", s):
        return "#" + "".join(c * 2 for c in s[1:])
    if re.fullmatch(r"[0-9a-f]{6}", s):
        return "#" + s
    return None


def parse_height(val: str | None) -> float | None:
    if not val:
        return None
    s = val.strip().lower().replace(",", ".")
    m = re.match(r"^([0-9]+(?:\.[0-9]+)?)\s*(m|meter|meters|metre|metres|ft|feet|')?$", s)
    if not m:
        return None
    num = float(m.group(1))
    unit = m.group(2)
    if unit in ("ft", "feet", "'"):
        num *= 0.3048
    if num <= 0 or num > 600:
        return None
    return num


def parse_levels(val: str | None) -> float | None:
    if not val:
        return None
    m = re.match(r"^\s*([0-9]+(?:\.[0-9]+)?)", val)
    if not m:
        return None
    n = float(m.group(1))
    return n if 0 < n < 150 else None


def is_underground(t: dict) -> bool:
    if t.get("location") in ("underground", "indoor") or t.get("indoor") in ("yes", "area", "room", "corridor"):
        return True
    if t.get("tunnel") in ("yes", "building_passage", "passage"):
        return True
    if t.get("covered") == "yes" and t.get("layer", "0").startswith("-"):
        return True
    try:
        if float(t.get("layer", "0")) < 0:
            return True
    except ValueError:
        pass
    try:
        lvl = t.get("level")
        if lvl is not None and float(lvl.split(";")[0]) < 0:
            return True
    except ValueError:
        pass
    return False


def pip(x: float, z: float, poly: list[tuple[float, float]]) -> bool:
    inside = False
    n = len(poly)
    for i in range(n):
        x1, z1 = poly[i]
        x2, z2 = poly[(i + 1) % n]
        if (z1 > z) != (z2 > z) and x < (x2 - x1) * (z - z1) / (z2 - z1) + x1:
            inside = not inside
    return inside


def poly_area(pts: list[tuple[float, float]]) -> float:
    a = 0.0
    n = len(pts)
    for i in range(n):
        x1, z1 = pts[i]
        x2, z2 = pts[(i + 1) % n]
        a += x1 * z2 - x2 * z1
    return abs(a) / 2.0


def centroid(pts: list[tuple[float, float]]) -> tuple[float, float]:
    n = max(1, len(pts))
    return (sum(p[0] for p in pts) / n, sum(p[1] for p in pts) / n)


def clip_polygon_rect(pts: list[tuple[float, float]], xmin: float, xmax: float, zmin: float, zmax: float):
    """Sutherland-Hodgman polygon clip against axis-aligned rectangle."""
    def clip_edge(poly, inside_fn, intersect_fn):
        if not poly:
            return []
        out = []
        prev = poly[-1]
        prev_in = inside_fn(prev)
        for cur in poly:
            cur_in = inside_fn(cur)
            if cur_in:
                if not prev_in:
                    out.append(intersect_fn(prev, cur))
                out.append(cur)
            elif prev_in:
                out.append(intersect_fn(prev, cur))
            prev, prev_in = cur, cur_in
        return out

    def ix_x(a, b, x):
        t = (x - a[0]) / ((b[0] - a[0]) or 1e-9)
        return (x, a[1] + (b[1] - a[1]) * t)

    def ix_z(a, b, z):
        t = (z - a[1]) / ((b[1] - a[1]) or 1e-9)
        return (a[0] + (b[0] - a[0]) * t, z)

    p = pts[:-1] if len(pts) > 1 and pts[0] == pts[-1] else list(pts)
    p = clip_edge(p, lambda v: v[0] >= xmin, lambda a, b: ix_x(a, b, xmin))
    p = clip_edge(p, lambda v: v[0] <= xmax, lambda a, b: ix_x(a, b, xmax))
    p = clip_edge(p, lambda v: v[1] >= zmin, lambda a, b: ix_z(a, b, zmin))
    p = clip_edge(p, lambda v: v[1] <= zmax, lambda a, b: ix_z(a, b, zmax))
    # Remove near-duplicate consecutive vertices
    clean = []
    for v in p:
        if not clean or math.hypot(v[0] - clean[-1][0], v[1] - clean[-1][1]) > 0.15:
            clean.append((round(v[0], 2), round(v[1], 2)))
    if len(clean) > 1 and math.hypot(clean[0][0] - clean[-1][0], clean[0][1] - clean[-1][1]) <= 0.15:
        clean.pop()
    return clean if len(clean) >= 3 else []


def clip_segment_rect(ax, az, bx, bz, xmin, xmax, zmin, zmax):
    """Liang-Barsky segment clip."""
    dx, dz = bx - ax, bz - az
    t0, t1 = 0.0, 1.0
    for p, q in ((-dx, ax - xmin), (dx, xmax - ax), (-dz, az - zmin), (dz, zmax - az)):
        if abs(p) < 1e-12:
            if q < 0:
                return None
        else:
            r = q / p
            if p < 0:
                if r > t1:
                    return None
                t0 = max(t0, r)
            else:
                if r < t0:
                    return None
                t1 = min(t1, r)
    return (round(ax + dx * t0, 2), round(az + dz * t0, 2)), (round(ax + dx * t1, 2), round(az + dz * t1, 2))


def clip_polyline_rect(pts, xmin, xmax, zmin, zmax):
    runs = []
    cur = []
    for a, b in zip(pts, pts[1:]):
        c = clip_segment_rect(a[0], a[1], b[0], b[1], xmin, xmax, zmin, zmax)
        if c is None:
            if len(cur) >= 2:
                runs.append(cur)
            cur = []
            continue
        p0, p1 = c
        if not cur or math.hypot(cur[-1][0] - p0[0], cur[-1][1] - p0[1]) > 0.2:
            if len(cur) >= 2:
                runs.append(cur)
            cur = [p0, p1]
        else:
            if math.hypot(cur[-1][0] - p1[0], cur[-1][1] - p1[1]) > 0.15:
                cur.append(p1)
    if len(cur) >= 2:
        runs.append(cur)
    return runs


def obb(pts):
    best = None
    ring = pts[:-1] if pts[0] == pts[-1] else pts
    for i in range(len(ring)):
        x1, z1 = ring[i]
        x2, z2 = ring[(i + 1) % len(ring)]
        L = math.hypot(x2 - x1, z2 - z1)
        if best is None or L > best[0]:
            best = (L, math.atan2(z2 - z1, x2 - x1))
    ang = best[1] if best else 0.0
    c, s = math.cos(ang), math.sin(ang)
    us = [p[0] * c + p[1] * s for p in ring]
    vs = [-p[0] * s + p[1] * c for p in ring]
    u0, u1, v0, v1 = min(us), max(us), min(vs), max(vs)
    uc, vc = (u0 + u1) / 2, (v0 + v1) / 2
    return {
        "x": round(uc * c - vc * s, 2),
        "z": round(uc * s + vc * c, 2),
        "angle": round(ang, 4),
        "length": round(max(0.5, u1 - u0), 2),
        "width": round(max(0.5, v1 - v0), 2),
    }


def simplify_ring(pts, tol=0.25):
    """Lightweight vertex dedup/collinear pruning to keep JSON compact."""
    out = []
    n = len(pts)
    for i in range(n):
        prev = pts[i - 1]
        cur = pts[i]
        nxt = pts[(i + 1) % n]
        if out and math.hypot(cur[0] - out[-1][0], cur[1] - out[-1][1]) < tol:
            continue
        # drop nearly collinear point
        ux, uz = cur[0] - prev[0], cur[1] - prev[1]
        vx, vz = nxt[0] - cur[0], nxt[1] - cur[1]
        lu, lv = math.hypot(ux, uz), math.hypot(vx, vz)
        if lu > 0.01 and lv > 0.01:
            cross = abs(ux * vz - uz * vx) / (lu * lv)
            if cross < 0.02 and lu + lv < 40:
                continue
        out.append(cur)
    return out if len(out) >= 3 else pts


# ---------------------------------------------------------------- load
print("Loading OSM and DEM...", flush=True)
osm = json.loads(OSM.read_text())
nodes = {e["id"]: (e["lon"], e["lat"], e.get("tags", {})) for e in osm["elements"] if e["type"] == "node"}
ways = {e["id"]: e for e in osm["elements"] if e["type"] == "way"}
rels = [e for e in osm["elements"] if e["type"] == "relation"]

img = Image.open(DEM)
dem = np.array(img, dtype=np.float64)
tie = img.tag_v2[33922]
scale = img.tag_v2[33550]
DEM_X0, DEM_Y0 = tie[3], tie[4]
DEM_D = scale[0]
NZ, NX = dem.shape

# Origin = 1855 Broadway (Edward Guiliano Global Center, 40.76968, -73.98255)
ox, oy = to_utm.transform(-73.98255, 40.76968)
ORIGIN = (round(ox), round(oy))
DEM_DATUM = float(np.floor(np.nanmin(dem)))
dem = np.where(np.isnan(dem), DEM_DATUM, dem)


def S(lon, lat):
    ux, uy = to_utm.transform(lon, lat)
    return (round(ux - ORIGIN[0], 2), round(-(uy - ORIGIN[1]), 2))


def way_pts(w):
    return [S(nodes[n][0], nodes[n][1]) for n in w["nodes"] if n in nodes]


def height_at(x, z):
    ux = x + ORIGIN[0]
    uy = -z + ORIGIN[1]
    fi = (ux - DEM_X0) / DEM_D - 0.5
    fj = (DEM_Y0 - uy) / DEM_D - 0.5
    fi = min(max(fi, 0), NX - 1.001)
    fj = min(max(fj, 0), NZ - 1.001)
    i, j = int(fi), int(fj)
    tx, tz = fi - i, fj - j
    h = (
        dem[j, i] * (1 - tx) * (1 - tz)
        + dem[j, i + 1] * tx * (1 - tz)
        + dem[j + 1, i] * (1 - tx) * tz
        + dem[j + 1, i + 1] * tx * tz
    )
    return float(h - DEM_DATUM)


# Bbox bounds inside the DEM
bx0, bz0 = DEM_X0 - ORIGIN[0], -(DEM_Y0 - ORIGIN[1])
bx1, bz1 = DEM_X0 + NX * DEM_D - ORIGIN[0], -(DEM_Y0 - NZ * DEM_D - ORIGIN[1])
bounds = {
    "xmin": round(min(bx0, bx1), 2),
    "xmax": round(max(bx0, bx1), 2),
    "zmin": round(min(bz0, bz1), 2),
    "zmax": round(max(bz0, bz1), 2),
}
XMIN, XMAX, ZMIN, ZMAX = bounds["xmin"], bounds["xmax"], bounds["zmin"], bounds["zmax"]
print(f"Origin {ORIGIN}  bounds {bounds}  DEM {dem.min():.1f}-{dem.max():.1f}m", flush=True)

# ---------------------------------------------------------------- buildings & building:parts
# Key NYIT + iconic NYC way overrides: way_id -> (kind, height_override_or_None, name_or_None, is_campus)
BUILDING_OVERRIDES = {
    265344253: ("nyit_guiliano", 45.6, "Edward Guiliano Global Center (1855 Broadway)", True),
    265344252: ("nyit_sab", 7.8, "Student Activities Building (1849 Broadway)", True),
    265344256: ("nyit_tech", 46.8, "New Technology Building (16 W 61st St)", True),
    265344259: ("nyit_33w60", 44.5, "NYIT 33 West 60th Street", True),
    265344254: ("nyit_beaumont", 91.0, "26–30 West 61st Street (The Beaumont)", True),
    265354537: ("nyit_auditorium", 52.1, "NYIT Auditorium on Broadway (1871 Broadway)", True),
    # Iconic neighbors
    109269297: ("nyc_mad", 48.0, "Museum of Arts and Design (2 Columbus Circle)", False),
    150520452: ("nyc_1cpw", 178.0, "1 Central Park West", False),
    265354534: ("nyc_met_opera", 37.7, "Metropolitan Opera House", False),
    265354527: ("nyc_geffen", 27.4, "David Geffen Hall", False),
    265354528: ("nyc_koch", 31.7, "David H. Koch Theater", False),
    636639123: ("nyc_220cps", 290.0, "220 Central Park South", False),
    265151748: ("nyc_hearst", 30.0, "Hearst Tower", False),
}

# Ways to skip as buildings (underground station boxes, etc. or replaced by custom Columbus Monument)
SKIP_BUILDING_WAYS = {812681364, 608947452}

# Detect parent building outlines from type=building relations
relation_outlines = set()
relation_parts_name = {}
for r in rels:
    rt = r.get("tags", {})
    if rt.get("type") != "building":
        continue
    rname = rt.get("name")
    for m in r.get("members", []):
        if m["type"] == "way" and m.get("role") == "outline":
            relation_outlines.add(m["ref"])
        elif m["type"] == "way" and m.get("role") == "part" and rname:
            relation_parts_name[m["ref"]] = rname

# Collect raw candidate ways for buildings and building:parts
raw_parts = []
raw_buildings = []
for wid, w in ways.items():
    if wid in SKIP_BUILDING_WAYS:
        continue
    t = w.get("tags", {})
    if is_underground(t):
        continue
    is_part = "building:part" in t
    is_bld = "building" in t
    if not is_part and not is_bld:
        continue
    if t.get("building") in ("roof", "subway_entrance", "train_station", "no") and "name" not in t:
        continue
    if t.get("building:part") in ("no", "roof"):
        continue
    if len(w["nodes"]) < 4 or w["nodes"][0] != w["nodes"][-1]:
        continue
    pts = way_pts(w)
    if len(pts) < 4:
        continue
    clipped = clip_polygon_rect(pts, XMIN - 5, XMAX + 5, ZMIN - 5, ZMAX + 5)
    if len(clipped) < 3 or poly_area(clipped) < 6.0:
        continue
    if is_part and not is_bld:
        raw_parts.append((wid, w, clipped))
    elif is_part and is_bld:
        # Both building and building:part: keep as building if named/overridden, else part
        raw_parts.append((wid, w, clipped))
    else:
        raw_buildings.append((wid, w, clipped))

# Build spatial index for parts to detect outlines that already have rich 3D building:parts
part_centroids = []
for wid, w, pts in raw_parts:
    cx, cz = centroid(pts)
    xs = [p[0] for p in pts]
    zs = [p[1] for p in pts]
    part_centroids.append((cx, cz, wid, poly_area(pts), min(xs), max(xs), min(zs), max(zs)))

outline_has_parts = set(relation_outlines)
for wid, w, pts in raw_buildings:
    if wid in BUILDING_OVERRIDES or wid in outline_has_parts:
        continue
    xs = [p[0] for p in pts]
    zs = [p[1] for p in pts]
    x0, x1, z0, z1 = min(xs), max(xs), min(zs), max(zs)
    barea = poly_area(pts)
    covered = 0.0
    cnt = 0
    for cx, cz, pwid, pa, px0, px1, pz0, pz1 in part_centroids:
        if x0 <= cx <= x1 and z0 <= cz <= z1 and pip(cx, cz, pts):
            covered += pa
            cnt += 1
    # Replace whole outline with its 3D parts when parts cover a meaningful fraction
    if cnt >= 2 and covered >= barea * 0.45:
        outline_has_parts.add(wid)
    elif cnt >= 1 and barea > 800 and covered >= barea * 0.7:
        outline_has_parts.add(wid)

# Also record Deutsche Bank Center and 15 CPW building:part ways so we can tag their kind
def classify_nyc_kind(wid, w, name, is_part, cx, cz):
    if wid in BUILDING_OVERRIDES:
        return BUILDING_OVERRIDES[wid]
    lname = (name or relation_parts_name.get(wid) or "").lower()
    t = w.get("tags", {})
    if "deutsche bank" in lname or "time warner" in lname:
        return ("nyc_deutsche_bank", None, name or "Deutsche Bank Center", False)
    if "15 central park" in lname:
        return ("nyc_15cpw", None, name or "15 Central Park West", False)
    if "hearst tower" in lname:
        return ("nyc_hearst", None, name or "Hearst Tower", False)
    if "museum of arts and design" in lname or "2 columbus" in lname:
        return ("nyc_mad", None, name or "Museum of Arts and Design", False)
    # Check Deutsche Bank Center twin towers bbox (40.7675..40.7692, -73.9838..-73.9822)
    # In scene coords relative to (40.76968, -73.98255):
    if is_part and t.get("building:colour", "").upper() == "#293D55" and t.get("building:material") == "glass":
        return ("nyc_deutsche_bank", None, "Deutsche Bank Center", False)
    if is_part and t.get("building:colour", "").upper() in ("#E1E0DE", "#CFCFD1") and 20 < cx < 170 and -100 < cz < 60:
        return ("nyc_15cpw", None, "15 Central Park West", False)
    return ("nyc_generic", None, name or relation_parts_name.get(wid), False)


buildings = []
used_ids = set()

def add_building_entry(wid, w, pts, is_part):
    if wid in used_ids:
        return
    t = w.get("tags", {})
    pts = simplify_ring(pts, 0.22)
    if len(pts) < 3 or poly_area(pts) < 6.0:
        return
    cx, cz = centroid(pts)
    # Skip buildings inside the overridden footprint if it's a duplicate part (except Deutsche Bank / 15 CPW)
    kind, ov_h, name, is_campus = classify_nyc_kind(wid, w, t.get("name"), is_part, cx, cz)

    h = parse_height(t.get("height"))
    min_h = parse_height(t.get("min_height")) or 0.0
    if min_h == 0.0:
        min_lvl = parse_levels(t.get("building:min_level"))
        if min_lvl:
            min_h = min_lvl * 3.5
    hsrc = "osm:height"
    if h is None:
        lvls = parse_levels(t.get("building:levels"))
        if lvls:
            h = lvls * 3.5 + 1.2
            hsrc = "osm:building:levels"
        else:
            # Realistic Manhattan default by footprint size
            a = poly_area(pts)
            if a < 120:
                h = 14.0
            elif a < 450:
                h = 22.0
            elif a < 1500:
                h = 38.0
            else:
                h = 52.0
            hsrc = "estimated:nyc"
    if ov_h is not None:
        h = ov_h
        hsrc = "estimated:research"
    if h <= min_h + 0.5:
        return

    # Skip tiny sliver parts > 20m tall? No, keep legitimate setbacks, skip < 1.5m roof vents under 12m²
    if is_part and (h - min_h) < 1.5 and poly_area(pts) < 25:
        return

    g_samples = [height_at(p[0], p[1]) for p in pts[::max(1, len(pts)//8)]]
    g_min = min(g_samples)
    g_max = max(g_samples)
    base = round(g_min + min_h - (0.5 if min_h < 0.2 else 0.0), 2)
    top = round(g_max + h, 2)

    col = norm_color(t.get("building:colour") or t.get("colour"))
    mat = (t.get("building:material") or t.get("material") or "").strip().lower() or None

    used_ids.add(wid)
    buildings.append({
        "id": f"osm-way-{wid}",
        "name": name,
        "kind": kind,
        "pts": [list(p) for p in pts],
        "base": base,
        "top": top,
        "height": round(h - min_h, 1),
        "heightSource": hsrc,
        "obb": obb(pts),
        "verification": "verified" if hsrc == "osm:height" else "estimated",
        "sourceId": f"osm:way/{wid}",
        "color": col,
        "material": mat,
        "minHeight": round(min_h, 2),
        "isPart": is_part,
        "isCampus": is_campus,
    })

# Add custom/override buildings first
override_polys = []
for wid, w, pts in raw_buildings + raw_parts:
    if wid in BUILDING_OVERRIDES:
        add_building_entry(wid, w, pts, False)
        override_polys.append((wid, pts))

# Add building:parts (skipping any whose centroid sits inside a custom non-part NYIT override)
for wid, w, pts in raw_parts:
    if wid in used_ids:
        continue
    cx, cz = centroid(pts)
    if any(owid != wid and BUILDING_OVERRIDES[owid][0].startswith(("nyit_", "nyc_1cpw", "nyc_mad", "nyc_met_", "nyc_geffen", "nyc_koch")) and pip(cx, cz, opts) for owid, opts in override_polys):
        continue
    add_building_entry(wid, w, pts, True)

# Add standalone buildings (not replaced by building:parts)
for wid, w, pts in raw_buildings:
    if wid in used_ids or wid in outline_has_parts:
        continue
    add_building_entry(wid, w, pts, False)

print(f"Buildings compiled: {len(buildings)} (parts: {sum(1 for b in buildings if b['isPart'])}, outlines skipped for parts: {len(outline_has_parts)})", flush=True)

# ---------------------------------------------------------------- roads & paths
ROAD_W = {
    "primary": 13.5,
    "secondary": 11.5,
    "tertiary": 9.5,
    "tertiary_link": 8.0,
    "unclassified": 8.5,
    "residential": 8.5,
    "service": 5.0,
    "footway": 2.4,
    "path": 1.8,
    "pedestrian": 5.0,
    "bridleway": 3.0,
    "steps": 2.4,
    "cycleway": 2.4,
}
roads = []
road_segs = []
for w in ways.values():
    t = w.get("tags", {})
    if is_underground(t):
        continue
    hw = t.get("highway")
    if hw not in ROAD_W or t.get("area") == "yes":
        continue
    # Skip sidewalks along dense streets if they're just duplicate parallel footways? Keep crossings/park paths, keep sidewalks for clean walkable look!
    # Actually, Manhattan base terrain is concrete sidewalk, so skip OSM `footway=crossing` ribbons (we draw zebra crosswalks instead)
    if t.get("footway") == "crossing":
        continue
    pts = way_pts(w)
    if len(pts) < 2:
        continue
    runs = clip_polyline_rect(pts, XMIN + 1, XMAX - 1, ZMIN + 1, ZMAX - 1)
    width = ROAD_W[hw]
    oneway = t.get("oneway") in ("yes", "1", "true")
    if oneway and hw in ("primary", "secondary"):
        width = max(8.5, width * 0.78)
    try:
        if "lanes" in t:
            lanes = float(t["lanes"].split(";")[0])
            if 1 <= lanes <= 8:
                width = max(6.0, min(18.0, lanes * 3.1))
        if "width" in t:
            width = max(2.0, min(20.0, float(t["width"].split()[0])))
    except ValueError:
        pass
    foot = hw in ("footway", "path", "pedestrian", "steps", "bridleway", "cycleway")
    if foot and t.get("footway") == "sidewalk":
        # Concrete base already paints sidewalks; only keep slightly narrower ribbon for park/edge crispness
        continue
    for run in runs:
        if len(run) < 2:
            continue
        roads.append({
            "kind": "foot" if foot else "road",
            "hw": hw,
            "w": round(width, 1),
            "pts": [list(p) for p in run],
            "name": t.get("name"),
            **({"oneway": True} if oneway else {}),
        })
        if not foot:
            for a, b in zip(run, run[1:]):
                road_segs.append((a[0], a[1], b[0], b[1], width))

seg_arr = np.array(road_segs) if road_segs else np.zeros((0, 5))
print(f"Roads/paths compiled: {len(roads)} (road segs: {len(road_segs)})", flush=True)

# ---------------------------------------------------------------- areas (Central Park, plazas, water, courts, pitches)
def area_kind(t):
    if is_underground(t):
        return None
    if t.get("natural") == "water" or t.get("water") or t.get("amenity") == "fountain":
        return "water"
    if t.get("natural") == "wood" or t.get("landuse") == "forest":
        return "wood"
    if t.get("sport") in ("tennis", "basketball", "pickleball"):
        return "court"
    if t.get("leisure") == "track":
        return "track"
    if t.get("leisure") == "pitch":
        return "pitch"
    if t.get("natural") == "sand" or t.get("leisure") == "playground":
        return "sand"
    if t.get("landuse") in ("grass", "meadow", "recreation_ground", "village_green") or t.get("leisure") in ("park", "garden", "recreation_ground") or t.get("natural") == "grassland":
        return "grass"
    if (t.get("highway") in ("pedestrian", "footway") and t.get("area") == "yes") or t.get("place") == "square" or t.get("landuse") == "plaza":
        return "plaza"
    if t.get("amenity") == "parking" and t.get("parking") not in ("underground", "multi-storey"):
        return "parking"
    return None

areas = []
fountains = []

def add_area(k, pts, name=None):
    clipped = clip_polygon_rect(pts, XMIN, XMAX, ZMIN, ZMAX)
    if len(clipped) < 3 or poly_area(clipped) < 12.0:
        return
    clipped = simplify_ring(clipped, 0.4)
    areas.append({"kind": k, "pts": [list(p) for p in clipped], "name": name})

for w in ways.values():
    t = w.get("tags", {})
    if len(w["nodes"]) < 4 or w["nodes"][0] != w["nodes"][-1]:
        continue
    if t.get("amenity") == "fountain" and not is_underground(t):
        pts = clip_polygon_rect(way_pts(w), XMIN, XMAX, ZMIN, ZMAX)
        if len(pts) >= 3 and poly_area(pts) >= 4.0:
            fountains.append({"pts": [list(p) for p in pts], "name": t.get("name")})
    k = area_kind(t)
    if k:
        add_area(k, way_pts(w), t.get("name"))

# Multipolygon relations (Josie Robertson Plaza, parks, water)
for r in rels:
    t = r.get("tags", {})
    if t.get("type") != "multipolygon":
        continue
    k = area_kind(t)
    if not k:
        continue
    for m in r.get("members", []):
        if m["type"] == "way" and m.get("role") == "outer" and m["ref"] in ways:
            ww = ways[m["ref"]]
            if len(ww["nodes"]) >= 4 and ww["nodes"][0] == ww["nodes"][-1]:
                add_area(k, way_pts(ww), t.get("name"))

# Add Columbus Circle central island plaza & fountain ring
cc_x, cc_z = S(-73.981895, 40.768080)
cc_island = [[round(cc_x + math.cos(a) * 19.5, 2), round(cc_z + math.sin(a) * 19.5, 2)] for a in [i * math.pi * 2 / 36 for i in range(36)]]
areas.append({"kind": "plaza", "pts": cc_island, "name": "Columbus Circle Plaza"})

print(f"Areas compiled: {len(areas)}, fountains: {len(fountains)}", flush=True)

# ---------------------------------------------------------------- trees (OSM street & Central Park trees + park fill)
def road_clear(x, z, margin):
    if len(seg_arr) == 0:
        return True
    ax, az, bx, bz, w = seg_arr.T
    vx, vz = bx - ax, bz - az
    L2 = vx * vx + vz * vz + 1e-9
    t = np.clip(((x - ax) * vx + (z - az) * vz) / L2, 0, 1)
    d = np.hypot(x - (ax + vx * t), z - (az + vz * t)) - w / 2
    return float(d.min()) > margin

bld_bboxes = []
for b in buildings:
    if b.get("minHeight", 0) > 3:
        continue
    xs = [p[0] for p in b["pts"]]
    zs = [p[1] for p in b["pts"]]
    bld_bboxes.append((min(xs) - 2, max(xs) + 2, min(zs) - 2, max(zs) + 2, b["pts"]))

def in_any_building(x, z):
    for x0, x1, z0, z1, poly in bld_bboxes:
        if x0 < x < x1 and z0 < z < z1 and pip(x, z, poly):
            return True
    return False

trees = []
for nid, (lon, lat, t) in nodes.items():
    if t.get("natural") != "tree" or is_underground(t):
        continue
    x, z = S(lon, lat)
    if not (XMIN + 8 < x < XMAX - 8 and ZMIN + 8 < z < ZMAX - 8):
        continue
    if in_any_building(x, z) or not road_clear(x, z, 0.8):
        continue
    # Street trees are neat 7-13m broadleaf London planes/oaks
    h = round(7.5 + rng.random() * 5.5, 1)
    r = round(2.2 + rng.random() * 1.4, 1)
    trees.append([round(x, 1), round(z, 1), h, r, 0, rng.randrange(6)])

# Fill Central Park SW corner (and large park/wood polygons) with lush big park trees
park_polys = [a["pts"] for a in areas if a["kind"] in ("grass", "wood") and poly_area(a["pts"]) > 4000]
exclude_park = [a["pts"] for a in areas if a["kind"] in ("pitch", "water", "court", "sand", "plaza", "track")]
tree_cells = {}
def t_spaced(x, z, d=9.5):
    ci, cj = int(x // d), int(z // d)
    for di in (-1, 0, 1):
        for dj in (-1, 0, 1):
            for tx, tz in tree_cells.get((ci + di, cj + dj), ()):
                if math.hypot(tx - x, tz - z) < d:
                    return False
    return True
for tr in trees:
    tree_cells.setdefault((int(tr[0] // 9.5), int(tr[1] // 9.5)), []).append((tr[0], tr[1]))

for _ in range(18000):
    if len(trees) >= 2400:
        break
    x = rng.uniform(XMIN + 12, XMAX - 12)
    z = rng.uniform(ZMIN + 12, ZMAX - 12)
    if not any(pip(x, z, p) for p in park_polys):
        continue
    if any(pip(x, z, p) for p in exclude_park):
        continue
    if rng.random() > 0.45:
        continue
    if t_spaced(x, z, 9.5) and not in_any_building(x, z) and road_clear(x, z, 3.0):
        k = 1 if rng.random() < 0.08 else 0
        h = round((8 + rng.random() * 5) if k == 1 else (11 + rng.random() * 9), 1)
        r = round((2.2 + rng.random()) if k == 1 else (3.0 + rng.random() * 2.4), 1)
        trees.append([round(x, 1), round(z, 1), h, r, k, rng.randrange(6)])
        tree_cells.setdefault((int(x // 9.5), int(z // 9.5)), []).append((x, z))

print(f"Trees compiled: {len(trees)}", flush=True)

# ---------------------------------------------------------------- urban props (subways, signals, crossings)
subways = []
for nid, (lon, lat, t) in nodes.items():
    if t.get("railway") == "subway_entrance" and not is_underground(t):
        x, z = S(lon, lat)
        if XMIN + 15 < x < XMAX - 15 and ZMIN + 15 < z < ZMAX - 15:
            # dedup within 5m
            if all(math.hypot(x - sx, z - sz) > 5.0 for sx, sz in subways):
                subways.append([round(x, 1), round(z, 1)])

signals = []
for nid, (lon, lat, t) in nodes.items():
    if t.get("highway") == "traffic_signals" and not is_underground(t):
        x, z = S(lon, lat)
        if XMIN + 15 < x < XMAX - 15 and ZMIN + 15 < z < ZMAX - 15:
            if all(math.hypot(x - sx, z - sz) > 14.0 for sx, sz, _ in signals):
                signals.append([round(x, 1), round(z, 1), (len(signals) % 2)])

crossings = []
for nid, (lon, lat, t) in nodes.items():
    if t.get("highway") == "crossing" and not is_underground(t) and len(seg_arr) > 0:
        x, z = S(lon, lat)
        if not (XMIN + 15 < x < XMAX - 15 and ZMIN + 15 < z < ZMAX - 15):
            continue
        ax, az, bx, bz, w = seg_arr.T
        vx, vz = bx - ax, bz - az
        L2 = vx * vx + vz * vz + 1e-9
        u = np.clip(((x - ax) * vx + (z - az) * vz) / L2, 0, 1)
        d = np.hypot(x - (ax + vx * u), z - (az + vz * u))
        idx = int(np.argmin(d))
        if d[idx] < w[idx] * 0.65 and all(math.hypot(x - cx, z - cz) > 8.0 for cx, cz, _, _ in crossings):
            ang = math.atan2(vz[idx], vx[idx])
            crossings.append([round(x, 1), round(z, 1), round(ang, 3), round(float(w[idx]) - 0.8, 1)])

print(f"Props compiled: subways={len(subways)}, signals={len(signals)}, crossings={len(crossings)}", flush=True)

# ---------------------------------------------------------------- curb-parked NYC cars
cars = []
car_pts = []
for ax, az, bx, bz, w in road_segs:
    if w < 8.0:
        continue
    L = math.hypot(bx - ax, bz - az)
    if L < 24:
        continue
    ang = math.atan2(bz - az, bx - ax)
    ux, uz = (bx - ax) / L, (bz - az) / L
    nx_, nz_ = -uz, ux
    # Park along both curbs with margin away from intersections
    for side in (-1, 1):
        d = 12.0 + rng.random() * 6.0
        while d < L - 12.0:
            if rng.random() < 0.36:
                px = ax + ux * d + nx_ * side * (w / 2 - 1.35)
                pz = az + uz * d + nz_ * side * (w / 2 - 1.35)
                # Keep away from signals & crossings & Central Park & Columbus Circle center
                if (
                    XMIN + 30 < px < XMAX - 30
                    and ZMIN + 30 < pz < ZMAX - 30
                    and math.hypot(px - cc_x, pz - cc_z) > 48
                    and not in_any_building(px, pz)
                    and all(math.hypot(px - cx, pz - cz) > 8.0 for cx, cz, _, _ in crossings)
                    and all(math.hypot(px - ox, pz - oz) > 6.8 for ox, oz in car_pts)
                ):
                    facing = ang if side > 0 else ang + math.pi
                    cars.append([round(px, 2), round(pz, 2), round(facing, 3), rng.randrange(11)])
                    car_pts.append((px, pz))
            d += 7.5 + rng.random() * 9.0
    if len(cars) >= 130:
        break

print(f"Parked curb cars: {len(cars)}", flush=True)

# ---------------------------------------------------------------- NYIT campus boundary (W 60th - W 62nd, Broadway)
campus_poly = [
    list(S(-73.9839, 40.7692)),
    list(S(-73.9822, 40.7691)),
    list(S(-73.9819, 40.7707)),
    list(S(-73.9836, 40.7708)),
]

# ---------------------------------------------------------------- landmarks
by_kind = {}
for b in buildings:
    if b["kind"] not in by_kind:
        by_kind[b["kind"]] = b

def b_at(kind, dx=0, dz=0, fallback=(0, 0)):
    b = by_kind.get(kind)
    if not b:
        return list(fallback)
    return [round(b["obb"]["x"] + dx, 1), round(b["obb"]["z"] + dz, 1)]

def front_of(kind, dist=12.0, fallback=(0, 0)):
    b = by_kind.get(kind)
    if not b or len(seg_arr) == 0:
        return list(fallback)
    o = b["obb"]
    best = None
    for sgn in (-1, 1):
        for along in (False, True):
            ang = o["angle"] + (0 if along else math.pi / 2)
            half = (o["length"] if along else o["width"]) / 2
            x = o["x"] + math.cos(ang) * sgn * (half + dist)
            z = o["z"] + math.sin(ang) * sgn * (half + dist)
            if in_any_building(x, z):
                continue
            ax, az, bx, bz, w = seg_arr.T
            vx, vz = bx - ax, bz - az
            u = np.clip(((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz + 1e-9), 0, 1)
            d = float(np.min(np.hypot(x - (ax + vx * u), z - (az + vz * u))))
            if best is None or d < best[0]:
                best = (d, x, z)
    if best:
        return [round(best[1], 1), round(best[2], 1)]
    return [round(o["x"], 1), round(o["z"], 1)]

landmarks = [
    {"id": "nyit_guiliano", "name": "Edward Guiliano Global Center", "at": list(S(-73.98232, 40.76970)), "r": 24,
     "blurb": "1855 Broadway — flagship 12-storey building of NYIT's Manhattan campus. Library, Nada Marie Anid Art Gallery, architecture studios, ETIC, and School of Management.", "verification": "verified"},
    {"id": "nyit_tech", "name": "New Technology Building", "at": list(S(-73.98295, 40.76990)), "r": 22,
     "blurb": "16 West 61st Street — 11-storey 1924 building housing Enrollment Services, Admissions, E-Sports & student clubs, The HIVE, Bloomberg Classroom, and 11th-floor auditorium.", "verification": "verified"},
    {"id": "nyit_sab", "name": "Student Activities Building", "at": list(S(-73.98236, 40.76953)), "r": 18,
     "blurb": "1849 Broadway — 2-storey student hub with Metro Café, student lounge, Bear Bytes, and Student Life right beside 1855 Broadway.", "verification": "verified"},
    {"id": "nyit_33w60", "name": "33 West 60th Street", "at": list(S(-73.98328, 40.76938)), "r": 20,
     "blurb": "NYIT Career Success, Counseling & Wellness, HEOP, and student support offices one block south on West 60th Street.", "verification": "verified"},
    {"id": "nyit_auditorium", "name": "NYIT Auditorium on Broadway", "at": list(S(-73.98238, 40.77028)), "r": 22,
     "blurb": "1871 Broadway — 262-seat screening room and lecture auditorium between 61st and 62nd Streets.", "verification": "estimated"},
    {"id": "columbus_circle", "name": "Columbus Circle & Monument", "at": [round(cc_x, 1), round(cc_z, 1)], "r": 34,
     "blurb": "Iconic 1892 76-ft Carrara marble and granite rostral column by Gaetano Russo surrounded by tiered fountains at the SW corner of Central Park.", "verification": "verified"},
    {"id": "deutsche_bank", "name": "Deutsche Bank Center", "at": list(S(-73.98235, 40.76840)), "r": 36,
     "blurb": "10 Columbus Circle (formerly Time Warner Center) — 228 m twin glass towers with a soaring atrium overlooking Columbus Circle.", "verification": "verified"},
    {"id": "mad_museum", "name": "Museum of Arts and Design", "at": list(S(-73.98185, 40.76765)), "r": 26,
     "blurb": "2 Columbus Circle — 9-storey contemporary craft and design museum clad in grooved white terracotta panels.", "verification": "verified"},
    {"id": "one_cpw", "name": "1 Central Park West", "at": list(S(-73.98165, 40.76885)), "r": 30,
     "blurb": "178 m dark-glass-and-steel tower framing the northern edge of Columbus Circle across Broadway from NYIT.", "verification": "verified"},
    {"id": "fifteen_cpw", "name": "15 Central Park West", "at": list(S(-73.98185, 40.76990)), "r": 30,
     "blurb": "Robert A.M. Stern's Indiana limestone residential landmark directly across Broadway from 1855 Broadway.", "verification": "verified"},
    {"id": "central_park", "name": "Central Park — Merchants' Gate", "at": list(S(-73.98060, 40.76840)), "r": 38,
     "blurb": "Southwest entrance to Central Park, steps from Columbus Circle and the NYIT Manhattan campus.", "verification": "verified"},
    {"id": "met_opera", "name": "Metropolitan Opera House", "at": list(S(-73.98355, 40.77265)), "r": 38,
     "blurb": "Centerpiece of Lincoln Center with five soaring travertine arches facing Josie Robertson Plaza and Revson Fountain.", "verification": "verified"},
    {"id": "lincoln_center", "name": "Lincoln Center Plaza", "at": list(S(-73.98305, 40.77240)), "r": 34,
     "blurb": "Josie Robertson Plaza framed by the Met Opera, David Geffen Hall, and David H. Koch Theater — a 4-minute walk north of NYIT.", "verification": "verified"},
    {"id": "cps_220", "name": "220 Central Park South", "at": list(S(-73.97995, 40.76720)), "r": 32,
     "blurb": "290 m Indiana limestone supertall tower rising above Central Park South.", "verification": "verified"},
]

# Spawn on the east side of Broadway right across from 1855 Broadway, facing straight at NYIT!
sx, sz = S(-73.98212, 40.76962)
# Ensure spawn is outside any building
if in_any_building(sx, sz):
    sx, sz = S(-73.98225, 40.76962)
gx, gz = b_at("nyit_guiliano", fallback=S(-73.98261, 40.76970))
spawn = {
    "x": round(sx, 2),
    "y": round(height_at(sx, sz) + 1.5, 2),
    "z": round(sz, 2),
    "facing": round(math.atan2(gx - sx, gz - sz), 4),
}
print(f"Spawn: {spawn} looking at 1855 Broadway ({gx:.1f}, {gz:.1f})", flush=True)

# ---------------------------------------------------------------- DEM
rel = dem - DEM_DATUM
q = np.clip(np.round(rel * 20), 0, 65535).astype("<u2")
dem_out = {
    "nx": NX,
    "nz": NZ,
    "d": DEM_D,
    "x0": round(DEM_X0 - ORIGIN[0] + DEM_D / 2, 3),
    "z0": round(-(DEM_Y0 - ORIGIN[1]) + DEM_D / 2, 3),
    "scale": 0.05,
    "data": base64.b64encode(q.tobytes()).decode(),
}

world = {
    "version": 1,
    "id": "manhattan",
    "theme": "urban",
    "generated": date.today().isoformat(),
    "attribution": "Map data © OpenStreetMap contributors (ODbL). Elevation: USGS 3DEP (public domain).",
    "crs": "EPSG:32618",
    "origin": {"easting": ORIGIN[0], "northing": ORIGIN[1], "datumElevation": DEM_DATUM},
    "bounds": bounds,
    "campus": campus_poly,
    "dem": dem_out,
    "buildings": buildings,
    "roads": roads,
    "areas": areas,
    "trees": trees,
    "cars": cars,
    "landmarks": landmarks,
    "shuttle": None,
    "spawn": spawn,
    "props": {
        "subways": subways,
        "signals": signals,
        "crossings": crossings,
        "fountains": fountains,
        "monument": {"x": round(cc_x, 2), "z": round(cc_z, 2), "name": "Columbus Monument"},
    },
}

OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(json.dumps(world, separators=(",", ":")))
print(f"WROTE {OUT.relative_to(ROOT)} ({OUT.stat().st_size/1e6:.2f} MB)", flush=True)
