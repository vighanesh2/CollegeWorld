#!/usr/bin/env python3
"""
Offline geodata pipeline (spec section 5.1).

Inputs  (data-raw/, see data-raw/README.md):
  osm/campus-bbox.osm.json   OpenStreetMap extract (ODbL)
  dem/3dep-utm18n-257.tif    USGS 3DEP elevation, EPSG:32618 GeoTIFF (public domain)

Output:
  public/world/campus.json   compact scene-space world file

Scene convention: UTM 18N meters relative to ORIGIN; east -> +X, north -> -Z, up -> +Y.
Heights are stored relative to DEM_DATUM so the playable area sits near y = 0.

Requires: numpy, pyproj, Pillow.  Deterministic (seeded RNG).
"""
from __future__ import annotations

import base64
import json
import math
import random
from datetime import date
from pathlib import Path

import numpy as np
from PIL import Image
from pyproj import Transformer

ROOT = Path(__file__).resolve().parent.parent
OSM = ROOT / "data-raw/osm/campus-bbox.osm.json"
DEM = ROOT / "data-raw/dem/3dep-utm18n-257.tif"
OUT = ROOT / "public/world/campus.json"

CAMPUS_WAY = 595698508
# OSM still carries the pre-renaming tag "Wisser Memorial Library" on this footprint; the
# current NYIT campus map places the Ferentinos Health Science Building (D) here.
FERENTINOS_WAY = 595698586

# Researched architectural overrides: osm_way_id -> (kind, height_m, renamed_or_None)
BUILDING_OVERRIDES = {
    595698606: ("rubin", 4.6, None),
    595698610: ("theobald", 4.6, None),
    595698608: ("schure", 8.0, None),
    596259293: ("salten", 5.0, None),
    596259296: ("north", 7.6, None),
    595698586: ("ferentinos", 11.9, "Ferentinos Health Science Building"),
    615951710: ("sac", 12.5, None),
    615951707: ("recreation", 11.0, None),
    595701381: ("balding", 8.8, None),
    595701380: ("greenlodge", 8.6, None),
    595698643: ("whitney", 7.4, None),
    595698564: ("riland", 12.4, None),
    595698561: ("serota", 9.4, None),
    595698559: ("rockefeller", 12.0, None),
    595698562: ("briic", 4.4, "Biomedical Research, Innovation, and Imaging Center (BRIIC)"),
    595698701: ("education", 11.2, None),
    595698698: ("foley", 10.2, "Henry C. Foley Hall"),
    615951696: ("sculpture", 7.6, None),
    615951720: ("stables_cottage", 8.8, None),
    595698545: ("gerry", 8.2, None),
    595698557: ("tower", 8.0, None),
    595698539: ("simonson", 9.0, None),
    595698535: ("bushbrown", 10.8, None),
    595698537: ("marylai", 8.5, None),
    688519121: ("tytel", 7.8, None),
    595698541: ("print", 6.2, None),
    595698639: ("barn", 6.8, None),
    595698641: ("barn", 4.8, None),
    595698645: ("food", 3.8, None),
}

rng = random.Random(20261213)
to_utm = Transformer.from_crs(4326, 32618, always_xy=True)

# ---------------------------------------------------------------- load
osm = json.loads(OSM.read_text())
nodes = {e["id"]: (e["lon"], e["lat"]) for e in osm["elements"] if e["type"] == "node"}
ways = {e["id"]: e for e in osm["elements"] if e["type"] == "way"}

img = Image.open(DEM)
dem = np.array(img, dtype=np.float64)
tie = img.tag_v2[33922]
scale = img.tag_v2[33550]
DEM_X0, DEM_Y0 = tie[3], tie[4]  # top-left corner (UTM)
DEM_D = scale[0]
NZ, NX = dem.shape

campus_utm = [to_utm.transform(*nodes[n]) for n in ways[CAMPUS_WAY]["nodes"]]
cx = sum(p[0] for p in campus_utm) / len(campus_utm)
cy = sum(p[1] for p in campus_utm) / len(campus_utm)
ORIGIN = (round(cx), round(cy))
DEM_DATUM = float(np.floor(dem.min()))


