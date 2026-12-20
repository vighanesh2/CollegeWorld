import * as THREE from "three";
import type { BuildingData, XZ } from "./campus-data";
import { applyLookToMaterial } from "./look-uniforms";
import {
  boardBattenTexture,
  brickGrayTexture,
  fieldstoneTexture,
  sidingTexture,
  stuccoTexture,
} from "./textures";

export type BuildingEdge = {
  i: number;
  a: XZ;
  b: XZ;
  mid: XZ;
  len: number;
  /** Unit vector from `a` to `b`. */
  u: XZ;
  /** Unit outward normal (pointing away from the building). */
  n: XZ;
  /** Unit vector pointing right when facing the building from outside (`local +X` under `rotY`). */
  right: XZ;
  /** Y-rotation aligning local `+Z` with `n` and local `+X` with `right`. */
  rotY: number;
  /** Compass bearing of `n` in degrees: 0 = N (-Z), 90 = E (+X), 180 = S (+Z), 270 = W (-X). */
  bearing: number;
};

/** Outward-oriented edges of a footprint polygon, independent of CCW/CW winding. */
export function polygonEdges(pts: XZ[]): BuildingEdge[] {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    area += x1 * z2 - x2 * z1;
  }
  const sign = area > 0 ? 1 : -1;
  const out: BuildingEdge[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.05) continue;
    const u: XZ = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const n: XZ = [u[1] * sign, -u[0] * sign];
    const rotY = Math.atan2(n[0], n[1]);
    // R_y(rotY) * (1, 0, 0) = (cos rotY, 0, -sin rotY) = (n[1], 0, -n[0])
    const right: XZ = [n[1], -n[0]];
    const bearing = ((Math.atan2(n[0], -n[1]) * 180) / Math.PI + 360) % 360;
    out.push({
      i,
      a,
      b,
      mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
      len,
      u,
      n,
      right,
      rotY,
      bearing,
    });
  }
  return out;
}

/** Angular difference in degrees in [0, 180]. */
function angleDiffDeg(a: number, b: number) {
  const d = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return d;
}

/** Return the longest edge whose outward normal faces within `tolDeg` of `targetDeg`. */
export function edgeFacing(edges: BuildingEdge[], targetDeg: number, tolDeg = 40): BuildingEdge | null {
  let best: BuildingEdge | null = null;
  for (const e of edges) {
    if (angleDiffDeg(e.bearing, targetDeg) <= tolDeg && (!best || e.len > best.len)) best = e;
  }
  return best;
}

/** Return all edges facing within `tolDeg` of `targetDeg`. */
export function edgesFacing(edges: BuildingEdge[], targetDeg: number, tolDeg = 40): BuildingEdge[] {
  return edges.filter((e) => angleDiffDeg(e.bearing, targetDeg) <= tolDeg);
}

/** World position at (`s` along edge.right from edge.mid, elevation `y`, `out` along edge.n). */
export function onEdge(e: BuildingEdge, s: number, y: number, out = 0): [number, number, number] {
  return [e.mid[0] + e.right[0] * s + e.n[0] * out, y, e.mid[1] + e.right[1] * s + e.n[1] * out];
}

/** Extrude a 2D `(x, z)` footprint polygon from `y0` to `y1`. Group 0 = roof cap, 1 = walls. */
export function extrudeFootprint(pts: XZ[], y0: number, y1: number) {
  const shape = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: Math.max(0.05, y1 - y0), bevelEnabled: false });
  g.rotateX(-Math.PI / 2);
  g.translate(0, y0, 0);
  return g;
}

export type Rect = { x0: number; x1: number; z0: number; z1: number };

export function obbFrame(b: BuildingData) {
  const { x: cx, z: cz, angle } = b.obb;
  const a: XZ = [Math.cos(angle), Math.sin(angle)];
  const c: XZ = [-Math.sin(angle), Math.cos(angle)];
  return {
    cx,
    cz,
    angle,
    a,
    c,
    toLocal: (x: number, z: number): XZ => [(x - cx) * a[0] + (z - cz) * a[1], (x - cx) * c[0] + (z - cz) * c[1]],
    toWorld: (X: number, Z: number): XZ => [cx + a[0] * X + c[0] * Z, cz + a[1] * X + c[1] * Z],
    /** Y-rotation aligning local `+X` with OBB `a` and local `+Z` with OBB `c`. */
    rotY: -angle,
  };
}

