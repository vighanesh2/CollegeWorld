"use client";

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { pointInPolygon, type Campus, type RoadData, type XZ } from "@/lib/game/campus-data";
import { applyLookToMaterial } from "@/lib/game/look-uniforms";
import { StaticShapes, type StaticShape } from "@/lib/game/static-colliders";
import { grassTexture } from "@/lib/game/textures";
import { live } from "@/lib/store/game-store";

/**
 * Central Park dressing for the Manhattan campus: draped lawn overlay, mature park
 * trees, schist outcrops, benches, globe lamps, and a low west/south perimeter wall.
 * Placement is hashed from world XZ so it stays stable across renders.
 */

const MAX_TREES = 260;
const MAX_BENCHES = 80;
const MAX_LAMPS = 90;
const MAX_ROCKS = 60;
const MAX_COLLIDERS = 390;
const LAWN_LIFT = 0.04;
const LAWN_EDGE = 16;
const TREE_STEP = 8.4;
const TREE_MIN_GAP = 5.6;
const BENCH_SPACING = 34;
const LAMP_SPACING = 28;
const WALL_SEG = 3.4;
const PATH_OPENING = 5.2;

const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _col = new THREE.Color();

type Seg = { ax: number; az: number; bx: number; bz: number; hw: number };
type SegIndex = (x: number, z: number) => boolean;
type NearHit = { dist: number; ux: number; uz: number; nx: number; nz: number; hw: number };

type TreeInst = { x: number; y: number; z: number; rotY: number; h: number; r: number; tint: THREE.Color };
type PropInst = { x: number; y: number; z: number; rotY: number; sx: number; sy: number; sz: number };
type RockInst = PropInst & { tint: THREE.Color };

function hash2(x: number, z: number, salt = 0) {
  const v = Math.sin(x * 12.9898 + z * 78.233 + salt * 37.719) * 43758.5453;
  return v - Math.floor(v);
}

function distToSeg(x: number, z: number, s: Seg) {
  const dx = s.bx - s.ax;
  const dz = s.bz - s.az;
  const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - s.ax - dx * t, z - s.az - dz * t);
}