def S(p):
    """UTM -> scene (x, z)."""
    return (round(p[0] - ORIGIN[0], 2), round(-(p[1] - ORIGIN[1]), 2))


def way_pts(w):
    return [S(to_utm.transform(*nodes[n])) for n in w["nodes"] if n in nodes]


def height_at(x, z):
    """Bilinear DEM sample at scene (x, z); pixel centres at corner + (i + .5) * d."""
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


def pip(x, z, poly):
    inside = False
    n = len(poly)
    for i in range(n):
        x1, z1 = poly[i]
        x2, z2 = poly[(i + 1) % n]
        if (z1 > z) != (z2 > z) and x < (x2 - x1) * (z - z1) / (z2 - z1) + x1:
            inside = not inside
    return inside


def centroid(pts):
    return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))


def area(pts):
    a = 0.0
    for i in range(len(pts)):
        x1, z1 = pts[i]
        x2, z2 = pts[(i + 1) % len(pts)]
        a += x1 * z2 - x2 * z1
    return abs(a) / 2


def obb(pts):
    """Oriented bounding box aligned to the longest edge: centre, angle, length, width."""
    best = None
    ring = pts[:-1] if pts[0] == pts[-1] else pts
    for i in range(len(ring)):
        x1, z1 = ring[i]
        x2, z2 = ring[(i + 1) % len(ring)]
        L = math.hypot(x2 - x1, z2 - z1)
        if best is None or L > best[0]:
            best = (L, math.atan2(z2 - z1, x2 - x1))
    ang = best[1]
    c, s = math.cos(ang), math.sin(ang)
    us = [p[0] * c + p[1] * s for p in ring]
    vs = [-p[0] * s + p[1] * c for p in ring]
    u0, u1, v0, v1 = min(us), max(us), min(vs), max(vs)
    uc, vc = (u0 + u1) / 2, (v0 + v1) / 2
    return {
        "x": round(uc * c - vc * s, 2),
        "z": round(uc * s + vc * c, 2),
        "angle": round(ang, 4),
        "length": round(u1 - u0, 2),
        "width": round(v1 - v0, 2),
    }


# ---------------------------------------------------------------- campus + bounds
campus = [S(p) for p in campus_utm]
bounds = {
    "xmin": round(DEM_X0 - ORIGIN[0], 2),
    "xmax": round(DEM_X0 + NX * DEM_D - ORIGIN[0], 2),
    "zmin": round(-(DEM_Y0 - ORIGIN[1]), 2),
    "zmax": round(-(DEM_Y0 - NZ * DEM_D - ORIGIN[1]), 2),
}


def in_bounds(p, margin=0):
    return (
        bounds["xmin"] + margin < p[0] < bounds["xmax"] - margin
        and bounds["zmin"] + margin < p[1] < bounds["zmax"] - margin
    )


# ---------------------------------------------------------------- buildings (campus only)
HOUSE_WORDS = ("house", "lodge", "barn", "cottage", "studio")
buildings = []
for w in ways.values():
    t = w.get("tags", {})
    if "building" not in t or len(w["nodes"]) < 4:
        continue
    pts = way_pts(w)
    c = centroid(pts[:-1])
    if not pip(c[0], c[1], campus):
        continue  # neighbouring private homes and other institutions are left out
    name = t.get("name")
    if w["id"] == FERENTINOS_WAY:
        name = "Ferentinos Health Science Building"
    levels = t.get("building:levels")
    lname = (name or "").lower()
    if w["id"] == FERENTINOS_WAY:
        kind = "ferentinos"
    elif "student activity" in lname:
        kind = "sac"
    elif "anna rubin" in lname:
        kind = "rubin"
    elif "schure" in lname:
        kind = "schure"
    elif "salten" in lname:
        kind = "salten"
    elif "seversky" in lname:
        kind = "mansion"
    elif t.get("building") in ("house", "greenhouse") or any(k in lname for k in HOUSE_WORDS):
        kind = "house"
    else:
        kind = "default"
    if levels:
        nlev = float(levels)
        hsrc = "osm:building:levels"
    else:
        a = area(pts)
        nlev = 2 if kind == "house" or a < 250 else (3 if a < 2500 else 3)
        if kind == "mansion":
            nlev = 3
        if kind in ("salten", "rubin"):
            nlev = 1.2  # photo refs show single-storey silhouettes
        hsrc = "estimated"
    height = round(nlev * 3.8 + (0.6 if kind == "default" else 0), 1)
    override = BUILDING_OVERRIDES.get(w["id"])
    if override:
        kind, height, ov_name = override
        hsrc = "estimated:research"
        if ov_name is not None:
            name = ov_name
    ground = [height_at(*p) for p in pts]
    buildings.append(
        {
            "id": f"osm-way-{w['id']}",
            "name": name,
            "kind": kind,
            "pts": [list(p) for p in pts[:-1]],
            "base": round(min(ground) - 0.4, 2),
            "top": round(max(ground) + height, 2),
            "height": height,
            "heightSource": hsrc,
            "obb": obb(pts),
            "verification": "estimated",
            "sourceId": f"osm:way/{w['id']}",
        }
    )