/**
 * Snap a rectilinear footprint onto a grid in its OBB frame and greedily merge filled cells
 * into rectangles so compound hipped/gabled roofs follow L/T/U/C-shaped OSM footprints cleanly.
 */
export function footprintRects(b: BuildingData, snapDist = 0.8): Rect[] {
  const f = obbFrame(b);
  const local = b.pts.map(([x, z]) => f.toLocal(x, z));
  const snap = (vals: number[]) => {
    const sorted = [...vals].sort((p, q) => p - q);
    const groups: number[][] = [];
    for (const v of sorted) {
      const g = groups[groups.length - 1];
      if (g && v - g[g.length - 1] < snapDist) g.push(v);
      else groups.push([v]);
    }
    const reps = groups.map((g) => g.reduce((s, v) => s + v, 0) / g.length);
    return {
      reps,
      of: (v: number) => reps.reduce((best, r) => (Math.abs(r - v) < Math.abs(best - v) ? r : best), reps[0]),
    };
  };
  const sx = snap(local.map((p) => p[0]));
  const sz = snap(local.map((p) => p[1]));
  if (sx.reps.length < 2 || sz.reps.length < 2) {
    return [{ x0: -b.obb.length / 2, x1: b.obb.length / 2, z0: -b.obb.width / 2, z1: b.obb.width / 2 }];
  }
  const poly = local.map(([x, z]) => [sx.of(x), sz.of(z)] as XZ);
  const inside = (x: number, z: number) => {
    let r = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [x1, z1] = poly[i];
      const [x2, z2] = poly[j];
      if (z1 > z !== z2 > z && x < ((x2 - x1) * (z - z1)) / (z2 - z1) + x1) r = !r;
    }
    return r;
  };
  const nx = sx.reps.length - 1;
  const nz = sz.reps.length - 1;
  const grid = Array.from({ length: nx }, (_, i) =>
    Array.from({ length: nz }, (_, j) => inside((sx.reps[i] + sx.reps[i + 1]) / 2, (sz.reps[j] + sz.reps[j + 1]) / 2)),
  );
  const rects: Rect[] = [];
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < nz; j++) {
      if (!grid[i][j]) continue;
      let i1 = i + 1;
      while (i1 < nx && grid[i1][j]) i1++;
      let j1 = j + 1;
      outer: while (j1 < nz) {
        for (let k = i; k < i1; k++) if (!grid[k][j1]) break outer;
        j1++;
      }
      for (let k = i; k < i1; k++) for (let l = j; l < j1; l++) grid[k][l] = false;
      rects.push({ x0: sx.reps[i], x1: sx.reps[i1], z0: sz.reps[j], z1: sz.reps[j1] });
    }
  }
  return rects.length ? rects : [{ x0: -b.obb.length / 2, x1: b.obb.length / 2, z0: -b.obb.width / 2, z1: b.obb.width / 2 }];
}