function buildSegIndex(roads: RoadData[], kind: RoadData["kind"], pad: number, cell = 28): SegIndex {
  const grid = new Map<string, Seg[]>();
  for (const r of roads) {
    if (r.kind !== kind || r.pts.length < 2) continue;
    const hw = r.w / 2 + pad;
    for (let i = 1; i < r.pts.length; i++) {
      const [ax, az] = r.pts[i - 1];
      const [bx, bz] = r.pts[i];
      const seg: Seg = { ax, az, bx, bz, hw };
      const x0 = Math.floor((Math.min(ax, bx) - hw) / cell);
      const x1 = Math.floor((Math.max(ax, bx) + hw) / cell);
      const z0 = Math.floor((Math.min(az, bz) - hw) / cell);
      const z1 = Math.floor((Math.max(az, bz) + hw) / cell);
      for (let gx = x0; gx <= x1; gx++) {
        for (let gz = z0; gz <= z1; gz++) {
          const k = `${gx},${gz}`;
          let bucket = grid.get(k);
          if (!bucket) {
            bucket = [];
            grid.set(k, bucket);
          }
          bucket.push(seg);
        }
      }
    }
  }
  return (x, z) => {
    const bucket = grid.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`);
    if (!bucket) return false;
    for (const s of bucket) if (distToSeg(x, z, s) < s.hw) return true;
    return false;
  };
}

function nearestOnRoads(roads: RoadData[], kind: RoadData["kind"], cell = 28) {
  const grid = new Map<string, Seg[]>();
  for (const r of roads) {
    if (r.kind !== kind || r.pts.length < 2) continue;
    const hw = r.w / 2;
    for (let i = 1; i < r.pts.length; i++) {
      const [ax, az] = r.pts[i - 1];
      const [bx, bz] = r.pts[i];
      const seg: Seg = { ax, az, bx, bz, hw };
      const x0 = Math.floor(Math.min(ax, bx) / cell) - 1;
      const x1 = Math.floor(Math.max(ax, bx) / cell) + 1;
      const z0 = Math.floor(Math.min(az, bz) / cell) - 1;
      const z1 = Math.floor(Math.max(az, bz) / cell) + 1;
      for (let gx = x0; gx <= x1; gx++) {
        for (let gz = z0; gz <= z1; gz++) {
          const k = `${gx},${gz}`;
          let bucket = grid.get(k);
          if (!bucket) {
            bucket = [];
            grid.set(k, bucket);
          }
          bucket.push(seg);
        }
      }
    }
  }
  return (x: number, z: number): NearHit | null => {
    const gx = Math.floor(x / cell);
    const gz = Math.floor(z / cell);
    let best: NearHit | null = null;
    let bestD = Infinity;
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iz = gz - 1; iz <= gz + 1; iz++) {
        const bucket = grid.get(`${ix},${iz}`);
        if (!bucket) continue;
        for (const s of bucket) {
          const dx = s.bx - s.ax;
          const dz = s.bz - s.az;
          const len2 = dx * dx + dz * dz || 1;
          const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / len2));
          const px = s.ax + dx * t;
          const pz = s.az + dz * t;
          const d = Math.hypot(x - px, z - pz);
          if (d < bestD) {
            const len = Math.sqrt(len2);
            const ux = dx / len;
            const uz = dz / len;
            bestD = d;
            best = { dist: d, ux, uz, nx: -uz, nz: ux, hw: s.hw };
          }
        }
      }
    }
    return best;
  };
}

function distToPolyEdge(x: number, z: number, poly: XZ[]) {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [ax, az] = poly[i];
    const [bx, bz] = poly[(i + 1) % poly.length];
    best = Math.min(best, distToSeg(x, z, { ax, az, bx, bz, hw: 0 }));
  }
  return best;
}

function polyCentroid(pts: XZ[]): XZ {
  let x = 0;
  let z = 0;
  for (const p of pts) {
    x += p[0];
    z += p[1];
  }
  const n = pts.length || 1;
  return [x / n, z / n];
}

function inBuilding(campus: Campus, x: number, z: number) {
  for (const b of campus.buildings) {
    const dx = x - b.obb.x;
    const dz = z - b.obb.z;
    const reach = Math.hypot(b.obb.length, b.obb.width) * 0.5 + 1.4;
    if (dx * dx + dz * dz > reach * reach) continue;
    if (b.pts.length >= 3 && pointInPolygon(x, z, b.pts)) return true;
  }
  return false;
}

function inAnyPoly(x: number, z: number, polys: XZ[][]) {
  for (const p of polys) if (p.length >= 3 && pointInPolygon(x, z, p)) return true;
  return false;
}

function fillInstances(
  mesh: THREE.InstancedMesh | null,
  mats: THREE.Matrix4[],
  colors?: THREE.Color[],
) {
  if (!mesh) return;
  mesh.count = mats.length;
  for (let i = 0; i < mats.length; i++) {
    mesh.setMatrixAt(i, mats[i]);
    if (colors) mesh.setColorAt(i, colors[i]);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
}

function compose(x: number, y: number, z: number, rotY: number, sx: number, sy: number, sz: number) {
  _p.set(x, y, z);
  _q.setFromAxisAngle(_up, rotY);
  _s.set(sx, sy, sz);
  return new THREE.Matrix4().compose(_p, _q, _s);
}

function xform(
  g: THREE.BufferGeometry,
  x = 0,
  y = 0,
  z = 0,
  sx = 1,
  sy = 1,
  sz = 1,
) {
  g.scale(sx, sy, sz);
  g.translate(x, y, z);
  return g;
}

function mergeGeoms(geoms: THREE.BufferGeometry[]) {
  let total = 0;
  const expanded: THREE.BufferGeometry[] = [];
  for (const raw of geoms) {
    const g = raw.index ? raw.toNonIndexed() : raw;
    if (!g.getAttribute("normal")) g.computeVertexNormals();
    total += g.getAttribute("position").count;
    expanded.push(g);
    if (g !== raw) raw.dispose();
  }
  const positions = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);
  let o = 0;
  for (const g of expanded) {
    const pos = g.getAttribute("position");
    const nor = g.getAttribute("normal");
    positions.set(pos.array as Float32Array, o * 3);
    normals.set(nor.array as Float32Array, o * 3);
    o += pos.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  out.computeBoundingSphere();
  return out;
}

function makeStd(
  params: THREE.MeshStandardMaterialParameters,
  look?: Parameters<typeof applyLookToMaterial>[1],
) {
  const m = new THREE.MeshStandardMaterial(params);
  if (look) applyLookToMaterial(m, look);
  return m;
}

type Tri = [XZ, XZ, XZ];

function subdivide(t: Tri, out: Tri[], maxEdge: number) {
  const [a, b, c] = t;
  const ab = Math.hypot(a[0] - b[0], a[1] - b[1]);
  const bc = Math.hypot(b[0] - c[0], b[1] - c[1]);
  const ca = Math.hypot(c[0] - a[0], c[1] - a[1]);
  if (Math.max(ab, bc, ca) <= maxEdge || out.length > 80000) {
    out.push(t);
    return;
  }
  const m = (p: XZ, q: XZ): XZ => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const mab = m(a, b);
  const mbc = m(b, c);
  const mca = m(c, a);
  subdivide([a, mab, mca], out, maxEdge);
  subdivide([mab, b, mbc], out, maxEdge);
  subdivide([mca, mbc, c], out, maxEdge);
  subdivide([mab, mbc, mca], out, maxEdge);
}

function buildLawnOverlay(
  campus: Campus,
  park: XZ[],
  skip: (x: number, z: number) => boolean,
  wearAt: (x: number, z: number) => number,
  meadow: XZ[] | null,
  wood: XZ[] | null,
) {
  const contour = park.map(([x, z]) => new THREE.Vector2(x, z));
  const faces = THREE.ShapeUtils.triangulateShape(contour, []);
  const tris: Tri[] = [];
  for (const [i, j, k] of faces) subdivide([park[i], park[j], park[k]], tris, LAWN_EDGE);

  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const lawn = new THREE.Color("#6a9a42");
  const meadowC = new THREE.Color("#7eae4a");
  const woodC = new THREE.Color("#4f7a34");
  const worn = new THREE.Color("#8a7a4e");

  for (const t of tris) {
    const [a, b, c] = t;
    const cx = (a[0] + b[0] + c[0]) / 3;
    const cz = (a[1] + b[1] + c[1]) / 3;
    if (!pointInPolygon(cx, cz, park) || skip(cx, cz)) continue;
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const ordered = cross < 0 ? [a, b, c] : [a, c, b];
    for (const [x, z] of ordered) {
      const y = campus.heightAt(x, z) + LAWN_LIFT;
      pos.push(x, y, z);
      uv.push(x * 0.12, z * 0.12);
      const wear = wearAt(x, z);
      _col.copy(lawn);
      if (meadow && pointInPolygon(x, z, meadow)) _col.lerp(meadowC, 0.55);
      if (wood && pointInPolygon(x, z, wood)) _col.lerp(woodC, 0.62);
      const mott = hash2(x, z, 11);
      _col.offsetHSL(0, (mott - 0.5) * 0.06, (mott - 0.5) * 0.05);
      if (wear > 0) _col.lerp(worn, wear * 0.42);
      col.push(_col.r, _col.g, _col.b);
      nor.push(0, 1, 0);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

function parkPolygon(campus: Campus) {
  const named = campus.areas.find((a) => a.kind === "grass" && a.name === "Central Park" && a.pts.length >= 3);
  if (named) return named.pts;
  let best: XZ[] | null = null;
  let bestN = 0;
  for (const a of campus.areas) {
    if (a.kind !== "grass" || a.pts.length < 3) continue;
    const [cx, cz] = polyCentroid(a.pts);
    if (cx < 80 || cx > 660 || cz < -640 || cz > 500) continue;
    if (a.pts.length > bestN) {
      best = a.pts;
      bestN = a.pts.length;
    }
  }
  return best;
}

function namedLawnsInPark(campus: Campus, park: XZ[]) {
  const out: { name: string; pts: XZ[] }[] = [];
  for (const a of campus.areas) {
    if (a.kind !== "grass" || !a.name || a.name === "Central Park" || a.pts.length < 3) continue;
    const [cx, cz] = polyCentroid(a.pts);
    if (pointInPolygon(cx, cz, park)) out.push({ name: a.name, pts: a.pts });
  }
  return out;
}

function occupancy(campus: Campus, park: XZ[]) {
  const onRoad = buildSegIndex(campus.roads, "road", 0.7);
  const onFoot = buildSegIndex(campus.roads, "foot", 0.35);
  const nearFoot = nearestOnRoads(campus.roads, "foot");
  const blocked = campus.areas
    .filter((a) => (a.kind === "water" || a.kind === "sand" || a.kind === "pitch") && a.pts.length >= 3)
    .map((a) => a.pts);
  const wood = campus.areas.find((a) => a.kind === "wood" && a.pts.some(([x, z]) => pointInPolygon(x, z, park)));
  const lawns = namedLawnsInPark(campus, park);
  const meadow =
    lawns.find((l) => /sheep meadow/i.test(l.name))?.pts ??
    lawns.sort((a, b) => b.pts.length - a.pts.length)[0]?.pts ??
    null;

  const blockedAt = (x: number, z: number) =>
    onRoad(x, z) || onFoot(x, z) || inBuilding(campus, x, z) || inAnyPoly(x, z, blocked);

  return { onRoad, onFoot, nearFoot, blocked, wood: wood?.pts ?? null, lawns, meadow, blockedAt };
}

function placeTrees(campus: Campus, park: XZ[], occ: ReturnType<typeof occupancy>) {
  const xs = park.map((p) => p[0]);
  const zs = park.map((p) => p[1]);
  const xmin = Math.min(...xs);
  const xmax = Math.max(...xs);
  const zmin = Math.min(...zs);
  const zmax = Math.max(...zs);

  type Cand = { x: number; z: number; score: number };
  const cands: Cand[] = [];
  for (let x = xmin; x <= xmax; x += TREE_STEP) {
    for (let z = zmin; z <= zmax; z += TREE_STEP) {
      const jx = x + (hash2(x, z, 1) - 0.5) * TREE_STEP * 0.72;
      const jz = z + (hash2(x, z, 2) - 0.5) * TREE_STEP * 0.72;
      if (!pointInPolygon(jx, jz, park)) continue;
      if (occ.blockedAt(jx, jz)) continue;
      if (distToPolyEdge(jx, jz, park) < 2.4) continue;

      let nearOsm = false;
      for (const t of campus.trees) {
        const dx = t[0] - jx;
        const dz = t[1] - jz;
        if (dx * dx + dz * dz < 12.25) {
          nearOsm = true;
          break;
        }
      }
      if (nearOsm) continue;

      const edge = distToPolyEdge(jx, jz, park);
      const path = occ.nearFoot(jx, jz)?.dist ?? 80;
      const inMeadow = occ.meadow ? pointInPolygon(jx, jz, occ.meadow) : false;
      const inWood = occ.wood ? pointInPolygon(jx, jz, occ.wood) : false;
      const inNamed = occ.lawns.some((l) => pointInPolygon(jx, jz, l.pts));

      let p = 0.1;
      if (edge < 32) p += 0.38;
      if (path < 11) p += 0.26;
      if (inWood) p = Math.max(p, 0.62);
      if (inNamed && !inWood) p *= 0.42;
      if (inMeadow) p *= 0.16;
      if (edge > 48 && path > 22 && !inWood) p *= 0.28;
      if (hash2(jx, jz, 3) > p) continue;
      cands.push({ x: jx, z: jz, score: p + hash2(jx, jz, 4) * 0.05 });
    }
  }
  cands.sort((a, b) => b.score - a.score || a.x - b.x || a.z - b.z);

  const trees: TreeInst[] = [];
  const gap = new Map<string, { x: number; z: number }[]>();
  const cell = TREE_MIN_GAP;
  const tooClose = (x: number, z: number) => {
    const gx = Math.floor(x / cell);
    const gz = Math.floor(z / cell);
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iz = gz - 1; iz <= gz + 1; iz++) {
        const bucket = gap.get(`${ix},${iz}`);
        if (!bucket) continue;
        for (const p of bucket) if (Math.hypot(p.x - x, p.z - z) < TREE_MIN_GAP) return true;
      }
    }
    return false;
  };

  for (const c of cands) {
    if (trees.length >= MAX_TREES) break;
    if (tooClose(c.x, c.z)) continue;
    const h = 9.2 + hash2(c.x, c.z, 5) * 6.4;
    const r = 0.28 + hash2(c.x, c.z, 6) * 0.16;
    const g = 0.34 + hash2(c.x, c.z, 7) * 0.16;
    trees.push({
      x: c.x,
      y: campus.heightAt(c.x, c.z),
      z: c.z,
      rotY: hash2(c.x, c.z, 8) * Math.PI * 2,
      h,
      r,
      tint: new THREE.Color().setRGB(0.82 + hash2(c.x, c.z, 9) * 0.16, 0.88 + g * 0.2, 0.7 + hash2(c.x, c.z, 10) * 0.14),
    });
    const k = `${Math.floor(c.x / cell)},${Math.floor(c.z / cell)}`;
    let bucket = gap.get(k);
    if (!bucket) {
      bucket = [];
      gap.set(k, bucket);
    }
    bucket.push({ x: c.x, z: c.z });
  }
  return trees;
}

function walkFoot(
  campus: Campus,
  park: XZ[],
  spacing: number,
  cap: number,
  salt: number,
  offset: number,
  blockedAt: (x: number, z: number) => boolean,
) {
  const out: PropInst[] = [];
  for (const r of campus.roads) {
    if (r.kind !== "foot" || r.pts.length < 2) continue;
    if (!r.pts.some(([x, z]) => pointInPolygon(x, z, park))) continue;
    let acc = hash2(r.pts[0][0], r.pts[0][1], salt) * spacing;
    for (let i = 1; i < r.pts.length; i++) {
      const [ax, az] = r.pts[i - 1];
      const [bx, bz] = r.pts[i];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.2) continue;
      const ux = (bx - ax) / len;
      const uz = (bz - az) / len;
      const nx = -uz;
      const nz = ux;
      while (acc <= len) {
        if (out.length >= cap) return out;
        const px = ax + ux * acc;
        const pz = az + uz * acc;
        const side = hash2(px, pz, salt + 3) > 0.5 ? 1 : -1;
        const x = px + nx * (r.w / 2 + offset) * side;
        const z = pz + nz * (r.w / 2 + offset) * side;
        acc += spacing * (0.86 + hash2(px, pz, salt + 1) * 0.28);
        if (!pointInPolygon(x, z, park) || blockedAt(x, z)) continue;
        if (distToPolyEdge(x, z, park) < 1.6) continue;
        // Face the walkway: local +Z points back toward the path centerline.
        const fx = -nx * side;
        const fz = -nz * side;
        out.push({
          x,
          y: campus.heightAt(x, z),
          z,
          rotY: Math.atan2(fx, fz),
          sx: 1,
          sy: 1,
          sz: 1,
        });
      }
      acc -= len;
    }
  }
  return out;
}

function placeRocks(campus: Campus, park: XZ[], occ: ReturnType<typeof occupancy>) {
  const xs = park.map((p) => p[0]);
  const zs = park.map((p) => p[1]);
  const xmin = Math.min(...xs);
  const xmax = Math.max(...xs);
  const zmin = Math.min(...zs);
  const zmax = Math.max(...zs);
  const rocks: RockInst[] = [];
  const step = 16;
  for (let x = xmin; x <= xmax && rocks.length < MAX_ROCKS; x += step) {
    for (let z = zmin; z <= zmax && rocks.length < MAX_ROCKS; z += step) {
      const jx = x + (hash2(x, z, 21) - 0.5) * 10;
      const jz = z + (hash2(x, z, 22) - 0.5) * 10;
      if (!pointInPolygon(jx, jz, park) || occ.blockedAt(jx, jz)) continue;
      const edge = distToPolyEdge(jx, jz, park);
      if (edge < 7 || edge > 42) continue;
      if (occ.meadow && pointInPolygon(jx, jz, occ.meadow) && hash2(jx, jz, 23) > 0.18) continue;
      if (hash2(jx, jz, 24) > 0.34) continue;
      const s = 0.7 + hash2(jx, jz, 25) * 1.15;
      rocks.push({
        x: jx,
        y: campus.heightAt(jx, jz) - 0.12 * s,
        z: jz,
        rotY: hash2(jx, jz, 26) * Math.PI * 2,
        sx: s * (0.9 + hash2(jx, jz, 27) * 0.5),
        sy: s * (0.38 + hash2(jx, jz, 28) * 0.28),
        sz: s * (0.8 + hash2(jx, jz, 29) * 0.45),
        tint: new THREE.Color().setRGB(
          0.86 + hash2(jx, jz, 30) * 0.12,
          0.84 + hash2(jx, jz, 31) * 0.1,
          0.8 + hash2(jx, jz, 32) * 0.1,
        ),
      });
    }
  }
  return rocks;
}

function nearFootPoint(campus: Campus, x: number, z: number, park: XZ[], r: number) {
  for (const road of campus.roads) {
    if (road.kind !== "foot") continue;
    for (let i = 1; i < road.pts.length; i++) {
      const [ax, az] = road.pts[i - 1];
      const [bx, bz] = road.pts[i];
      if (!pointInPolygon((ax + bx) / 2, (az + bz) / 2, park) && !pointInPolygon(ax, az, park)) continue;
      if (distToSeg(x, z, { ax, az, bx, bz, hw: 0 }) < r) return true;
    }
  }
  return false;
}

function nearAnyRoad(campus: Campus, x: number, z: number, pad: number) {
  for (const r of campus.roads) {
    if (r.kind !== "road" || r.pts.length < 2) continue;
    const limit = r.w * 0.5 + pad;
    for (let i = 1; i < r.pts.length; i++) {
      const [ax, az] = r.pts[i - 1];
      const [bx, bz] = r.pts[i];
      if (distToSeg(x, z, { ax, az, bx, bz, hw: 0 }) < limit) return true;
    }
  }
  return false;
}

function placeWall(campus: Campus, park: XZ[], onRoad: SegIndex) {
  const walls: PropInst[] = [];
  const hedges: PropInst[] = [];
  // CCW in (x, z): outward normal is (dz, -dx).
  for (let i = 0; i < park.length; i++) {
    const [ax, az] = park[i];
    const [bx, bz] = park[(i + 1) % park.length];
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 2.2) continue;
    const eastClip = ax > 640 && bx > 640;
    const northClip = az < -620 && bz < -620;
    if (eastClip || northClip) continue;
    const inv = 1 / len;
    const ox = dz * inv;
    const oz = -dx * inv;
    const facesWest = ox < -0.22;
    const facesSouth = oz > 0.28;
    if (!facesWest && !facesSouth) continue;
    const ux = dx * inv;
    const uz = dz * inv;
    const rotY = Math.atan2(ux, uz);
    for (let t = WALL_SEG * 0.5; t < len - 0.4; t += WALL_SEG) {
      const mx = ax + ux * t;
      const mz = az + uz * t;
      if (nearFootPoint(campus, mx, mz, park, PATH_OPENING)) continue;
      const inset = 1.15;
      const x = mx - ox * inset;
      const z = mz - oz * inset;
      if (!pointInPolygon(x, z, park) || onRoad(x, z) || inBuilding(campus, x, z)) continue;
      // Park drives and transverses cut through the clipped polygon; keep walls off those roads.
      if (nearAnyRoad(campus, x, z, 2.4) || nearAnyRoad(campus, mx, mz, 2.4)) continue;
      const y = campus.heightAt(x, z);
      walls.push({ x, y, z, rotY, sx: 1, sy: 1, sz: 1 });
      hedges.push({
        x: x - ox * 0.85,
        y,
        z: z - oz * 0.85,
        rotY,
        sx: 1,
        sy: 0.85 + hash2(x, z, 41) * 0.25,
        sz: 1,
      });
    }
  }
  return { walls, hedges };
}

function treeMatrices(trees: TreeInst[]) {
  const trunks: THREE.Matrix4[] = [];
  const canopies: THREE.Matrix4[] = [];
  const colors: THREE.Color[] = [];
  for (const t of trees) {
    const trunkH = t.h * 0.38;
    trunks.push(compose(t.x, t.y, t.z, t.rotY, t.r / 0.34, trunkH / 4.2, t.r / 0.34));
    canopies.push(compose(t.x, t.y, t.z, t.rotY, t.h / 13.2, t.h / 13.2, t.h / 13.2));
    colors.push(t.tint);
  }
  return { trunks, canopies, colors };
}

function propMatrices(items: PropInst[]) {
  return items.map((p) => compose(p.x, p.y, p.z, p.rotY, p.sx, p.sy, p.sz));
}

function rockPack(rocks: RockInst[]) {
  return {
    mats: rocks.map((r) => compose(r.x, r.y, r.z, r.rotY, r.sx, r.sy, r.sz)),
    colors: rocks.map((r) => r.tint),
  };
}

function CentralParkScene({ campus }: { campus: Campus }) {
  const park = useMemo(() => parkPolygon(campus), [campus]);

  const assets = useMemo(() => {
    const trunk = xform(new THREE.CylinderGeometry(0.26, 0.4, 4.2, 7), 0, 2.1, 0);
    const canopy = mergeGeoms([
      xform(new THREE.SphereGeometry(2.55, 8, 6), 0, 5.6, 0, 1.15, 0.92, 1.12),
      xform(new THREE.SphereGeometry(2.05, 8, 6), 0.85, 7.15, -0.35, 1, 0.88, 1.05),
      xform(new THREE.SphereGeometry(1.7, 7, 5), -0.7, 7.55, 0.45, 1.05, 0.9, 0.95),
    ]);
    const rock = new THREE.DodecahedronGeometry(1, 0);
    const bench = mergeGeoms([
      xform(new THREE.BoxGeometry(1.7, 0.08, 0.46), 0, 0.42, 0),
      xform(new THREE.BoxGeometry(1.7, 0.42, 0.07), 0, 0.68, -0.2),
      xform(new THREE.BoxGeometry(0.08, 0.42, 0.42), -0.72, 0.21, 0),
      xform(new THREE.BoxGeometry(0.08, 0.42, 0.42), 0.72, 0.21, 0),
    ]);
    const lampPost = mergeGeoms([
      xform(new THREE.CylinderGeometry(0.07, 0.1, 0.18, 8), 0, 0.09, 0),
      xform(new THREE.CylinderGeometry(0.045, 0.065, 3.35, 8), 0, 1.82, 0),
      xform(new THREE.CylinderGeometry(0.09, 0.05, 0.12, 8), 0, 3.52, 0),
    ]);
    const lampGlobe = xform(new THREE.SphereGeometry(0.16, 10, 8), 0, 3.72, 0);
    const wall = xform(new THREE.BoxGeometry(0.42, 0.92, WALL_SEG - 0.12), 0, 0.46, 0);
    const hedge = xform(new THREE.BoxGeometry(0.7, 0.72, WALL_SEG - 0.2), 0, 0.36, 0);

    const lawnMap = grassTexture().clone();
    lawnMap.repeat.set(1, 1);
    lawnMap.needsUpdate = true;

    const mats = {
      lawn: makeStd(
        {
          map: lawnMap,
          vertexColors: true,
          roughness: 0.96,
          metalness: 0,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -2,
        },
        { bounce: 0.18 },
      ),
      trunk: makeStd({ color: "#5a4634", roughness: 0.92, metalness: 0.02 }, { bounce: 0.08 }),
      canopy: makeStd({ color: "#3f6a30", roughness: 0.88, metalness: 0 }, { bounce: 0.12 }),
      rock: makeStd({ color: "#6a6560", roughness: 0.94, metalness: 0.04 }, { bounce: 0.06 }),
      bench: makeStd({ color: "#2c3a2e", roughness: 0.62, metalness: 0.28 }, { bounce: 0.1 }),
      lampPost: makeStd({ color: "#1c2a22", roughness: 0.48, metalness: 0.42 }, { bounce: 0.1 }),
      lampGlobe: makeStd(
        {
          color: "#f3e2b0",
          emissive: "#ffd089",
          emissiveIntensity: 0.12,
          roughness: 0.22,
          metalness: 0.05,
        },
        { bounce: 0.04 },
      ),
      wall: makeStd({ color: "#8b8680", roughness: 0.9, metalness: 0.04 }, { bounce: 0.16, gradDark: 0.08, gradMaxY: 2 }),
      hedge: makeStd({ color: "#2f4a28", roughness: 0.95, metalness: 0 }, { bounce: 0.1 }),
    };

    const geos = [trunk, canopy, rock, bench, lampPost, lampGlobe, wall, hedge];
    return { trunk, canopy, rock, bench, lampPost, lampGlobe, wall, hedge, mats, lawnMap, geos };
  }, []);

  useEffect(() => {
    return () => {
      for (const g of assets.geos) g.dispose();
      for (const m of Object.values(assets.mats)) m.dispose();
      assets.lawnMap.dispose();
    };
  }, [assets]);

  const placed = useMemo(() => {
    if (!park) return null;
    const occ = occupancy(campus, park);
    const skipLawn = (x: number, z: number) => occ.onRoad(x, z) || occ.onFoot(x, z) || inAnyPoly(x, z, occ.blocked);
    const wearAt = (x: number, z: number) => {
      const hit = occ.nearFoot(x, z);
      if (!hit) return 0;
      const d = hit.dist - hit.hw;
      if (d > 4.5) return 0;
      return Math.max(0, 1 - d / 4.5);
    };
    const lawn = buildLawnOverlay(campus, park, skipLawn, wearAt, occ.meadow, occ.wood);
    const trees = placeTrees(campus, park, occ);
    const benches = walkFoot(campus, park, BENCH_SPACING, MAX_BENCHES, 51, 1.35, occ.blockedAt);
    const lamps = walkFoot(campus, park, LAMP_SPACING, MAX_LAMPS, 67, 0.85, (x, z) => occ.onRoad(x, z) || inBuilding(campus, x, z) || inAnyPoly(x, z, occ.blocked));
    const rocks = placeRocks(campus, park, occ);
    const { walls, hedges } = placeWall(campus, park, occ.onRoad);
    return { lawn, trees, benches, lamps, rocks, walls, hedges };
  }, [campus, park]);

  useEffect(() => {
    return () => {
      placed?.lawn.dispose();
    };
  }, [placed]);

  const matrices = useMemo(() => {
    if (!placed) return null;
    return {
      trees: treeMatrices(placed.trees),
      benches: propMatrices(placed.benches),
      lamps: propMatrices(placed.lamps),
      rocks: rockPack(placed.rocks),
      walls: propMatrices(placed.walls),
      hedges: propMatrices(placed.hedges),
    };
  }, [placed]);

  const colliders = useMemo<StaticShape[]>(() => {
    if (!placed) return [];
    const shapes: StaticShape[] = [];
    for (const lamp of placed.lamps) {
      if (shapes.length >= MAX_COLLIDERS) break;
      shapes.push({
        type: "cylinder",
        x: lamp.x,
        y: lamp.y + 1.7,
        z: lamp.z,
        halfHeight: 1.7,
        radius: 0.12,
      });
    }
    const ranked = placed.trees.slice().sort((a, b) => b.r - a.r || a.x - b.x);
    for (const t of ranked) {
      if (shapes.length >= MAX_COLLIDERS) break;
      shapes.push({
        type: "cylinder",
        x: t.x,
        y: t.y + 2.1,
        z: t.z,
        halfHeight: 2.1,
        radius: Math.max(0.28, t.r),
      });
    }
    return shapes;
  }, [placed]);

  const trunkRef = useRef<THREE.InstancedMesh>(null);
  const canopyRef = useRef<THREE.InstancedMesh>(null);
  const rockRef = useRef<THREE.InstancedMesh>(null);
  const benchRef = useRef<THREE.InstancedMesh>(null);
  const lampPostRef = useRef<THREE.InstancedMesh>(null);
  const lampGlobeRef = useRef<THREE.InstancedMesh>(null);
  const wallRef = useRef<THREE.InstancedMesh>(null);
  const hedgeRef = useRef<THREE.InstancedMesh>(null);
  const globeMatRef = useRef<THREE.MeshStandardMaterial | null>(null);

  useLayoutEffect(() => {
    globeMatRef.current = assets.mats.lampGlobe;
    if (!matrices) return;
    fillInstances(trunkRef.current, matrices.trees.trunks);
    fillInstances(canopyRef.current, matrices.trees.canopies, matrices.trees.colors);
    fillInstances(rockRef.current, matrices.rocks.mats, matrices.rocks.colors);
    fillInstances(benchRef.current, matrices.benches);
    fillInstances(lampPostRef.current, matrices.lamps);
    fillInstances(lampGlobeRef.current, matrices.lamps);
    fillInstances(wallRef.current, matrices.walls);
    fillInstances(hedgeRef.current, matrices.hedges);
  }, [matrices, assets]);

  useFrame(() => {
    const globe = globeMatRef.current;
    if (globe) globe.emissiveIntensity = 0.12 + live.nightFactor * 2.7;
  });

  if (!park || !placed || !matrices) return null;

  const nTrees = placed.trees.length;
  const nRocks = placed.rocks.length;
  const nBenches = placed.benches.length;
  const nLamps = placed.lamps.length;
  const nWalls = placed.walls.length;
  const nHedges = placed.hedges.length;

  return (
    <group>
      {placed.lawn.getAttribute("position").count > 0 && (
        <mesh geometry={placed.lawn} material={assets.mats.lawn} receiveShadow />
      )}
      {nTrees > 0 && (
        <>
          <instancedMesh
            ref={trunkRef}
            args={[assets.trunk, assets.mats.trunk, nTrees]}
            castShadow={false}
            receiveShadow
          />
          <instancedMesh
            ref={canopyRef}
            args={[assets.canopy, assets.mats.canopy, nTrees]}
            castShadow={false}
            receiveShadow
          />
        </>
      )}
      {nRocks > 0 && (
        <instancedMesh
          ref={rockRef}
          args={[assets.rock, assets.mats.rock, nRocks]}
          castShadow={false}
          receiveShadow
        />
      )}
      {nBenches > 0 && (
        <instancedMesh
          ref={benchRef}
          args={[assets.bench, assets.mats.bench, nBenches]}
          castShadow={false}
          receiveShadow
        />
      )}
      {nLamps > 0 && (
        <>
          <instancedMesh
            ref={lampPostRef}
            args={[assets.lampPost, assets.mats.lampPost, nLamps]}
            castShadow={false}
            receiveShadow
          />
          <instancedMesh
            ref={lampGlobeRef}
            args={[assets.lampGlobe, assets.mats.lampGlobe, nLamps]}
            castShadow={false}
          />
        </>
      )}
      {nWalls > 0 && (
        <instancedMesh
          ref={wallRef}
          args={[assets.wall, assets.mats.wall, nWalls]}
          castShadow={false}
          receiveShadow
        />
      )}
      {nHedges > 0 && (
        <instancedMesh
          ref={hedgeRef}
          args={[assets.hedge, assets.mats.hedge, nHedges]}
          castShadow={false}
          receiveShadow
        />
      )}
      <StaticShapes shapes={colliders} />
    </group>
  );
}

export function CentralPark({ campus }: { campus: Campus; shadows?: boolean }) {
  if (campus.theme !== "urban") return null;
  return <CentralParkScene campus={campus} />;
}