# ---------------------------------------------------------------- roads & paths
ROAD_W = {
    "primary": 11, "secondary": 9, "tertiary": 8, "unclassified": 7, "residential": 7,
    "service": 5, "track": 3, "footway": 2.2, "path": 1.6, "pedestrian": 4, "bridleway": 2.5,
    "steps": 2, "cycleway": 2,
}
roads = []
for w in ways.values():
    t = w.get("tags", {})
    hw = t.get("highway")
    if hw not in ROAD_W or t.get("area") == "yes":
        continue
    pts = way_pts(w)
    if not any(in_bounds(p) for p in pts):
        continue
    width = ROAD_W[hw]
    if hw == "service" and t.get("service") in ("parking_aisle", "driveway"):
        width = 4.5
    try:
        if "width" in t:
            width = float(t["width"].split()[0])
    except ValueError:
        pass
    foot = hw in ("footway", "path", "pedestrian", "steps", "bridleway", "cycleway")
    roads.append({"kind": "foot" if foot else "road", "hw": hw, "w": width, "pts": [list(p) for p in pts], "name": t.get("name")})

# ---------------------------------------------------------------- areas
def area_kind(t):
    if t.get("amenity") == "parking":
        return "parking"
    if t.get("natural") == "water" or t.get("water") or t.get("leisure") == "swimming_pool":
        return "water"
    if t.get("natural") == "wood" or t.get("landuse") == "forest":
        return "wood"
    if t.get("sport") == "tennis" or t.get("sport") in ("basketball", "pickleball"):
        return "court"
    if t.get("leisure") == "track":
        return "track"
    if t.get("leisure") == "pitch":
        return "pitch"
    if t.get("natural") == "sand":
        return "sand"
    if t.get("landuse") in ("grass", "meadow", "recreation_ground") or t.get("leisure") in ("park", "golf_course"):
        return "grass"
    if t.get("highway") == "pedestrian" and t.get("area") == "yes":
        return "plaza"
    return None


areas = []
for w in ways.values():
    t = w.get("tags", {})
    k = area_kind(t)
    if not k or w["nodes"][0] != w["nodes"][-1]:
        continue
    pts = way_pts(w)
    if not any(in_bounds(p) for p in pts):
        continue
    areas.append({"kind": k, "pts": [list(p) for p in pts[:-1]], "name": t.get("name")})
# multipolygon relations (e.g. golf course, nature preserve): outer rings only
for r in (e for e in osm["elements"] if e["type"] == "relation"):
    t = r.get("tags", {})
    k = area_kind(t) or ("wood" if t.get("leisure") == "nature_reserve" else None)
    if not k or t.get("type") != "multipolygon":
        continue
    for m in r.get("members", []):
        if m["type"] == "way" and m.get("role") == "outer" and m["ref"] in ways:
            ww = ways[m["ref"]]
            if ww["nodes"][0] == ww["nodes"][-1]:
                areas.append({"kind": k, "pts": [list(p) for p in way_pts(ww)[:-1]], "name": t.get("name")})