/** Hipped roof centered on XZ, eaves at y = 0, ridge at y = rise, overhang `ov` on each side. */
export function hippedRoofGeom(w: number, d: number, rise: number, ov = 0.5) {
  const hw = w / 2 + ov;
  const hd = d / 2 + ov;
  const ridgeAlongX = hw >= hd;
  const inset = Math.min(hw, hd);
  const rx = ridgeAlongX ? Math.max(0.05, hw - inset) : 0;
  const rz = ridgeAlongX ? 0 : Math.max(0.05, hd - inset);
  const pos: number[] = [];
  const tri = (a: [number, number, number], b: [number, number, number], c: [number, number, number]) => {
    pos.push(...a, ...b, ...c);
  };
  const quad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d0: [number, number, number],
  ) => {
    tri(a, b, c);
    tri(a, c, d0);
  };
  const c0: [number, number, number] = [-hw, 0, hd];
  const c1: [number, number, number] = [hw, 0, hd];
  const c2: [number, number, number] = [hw, 0, -hd];
  const c3: [number, number, number] = [-hw, 0, -hd];
  if (ridgeAlongX) {
    const r0: [number, number, number] = [-rx, rise, 0];
    const r1: [number, number, number] = [rx, rise, 0];
    quad(c0, c1, r1, r0); // +Z slope
    quad(c2, c3, r0, r1); // -Z slope
    tri(c1, c2, r1); // +X hip
    tri(c3, c0, r0); // -X hip
  } else {
    const r0: [number, number, number] = [0, rise, rz];
    const r1: [number, number, number] = [0, rise, -rz];
    quad(c1, c2, r1, r0); // +X slope
    quad(c3, c0, r0, r1); // -X slope
    tri(c0, c1, r0); // +Z hip
    tri(c2, c3, r1); // -Z hip
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/** Gabled roof prism centered on XZ, eaves at y = 0, ridge at y = rise along `along` axis. */
export function gabledRoofGeom(w: number, d: number, rise: number, along: "x" | "z" = "x", ov = 0.5) {
  const span = (along === "x" ? d : w) + ov * 2;
  const run = (along === "x" ? w : d) + ov * 2;
  const s = new THREE.Shape([
    new THREE.Vector2(-span / 2, 0),
    new THREE.Vector2(span / 2, 0),
    new THREE.Vector2(0, rise),
  ]);
  const g = new THREE.ExtrudeGeometry(s, { depth: run, bevelEnabled: false });
  g.translate(0, 0, -run / 2);
  if (along === "x") g.rotateY(Math.PI / 2);
  g.computeVertexNormals();
  return g;
}

/** Thin 2-slope roof shell (for overhanging gables with separate gable-end wall triangles). */
export function gableTriangleGeom(span: number, rise: number) {
  const s = new THREE.Shape([
    new THREE.Vector2(-span / 2, 0),
    new THREE.Vector2(span / 2, 0),
    new THREE.Vector2(0, rise),
  ]);
  return new THREE.ShapeGeometry(s);
}

/** Tinted procedural wall material cache so shared finishes reuse GPU textures. */
export type WallSurface = "brick" | "siding" | "batten" | "stucco" | "fieldstone" | "flat";

const matCache = new Map<string, THREE.MeshStandardMaterial>();
const texCache = new Map<string, THREE.Texture>();

export function wallMat(surface: WallSurface, hex: string, repeat = 0.5, roughness = 0.92, metalness = 0) {
  const key = `${surface}|${hex}|${repeat}|${roughness}|${metalness}`;
  const hit = matCache.get(key);
  if (hit) return hit;
  let map: THREE.Texture | undefined;
  if (surface !== "flat") {
    const texKey = `${surface}|${repeat}`;
    map = texCache.get(texKey);
    if (!map) {
      const base =
        surface === "brick"
          ? brickGrayTexture()
          : surface === "siding"
            ? sidingTexture()
            : surface === "batten"
              ? boardBattenTexture()
              : surface === "stucco"
                ? stuccoTexture()
                : fieldstoneTexture();
      map = base.clone();
      map.repeat.set(repeat, repeat);
      map.needsUpdate = true;
      texCache.set(texKey, map);
    }
  }
  const effectiveRoughness =
    metalness === 0 && surface !== "flat" ? Math.min(0.95, Math.max(0.9, roughness)) : roughness;
  // Three.js warns if `map` is passed as `undefined` (flat finishes have no texture).
  const m = new THREE.MeshStandardMaterial(
    map
      ? { color: hex, map, roughness: effectiveRoughness, metalness }
      : { color: hex, roughness: effectiveRoughness, metalness },
  );
  applyLookToMaterial(m, { bounce: 1.0, gradMinY: -2, gradMaxY: 14, gradDark: 0.14 });
  matCache.set(key, m);
  return m;
}

export function glassMat(hex = "#2c3b47", roughness = 0.22, metalness = 0.35) {
  const key = `glass|${hex}|${roughness}|${metalness}`;
  const hit = matCache.get(key);
  if (hit) return hit;
  const m = new THREE.MeshStandardMaterial({ color: hex, roughness, metalness, side: THREE.DoubleSide });
  applyLookToMaterial(m, { isGlass: true, bounce: 0.3 });
  matCache.set(key, m);
  return m;
}