# ---------------------------------------------------------------- clearance helpers
seg = []
for r in roads:
    for a, b in zip(r["pts"], r["pts"][1:]):
        seg.append((a[0], a[1], b[0], b[1], r["w"] / 2))
seg = np.array(seg) if seg else np.zeros((0, 5))


def road_clear(x, z, margin):
    ax, az, bx, bz, hw = seg.T
    vx, vz = bx - ax, bz - az
    L2 = vx * vx + vz * vz + 1e-9
    t = np.clip(((x - ax) * vx + (z - az) * vz) / L2, 0, 1)
    d = np.hypot(x - (ax + vx * t), z - (az + vz * t)) - hw
    return d.min() > margin


blocked_polys = [b["pts"] for b in buildings] + [a["pts"] for a in areas if a["kind"] in ("parking", "water", "court", "pitch", "track", "plaza", "sand")]
blocked_bbox = []
for poly in blocked_polys:
    xs = [p[0] for p in poly]
    zs = [p[1] for p in poly]
    blocked_bbox.append((min(xs) - 6, max(xs) + 6, min(zs) - 6, max(zs) + 6, poly))


def free(x, z, margin=4.0):
    for x0, x1, z0, z1, poly in blocked_bbox:
        if x0 < x < x1 and z0 < z < z1:
            if pip(x, z, poly):
                return False
            # keep crowns off walls
            for p in poly:
                if math.hypot(p[0] - x, p[1] - z) < margin:
                    return False
    return road_clear(x, z, margin * 0.6)


# ---------------------------------------------------------------- trees
trees = []


def add_tree(x, z, kind=None):
    k = kind if kind is not None else (1 if rng.random() < 0.1 else 0)  # 0 broadleaf, 1 conifer
    h = (7 + rng.random() * 5) if k == 1 else (12 + rng.random() * 10)
    r = (2 + rng.random()) if k == 1 else (3 + rng.random() * 2.8)
    trees.append([round(x, 1), round(z, 1), round(h, 1), round(r, 1), k, rng.randrange(6)])


wood_polys = [a["pts"] for a in areas if a["kind"] == "wood"]
for poly in wood_polys:
    xs = [p[0] for p in poly]
    zs = [p[1] for p in poly]
    step = 10.5
    x = min(xs)
    while x < max(xs):
        z = min(zs)
        while z < max(zs):
            px = x + (rng.random() - 0.5) * step * 0.8
            pz = z + (rng.random() - 0.5) * step * 0.8
            if in_bounds((px, pz), 20) and pip(px, pz, poly) and free(px, pz, 2.5):
                add_tree(px, pz)
            z += step
        x += step

# Lawns and unmapped open land inside the campus: big scattered park trees, as on the real
# campus. This pass has its own budget: the woodland pass above already yields ~9,700 trees,
# so a shared total cap would leave the lawns bare. A spatial hash keeps a minimum spacing
# against every tree (woodland included), not just the most recent ones.
LAWN_SPACING = 13.0
LAWN_BUDGET = 2500
cell = {}


def hash_add(x, z):
    cell.setdefault((int(x // LAWN_SPACING), int(z // LAWN_SPACING)), []).append((x, z))


def spaced(x, z):
    i, j = int(x // LAWN_SPACING), int(z // LAWN_SPACING)
    for di in (-1, 0, 1):
        for dj in (-1, 0, 1):
            for tx, tz in cell.get((i + di, j + dj), ()):
                if math.hypot(tx - x, tz - z) < LAWN_SPACING:
                    return False
    return True


for t in trees:
    hash_add(t[0], t[1])

grass_polys = [a["pts"] for a in areas if a["kind"] == "grass"]
xs = [p[0] for p in campus]
zs = [p[1] for p in campus]
lawn_trees = 0
for _ in range(80000):
    x = rng.uniform(min(xs), max(xs))
    z = rng.uniform(min(zs), max(zs))
    if not pip(x, z, campus):
        continue
    on_grass = any(pip(x, z, g) for g in grass_polys)
    # Clumpy rather than a uniform orchard: skip some candidates outright.
    if rng.random() > (0.55 if on_grass else 0.35):
        continue
    if spaced(x, z) and free(x, z, 5):
        add_tree(x, z, 1 if rng.random() < 0.06 else 0)
        hash_add(x, z)
        lawn_trees += 1
        if lawn_trees >= LAWN_BUDGET:
            break
print(f"lawn trees {lawn_trees}")

# Background woodland outside the campus (inside the terrain bounds) so the horizon reads as Long Island woods.
for _ in range(25000):
    x = rng.uniform(bounds["xmin"] + 25, bounds["xmax"] - 25)
    z = rng.uniform(bounds["zmin"] + 25, bounds["zmax"] - 25)
    if pip(x, z, campus) or rng.random() > 0.35:
        continue
    if free(x, z, 3):
        add_tree(x, z)
    if len(trees) > 9000:
        break

# ---------------------------------------------------------------- parked cars
cars = []
# Stall module sized for the longest parked models (a 6 m van): 2.9 m wide, 6.2 m deep, 7 m aisle.
STALL_W, STALL_D, AISLE = 2.9, 6.2, 7.0
# Car footprint used to reject overlaps where OSM parking polygons overlap at different angles.
CAR_HW, CAR_HL = 1.15, 3.0


def _rect(x, z, ang):
    """Corners of a car footprint; ang is the car's long-axis direction."""
    c, s = math.cos(ang), math.sin(ang)
    return [(x + c * a * CAR_HL - s * b * CAR_HW, z + s * a * CAR_HL + c * b * CAR_HW) for a, b in ((1, 1), (1, -1), (-1, -1), (-1, 1))]


def _overlap(r1, r2):
    for poly in (r1, r2):
        for i in range(4):
            x1, z1 = poly[i]
            x2, z2 = poly[(i + 1) % 4]
            nx, nz = z2 - z1, x1 - x2
            p1 = [nx * x + nz * z for x, z in r1]
            p2 = [nx * x + nz * z for x, z in r2]
            if max(p1) < min(p2) or max(p2) < min(p1):
                return False
    return True


_car_grid = {}


def _car_fits(x, z, ang):
    r = _rect(x, z, ang)
    gx, gz = int(x // 8), int(z // 8)
    for dx in (-1, 0, 1):
        for dz in (-1, 0, 1):
            for other in _car_grid.get((gx + dx, gz + dz), []):
                if _overlap(r, other):
                    return False
    _car_grid.setdefault((gx, gz), []).append(r)
    return True

for a in areas:
    if a["kind"] != "parking" or not any(pip(p[0], p[1], campus) for p in a["pts"]):
        continue
    poly = a["pts"]
    box = obb(poly + [poly[0]])
    ang = box["angle"]
    c, s = math.cos(ang), math.sin(ang)
    # rows run along the long axis; module = two rows of 5.4 m + 7 m aisle
    u = -box["length"] / 2 + STALL_W / 2 + 0.2
    while u < box["length"] / 2 - STALL_W / 2 - 0.2:
        v = -box["width"] / 2 + STALL_D / 2
        row = 0
        while v < box["width"] / 2 - STALL_D / 2:
            x = box["x"] + u * c - v * s
            z = box["z"] + u * s + v * c
            corners_ok = all(
                pip(box["x"] + (u + du) * c - (v + dv) * s, box["z"] + (u + du) * s + (v + dv) * c, poly)
                for du in (-STALL_W / 2 + 0.2, STALL_W / 2 - 0.2)
                for dv in (-STALL_D / 2 + 0.2, STALL_D / 2 - 0.2)
            )
            facing = ang + (math.pi / 2 if row % 2 else -math.pi / 2)
            if corners_ok and rng.random() < 0.78 and _car_fits(x, z, facing):
                cars.append([round(x, 2), round(z, 2), round(facing, 3), rng.randrange(11)])
            v += STALL_D if row % 2 == 0 else STALL_D + AISLE
            row += 1
        u += STALL_W

# ---------------------------------------------------------------- landmarks
by_name = {b["name"]: b for b in buildings if b["name"]}


def bcentre(name):
    b = by_name[name]
    return centroid(b["pts"])


def front_point(name, dist=14):
    """A point just outside a building, on the side facing the nearest road/path."""
    b = by_name[name]
    o = b["obb"]
    best = None
    for sgn in (-1, 1):
        for along in (False, True):
            ang = o["angle"] + (0 if along else math.pi / 2)
            half = (o["length"] if along else o["width"]) / 2
            x = o["x"] + math.cos(ang) * sgn * (half + dist)
            z = o["z"] + math.sin(ang) * sgn * (half + dist)
            ax, az, bx, bz, hw = seg.T
            vx, vz = bx - ax, bz - az
            t = np.clip(((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz + 1e-9), 0, 1)
            d = float(np.min(np.hypot(x - (ax + vx * t), z - (az + vz * t))))
            if best is None or d < best[0]:
                best = (d, x, z)
    return round(best[1], 1), round(best[2], 1)


landmarks = [
    {"id": "ferentinos", "name": "Ferentinos Health Science Building", "at": front_point("Ferentinos Health Science Building", 12), "r": 22,
     "blurb": "Brick wings around a pale stone centre with an arched window. Home to Health Professions programmes and E-Sports.", "verification": "estimated"},
    {"id": "sac", "name": "Student Activity Center", "at": front_point("Student Activity Center", 12), "r": 24,
     "blurb": "The student hub: Career Services, Counseling & Wellness, Student Life and the Cool Beans Café.", "verification": "estimated"},
    {"id": "rubin", "name": "Anna Rubin Hall", "at": front_point("Anna Rubin Hall", 10), "r": 20,
     "blurb": "Single-storey dark brick with a tan coping band and recessed glass entrance on the Academic Quad.", "verification": "estimated"},
    {"id": "schure", "name": "Harry J. Schure Hall", "at": front_point("Harry J. Schure Hall", 10), "r": 24,
     "blurb": "Two-storey brown brick with beige fins and large window banks facing the paved quad. Student services and computing labs.", "verification": "estimated"},
    {"id": "theobald", "name": "Theobald Science Center", "at": front_point("Theobald Science Center", 10), "r": 22,
     "blurb": "Science building on the Academic Quad (formerly the 400 Building).", "verification": "estimated"},
    {"id": "salten", "name": "Salten Hall", "at": front_point("Salten Hall", 10), "r": 22,
     "blurb": "Low dark charcoal-brick hall with a flat roof and recessed entrance; home to Salten Café and study spaces.", "verification": "estimated"},
    {"id": "seversky", "name": "NYIT de Seversky Mansion", "at": front_point("NYIT de Seversky Mansion", 16), "r": 30,
     "blurb": "A historic Georgian-style mansion on the western edge of the campus.", "verification": "estimated"},
    {"id": "riland", "name": "Riland Academic Health Care Center", "at": front_point("Riland Academic Health Care Center", 12), "r": 22,
     "blurb": "Part of the medicine and health sciences cluster, with the Riland Café.", "verification": "estimated"},
    {"id": "rec", "name": "Recreation Center", "at": front_point("Recreation Hall", 12), "r": 22,
     "blurb": "Recreation Center, fitness centre and gymnasium beside the SAC.", "verification": "estimated"},
    {"id": "gerry", "name": "Gerry House", "at": front_point("Gerry House", 12), "r": 20,
     "blurb": "Administration, including Admissions.", "verification": "estimated"},
    {"id": "education", "name": "Education Hall", "at": front_point("Education Hall", 14), "r": 26,
     "blurb": "Art and architecture on the south campus, with the Ed Hall Café.", "verification": "estimated"},
]
stadium = next((a for a in areas if a.get("name") == "President Stadium"), None)
if stadium:
    sx, sz = centroid(stadium["pts"])
    landmarks.append({"id": "stadium", "name": "President's Stadium", "at": (round(sx, 1), round(sz, 1)), "r": 45,
                      "blurb": "The campus athletics field.", "verification": "estimated"})

# Shuttle stop on the road nearest the SAC (the campus map marks shuttle stops along Campus Drive).
sacx, sacz = landmarks[1]["at"]
best = None
for r in roads:
    if r["kind"] != "road":
        continue
    for a, b in zip(r["pts"], r["pts"][1:]):
        vx, vz = b[0] - a[0], b[1] - a[1]
        L2 = vx * vx + vz * vz
        if L2 < 64:
            continue
        t = max(0.2, min(0.8, ((sacx - a[0]) * vx + (sacz - a[1]) * vz) / L2))
        px, pz = a[0] + vx * t, a[1] + vz * t
        d = math.hypot(px - sacx, pz - sacz)
        if best is None or d < best[0]:
            best = (d, px, pz, math.atan2(vz, vx), r["w"])
_, px, pz, ang, rw = best
nx_, nz_ = -math.sin(ang), math.cos(ang)
if (sacx - px) * nx_ + (sacz - pz) * nz_ < 0:
    nx_, nz_ = -nx_, -nz_
shuttle = {
    "road": [round(px, 2), round(pz, 2)],
    "stop": [round(px + nx_ * (rw / 2 + 2.2), 2), round(pz + nz_ * (rw / 2 + 2.2), 2)],
    "angle": round(ang, 4),
    "normal": [round(nx_, 4), round(nz_, 4)],
    "verification": "estimated",
}
landmarks.append({"id": "shuttle", "name": "Campus Shuttle Stop", "at": shuttle["stop"], "r": 14,
                  "blurb": "Shuttle stop on Campus Drive. The exact stop location is estimated.", "verification": "estimated"})

# Spawn: in front of Ferentinos, looking at it.
fx, fz = landmarks[0]["at"]
fbx, fbz = bcentre("Ferentinos Health Science Building")
spawn_dir = math.atan2(fbx - fx, fbz - fz)
spawn = {"x": round(fx + (fx - fbx) * 0.9, 1), "z": round(fz + (fz - fbz) * 0.9, 1)}
spawn["y"] = round(height_at(spawn["x"], spawn["z"]) + 1.5, 2)
spawn["facing"] = round(math.atan2(fbx - spawn["x"], fbz - spawn["z"]), 4)

# ---------------------------------------------------------------- DEM
rel = dem - DEM_DATUM
q = np.clip(np.round(rel * 20), 0, 65535).astype("<u2")  # 5 cm resolution
dem_out = {
    "nx": NX, "nz": NZ, "d": DEM_D,
    "x0": round(DEM_X0 - ORIGIN[0] + DEM_D / 2, 3),       # centre of pixel (0, 0)
    "z0": round(-(DEM_Y0 - ORIGIN[1]) + DEM_D / 2, 3),
    "scale": 0.05,
    "data": base64.b64encode(q.tobytes()).decode(),
}

world = {
    "version": 1,
    "generated": date.today().isoformat(),
    "attribution": "Map data © OpenStreetMap contributors (ODbL). Elevation: USGS 3DEP (public domain).",
    "crs": "EPSG:32618",
    "origin": {"easting": ORIGIN[0], "northing": ORIGIN[1], "datumElevation": DEM_DATUM},
    "bounds": bounds,
    "campus": [list(p) for p in campus],
    "dem": dem_out,
    "buildings": buildings,
    "roads": roads,
    "areas": areas,
    "trees": trees,
    "cars": cars,
    "landmarks": [{**l, "at": list(l["at"])} for l in landmarks],
    "shuttle": shuttle,
    "spawn": spawn,
}
OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(json.dumps(world, separators=(",", ":")))
print(
    f"origin {ORIGIN}  bounds {bounds}\n"
    f"buildings {len(buildings)}  roads {len(roads)}  areas {len(areas)}  trees {len(trees)}  cars {len(cars)}\n"
    f"elevation {dem.min():.1f}-{dem.max():.1f} m  -> {OUT.relative_to(ROOT)} ({OUT.stat().st_size/1e6:.2f} MB)"
)
