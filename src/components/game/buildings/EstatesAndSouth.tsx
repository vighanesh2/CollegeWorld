"use client";

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import {
  edgeFacing,
  edgesFacing,
  footprintRects,
  gableTriangleGeom,
  glassMat,
  hippedRoofGeom,
  obbFrame,
  onEdge,
  polygonEdges,
  wallMat,
  type BuildingEdge,
  type WallSurface,
} from "@/lib/game/building-geom";
import type { BuildingData, BuildingKind, Campus, XZ } from "@/lib/game/campus-data";
import { BoxBatch, FootprintMass, pushEdgeBand, pushOnEdge, pushPerimeterBand, type BoxItem } from "./primitives";

export type BuildingProps = { b: BuildingData; campus: Campus };

/* -------------------------------------------------------------------------- */
/*  Shared geometry, transform & batching helpers                             */
/* -------------------------------------------------------------------------- */

const _eulerYXZ = new THREE.Euler();
const _quat = new THREE.Quaternion();
const _eulerXYZ = new THREE.Euler();

/**
 * Convert local facade rotations into an XYZ Euler tuple for `BoxBatch`.
 * - `rotY`: facade orientation (`e.rotY`, aligning local +Z with outward normal `n`).
 * - `tiltX`: pitch around local X (+ tilts top outward along `n`).
 * - `tiltZ`: roll inside the facade XY plane (+ tilts top toward local -X).
 */
function facadeRot(rotY: number, tiltX: number, tiltZ: number): [number, number, number] {
  _eulerYXZ.set(tiltX, rotY, tiltZ, "YXZ");
  _quat.setFromEuler(_eulerYXZ);
  _eulerXYZ.setFromQuaternion(_quat, "XYZ");
  return [_eulerXYZ.x, _eulerXYZ.y, _eulerXYZ.z];
}

function useDisposeGeometries(geoms: THREE.BufferGeometry[]) {
  useEffect(() => {
    return () => {
      for (const g of geoms) g.dispose();
    };
  }, [geoms]);
}

type MergePart = {
  geom: THREE.BufferGeometry;
  pos: [number, number, number];
  rotY: number;
  rotX?: number;
  rotZ?: number;
};

/**
 * Merge multiple transformed `BufferGeometry` parts into a single non-indexed geometry
 * with `position`, `normal`, and `uv` attributes to minimize draw calls.
 * Disposes all input geometries once copied.
 */
function mergeGeoms(parts: MergePart[]): THREE.BufferGeometry | null {
  if (parts.length === 0) return null;
  const prepared: THREE.BufferGeometry[] = [];
  let totalVerts = 0;
  const mat = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const vPos = new THREE.Vector3();
  const vScale = new THREE.Vector3(1, 1, 1);

  for (const p of parts) {
    const g = p.geom.index ? p.geom.toNonIndexed() : p.geom.clone();
    p.geom.dispose();
    if (!g.getAttribute("normal")) g.computeVertexNormals();
    if (!g.getAttribute("uv")) {
      const posAttr = g.getAttribute("position");
      const normAttr = g.getAttribute("normal");
      const uvs = new Float32Array(posAttr.count * 2);
      for (let i = 0; i < posAttr.count; i++) {
        const x = posAttr.getX(i);
        const y = posAttr.getY(i);
        const z = posAttr.getZ(i);
        const nx = Math.abs(normAttr.getX(i));
        const ny = Math.abs(normAttr.getY(i));
        const nz = Math.abs(normAttr.getZ(i));
        if (ny >= nx && ny >= nz) {
          uvs[i * 2] = x;
          uvs[i * 2 + 1] = z;
        } else if (nx >= nz) {
          uvs[i * 2] = z;
          uvs[i * 2 + 1] = y;
        } else {
          uvs[i * 2] = x;
          uvs[i * 2 + 1] = y;
        }
      }
      g.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    }
    e.set(p.rotX ?? 0, p.rotY, p.rotZ ?? 0, "XYZ");
    q.setFromEuler(e);
    vPos.set(p.pos[0], p.pos[1], p.pos[2]);
    mat.compose(vPos, q, vScale);
    g.applyMatrix4(mat);
    totalVerts += g.getAttribute("position").count;
    prepared.push(g);
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  let offset = 0;
  for (const g of prepared) {
    const pAttr = g.getAttribute("position");
    const nAttr = g.getAttribute("normal");
    const uAttr = g.getAttribute("uv");
    const count = pAttr.count;
    for (let i = 0; i < count; i++) {
      const i3 = (offset + i) * 3;
      const i2 = (offset + i) * 2;
      positions[i3] = pAttr.getX(i);
      positions[i3 + 1] = pAttr.getY(i);
      positions[i3 + 2] = pAttr.getZ(i);
      normals[i3] = nAttr.getX(i);
      normals[i3 + 1] = nAttr.getY(i);
      normals[i3 + 2] = nAttr.getZ(i);
      uvs[i2] = uAttr.getX(i);
      uvs[i2 + 1] = uAttr.getY(i);
    }
    offset += count;
    g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  out.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  out.computeBoundingSphere();
  return out;
}

/**
 * True two-slope overhanging gable roof shell built from two solid slabs (24 tris).
 * Underside rests at `y = 0` at `±span/2` (wall plane), sloping downward across `ovEave`,
 * and meeting at `y = rise` along the ridge. Ridge runs along `along` for `run` meters.
 */
function gableShellGeom(
  span: number,
  run: number,
  rise: number,
  along: "x" | "z" = "x",
  ovEave = 0.55,
  thick = 0.22,
): THREE.BufferGeometry {
  const half = Math.max(0.2, span / 2);
  const angle = Math.atan2(rise, half);
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const baseSlope = Math.hypot(half, rise);
  const eaveExt = ovEave / cosA;
  const ridgeExt = thick * 0.55 * (sinA / Math.max(0.2, cosA)) + 0.04;
  const slabLen = baseSlope + eaveExt + ridgeExt;
  // Midpoint shift along the slope from (half/2, rise/2) due to asymmetric extensions
  const shiftDown = (eaveExt - ridgeExt) / 2;

  const right = new THREE.BoxGeometry(slabLen, thick, run);
  right.rotateZ(-angle);
  right.translate(
    half / 2 + shiftDown * cosA + (sinA * thick) / 2,
    rise / 2 - shiftDown * sinA + (cosA * thick) / 2,
    0,
  );

  const left = new THREE.BoxGeometry(slabLen, thick, run);
  left.rotateZ(angle);
  left.translate(
    -(half / 2 + shiftDown * cosA + (sinA * thick) / 2),
    rise / 2 - shiftDown * sinA + (cosA * thick) / 2,
    0,
  );

  const merged = mergeGeoms([
    { geom: right, pos: [0, 0, 0], rotY: along === "x" ? Math.PI / 2 : 0 },
    { geom: left, pos: [0, 0, 0], rotY: along === "x" ? Math.PI / 2 : 0 },
  ]);
  return merged ?? new THREE.BoxGeometry(0.1, 0.1, 0.1);
}

/** Single-slope shed roof slab descending toward `+Z` (eave at `z = +depth/2 + ov, y = 0`). */
function shedRoofGeom(width: number, depth: number, rise: number, ov = 0.3, thick = 0.16): THREE.BufferGeometry {
  const run = depth + ov;
  const angle = Math.atan2(rise, run);
  const slopeLen = Math.hypot(run, rise) + 0.08;
  const g = new THREE.BoxGeometry(width + ov * 2, thick, slopeLen);
  g.rotateX(angle);
  g.translate(0, rise / 2 + thick / 2, ov / 2);
  return g;
}

/** Intersect infinite 2D lines `p->p2` and `q->q2` in XZ. */
function intersectLinesXZ(p: XZ, p2: XZ, q: XZ, q2: XZ): XZ {
  const rx = p2[0] - p[0];
  const rz = p2[1] - p[1];
  const sx = q2[0] - q[0];
  const sz = q2[1] - q[1];
  const denom = rx * sz - rz * sx;
  if (Math.abs(denom) < 1e-6) return q;
  const t = ((q[0] - p[0]) * sz - (q[1] - p[1]) * sx) / denom;
  return [p[0] + t * rx, p[1] + t * rz];
}

function sampleGround(campus: Campus, e: BuildingEdge, s: number, out = 0.35): number {
  const [x, , z] = onEdge(e, s, 0, out);
  return campus.heightAt(x, z);
}

/** Push angled bargeboards framing the front rake of a gable facing `e.n`. */
function pushBargeboards(
  list: BoxItem[],
  e: BuildingEdge,
  s: number,
  baseY: number,
  out: number,
  span: number,
  rise: number,
  ovEave = 0.45,
  thick = 0.16,
  depth = 0.22,
) {
  const half = span / 2;
  const angle = Math.atan2(rise, half);
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const baseSlope = Math.hypot(half, rise);
  const eaveExt = ovEave / cosA;
  const ridgeExt = 0.08;
  const len = baseSlope + eaveExt + ridgeExt;
  const shiftDown = (eaveExt - ridgeExt) / 2;
  const dx = half / 2 + shiftDown * cosA + (sinA * thick) / 2;
  const dy = rise / 2 - shiftDown * sinA + (cosA * thick) / 2;
  list.push({
    pos: onEdge(e, s + dx, baseY + dy, out),
    size: [len, thick, depth],
    rot: facadeRot(e.rotY, 0, -angle),
  });
  list.push({
    pos: onEdge(e, s - dx, baseY + dy, out),
    size: [len, thick, depth],
    rot: facadeRot(e.rotY, 0, angle),
  });
}

/** Push a diagonal bar in the facade plane from `(s0, y0)` to `(s1, y1)`. */
function pushFacadeDiag(
  list: BoxItem[],
  e: BuildingEdge,
  s0: number,
  y0: number,
  s1: number,
  y1: number,
  out: number,
  thick = 0.12,
  depth = 0.1,
) {
  const ds = s1 - s0;
  const dy = y1 - y0;
  const len = Math.hypot(ds, dy);
  if (len < 0.05) return;
  const angle = Math.atan2(dy, ds);
  list.push({
    pos: onEdge(e, (s0 + s1) / 2, (y0 + y1) / 2, out),
    size: [len, thick, depth],
    rot: facadeRot(e.rotY, 0, angle),
  });
}

/** Push a framed multi-pane window with optional projecting sill, mullions, header, and shutters. */
function pushFramedWindow(
  recess: BoxItem[],
  glass: BoxItem[],
  trim: BoxItem[],
  e: BuildingEdge,
  s: number,
  y: number,
  w: number,
  h: number,
  opts?: {
    shutters?: BoxItem[];
    sill?: BoxItem[];
    mullions?: BoxItem[];
    panesX?: number;
    panesY?: number;
    header?: boolean;
    outBase?: number;
    louverAccent?: BoxItem[];
  },
) {
  const ob = opts?.outBase ?? 0;
  const mulList = opts?.mullions ?? trim;
  const sillList = opts?.sill ?? trim;
  const px = opts?.panesX ?? 2;
  const py = opts?.panesY ?? 2;

  pushOnEdge(recess, e, s, y, ob + 0.03, w, h, 0.06);
  pushOnEdge(glass, e, s, y, ob + 0.06, w - 0.14, h - 0.14, 0.03);

  // Outer perimeter casing
  pushOnEdge(trim, e, s, y + h / 2 - 0.05, ob + 0.1, w + 0.14, 0.12, 0.1);
  if (opts?.header) {
    pushOnEdge(trim, e, s, y + h / 2 + 0.05, ob + 0.13, w + 0.26, 0.1, 0.16);
  }
  pushOnEdge(sillList, e, s, y - h / 2 + 0.02, ob + 0.13, w + 0.22, 0.13, 0.19);
  pushOnEdge(trim, e, s - w / 2 + 0.05, y, ob + 0.1, 0.1, h, 0.09);
  pushOnEdge(trim, e, s + w / 2 - 0.05, y, ob + 0.1, 0.1, h, 0.09);

  // Interior mullions / muntins
  for (let i = 1; i < px; i++) {
    const mx = -w / 2 + (i * w) / px;
    pushOnEdge(mulList, e, s + mx, y, ob + 0.09, 0.055, h - 0.14, 0.05);
  }
  for (let j = 1; j < py; j++) {
    const my = -h / 2 + (j * h) / py;
    pushOnEdge(mulList, e, s, y + my, ob + 0.09, w - 0.14, j === Math.floor(py / 2) ? 0.06 : 0.04, 0.05);
  }

  // Paired shutters
  if (opts?.shutters) {
    const sw = Math.min(0.46, w * 0.38);
    for (const dir of [-1, 1]) {
      const sx = s + dir * (w / 2 + sw / 2 + 0.05);
      pushOnEdge(opts.shutters, e, sx, y, ob + 0.085, sw, h, 0.06);
      if (opts.louverAccent) {
        // Subtle mid divider rail & louvered shadow slats
        for (const frac of [-0.26, 0.0, 0.26]) {
          pushOnEdge(opts.louverAccent, e, sx, y + h * frac, ob + 0.115, sw - 0.09, 0.04, 0.02);
        }
      }
    }
  }
}

/** Push a recessed classical/estate door with transom, surround pilasters, lintel, and optional stone step. */
function pushDoor(
  recess: BoxItem[],
  glass: BoxItem[],
  trim: BoxItem[],
  e: BuildingEdge,
  s: number,
  groundY: number,
  w = 1.9,
  h = 2.5,
  opts?: {
    outBase?: number;
    double?: boolean;
    step?: BoxItem[];
    stepBottom?: number;
    sidelights?: boolean;
    transom?: boolean;
    header?: boolean;
  },
) {
  const ob = opts?.outBase ?? 0;
  const yc = groundY + h / 2;
  const hasTransom = opts?.transom ?? true;
  const hasSide = opts?.sidelights ?? w >= 2.3;
  const isDouble = opts?.double ?? w >= 1.65;
  const transomH = hasTransom ? 0.42 : 0;
  const leafH = h - transomH;

  pushOnEdge(recess, e, s, yc, ob + 0.03, w, h, 0.08);
  pushOnEdge(glass, e, s, groundY + leafH * 0.56, ob + 0.07, w - 0.28, leafH * 0.68, 0.03);
  if (hasTransom) {
    pushOnEdge(glass, e, s, groundY + h - transomH / 2, ob + 0.07, w - 0.22, transomH - 0.12, 0.03);
    pushOnEdge(trim, e, s, groundY + leafH, ob + 0.1, w - 0.08, 0.08, 0.08);
  }
  // Kickplate
  pushOnEdge(trim, e, s, groundY + 0.14, ob + 0.09, w - 0.16, 0.28, 0.06);
  // Outer jambs & header
  pushOnEdge(trim, e, s, groundY + h + 0.04, ob + 0.13, w + 0.28, 0.16, 0.16);
  if (opts?.header) {
    pushOnEdge(trim, e, s, groundY + h + 0.18, ob + 0.17, w + 0.48, 0.12, 0.24);
  }
  pushOnEdge(trim, e, s - w / 2, yc, ob + 0.11, 0.16, h, 0.14);
  pushOnEdge(trim, e, s + w / 2, yc, ob + 0.11, 0.16, h, 0.14);
  if (isDouble) {
    pushOnEdge(trim, e, s, groundY + leafH / 2, ob + 0.095, 0.08, leafH, 0.07);
  }
  if (hasSide) {
    const innerW = Math.min(w - 0.72, 1.9);
    pushOnEdge(trim, e, s - innerW / 2, yc, ob + 0.095, 0.09, h - 0.1, 0.08);
    pushOnEdge(trim, e, s + innerW / 2, yc, ob + 0.095, 0.09, h - 0.1, 0.08);
  }
  if (opts?.step) {
    const bot = (opts.stepBottom ?? groundY - 0.5) - 0.15;
    const sh = Math.max(0.25, groundY - bot);
    pushOnEdge(opts.step, e, s, bot + sh / 2, ob + 0.36, w + 0.55, sh, 0.72);
  }
}

/** Push a stone/concrete plinth + thin projecting water table cap along all edges. */
function pushPlinth(
  plinth: BoxItem[],
  cap: BoxItem[],
  edges: BuildingEdge[],
  yBottom: number,
  yTop: number,
  depth = 0.22,
  out = 0.04,
) {
  const h = Math.max(0.2, yTop - yBottom);
  pushPerimeterBand(plinth, edges, yBottom + h / 2, h, depth, out);
  pushPerimeterBand(cap, edges, yTop + 0.06, 0.14, depth + 0.1, out + 0.04);
}

/** Push a multi-tier corbeled chimney crown at `(cx, yTop, cz)`. */
function pushChimneyCrown(
  shaft: BoxItem[],
  cap: BoxItem[],
  flue: BoxItem[],
  cx: number,
  yTop: number,
  cz: number,
  w: number,
  d: number,
  rotY: number,
  withFlue = true,
) {
  shaft.push({ pos: [cx, yTop + 0.1, cz], size: [w + 0.16, 0.18, d + 0.16], rot: [0, rotY, 0] });
  shaft.push({ pos: [cx, yTop + 0.26, cz], size: [w + 0.3, 0.14, d + 0.3], rot: [0, rotY, 0] });
  cap.push({ pos: [cx, yTop + 0.4, cz], size: [w + 0.38, 0.14, d + 0.38], rot: [0, rotY, 0] });
  if (withFlue) {
    flue.push({ pos: [cx, yTop + 0.62, cz], size: [w * 0.48, 0.32, d * 0.48], rot: [0, rotY, 0] });
  }
}

/** Push a gable-end cross-gable roof shell, recessed wall triangle, and bargeboards on an edge. */
function addCrossGableParts(
  roofParts: MergePart[],
  triParts: MergePart[],
  bargeList: BoxItem[],
  e: BuildingEdge,
  s: number,
  baseY: number,
  span: number,
  depth: number,
  rise: number,
  opts?: { triOut?: number; ovEave?: number; ovRake?: number; thick?: number },
) {
  const triOut = opts?.triOut ?? 0.06;
  const ovEave = opts?.ovEave ?? 0.42;
  const ovRake = opts?.ovRake ?? 0.48;
  const thick = opts?.thick ?? 0.2;
  const run = depth + ovRake;
  const shellCenterOut = triOut + ovRake - run / 2;

  roofParts.push({
    geom: gableShellGeom(span, run, rise, "z", ovEave, thick),
    pos: onEdge(e, s, baseY + 0.02, shellCenterOut),
    rotY: e.rotY,
  });
  triParts.push({
    geom: gableTriangleGeom(span + 0.04, rise + 0.04),
    pos: onEdge(e, s, baseY - 0.02, triOut),
    rotY: e.rotY,
  });
  pushBargeboards(bargeList, e, s, baseY + 0.02, triOut + ovRake - 0.07, span, rise, ovEave, 0.16, 0.18);
}

/** Push a gable-end triangle + overhanging bargeboards for a rect in OBB frame. */
function addRectGableEnds(
  roofParts: MergePart[],
  triParts: MergePart[],
  bargeList: BoxItem[],
  frame: ReturnType<typeof obbFrame>,
  r: { x0: number; x1: number; z0: number; z1: number },
  eaveY: number,
  rise: number,
  ovEave = 0.55,
  ovRake = 0.5,
  thick = 0.22,
  skipEnds?: (wx: number, wz: number) => boolean,
) {
  const w = r.x1 - r.x0;
  const d = r.z1 - r.z0;
  const along: "x" | "z" = w >= d ? "x" : "z";
  const span = along === "x" ? d : w;
  const run = (along === "x" ? w : d) + ovRake * 2;
  const [mx, mz] = frame.toWorld((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2);

  roofParts.push({
    geom: gableShellGeom(span, run, rise, along, ovEave, thick),
    pos: [mx, eaveY + 0.02, mz],
    rotY: frame.rotY,
  });

  const ends: { lx: number; lz: number; rotY: number }[] =
    along === "x"
      ? [
          { lx: r.x1, lz: (r.z0 + r.z1) / 2, rotY: frame.rotY + Math.PI / 2 },
          { lx: r.x0, lz: (r.z0 + r.z1) / 2, rotY: frame.rotY - Math.PI / 2 },
        ]
      : [
          { lx: (r.x0 + r.x1) / 2, lz: r.z1, rotY: frame.rotY },
          { lx: (r.x0 + r.x1) / 2, lz: r.z0, rotY: frame.rotY + Math.PI },
        ];

  for (const end of ends) {
    const [wx, wz] = frame.toWorld(end.lx, end.lz);
    if (skipEnds && skipEnds(wx, wz)) continue;
    const nx = Math.sin(end.rotY);
    const nz = Math.cos(end.rotY);
    const synth: BuildingEdge = {
      i: 0,
      a: [wx, wz],
      b: [wx, wz],
      mid: [wx, wz],
      len: span,
      u: [0, 0],
      n: [nx, nz],
      right: [nz, -nx],
      rotY: end.rotY,
      bearing: 0,
    };
    triParts.push({
      geom: gableTriangleGeom(span + 0.04, rise + 0.04),
      pos: [wx + nx * 0.04, eaveY - 0.02, wz + nz * 0.04],
      rotY: end.rotY,
    });
    pushBargeboards(bargeList, synth, 0, eaveY + 0.02, ovRake - 0.06, span, rise, ovEave, 0.16, 0.18);
  }
}

/** Add a pitched dormer tucked into a roof slope. */
function addDormer(
  roofParts: MergePart[],
  cheek: BoxItem[],
  trim: BoxItem[],
  recess: BoxItem[],
  glass: BoxItem[],
  e: BuildingEdge,
  s: number,
  eaveY: number,
  rise: number,
  opts?: { w?: number; h?: number; inDist?: number; yOff?: number },
) {
  const w = opts?.w ?? 1.55;
  const h = opts?.h ?? 1.35;
  const depth = 2.6;
  const inDist = opts?.inDist ?? 1.85;
  const yCenter = eaveY + (opts?.yOff ?? Math.max(0.85, Math.min(1.45, rise * 0.38)));
  const frontOut = -inDist + depth * 0.25;
  const boxCenterOut = frontOut - depth / 2;

  pushOnEdge(cheek, e, s, yCenter, boxCenterOut, w, h, depth);
  pushOnEdge(trim, e, s, yCenter + h / 2 - 0.04, frontOut + 0.06, w + 0.22, 0.12, 0.16);
  pushOnEdge(recess, e, s, yCenter, frontOut + 0.03, w - 0.36, h - 0.3, 0.05);
  pushOnEdge(glass, e, s, yCenter, frontOut + 0.06, w - 0.5, h - 0.44, 0.03);
  pushOnEdge(trim, e, s, yCenter, frontOut + 0.085, w - 0.46, 0.05, 0.04);
  pushOnEdge(trim, e, s, yCenter, frontOut + 0.085, 0.05, h - 0.4, 0.04);
  pushOnEdge(trim, e, s, yCenter - h / 2 + 0.12, frontOut + 0.09, w - 0.26, 0.1, 0.14);

  const dRise = w * 0.56;
  const ovRake = 0.28;
  const run = depth + ovRake;
  roofParts.push({
    geom: gableShellGeom(w + 0.12, run, dRise, "z", 0.22, 0.13),
    pos: onEdge(e, s, yCenter + h / 2, frontOut + ovRake - run / 2),
    rotY: e.rotY,
  });
  pushBargeboards(trim, e, s, yCenter + h / 2, frontOut + ovRake - 0.05, w + 0.12, dRise, 0.22, 0.1, 0.12);
}

/* -------------------------------------------------------------------------- */
/*  1. Education Hall — 1898 Tudor Revival Whitney Stables                    */
/* -------------------------------------------------------------------------- */

/** 1898 Tudor Revival Whitney Stables — Education Hall (20-pt inverted-T, 139.7 × 54.3 m). */
export function EducationHall({ b, campus }: BuildingProps) {
  const { mats, batches, mergedRoof, mergedTri, cupolas, clock, geoms, disposables } = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const frame = obbFrame(b);
    const g = b.top - b.height;
    const wingEave = g + 4.45;
    const wingRidge = g + 9.55;
    const centerEave = g + 5.75;
    const centerRidge = g + 11.2;

    // Warm cream-buff stucco, lifted espresso half-timbering, rich red-brown brick, crisp stone, blue-gray slate
    const stuccoMat = wallMat("stucco", "#EAE1CF", 0.48);
    const brickMat = wallMat("brick", "#824235", 0.5);
    const stoneMat = wallMat("flat", "#D5CCB9", 1, 0.88);
    const timberMat = wallMat("flat", "#3B2B22", 1, 0.9);
    const slateMat = wallMat("flat", "#4F5A66", 1, 0.88);
    const recessMat = wallMat("flat", "#21262C", 1, 0.94);
    const winGlass = glassMat("#2A3844", 0.16, 0.48);
    const bronzeMat = wallMat("flat", "#634C35", 1, 0.42, 0.65);
    const clockFaceMat = wallMat("flat", "#F2ECDC", 1, 0.72);
    const handMat = wallMat("flat", "#281E17", 1, 0.75);

    const brick: BoxItem[] = [];
    const stone: BoxItem[] = [];
    const timber: BoxItem[] = [];
    const stucco: BoxItem[] = [];
    const slate: BoxItem[] = [];
    const recess: BoxItem[] = [];
    const glass: BoxItem[] = [];
    const roofParts: MergePart[] = [];
    const triParts: MergePart[] = [];

    // Locate SSE center projecting pavilion edge & side wings
    const sseEdges = edgesFacing(edges, 169, 30);
    const centerEdge =
      sseEdges.find((e) => e.len > 20 && e.len < 35) ?? edgeFacing(edges, 169, 30) ?? edges[0];
    const sideSse = sseEdges.filter((e) => e !== centerEdge && e.len > 30);

    // Warm red-brown brick lower base + crisp stone water table
    pushPlinth(brick, stone, edges, b.base - 1, g + 1.38, 0.24, 0.04);

    // Tudor horizontal timber rails & overhanging eave fascia
    pushPerimeterBand(timber, edges, g + 1.56, 0.14, 0.16, 0.06);
    pushPerimeterBand(timber, edges, g + 3.12, 0.15, 0.14, 0.06);
    pushPerimeterBand(timber, edges, wingEave - 0.12, 0.24, 0.34, 0.09);

    const upperMidY = (g + 3.12 + wingEave - 0.12) / 2;
    const baseH = g + 1.38 - (b.base - 1);
    const baseY = b.base - 1 + baseH / 2;

    for (const e of edges) {
      if (e.len < 3) continue;
      // Projecting brick piers with stone caps every ~6.5 m
      const nPiers = Math.max(2, Math.round(e.len / 6.5) + 1);
      for (let i = 0; i < nPiers; i++) {
        const s = -e.len / 2 + (i * e.len) / (nPiers - 1);
        if (e === centerEdge && Math.abs(s) < 2.2) continue;
        pushOnEdge(brick, e, s, baseY, 0.14, 0.44, baseH, 0.3);
        pushOnEdge(stone, e, s, g + 1.44, 0.16, 0.54, 0.16, 0.38);
      }

      // Half-timber vertical studs every ~1.75 m + diagonal Tudor braces in upper band
      const nStuds = Math.max(2, Math.floor(e.len / 1.75));
      const step = e.len / nStuds;
      for (let i = 1; i < nStuds; i++) {
        const s = -e.len / 2 + i * step;
        if (e === centerEdge && Math.abs(s) < 1.9) continue;
        pushOnEdge(timber, e, s, (g + 1.56 + wingEave - 0.12) / 2, 0.06, 0.13, wingEave - g - 1.68, 0.1);
        if (i % 3 === 1 && i + 1 < nStuds && !(e === centerEdge && Math.abs(s + step / 2) < 5.0)) {
          pushFacadeDiag(timber, e, s + 0.05, g + 3.18, s + step - 0.05, wingEave - 0.2, 0.065, 0.1, 0.09);
        } else if (i % 3 === 2 && i + 1 < nStuds && !(e === centerEdge && Math.abs(s + step / 2) < 5.0)) {
          pushFacadeDiag(timber, e, s + 0.05, wingEave - 0.2, s + step - 0.05, g + 3.18, 0.065, 0.1, 0.09);
        }
      }

      // Grouped casement windows with dark mullions & crisp stone sills
      if (e === centerEdge) {
        for (const sx of [-3.1, 3.1]) {
          pushFramedWindow(recess, glass, timber, e, sx, g + 2.38, 1.35, 1.48, {
            sill: stone,
            panesX: 2,
            panesY: 2,
          });
        }
        for (const sx of [-8.2, 8.2]) {
          pushFramedWindow(recess, glass, timber, e, sx, g + 2.38, 2.55, 1.48, {
            sill: stone,
            panesX: 3,
            panesY: 2,
          });
        }
      } else if (e.len >= 7.5) {
        const bay = 4.6;
        const nWin = Math.max(1, Math.floor((e.len - 3.6) / bay));
        for (let i = 0; i < nWin; i++) {
          const s = -((nWin - 1) * bay) / 2 + i * bay;
          const grouped = i % 2 === 0 && e.len >= 16;
          pushFramedWindow(recess, glass, timber, e, s, g + 2.38, grouped ? 2.15 : 1.35, 1.48, {
            sill: stone,
            panesX: grouped ? 3 : 2,
            panesY: 2,
          });
          // Small upper clerestory/transom hint on wide bays
          if (grouped && upperMidY > g + 3.6) {
            pushOnEdge(timber, e, s, g + 3.12, 0.1, 2.32, 0.16, 0.16);
          }
        }
      }
    }

    // Compound steep overhanging slate gable roofs over the real 20-pt OSM footprint
    const rects = footprintRects(b, 1.4);
    for (const r of rects) {
      const w = r.x1 - r.x0;
      const d = r.z1 - r.z0;
      const span = Math.min(w, d);
      const rise = Math.max(3.4, Math.min(5.1, span * 0.28));
      addRectGableEnds(roofParts, triParts, timber, frame, r, wingEave, rise, 0.65, 0.55, 0.24);
    }

    // Projecting taller triple-gabled central pavilion over SSE centerEdge
    const pavDepth = 18.2;
    const pavW = centerEdge.len + 0.3;
    stucco.push({
      pos: onEdge(centerEdge, 0, (wingEave - 0.15 + centerEave) / 2, -pavDepth / 2),
      size: [pavW, centerEave - wingEave + 0.15, pavDepth],
      rot: [0, centerEdge.rotY, 0],
    });
    // Main E-W pitched ridge roof sealing the rear of the central pavilion
    roofParts.push({
      geom: gableShellGeom(pavDepth * 0.72, pavW + 1.0, 4.1, "x", 0.55, 0.24),
      pos: onEdge(centerEdge, 0, centerEave + 0.02, -pavDepth * 0.56),
      rotY: centerEdge.rotY,
    });

    // Timber framing on upper center pavilion front face
    pushEdgeBand(timber, centerEdge, centerEave - 0.14, 0.24, 0.36, 0.12);
    for (let i = -6; i <= 6; i++) {
      pushOnEdge(timber, centerEdge, i * 2.0, (wingEave + centerEave) / 2, 0.08, 0.14, centerEave - wingEave, 0.12);
    }

    const addTudorGable = (
      e: BuildingEdge,
      s: number,
      baseY0: number,
      span: number,
      depth: number,
      rise: number,
      opts?: { hasWindow?: boolean; isClockGable?: boolean; triOut?: number },
    ) => {
      const triOut = opts?.triOut ?? 0.08;
      addCrossGableParts(roofParts, triParts, timber, e, s, baseY0, span, depth, rise, {
        triOut,
        ovEave: 0.48,
        ovRake: 0.52,
        thick: 0.22,
      });
      // Collar beam
      const collarY = baseY0 + rise * 0.38;
      const collarW = span * (1 - 0.38) - 0.2;
      pushOnEdge(timber, e, s, collarY, triOut + 0.05, collarW, 0.14, 0.1);
      // Diagonal queen-strut braces
      pushFacadeDiag(timber, e, s - span * 0.22, baseY0 + 0.1, s - collarW * 0.36, collarY, triOut + 0.05, 0.11, 0.09);
      pushFacadeDiag(timber, e, s + span * 0.22, baseY0 + 0.1, s + collarW * 0.36, collarY, triOut + 0.05, 0.11, 0.09);
      if (opts?.isClockGable) {
        // Split vertical king-post around the circular clock
        pushOnEdge(timber, e, s, baseY0 + 0.65, triOut + 0.05, 0.16, 1.2, 0.1);
        pushOnEdge(timber, e, s, baseY0 + rise - 0.72, triOut + 0.05, 0.16, 1.35, 0.1);
        pushOnEdge(timber, e, s - 2.3, baseY0 + rise * 0.2, triOut + 0.05, 0.13, rise * 0.38, 0.1);
        pushOnEdge(timber, e, s + 2.3, baseY0 + rise * 0.2, triOut + 0.05, 0.13, rise * 0.38, 0.1);
      } else {
        pushOnEdge(timber, e, s, baseY0 + rise * 0.5, triOut + 0.05, 0.15, rise * 0.92, 0.1);
        if (opts?.hasWindow && span >= 4.0) {
          pushFramedWindow(recess, glass, timber, e, s, baseY0 + 1.05, Math.min(1.65, span * 0.26), 1.3, {
            sill: stone,
            outBase: triOut + 0.02,
            panesX: 2,
            panesY: 2,
          });
        }
      }
    };

    // Triple-gable central pavilion
    addTudorGable(centerEdge, 0, centerEave, 10.2, 14.5, centerRidge - centerEave, { isClockGable: true });
    addTudorGable(centerEdge, -8.2, centerEave - 0.05, 7.2, 12.0, 4.1, { hasWindow: true });
    addTudorGable(centerEdge, 8.2, centerEave - 0.05, 7.2, 12.0, 4.1, { hasWindow: true });

    // Upper pavilion flanking triple casement windows
    pushFramedWindow(recess, glass, timber, centerEdge, -8.2, wingEave + 0.65, 2.2, 1.25, {
      sill: stone,
      panesX: 3,
      panesY: 2,
    });
    pushFramedWindow(recess, glass, timber, centerEdge, 8.2, wingEave + 0.65, 2.2, 1.25, {
      sill: stone,
      panesX: 3,
      panesY: 2,
    });

    // Symmetric cross-gables & dormers on SSE east/west wings
    for (const we of sideSse) {
      for (const frac of [-0.36, 0, 0.36]) {
        addTudorGable(we, we.len * frac, wingEave, 5.4, 9.0, 3.3, { hasWindow: true });
      }
      for (const frac of [-0.18, 0.18]) {
        addDormer(roofParts, stucco, timber, recess, glass, we, we.len * frac, wingEave, 5.1, {
          w: 1.75,
          h: 1.4,
          inDist: 2.6,
          yOff: 1.85,
        });
      }
    }

    // Center SSE entrance doors + stone steps + hipped slate canopy on timber brackets/posts
    const entryGround = sampleGround(campus, centerEdge, 0, 0.4);
    pushDoor(recess, glass, timber, centerEdge, 0, entryGround, 3.2, 2.85, {
      double: true,
      sidelights: true,
      transom: true,
      header: true,
      step: stone,
      stepBottom: entryGround - 0.6,
    });
    const canopyEave = g + 3.25;
    const canopyDepth = 3.4;
    const canopyW = 9.8;
    roofParts.push({
      geom: hippedRoofGeom(canopyW, canopyDepth, 1.38, 0.42),
      pos: onEdge(centerEdge, 0, canopyEave + 0.02, canopyDepth / 2 + 0.1),
      rotY: centerEdge.rotY,
    });
    // Timber fascia beam & tie beam
    pushOnEdge(timber, centerEdge, 0, canopyEave - 0.12, canopyDepth / 2 + 0.1, canopyW + 0.3, 0.24, canopyDepth + 0.26);
    pushOnEdge(timber, centerEdge, 0, canopyEave - 0.3, canopyDepth - 0.2, canopyW - 0.4, 0.16, 0.22);

    for (const sx of [-4.2, -1.65, 1.65, 4.2]) {
      const [px, , pz] = onEdge(centerEdge, sx, 0, canopyDepth - 0.2);
      const py = campus.heightAt(px, pz) - 0.25;
      const pierTop = Math.max(py + 0.9, g + 1.38);
      const pierH = pierTop - py;
      pushOnEdge(brick, centerEdge, sx, py + pierH / 2, canopyDepth - 0.2, 0.58, pierH, 0.58);
      pushOnEdge(stone, centerEdge, sx, pierTop + 0.07, canopyDepth - 0.2, 0.68, 0.14, 0.68);
      const postBot = pierTop + 0.14;
      const postH = Math.max(0.5, canopyEave - 0.22 - postBot);
      pushOnEdge(timber, centerEdge, sx, postBot + postH / 2, canopyDepth - 0.2, 0.22, postH, 0.22);
      // Angled timber knee brackets (left/right along fascia + back toward wall)
      const brLen = 0.68;
      const brOff = brLen * 0.35;
      const brY = canopyEave - 0.26 - brOff;
      if (sx > -4.0) {
        timber.push({
          pos: onEdge(centerEdge, sx - brOff, brY, canopyDepth - 0.2),
          size: [0.13, brLen, 0.14],
          rot: facadeRot(centerEdge.rotY, 0, Math.PI / 4),
        });
      }
      if (sx < 4.0) {
        timber.push({
          pos: onEdge(centerEdge, sx + brOff, brY, canopyDepth - 0.2),
          size: [0.13, brLen, 0.14],
          rot: facadeRot(centerEdge.rotY, 0, -Math.PI / 4),
        });
      }
      timber.push({
        pos: onEdge(centerEdge, sx, brY, canopyDepth - 0.2 - brOff),
        size: [0.13, brLen, 0.14],
        rot: facadeRot(centerEdge.rotY, -Math.PI / 4, 0),
      });
    }

    // Circular bronze-rimmed clock on center gable peak (pure geometry, no text)
    const clockY = centerEave + 2.55;
    const clockOut = 0.2;
    const clockPos = onEdge(centerEdge, 0, clockY, clockOut);
    const hands: BoxItem[] = [];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const major = i % 3 === 0;
      const r = major ? 0.8 : 0.85;
      hands.push({
        pos: onEdge(centerEdge, Math.sin(a) * r, clockY + Math.cos(a) * r, clockOut + 0.12),
        size: [major ? 0.075 : 0.045, major ? 0.24 : 0.14, 0.02],
        rot: facadeRot(centerEdge.rotY, 0, -a),
      });
    }
    // Hour & minute hands (~10:10)
    hands.push({
      pos: onEdge(centerEdge, -0.2, clockY + 0.12, clockOut + 0.14),
      size: [0.085, 0.52, 0.025],
      rot: facadeRot(centerEdge.rotY, 0, Math.PI / 3),
    });
    hands.push({
      pos: onEdge(centerEdge, 0.28, clockY + 0.16, clockOut + 0.155),
      size: [0.065, 0.72, 0.025],
      rot: facadeRot(centerEdge.rotY, 0, -Math.PI / 3),
    });

    // 5 square louvered ridge cupolas along the main E-W spine (exact ridge at inDist ≈ 16.05 m)
    const cupolaOffsets = [-46, -24, 0, 24, 46];
    const cupolaList = cupolaOffsets.map((s) => {
      const isCenter = s === 0;
      const yBase = isCenter ? centerRidge - 0.6 : wingRidge - 0.65;
      const inDist = isCenter ? 10.2 : 16.05;
      const scale = isCenter ? 1.18 : 1.0;
      const pos = onEdge(centerEdge, s, yBase, -inDist);
      const r = centerEdge.rotY;
      // Stepped skirt, stucco shaft, corner timber posts, louvered vents & eave cornice in BoxBatch
      slate.push({ pos: [pos[0], pos[1] + 0.18 * scale, pos[2]], size: [2.25 * scale, 0.45 * scale, 2.25 * scale], rot: [0, r, 0] });
      stucco.push({ pos: [pos[0], pos[1] + 1.05 * scale, pos[2]], size: [1.9 * scale, 1.55 * scale, 1.9 * scale], rot: [0, r, 0] });
      // Dark louvered vent recesses + 3 crisp horizontal slats per face
      recess.push({ pos: [pos[0], pos[1] + 1.12 * scale, pos[2]], size: [1.96 * scale, 0.78 * scale, 1.08 * scale], rot: [0, r, 0] });
      recess.push({ pos: [pos[0], pos[1] + 1.12 * scale, pos[2]], size: [1.08 * scale, 0.78 * scale, 1.96 * scale], rot: [0, r, 0] });
      for (const dy of [-0.22, 0, 0.22]) {
        timber.push({ pos: [pos[0], pos[1] + (1.12 + dy) * scale, pos[2]], size: [2.02 * scale, 0.08 * scale, 1.14 * scale], rot: [0, r, 0] });
        timber.push({ pos: [pos[0], pos[1] + (1.12 + dy) * scale, pos[2]], size: [1.14 * scale, 0.08 * scale, 2.02 * scale], rot: [0, r, 0] });
      }
      // Corner timber posts
      for (const cx of [-0.88, 0.88]) {
        for (const cz of [-0.88, 0.88]) {
          timber.push({
            pos: onEdge(centerEdge, s + cx * scale, yBase + 1.05 * scale, -inDist + cz * scale),
            size: [0.18 * scale, 1.55 * scale, 0.18 * scale],
            rot: [0, r, 0],
          });
        }
      }
      // Flared cornice beneath pyramid roof
      timber.push({ pos: [pos[0], pos[1] + 1.88 * scale, pos[2]], size: [2.3 * scale, 0.22 * scale, 2.3 * scale], rot: [0, r, 0] });
      return { pos, rotY: r, scale };
    });

    // 4 tall brick chimneys with corbeled caps along the ridge
    for (const s of [-56, -14, 14, 56]) {
      const p = onEdge(centerEdge, s, wingRidge + 0.5, -16.05);
      brick.push({ pos: p, size: [1.22, 3.6, 1.22], rot: [0, centerEdge.rotY, 0] });
      pushChimneyCrown(brick, stone, slate, p[0], p[1] + 1.8, p[2], 1.22, 1.22, centerEdge.rotY);
    }

    const mergedRoofGeom = mergeGeoms(roofParts);
    const mergedTriGeom = mergeGeoms(triParts);
    const cupolaRoofGeom = new THREE.ConeGeometry(1.75, 2.25, 4);
    const cupolaFinialGeom = new THREE.CylinderGeometry(0.025, 0.055, 0.85, 6);
    const clockRimGeom = new THREE.CylinderGeometry(1.22, 1.22, 0.16, 24);
    const clockFaceGeom = new THREE.CylinderGeometry(1.04, 1.04, 0.04, 24);
    const clockBossGeom = new THREE.CylinderGeometry(0.09, 0.09, 0.08, 12);

    const disp: THREE.BufferGeometry[] = [
      cupolaRoofGeom,
      cupolaFinialGeom,
      clockRimGeom,
      clockFaceGeom,
      clockBossGeom,
    ];
    if (mergedRoofGeom) disp.push(mergedRoofGeom);
    if (mergedTriGeom) disp.push(mergedTriGeom);

    return {
      mats: { stuccoMat, brickMat, stoneMat, timberMat, slateMat, recessMat, winGlass, bronzeMat, clockFaceMat, handMat, wingEave },
      batches: { brick, stone, timber, stucco, slate, recess, glass, hands },
      mergedRoof: mergedRoofGeom,
      mergedTri: mergedTriGeom,
      cupolas: cupolaList,
      clock: { pos: clockPos, rotY: centerEdge.rotY },
      geoms: { cupolaRoofGeom, cupolaFinialGeom, clockRimGeom, clockFaceGeom, clockBossGeom },
      disposables: disp,
    };
  }, [b, campus]);

  useDisposeGeometries(disposables);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={mats.wingEave} wall={mats.stuccoMat} roof={mats.slateMat} />
      <BoxBatch items={batches.brick} material={mats.brickMat} />
      <BoxBatch items={batches.stone} material={mats.stoneMat} />
      <BoxBatch items={batches.stucco} material={mats.stuccoMat} />
      <BoxBatch items={batches.timber} material={mats.timberMat} />
      <BoxBatch items={batches.slate} material={mats.slateMat} />
      <BoxBatch items={batches.hands} material={mats.handMat} castShadow={false} />
      <BoxBatch items={batches.recess} material={mats.recessMat} castShadow={false} />
      <BoxBatch items={batches.glass} material={mats.winGlass} castShadow={false} />
      {mergedRoof && <mesh geometry={mergedRoof} material={mats.slateMat} castShadow receiveShadow />}
      {mergedTri && <mesh geometry={mergedTri} material={mats.stuccoMat} castShadow receiveShadow />}
      {/* Center gable circular bronze-rimmed clock (pure geometry, no text) */}
      <group position={clock.pos} rotation={[0, clock.rotY, 0]}>
        <mesh geometry={geoms.clockRimGeom} rotation={[Math.PI / 2, 0, 0]} material={mats.bronzeMat} castShadow />
        <mesh geometry={geoms.clockFaceGeom} position={[0, 0, 0.09]} rotation={[Math.PI / 2, 0, 0]} material={mats.clockFaceMat} />
        <mesh geometry={geoms.clockBossGeom} position={[0, 0, 0.15]} rotation={[Math.PI / 2, 0, 0]} material={mats.bronzeMat} />
      </group>
      {/* Shared pointed roofs & finials for the 5 ridge cupolas */}
      {cupolas.map((c, i) => (
        <group key={i} position={c.pos} rotation={[0, c.rotY, 0]} scale={[c.scale, c.scale, c.scale]}>
          <mesh geometry={geoms.cupolaRoofGeom} position={[0, 3.05, 0]} rotation={[0, Math.PI / 4, 0]} material={mats.slateMat} castShadow />
          <mesh geometry={geoms.cupolaFinialGeom} position={[0, 4.48, 0]} material={mats.bronzeMat} />
        </group>
      ))}
    </group>
  );
}

/* -------------------------------------------------------------------------- */
/*  2. Henry C. Foley Hall — Hybrid Modern + 1898 Whitney Gym                 */
/* -------------------------------------------------------------------------- */

/** Henry C. Foley Hall (formerly Midge Karr) — hybrid N/E modern brick + S 1898 shingled Whitney Gym. */
export function FoleyHall({ b, campus }: BuildingProps) {
  const { mats, batches, modernPts, gymPts, mergedRoof, mergedTri, finials, neDrum, finialGeom, disposables } =
    useMemo(() => {
      const g = b.top - b.height;
      const modTop = g + 7.6;
      const gymEave = g + 6.0;
      const gymRidge = g + 10.2;

      const brickMat = wallMat("brick", "#B4A999", 0.5);
      const stoneMat = wallMat("flat", "#D0C7B8", 1, 0.88);
      const bronzeMat = wallMat("flat", "#38322D", 1, 0.48, 0.45);
      const flatRoofMat = wallMat("flat", "#444A52", 1, 0.92);
      const shingleMat = wallMat("siding", "#4E3A2E", 0.65);
      const fieldstoneMat = wallMat("fieldstone", "#877D6E", 0.5);
      const gableStuccoMat = wallMat("stucco", "#B8A68E", 0.5);
      const slateMat = wallMat("flat", "#4A525B", 1, 0.88);
      const whiteMat = wallMat("flat", "#ECE8DF", 1, 0.84);
      const recessMat = wallMat("flat", "#20252A", 1, 0.94);
      const rtuMat = wallMat("flat", "#BAC0C5", 1, 0.55, 0.3);
      const darkGlass = glassMat("#2A3634", 0.16, 0.5);

      const bronze: BoxItem[] = [];
      const stone: BoxItem[] = [];
      const glass: BoxItem[] = [];
      const recess: BoxItem[] = [];
      const fieldstone: BoxItem[] = [];
      const white: BoxItem[] = [];
      const rtu: BoxItem[] = [];
      const slate: BoxItem[] = [];
      const roofParts: MergePart[] = [];
      const triParts: MergePart[] = [];

      // Split exact 16-pt OSM footprint cleanly into N/E modern wing (7.6 m) & S historic Whitney Gym (6.0 m eave)
      let modPoly: XZ[] = b.pts;
      let gymPoly: XZ[] | null = null;
      if (b.pts.length === 16) {
        const splitPt = intersectLinesXZ(b.pts[2], b.pts[3], b.pts[7], b.pts[8]);
        const e7Len = Math.hypot(b.pts[8][0] - b.pts[7][0], b.pts[8][1] - b.pts[7][1]) || 1;
        const e7ux = (b.pts[8][0] - b.pts[7][0]) / e7Len;
        const e7uz = (b.pts[8][1] - b.pts[7][1]) / e7Len;
        const e3Len = Math.hypot(b.pts[3][0] - b.pts[4][0], b.pts[3][1] - b.pts[4][1]) || 1;
        const e3ux = (b.pts[3][0] - b.pts[4][0]) / e3Len;
        const e3uz = (b.pts[3][1] - b.pts[4][1]) / e3Len;
        // Pull modern seam 3 cm north so there is no coplanar overlap against the gym wall
        const modSplit: XZ = [splitPt[0] - e7ux * 0.03, splitPt[1] - e7uz * 0.03];
        const modP3: XZ = [b.pts[3][0] - e3ux * 0.03, b.pts[3][1] - e3uz * 0.03];
        modPoly = [modP3, b.pts[4], b.pts[5], b.pts[6], b.pts[7], modSplit];
        gymPoly = [
          b.pts[0],
          b.pts[1],
          b.pts[2],
          b.pts[3],
          splitPt,
          b.pts[8],
          b.pts[9],
          b.pts[10],
          b.pts[11],
          b.pts[12],
          b.pts[13],
          b.pts[14],
          b.pts[15],
        ];
      }

      const modEdges = polygonEdges(modPoly);
      const isInternalModEdge = (e: BuildingEdge) => e.bearing > 140 && e.bearing < 210 && e.mid[1] > 770;
      const extModEdges = modEdges.filter((e) => !isInternalModEdge(e));

      // Wing A: Modern N & E tan-taupe brick with stone base, crisp bronze coping & ribbon windows
      pushPlinth(stone, stone, extModEdges, b.base - 1, g + 0.55, 0.16, 0.03);
      pushPerimeterBand(bronze, modEdges, modTop - 0.08, 0.26, 0.36, 0.06);
      pushPerimeterBand(stone, extModEdges, modTop - 0.24, 0.1, 0.26, 0.04);

      const eastModEdge = edgeFacing(extModEdges, 86, 25);
      for (const e of extModEdges) {
        if (e.len < 6) continue;
        // Horizontal bronze spandrel stringcourse
        pushEdgeBand(bronze, e, g + 3.68, 0.2, 0.16, 0.06);
        const rw = e.len - 2.8;
        if (rw <= 2) continue;

        for (const ry of [g + 2.05, g + 5.35]) {
          // On east modern edge lower level, leave a recessed opening for the glazed entry
          if (e === eastModEdge && ry < g + 3.0) {
            const entryS = e.len * 0.2;
            const entryW = 6.2;
            const leftW = rw / 2 + entryS - entryW / 2 - 0.4;
            const rightW = rw / 2 - entryS - entryW / 2 - 0.4;
            for (const [segS, segW] of [
              [-rw / 2 + leftW / 2, leftW],
              [rw / 2 - rightW / 2, rightW],
            ] as [number, number][]) {
              if (segW < 1.5) continue;
              pushOnEdge(bronze, e, segS, ry, 0.04, segW, 1.95, 0.08);
              pushOnEdge(glass, e, segS, ry, 0.08, segW - 0.18, 1.75, 0.03);
              pushOnEdge(stone, e, segS, ry - 1.02, 0.13, segW + 0.16, 0.14, 0.2);
              const nMul = Math.max(1, Math.floor(segW / 1.8));
              for (let i = 1; i < nMul; i++) {
                pushOnEdge(bronze, e, segS - segW / 2 + i * (segW / nMul), ry, 0.11, 0.08, 1.85, 0.08);
              }
            }
            continue;
          }
          pushOnEdge(bronze, e, 0, ry, 0.04, rw, 1.95, 0.08);
          pushOnEdge(glass, e, 0, ry, 0.08, rw - 0.18, 1.75, 0.03);
          pushOnEdge(stone, e, 0, ry - 1.02, 0.13, rw + 0.16, 0.14, 0.2);
          pushOnEdge(stone, e, 0, ry + 1.01, 0.1, rw + 0.1, 0.09, 0.14);
          const nMul = Math.floor(rw / 1.8);
          for (let i = 1; i < nMul; i++) {
            const s = -rw / 2 + i * (rw / nMul);
            pushOnEdge(bronze, e, s, ry, 0.11, 0.08, 1.85, 0.08);
          }
        }
      }

      // Recessed glazed modern entrance + cantilevered bronze canopy on East modern edge
      if (eastModEdge) {
        const es = eastModEdge.len * 0.2;
        const eg = sampleGround(campus, eastModEdge, es, 0.5);
        pushOnEdge(bronze, eastModEdge, es, g + 3.45, 1.45, 7.6, 0.32, 2.9);
        pushOnEdge(stone, eastModEdge, es, g + 3.63, 1.45, 7.72, 0.08, 3.0);
        pushDoor(recess, glass, bronze, eastModEdge, es, eg, 5.4, 3.05, {
          double: true,
          sidelights: true,
          transom: true,
          step: stone,
          stepBottom: eg - 0.6,
        });
      }

      // Rounded NE accent drum with bronze mullions
      const drumPos: [number, number, number] = [780.0, g + 3.8, 742.0];
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        for (const dy of [-1.6, 1.6]) {
          bronze.push({
            pos: [drumPos[0] + Math.sin(a) * 4.3, drumPos[1] + dy, drumPos[2] + Math.cos(a) * 4.3],
            size: [0.09, 1.82, 0.09],
            rot: [0, a, 0],
          });
        }
      }

      // 3 RTUs on flat modern roof with curbs & dark louvers
      for (const [rx, rz] of [
        [773, 748],
        [775, 761],
        [780.5, 769],
      ]) {
        rtu.push({ pos: [rx, modTop + 0.72, rz], size: [3.2, 1.35, 2.2] });
        bronze.push({ pos: [rx, modTop + 0.08, rz], size: [3.35, 0.16, 2.35] });
        recess.push({ pos: [rx, modTop + 0.72, rz], size: [3.26, 0.55, 1.4] });
      }

      // Wing B: South historic 1898 Whitney Gym
      const allEdges = polygonEdges(gymPoly ?? b.pts);
      const isInternalGymEdge = (e: BuildingEdge) => (e.bearing > 320 || e.bearing < 35) && e.mid[0] > 775.5 && e.mid[1] < 778;
      const extGymEdges = allEdges.filter((e) => !isInternalGymEdge(e));
      const southEdge = edgeFacing(extGymEdges, 176, 25) ?? allEdges[0];
      const gymRotY = southEdge.rotY;

      // Fieldstone base plinth + crisp stone water table around entire historic gym
      pushPlinth(fieldstone, stone, extGymEdges, b.base - 1, g + 1.65, 0.24, 0.04);
      pushPerimeterBand(white, extGymEdges, gymEave - 0.12, 0.24, 0.34, 0.09);

      // Compute gym main rectangle center aligned with exact OSM footprint (pt2..splitPt × pt2..pt8)
      const sn: [number, number] = [Math.sin(gymRotY), Math.cos(gymRotY)];
      const sr: [number, number] = [sn[1], -sn[0]];
      const gymCenter: [number, number] = [765.05, 784.59];
      const gymW = 43.6;
      const gymD = 13.65;

      // Main steep overhanging slate gable roof on historic Whitney Gym
      roofParts.push({
        geom: gableShellGeom(gymD, gymW + 1.2, gymRidge - gymEave, "x", 0.65, 0.24),
        pos: [gymCenter[0], gymEave + 0.02, gymCenter[1]],
        rotY: gymRotY,
      });

      // East & West gable-end triangles with crisp white bargeboards
      for (const dir of [-1, 1]) {
        const endRot = gymRotY + (dir > 0 ? Math.PI / 2 : -Math.PI / 2);
        const ex = gymCenter[0] + sr[0] * (dir * (gymW / 2));
        const ez = gymCenter[1] + sr[1] * (dir * (gymW / 2));
        const enx = Math.sin(endRot);
        const enz = Math.cos(endRot);
        const synth: BuildingEdge = {
          i: 0,
          a: [ex, ez],
          b: [ex, ez],
          mid: [ex, ez],
          len: gymD,
          u: [0, 0],
          n: [enx, enz],
          right: [enz, -enx],
          rotY: endRot,
          bearing: 0,
        };
        triParts.push({
          geom: gableTriangleGeom(gymD + 0.04, gymRidge - gymEave + 0.04),
          pos: [ex + enx * 0.06, gymEave - 0.02, ez + enz * 0.06],
          rotY: endRot,
        });
        pushBargeboards(white, synth, 0, gymEave + 0.02, 0.56, gymD, gymRidge - gymEave, 0.65, 0.18, 0.2);
      }

      // Pitched shed/hip roof over the projecting south center bay (e10, ~15.1 × 4.5 m)
      const projSouth = extGymEdges.find((e) => e.bearing > 145 && e.bearing < 205 && e.mid[1] > 794);
      if (projSouth) {
        roofParts.push({
          geom: hippedRoofGeom(projSouth.len + 0.2, 5.2, 2.1, 0.45),
          pos: onEdge(projSouth, 0, gymEave + 0.02, -2.5),
          rotY: gymRotY,
        });
      }

      // 3 crisp white-trimmed cross-gables facing south (with bargeboards & finials)
      const atGymS = (s: number, y: number, out: number): [number, number, number] => [
        gymCenter[0] + sr[0] * s + sn[0] * (gymD / 2 + out),
        y,
        gymCenter[1] + sr[1] * s + sn[1] * (gymD / 2 + out),
      ];
      const synthGymS: BuildingEdge = {
        i: 0,
        a: [gymCenter[0], gymCenter[1]],
        b: [gymCenter[0], gymCenter[1]],
        mid: [gymCenter[0] + sn[0] * (gymD / 2), gymCenter[1] + sn[1] * (gymD / 2)],
        len: gymW,
        u: sr,
        n: sn,
        right: sr,
        rotY: gymRotY,
        bearing: 176,
      };

      // 3 cross-gables centered over the real OSM west, projecting center, and east south bays
      const finialList: [number, number, number][] = [];
      for (const s of [-16.2, -3.7, 12.8]) {
        const isCenter = Math.abs(s + 3.7) < 0.5;
        const span = isCenter ? 6.8 : 5.6;
        const rise = isCenter ? 3.85 : 3.4;
        const depth = isCenter ? 10.6 : 7.0;
        const triOut = isCenter && projSouth ? 4.56 : 0.08;
        addCrossGableParts(roofParts, triParts, white, synthGymS, s, gymEave, span, depth, rise, {
          triOut,
          ovEave: 0.42,
          ovRake: 0.46,
          thick: 0.2,
        });
        finialList.push(atGymS(s, gymEave + rise + 0.65, triOut + 0.36));
        pushFramedWindow(recess, glass, white, synthGymS, s, gymEave + 1.22, isCenter ? 2.1 : 1.7, 1.5, {
          outBase: triOut + 0.02,
          panesX: isCenter ? 3 : 2,
          panesY: 2,
        });
      }

      // Tall multi-pane windows with crisp white trim on all exterior historic gym faces
      for (const e of extGymEdges) {
        if (e.len < 4.5) continue;
        const n = Math.max(1, Math.floor((e.len - 2.6) / 3.9));
        for (let i = 0; i < n; i++) {
          const s = -((n - 1) * 3.9) / 2 + i * 3.9;
          const isCenterEntry = e === projSouth && Math.abs(s) < 2.2;
          if (!isCenterEntry) {
            pushFramedWindow(recess, glass, white, e, s, g + 2.45, 1.25, 1.65, { panesX: 2, panesY: 3 });
          }
          pushFramedWindow(recess, glass, white, e, s, g + 4.55, 1.25, 1.55, { panesX: 2, panesY: 2 });
        }
      }

      // White-post covered south porch with hipped slate roof, fascia, railing & steps
      const porchEdge = projSouth ?? southEdge;
      const porchW = Math.min(porchEdge.len - 0.8, 13.8);
      const porchD = 2.8;
      const porchEave = g + 3.05;
      const egPorch = sampleGround(campus, porchEdge, 0, 0.4);
      pushDoor(recess, glass, white, porchEdge, 0, egPorch, 2.2, 2.55, {
        double: true,
        transom: true,
        header: true,
        step: stone,
        stepBottom: egPorch - 0.5,
      });
      // Porch fascia & hipped slate roof
      pushOnEdge(white, porchEdge, 0, porchEave - 0.12, porchD / 2, porchW + 0.15, 0.24, porchD + 0.1);
      roofParts.push({
        geom: hippedRoofGeom(porchW, porchD, 0.9, 0.34),
        pos: onEdge(porchEdge, 0, porchEave + 0.02, porchD / 2),
        rotY: porchEdge.rotY,
      });
      // Porch deck embedded into terrain
      const deckBot = Math.min(b.base - 0.5, egPorch - 0.6);
      const deckTop = egPorch - 0.04;
      pushOnEdge(stone, porchEdge, 0, (deckBot + deckTop) / 2, porchD / 2, porchW + 0.2, Math.max(0.25, deckTop - deckBot), porchD + 0.2);
      const cols = 6;
      for (let i = 0; i < cols; i++) {
        const sx = -porchW / 2 + 0.25 + (i * (porchW - 0.5)) / (cols - 1);
        const ch = Math.max(0.8, porchEave - 0.22 - deckTop);
        pushOnEdge(white, porchEdge, sx, deckTop + ch / 2, porchD - 0.18, 0.2, ch, 0.2);
        pushOnEdge(white, porchEdge, sx, deckTop + 0.12, porchD - 0.18, 0.3, 0.24, 0.3);
        pushOnEdge(white, porchEdge, sx, porchEave - 0.28, porchD - 0.18, 0.28, 0.12, 0.28);
      }
      // Simple porch balustrade rail flanking the center steps
      const railSpan = (porchW - 3.2) / 2;
      if (railSpan > 1.0) {
        for (const dir of [-1, 1]) {
          const rs = dir * (1.6 + railSpan / 2);
          pushOnEdge(white, porchEdge, rs, deckTop + 0.88, porchD - 0.18, railSpan, 0.09, 0.1);
          pushOnEdge(white, porchEdge, rs, deckTop + 0.18, porchD - 0.18, railSpan, 0.08, 0.08);
        }
      }

      // Tall fieldstone exterior chimney on west end of Wing B with shoulder & cap
      const chimPos: [number, number, number] = [
        gymCenter[0] - sr[0] * (gymW / 2 + 0.55),
        g + 5.7,
        gymCenter[1] - sr[1] * (gymW / 2 + 0.55),
      ];
      fieldstone.push({ pos: [chimPos[0], g + 2.8, chimPos[2]], size: [1.55, 6.2, 2.25], rot: [0, gymRotY, 0] });
      fieldstone.push({ pos: chimPos, size: [1.25, 11.4, 1.55], rot: [0, gymRotY, 0] });
      pushChimneyCrown(fieldstone, stone, slate, chimPos[0], chimPos[1] + 5.7, chimPos[2], 1.25, 1.55, gymRotY);

      const mergedRoofGeom = mergeGeoms(roofParts);
      const mergedTriGeom = mergeGeoms(triParts);
      const fGeom = new THREE.ConeGeometry(0.14, 1.15, 6);
      const disp: THREE.BufferGeometry[] = [fGeom];
      if (mergedRoofGeom) disp.push(mergedRoofGeom);
      if (mergedTriGeom) disp.push(mergedTriGeom);

      return {
        mats: {
          brickMat,
          stoneMat,
          bronzeMat,
          flatRoofMat,
          shingleMat,
          fieldstoneMat,
          gableStuccoMat,
          slateMat,
          whiteMat,
          recessMat,
          rtuMat,
          darkGlass,
          modTop,
          gymEave,
        },
        batches: { bronze, stone, glass, recess, fieldstone, white, rtu, slate },
        modernPts: modPoly,
        gymPts: gymPoly,
        mergedRoof: mergedRoofGeom,
        mergedTri: mergedTriGeom,
        finials: finialList,
        neDrum: drumPos,
        finialGeom: fGeom,
        disposables: disp,
      };
    }, [b, campus]);

  useDisposeGeometries(disposables);

  return (
    <group>
      <FootprintMass pts={modernPts} y0={b.base - 1} y1={mats.modTop} wall={mats.brickMat} roof={mats.flatRoofMat} />
      {gymPts && (
        <FootprintMass pts={gymPts} y0={b.base - 1} y1={mats.gymEave} wall={mats.shingleMat} roof={mats.slateMat} />
      )}
      <BoxBatch items={batches.bronze} material={mats.bronzeMat} />
      <BoxBatch items={batches.stone} material={mats.stoneMat} />
      <BoxBatch items={batches.fieldstone} material={mats.fieldstoneMat} />
      <BoxBatch items={batches.white} material={mats.whiteMat} />
      <BoxBatch items={batches.slate} material={mats.slateMat} />
      <BoxBatch items={batches.rtu} material={mats.rtuMat} />
      <BoxBatch items={batches.recess} material={mats.recessMat} castShadow={false} />
      <BoxBatch items={batches.glass} material={mats.darkGlass} castShadow={false} />
      {/* Rounded NE modern drum */}
      <group position={neDrum}>
        <mesh material={mats.brickMat} castShadow receiveShadow>
          <cylinderGeometry args={[4.2, 4.2, 7.6, 20]} />
        </mesh>
        <mesh position={[0, -1.6, 0]} material={mats.darkGlass}>
          <cylinderGeometry args={[4.27, 4.27, 1.8, 20]} />
        </mesh>
        <mesh position={[0, -2.56, 0]} material={mats.stoneMat}>
          <cylinderGeometry args={[4.34, 4.34, 0.14, 20]} />
        </mesh>
        <mesh position={[0, 1.6, 0]} material={mats.darkGlass}>
          <cylinderGeometry args={[4.27, 4.27, 1.8, 20]} />
        </mesh>
        <mesh position={[0, 0.64, 0]} material={mats.stoneMat}>
          <cylinderGeometry args={[4.34, 4.34, 0.14, 20]} />
        </mesh>
        <mesh position={[0, 3.78, 0]} material={mats.bronzeMat}>
          <cylinderGeometry args={[4.36, 4.36, 0.24, 20]} />
        </mesh>
      </group>
      {mergedRoof && <mesh geometry={mergedRoof} material={mats.slateMat} castShadow receiveShadow />}
      {mergedTri && <mesh geometry={mergedTri} material={mats.gableStuccoMat} castShadow receiveShadow />}
      {finials.map((pos, i) => (
        <mesh key={i} position={pos} geometry={finialGeom} material={mats.whiteMat} />
      ))}
    </group>
  );
}

/* -------------------------------------------------------------------------- */
/*  3. Sculpture Studio                                                       */
/* -------------------------------------------------------------------------- */

/** Sculpture Studio — barn-red clapboard & weathered red gable roof over tall concrete foundation. */
export function SculptureStudio({ b, campus }: BuildingProps) {
  const { mats, batches, mergedRoof, mergedTri, disposables } = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const frame = obbFrame(b);
    const g = b.top - b.height;
    const eaveY = g + 4.45;
    const rise = Math.max(2.6, b.height - 4.45);

    const wall = wallMat("siding", "#964439", 0.62);
    const roof = wallMat("flat", "#7E3E36", 1, 0.9);
    const found = wallMat("flat", "#ADA494", 1, 0.92);
    const stone = wallMat("flat", "#C8C0B0", 1, 0.88);
    const trim = wallMat("flat", "#ECE7DC", 1, 0.84);
    const dark = wallMat("flat", "#3D4248", 1, 0.62, 0.35);
    const winGlass = glassMat("#28343E", 0.18, 0.44);

    const foundItems: BoxItem[] = [];
    const stoneItems: BoxItem[] = [];
    const trimItems: BoxItem[] = [];
    const darkItems: BoxItem[] = [];
    const glassItems: BoxItem[] = [];
    const wallItems: BoxItem[] = [];
    const roofParts: MergePart[] = [];
    const triParts: MergePart[] = [];

    pushPlinth(foundItems, stoneItems, edges, b.base - 1, g + 1.65, 0.26, 0.05);
    pushPerimeterBand(trimItems, edges, eaveY - 0.11, 0.22, 0.34, 0.09);

    // Crisp cream corner boards
    for (const e of edges) {
      for (const dir of [-1, 1]) {
        const s = dir * (e.len / 2 - 0.09);
        pushOnEdge(trimItems, e, s, (g + 1.7 + eaveY) / 2, 0.06, 0.2, eaveY - g - 1.7, 0.1);
      }
    }

    const neEdge = edgeFacing(edges, 48, 30) ?? edges[0];
    const swEdge = edgeFacing(edges, 228, 30);
    const seEdge = edgeFacing(edges, 138, 30);
    const nwEdge = edgeFacing(edges, 318, 30);

    for (const s of [-10.2, -3.5, 3.5, 10.2]) {
      if (swEdge) {
        pushFramedWindow(darkItems, glassItems, trimItems, swEdge, s, g + 3.0, 1.55, 1.4, {
          mullions: darkItems,
          sill: stoneItems,
          panesX: 3,
          panesY: 2,
          header: true,
        });
      }
    }
    for (const s of [-9.8, 9.8]) {
      pushFramedWindow(darkItems, glassItems, trimItems, neEdge, s, g + 3.0, 1.55, 1.4, {
        mullions: darkItems,
        sill: stoneItems,
        panesX: 3,
        panesY: 2,
        header: true,
      });
    }
    for (const endE of [seEdge, nwEdge]) {
      if (!endE) continue;
      for (const s of [-2.4, 2.4]) {
        pushFramedWindow(darkItems, glassItems, trimItems, endE, s, g + 3.0, 1.25, 1.35, {
          mullions: darkItems,
          sill: stoneItems,
          panesX: 2,
          panesY: 2,
        });
      }
      // Upper gable loft window
      pushFramedWindow(darkItems, glassItems, trimItems, endE, 0, eaveY + rise * 0.42, 1.15, 1.05, {
        mullions: darkItems,
        outBase: 0.04,
        panesX: 2,
        panesY: 2,
      });
    }

    // Shallow NE cross-gable entry with recessed double studio doors & steps
    const eg = sampleGround(campus, neEdge, 0, 0.6);
    pushOnEdge(wallItems, neEdge, 0, (b.base - 0.5 + eaveY) / 2, 0.42, 4.2, Math.max(2.6, eaveY - b.base + 0.5), 0.86);
    pushOnEdge(trimItems, neEdge, 0, eaveY - 0.11, 0.86, 4.36, 0.2, 0.18);
    pushDoor(darkItems, glassItems, trimItems, neEdge, 0, eg, 2.25, 2.55, {
      outBase: 0.85,
      double: true,
      transom: true,
      header: true,
      step: stoneItems,
      stepBottom: eg - 0.6,
    });
    addCrossGableParts(roofParts, triParts, trimItems, neEdge, 0, eaveY - 0.04, 4.3, 2.2, 1.85, {
      triOut: 0.88,
      ovEave: 0.35,
      ovRake: 0.42,
      thick: 0.18,
    });

    // Main overhanging gable roof & gable-end infill triangles
    const mainRect = { x0: -b.obb.length / 2, x1: b.obb.length / 2, z0: -b.obb.width / 2, z1: b.obb.width / 2 };
    addRectGableEnds(roofParts, triParts, trimItems, frame, mainRect, eaveY, rise, 0.62, 0.52, 0.22);

    // Simple metal studio flue chimney on ridge
    const [cx, cz] = frame.toWorld(6.5, 0);
    darkItems.push({ pos: [cx, eaveY + rise + 0.65, cz], size: [0.55, 1.6, 0.55], rot: [0, frame.rotY, 0] });
    darkItems.push({ pos: [cx, eaveY + rise + 1.5, cz], size: [0.78, 0.14, 0.78], rot: [0, frame.rotY, 0] });

    const mergedRoofGeom = mergeGeoms(roofParts);
    const mergedTriGeom = mergeGeoms(triParts);
    const disp: THREE.BufferGeometry[] = [];
    if (mergedRoofGeom) disp.push(mergedRoofGeom);
    if (mergedTriGeom) disp.push(mergedTriGeom);

    return {
      mats: { wall, roof, found, stone, trim, dark, winGlass, eaveY },
      batches: { foundItems, stoneItems, trimItems, darkItems, glassItems, wallItems },
      mergedRoof: mergedRoofGeom,
      mergedTri: mergedTriGeom,
      disposables: disp,
    };
  }, [b, campus]);

  useDisposeGeometries(disposables);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={mats.eaveY} wall={mats.wall} roof={mats.roof} />
      <BoxBatch items={batches.foundItems} material={mats.found} />
      <BoxBatch items={batches.stoneItems} material={mats.stone} />
      <BoxBatch items={batches.wallItems} material={mats.wall} />
      <BoxBatch items={batches.trimItems} material={mats.trim} />
      <BoxBatch items={batches.darkItems} material={mats.dark} />
      <BoxBatch items={batches.glassItems} material={mats.winGlass} castShadow={false} />
      {mergedRoof && <mesh geometry={mergedRoof} material={mats.roof} castShadow receiveShadow />}
      {mergedTri && <mesh geometry={mergedTri} material={mats.wall} castShadow receiveShadow />}
    </group>
  );
}

/* -------------------------------------------------------------------------- */
/*  4. Stables Cottage — 1898 Tudor Revival                                   */
/* -------------------------------------------------------------------------- */

/** Unnamed 1898 Tudor Revival Whitney Stables Cottage (osm-way-615951720). */
export function StablesCottage({ b, campus }: BuildingProps) {
  const { mats, batches, mergedRoof, mergedTri, potGeom, potPos, disposables } = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const frame = obbFrame(b);
    const g = b.top - b.height;
    const eaveY = g + 4.85;

    const stucco = wallMat("stucco", "#E4DAC6", 0.5);
    const brick = wallMat("brick", "#824235", 0.5);
    const stone = wallMat("flat", "#D5CCB9", 1, 0.88);
    const timber = wallMat("flat", "#3B2B22", 1, 0.9);
    const slate = wallMat("flat", "#4F5A66", 1, 0.88);
    const recess = wallMat("flat", "#21262C", 1, 0.94);
    const terra = wallMat("flat", "#B56D52", 1, 0.86);
    const winGlass = glassMat("#2A3844", 0.18, 0.45);

    const brickItems: BoxItem[] = [];
    const stoneItems: BoxItem[] = [];
    const timberItems: BoxItem[] = [];
    const recessItems: BoxItem[] = [];
    const glassItems: BoxItem[] = [];
    const slateItems: BoxItem[] = [];
    const roofParts: MergePart[] = [];
    const triParts: MergePart[] = [];

    pushPlinth(brickItems, stoneItems, edges, b.base - 1, g + 1.32, 0.22, 0.04);
    pushPerimeterBand(timberItems, edges, g + 1.5, 0.14, 0.16, 0.06);
    pushPerimeterBand(timberItems, edges, g + 3.25, 0.14, 0.14, 0.06);
    pushPerimeterBand(timberItems, edges, eaveY - 0.11, 0.22, 0.32, 0.08);

    const northEdge = edgeFacing(edges, 350, 30) ?? edges[0];

    for (const e of edges) {
      if (e.len < 3.5) continue;
      const nStuds = Math.max(2, Math.floor(e.len / 1.8));
      const step = e.len / nStuds;
      for (let i = 1; i < nStuds; i++) {
        const s = -e.len / 2 + i * step;
        if (e === northEdge && Math.abs(s) < 1.3) continue;
        pushOnEdge(timberItems, e, s, (g + 1.5 + eaveY - 0.11) / 2, 0.055, 0.12, eaveY - g - 1.62, 0.09);
        if (i % 2 === 1 && i + 1 < nStuds) {
          pushFacadeDiag(timberItems, e, s + 0.05, g + 3.32, s + step - 0.05, eaveY - 0.18, 0.06, 0.1, 0.08);
        }
      }
      const n = Math.max(1, Math.floor((e.len - 2.4) / 3.8));
      for (let i = 0; i < n; i++) {
        const s = -((n - 1) * 3.8) / 2 + i * 3.8;
        if (e === northEdge && Math.abs(s) < 2.2) continue;
        pushFramedWindow(recessItems, glassItems, timberItems, e, s, g + 2.42, 1.3, 1.5, {
          sill: stoneItems,
          panesX: 2,
          panesY: 2,
        });
      }
    }

    // Recessed north entry door + small timber-bracketed gable porch hood & stone step
    const eg = sampleGround(campus, northEdge, 0, 0.45);
    pushDoor(recessItems, glassItems, timberItems, northEdge, 0, eg, 1.75, 2.4, {
      double: false,
      transom: true,
      header: true,
      step: stoneItems,
      stepBottom: eg - 0.5,
    });
    const hoodY = g + 2.75;
    const hoodW = 3.2;
    const hoodD = 1.6;
    roofParts.push({
      geom: hippedRoofGeom(hoodW, hoodD, 0.85, 0.3),
      pos: onEdge(northEdge, 0, hoodY + 0.02, hoodD / 2),
      rotY: northEdge.rotY,
    });
    pushOnEdge(timberItems, northEdge, 0, hoodY - 0.08, hoodD / 2, hoodW + 0.15, 0.18, hoodD + 0.1);
    for (const sx of [-1.25, 1.25]) {
      const [px, , pz] = onEdge(northEdge, sx, 0, hoodD - 0.18);
      const py = campus.heightAt(px, pz) - 0.2;
      const ch = Math.max(0.8, hoodY - 0.16 - py);
      pushOnEdge(timberItems, northEdge, sx, py + ch / 2, hoodD - 0.18, 0.18, ch, 0.18);
      timberItems.push({
        pos: onEdge(northEdge, sx, hoodY - 0.36, hoodD - 0.4),
        size: [0.11, 0.55, 0.12],
        rot: facadeRot(northEdge.rotY, -Math.PI / 4, 0),
      });
    }

    const rects = footprintRects(b, 0.9);
    for (const r of rects) {
      const span = Math.min(r.x1 - r.x0, r.z1 - r.z0);
      const rise = Math.max(1.2, Math.min(3.9, span * 0.32));
      addRectGableEnds(roofParts, triParts, timberItems, frame, r, eaveY, rise, 0.55, 0.45, 0.2);
    }

    // 3 front cross-gables facing north with half-timbering & casement windows
    for (const s of [-6.0, 0, 6.0]) {
      addCrossGableParts(roofParts, triParts, timberItems, northEdge, s, eaveY, 4.3, 5.8, 2.85, {
        triOut: 0.06,
        ovEave: 0.36,
        ovRake: 0.42,
        thick: 0.18,
      });
      pushOnEdge(timberItems, northEdge, s, eaveY + 1.15, 0.1, 2.4, 0.12, 0.09);
      pushOnEdge(timberItems, northEdge, s, eaveY + 1.45, 0.1, 0.13, 2.6, 0.09);
      pushFramedWindow(recessItems, glassItems, timberItems, northEdge, s, eaveY + 0.92, 1.15, 1.15, {
        sill: stoneItems,
        outBase: 0.08,
        panesX: 2,
        panesY: 2,
      });
    }

    // Tall brick chimney with corbeled cap & terracotta pots
    const [cx, cz] = frame.toWorld(2.8, -0.8);
    brickItems.push({ pos: [cx, eaveY + 3.0, cz], size: [1.05, 3.4, 1.05], rot: [0, frame.rotY, 0] });
    pushChimneyCrown(brickItems, stoneItems, slateItems, cx, eaveY + 4.7, cz, 1.05, 1.05, frame.rotY, false);
    const pots: [number, number, number][] = [
      [cx - 0.22, eaveY + 5.36, cz],
      [cx + 0.22, eaveY + 5.36, cz],
    ];

    const mergedRoofGeom = mergeGeoms(roofParts);
    const mergedTriGeom = mergeGeoms(triParts);
    const pGeom = new THREE.CylinderGeometry(0.13, 0.16, 0.4, 8);
    const disp: THREE.BufferGeometry[] = [pGeom];
    if (mergedRoofGeom) disp.push(mergedRoofGeom);
    if (mergedTriGeom) disp.push(mergedTriGeom);

    return {
      mats: { stucco, brick, stone, timber, slate, recess, terra, winGlass, eaveY },
      batches: { brickItems, stoneItems, timberItems, recessItems, glassItems, slateItems },
      mergedRoof: mergedRoofGeom,
      mergedTri: mergedTriGeom,
      potGeom: pGeom,
      potPos: pots,
      disposables: disp,
    };
  }, [b, campus]);

  useDisposeGeometries(disposables);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={mats.eaveY} wall={mats.stucco} roof={mats.slate} />
      <BoxBatch items={batches.brickItems} material={mats.brick} />
      <BoxBatch items={batches.stoneItems} material={mats.stone} />
      <BoxBatch items={batches.timberItems} material={mats.timber} />
      <BoxBatch items={batches.slateItems} material={mats.slate} />
      <BoxBatch items={batches.recessItems} material={mats.recess} castShadow={false} />
      <BoxBatch items={batches.glassItems} material={mats.winGlass} castShadow={false} />
      {mergedRoof && <mesh geometry={mergedRoof} material={mats.slate} castShadow receiveShadow />}
      {mergedTri && <mesh geometry={mergedTri} material={mats.stucco} castShadow receiveShadow />}
      {potPos.map((pos, i) => (
        <mesh key={i} position={pos} geometry={potGeom} material={mats.terra} />
      ))}
    </group>
  );
}

/* -------------------------------------------------------------------------- */
/*  5. Gerry House (Delbarton)                                                */
/* -------------------------------------------------------------------------- */

/** Gerry House (Delbarton) — blush-pink stucco, slate hip roof, forest-green shutters, brick chimneys & terracotta pots. */
export function GerryHouse({ b, campus }: BuildingProps) {
  const { mats, batches, mergedRoof, pots, columns, geoms, disposables } = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const frame = obbFrame(b);
    const g = b.top - b.height;
    const eaveY = g + 5.85;
    const roofRise = 2.65;

    const stucco = wallMat("stucco", "#E8CFC6", 0.45);
    const slate = wallMat("flat", "#555E68", 1, 0.88);
    const white = wallMat("flat", "#F4F2ED", 1, 0.82);
    const stone = wallMat("flat", "#D6CFC3", 1, 0.88);
    const shutter = wallMat("flat", "#2A4A36", 1, 0.84);
    const shutterDark = wallMat("flat", "#1E3828", 1, 0.88);
    const brick = wallMat("brick", "#8C4B3D", 0.5);
    const terra = wallMat("flat", "#B56D52", 1, 0.86);
    const dark = wallMat("flat", "#222830", 1, 0.92);
    const winGlass = glassMat("#2C3B48", 0.16, 0.48);

    const whiteItems: BoxItem[] = [];
    const stoneItems: BoxItem[] = [];
    const shutterItems: BoxItem[] = [];
    const shutterAccent: BoxItem[] = [];
    const brickItems: BoxItem[] = [];
    const darkItems: BoxItem[] = [];
    const glassItems: BoxItem[] = [];
    const roofParts: MergePart[] = [];

    // Stone base plinth + crisp 2-tier classical white cornice/eaves
    pushPlinth(stoneItems, whiteItems, edges, b.base - 1, g + 0.72, 0.2, 0.04);
    pushPerimeterBand(whiteItems, edges, eaveY - 0.26, 0.14, 0.34, 0.09);
    pushPerimeterBand(whiteItems, edges, eaveY - 0.1, 0.22, 0.52, 0.18);
    // Subtle belt course between floors
    pushPerimeterBand(whiteItems, edges, g + 3.22, 0.1, 0.14, 0.04);

    const seEntry = edgeFacing(edges, 135, 50);
    for (const e of edges) {
      if (e.len < 6) continue;
      const spacing = 3.7;
      const n = Math.max(1, Math.floor((e.len - 2.8) / spacing));
      for (let i = 0; i < n; i++) {
        const s = -((n - 1) * spacing) / 2 + i * spacing;
        if (e === seEntry && Math.abs(s) < 2.35) continue;
        // Ground-floor tall 6-over-6 sash window with forest-green louvered shutters
        pushFramedWindow(darkItems, glassItems, whiteItems, e, s, g + 2.02, 1.24, 1.9, {
          shutters: shutterItems,
          louverAccent: shutterAccent,
          sill: stoneItems,
          panesX: 3,
          panesY: 3,
          header: true,
        });
        // Second-floor symmetrical sash window
        pushFramedWindow(darkItems, glassItems, whiteItems, e, s, g + 4.48, 1.18, 1.62, {
          shutters: shutterItems,
          louverAccent: shutterAccent,
          sill: stoneItems,
          panesX: 3,
          panesY: 2,
          header: true,
        });
      }
    }

    // Classic columned entrance portico & 3 wide stone steps on SE courtyard facade
    const colPositions: [number, number, number][] = [];
    if (seEntry) {
      const eg = sampleGround(campus, seEntry, 0, 0.8);
      const deckTop = eg + 0.42;
      const deckBot = Math.min(b.base - 0.5, eg - 0.5);
      const portW = 4.2;
      const portD = 2.15;
      const portEave = deckTop + 3.15;

      pushDoor(darkItems, glassItems, whiteItems, seEntry, 0, deckTop, 2.1, 2.72, {
        double: true,
        sidelights: true,
        transom: true,
        header: true,
      });

      // Portico stone deck + 3 wide descending steps
      pushOnEdge(stoneItems, seEntry, 0, (deckBot + deckTop) / 2, portD / 2, portW + 0.35, deckTop - deckBot, portD + 0.2);
      for (let st = 1; st <= 3; st++) {
        const stTop = deckTop - st * 0.14;
        const stH = Math.max(0.18, stTop - deckBot);
        pushOnEdge(stoneItems, seEntry, 0, deckBot + stH / 2, portD + 0.18 + st * 0.34, portW + 0.35 - st * 0.18, stH, 0.36);
      }

      // Engaged white wall pilasters behind the outer columns
      for (const sx of [-1.7, 1.7]) {
        pushOnEdge(whiteItems, seEntry, sx, deckTop + 1.55, 0.12, 0.32, 3.1, 0.24);
      }

      // 4 classical round columns with square plinths & capitals
      const colH = portEave - deckTop - 0.42;
      for (const sx of [-1.7, -0.95, 0.95, 1.7]) {
        const out = portD - 0.28;
        pushOnEdge(whiteItems, seEntry, sx, deckTop + 0.14, out, 0.36, 0.28, 0.36);
        colPositions.push(onEdge(seEntry, sx, deckTop + 0.28 + colH / 2, out));
        pushOnEdge(whiteItems, seEntry, sx, portEave - 0.12, out, 0.38, 0.18, 0.38);
      }

      // Crisp classical entablature (architrave + frieze + cornice)
      pushOnEdge(whiteItems, seEntry, 0, portEave + 0.12, portD / 2, portW + 0.28, 0.36, portD + 0.2);
      pushOnEdge(whiteItems, seEntry, 0, portEave + 0.36, portD / 2, portW + 0.5, 0.14, portD + 0.4);
      // Hipped slate portico roof
      roofParts.push({
        geom: hippedRoofGeom(portW + 0.3, portD + 0.2, 1.05, 0.28),
        pos: onEdge(seEntry, 0, portEave + 0.44, portD / 2),
        rotY: seEntry.rotY,
      });

      // Centered accent second-floor window above portico
      pushFramedWindow(darkItems, glassItems, whiteItems, seEntry, 0, g + 4.88, 1.2, 1.35, {
        shutters: shutterItems,
        louverAccent: shutterAccent,
        sill: stoneItems,
        panesX: 3,
        panesY: 2,
        header: true,
      });
    }

    // Compound overhanging slate hip roofs over the U-shaped OSM footprint
    const rects = footprintRects(b, 0.95);
    const majorRects: { wx: number; wz: number; area: number }[] = [];
    for (const r of rects) {
      const w = r.x1 - r.x0;
      const d = r.z1 - r.z0;
      const [wx, wz] = frame.toWorld((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2);
      roofParts.push({
        geom: hippedRoofGeom(w, d, roofRise, 0.85),
        pos: [wx, eaveY + 0.02, wz],
        rotY: frame.rotY,
      });
      if (w >= 6 && d >= 5) majorRects.push({ wx, wz, area: w * d });
    }

    // Classical pitched dormers along major long facades
    for (const e of edges) {
      if (e.len < 12) continue;
      const count = e.len > 30 ? 4 : e.len > 22 ? 3 : 2;
      const span = Math.min(e.len - 5.5, (count - 1) * 6.5);
      for (let i = 0; i < count; i++) {
        const s = -span / 2 + (i * span) / (count - 1);
        addDormer(roofParts, whiteItems, whiteItems, darkItems, glassItems, e, s, eaveY, roofRise, {
          w: 1.45,
          h: 1.25,
          inDist: 1.75,
          yOff: 0.98,
        });
      }
    }

    // Brick chimneys with corbeled caps & terracotta chimney pots
    majorRects.sort((a, c) => c.area - a.area);
    const potList: [number, number, number][] = [];
    const dummyFlue: BoxItem[] = [];
    for (const mr of majorRects.slice(0, 4)) {
      const cy = eaveY + 2.55;
      brickItems.push({ pos: [mr.wx, cy, mr.wz], size: [1.18, 3.0, 1.18], rot: [0, frame.rotY, 0] });
      pushChimneyCrown(brickItems, whiteItems, dummyFlue, mr.wx, cy + 1.5, mr.wz, 1.18, 1.18, frame.rotY, false);
      const ax = Math.cos(frame.angle) * 0.28;
      const az = Math.sin(frame.angle) * 0.28;
      potList.push(
        [mr.wx - ax, cy + 2.18, mr.wz - az],
        [mr.wx, cy + 2.18, mr.wz],
        [mr.wx + ax, cy + 2.18, mr.wz + az],
      );
    }

    const mergedRoofGeom = mergeGeoms(roofParts);
    const potGeom = new THREE.CylinderGeometry(0.13, 0.16, 0.44, 10);
    const colGeom = new THREE.CylinderGeometry(0.14, 0.16, 2.73, 12);
    const disp: THREE.BufferGeometry[] = [potGeom, colGeom];
    if (mergedRoofGeom) disp.push(mergedRoofGeom);

    return {
      mats: { stucco, slate, white, stone, shutter, shutterDark, brick, terra, dark, winGlass, eaveY },
      batches: { whiteItems, stoneItems, shutterItems, shutterAccent, brickItems, darkItems, glassItems },
      mergedRoof: mergedRoofGeom,
      pots: potList,
      columns: colPositions,
      geoms: { potGeom, colGeom },
      disposables: disp,
    };
  }, [b, campus]);

  useDisposeGeometries(disposables);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={mats.eaveY} wall={mats.stucco} roof={mats.slate} />
      <BoxBatch items={batches.whiteItems} material={mats.white} />
      <BoxBatch items={batches.stoneItems} material={mats.stone} />
      <BoxBatch items={batches.shutterItems} material={mats.shutter} />
      <BoxBatch items={batches.shutterAccent} material={mats.shutterDark} castShadow={false} />
      <BoxBatch items={batches.brickItems} material={mats.brick} />
      <BoxBatch items={batches.darkItems} material={mats.dark} castShadow={false} />
      <BoxBatch items={batches.glassItems} material={mats.winGlass} castShadow={false} />
      {mergedRoof && <mesh geometry={mergedRoof} material={mats.slate} castShadow receiveShadow />}
      {columns.map((pos, i) => (
        <mesh key={i} position={pos} geometry={geoms.colGeom} material={mats.white} castShadow receiveShadow />
      ))}
      {pots.map((pos, i) => (
        <mesh key={i} position={pos} geometry={geoms.potGeom} material={mats.terra} />
      ))}
    </group>
  );
}

/* -------------------------------------------------------------------------- */
/*  6. StyledEstateHouse — Estate Houses & Campus Auxiliary Buildings         */
/* -------------------------------------------------------------------------- */

type EstateSpec = {
  surface: WallSurface;
  wall: string;
  roof: string;
  trim: string;
  frame?: string;
  shutter?: string;
  roofType: "hip" | "gable" | "flat";
  eaveRatio: number;
  stories: 1 | 2;
  chimneys?: number;
  dormers?: number;
  entryBearing?: number;
  sparse?: boolean;
  barnDoor?: boolean;
  porchBearing?: number;
  entryHood?: boolean;
};

// Palette values lifted above mud-dark thresholds so every house keeps crisp hue in shade.
const ESTATE_SPECS: Partial<Record<BuildingKind, EstateSpec>> = {
  tower: {
    surface: "stucco",
    wall: "#E4DDD1",
    roof: "#8D765F",
    trim: "#F2EFE9",
    shutter: "#3B4F43",
    roofType: "gable",
    eaveRatio: 0.67,
    stories: 2,
    chimneys: 1,
    entryBearing: 315,
    entryHood: true,
  },
  simonson: {
    surface: "siding",
    wall: "#EAE8E2",
    roof: "#686E74",
    trim: "#F5F4F0",
    shutter: "#2F483B",
    roofType: "gable",
    eaveRatio: 0.64,
    stories: 2,
    dormers: 4,
    chimneys: 1,
    entryBearing: 68,
    porchBearing: 248,
    entryHood: true,
  },
  balding: {
    surface: "stucco",
    wall: "#E6E2DA",
    roof: "#5B5D63",
    trim: "#F2EFE9",
    shutter: "#324A3E",
    roofType: "gable",
    eaveRatio: 0.66,
    stories: 2,
    chimneys: 1,
    entryBearing: 315,
    entryHood: true,
  },
  greenlodge: {
    surface: "stucco",
    wall: "#E4E1DA",
    roof: "#50545B",
    trim: "#F2EFE9",
    frame: "#3A3F45",
    roofType: "hip",
    eaveRatio: 0.63,
    stories: 2,
    chimneys: 1,
    entryHood: true,
  },
  whitney: {
    surface: "siding",
    wall: "#E7E3DB",
    roof: "#6D6866",
    trim: "#F3F0EA",
    shutter: "#324A3E",
    roofType: "gable",
    eaveRatio: 0.62,
    stories: 2,
    chimneys: 2,
    dormers: 1,
    entryBearing: 225,
    entryHood: true,
  },
  north: {
    surface: "stucco",
    wall: "#E8E1D4",
    roof: "#56575B",
    trim: "#F4F1EB",
    shutter: "#2E463A",
    roofType: "gable",
    eaveRatio: 0.63,
    stories: 2,
    chimneys: 1,
    entryBearing: 248,
    entryHood: true,
  },
  bushbrown: {
    surface: "brick",
    wall: "#88483B",
    roof: "#696F75",
    trim: "#F0EEE8",
    shutter: "#314C52",
    roofType: "hip",
    eaveRatio: 0.68,
    stories: 2,
    dormers: 5,
    chimneys: 3,
    entryBearing: 315,
    porchBearing: 315,
  },
  marylai: {
    surface: "stucco",
    wall: "#9E9488",
    roof: "#646862",
    trim: "#E4DFD6",
    frame: "#3A3F45",
    roofType: "gable",
    eaveRatio: 0.68,
    stories: 2,
    entryHood: true,
  },
  tytel: {
    surface: "brick",
    wall: "#965141",
    roof: "#50565D",
    trim: "#F3F1EC",
    shutter: "#3C4B54",
    roofType: "gable",
    eaveRatio: 0.64,
    stories: 2,
    chimneys: 1,
    entryHood: true,
  },
  print: {
    surface: "siding",
    wall: "#E6E3DD",
    roof: "#62686D",
    trim: "#F2EFE9",
    roofType: "gable",
    eaveRatio: 0.62,
    stories: 1,
    entryHood: true,
  },
  barn: {
    surface: "batten",
    wall: "#E6E5E0",
    roof: "#555553",
    trim: "#565450",
    frame: "#44423E",
    roofType: "gable",
    eaveRatio: 0.62,
    stories: 1,
    sparse: true,
    barnDoor: true,
  },
  food: {
    surface: "brick",
    wall: "#986353",
    roof: "#4C5054",
    trim: "#D4D6D7",
    frame: "#3A3D42",
    roofType: "flat",
    eaveRatio: 1.0,
    stories: 1,
    sparse: true,
  },
};

export function isStyledEstate(kind: BuildingKind) {
  return kind in ESTATE_SPECS;
}

/** Data-driven footprint-accurate renderer for estate houses, facilities, and LIU neighbors. */
export function StyledEstateHouse({ b, campus }: BuildingProps) {
  const spec = ESTATE_SPECS[b.kind] ?? ESTATE_SPECS.tower!;
  const { mats, batches, mergedRoof, mergedTri, disposables } = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const frame = obbFrame(b);
    const g = b.top - b.height;
    const eaveY = spec.roofType === "flat" ? b.top : g + b.height * spec.eaveRatio;
    const rise = spec.roofType === "flat" ? 0 : Math.max(1.8, b.top - eaveY);

    const wall = wallMat(spec.surface, spec.wall, spec.surface === "siding" ? 0.6 : 0.5);
    const roof = wallMat("flat", spec.roof, 1, 0.89);
    const trim = wallMat("flat", spec.trim, 1, 0.84);
    const stone = wallMat("flat", "#C2BAB0", 1, 0.9);
    const plinth = wallMat("flat", "#9D9589", 1, 0.93);
    const winFrame = wallMat("flat", spec.frame ?? spec.trim, 1, 0.72);
    const shutter = spec.shutter ? wallMat("flat", spec.shutter, 1, 0.85) : null;
    const dark = wallMat("flat", "#232930", 1, 0.92);
    const winGlass = glassMat("#2B3A47", 0.17, 0.45);
    const chimMat = wallMat("brick", spec.surface === "brick" ? spec.wall : "#8E5042", 0.5);

    const trimItems: BoxItem[] = [];
    const stoneItems: BoxItem[] = [];
    const plinthItems: BoxItem[] = [];
    const frameItems: BoxItem[] = [];
    const shutterItems: BoxItem[] = [];
    const darkItems: BoxItem[] = [];
    const glassItems: BoxItem[] = [];
    const chimItems: BoxItem[] = [];
    const roofParts: MergePart[] = [];
    const triParts: MergePart[] = [];

    // Stone/concrete water-table plinth + 2-tier overhanging eave fascia / flat coping
    const plinthTop = g + (spec.sparse ? 0.48 : 0.62);
    pushPlinth(plinthItems, stoneItems, edges, b.base - 1, plinthTop, 0.2, 0.04);
    if (spec.roofType === "flat") {
      pushPerimeterBand(trimItems, edges, eaveY - 0.1, 0.24, 0.36, 0.06);
      pushPerimeterBand(stoneItems, edges, eaveY - 0.26, 0.1, 0.24, 0.04);
    } else {
      pushPerimeterBand(trimItems, edges, eaveY - 0.24, 0.12, 0.28, 0.08);
      pushPerimeterBand(trimItems, edges, eaveY - 0.09, 0.2, 0.42, 0.14);
    }

    // Crisp vertical corner boards on clapboard siding & board-and-batten buildings
    if (spec.surface === "siding" || spec.surface === "batten") {
      for (const e of edges) {
        for (const dir of [-1, 1]) {
          const s = dir * (e.len / 2 - 0.08);
          pushOnEdge(trimItems, e, s, (plinthTop + eaveY) / 2, 0.055, 0.18, eaveY - plinthTop, 0.09);
        }
      }
    }

    const entryEdge = spec.entryBearing !== undefined ? edgeFacing(edges, spec.entryBearing, 50) : edges[0];
    const spacing = spec.sparse ? 6.2 : 3.55;

    for (const e of edges) {
      if (e.len < 4.5) continue;
      const n = Math.max(1, Math.floor((e.len - 2.6) / spacing));
      for (let i = 0; i < n; i++) {
        const s = -((n - 1) * spacing) / 2 + i * spacing;
        if (e === entryEdge && Math.abs(s) < (spec.barnDoor ? 2.4 : 1.95)) continue;
        pushFramedWindow(
          darkItems,
          glassItems,
          frameItems,
          e,
          s,
          g + (spec.stories === 1 ? 2.0 : 1.92),
          spec.sparse ? 1.05 : 1.18,
          spec.sparse ? 1.1 : 1.6,
          {
            shutters: shutter ? shutterItems : undefined,
            sill: stoneItems,
            panesX: spec.sparse ? 2 : 2,
            panesY: spec.sparse ? 2 : 3,
            header: !spec.sparse,
          },
        );
        if (spec.stories === 2 && eaveY - g > 4.6) {
          pushFramedWindow(darkItems, glassItems, frameItems, e, s, g + 4.25, 1.12, 1.44, {
            shutters: shutter ? shutterItems : undefined,
            sill: stoneItems,
            panesX: 2,
            panesY: 2,
            header: true,
          });
        }
      }
    }

    // Recessed door surround & entry step (or cross-braced sliding barn door)
    if (entryEdge) {
      const eg = sampleGround(campus, entryEdge, 0, 0.45);
      if (spec.barnDoor) {
        const bw = 4.0;
        const bh = 3.25;
        pushOnEdge(darkItems, entryEdge, 0, eg + bh / 2, 0.04, bw, bh, 0.08);
        pushOnEdge(frameItems, entryEdge, 0, eg + bh + 0.14, 0.16, bw + 1.4, 0.14, 0.18);
        pushOnEdge(frameItems, entryEdge, -bw / 2, eg + bh / 2, 0.1, 0.14, bh, 0.12);
        pushOnEdge(frameItems, entryEdge, bw / 2, eg + bh / 2, 0.1, 0.14, bh, 0.12);
        pushOnEdge(frameItems, entryEdge, 0, eg + bh / 2, 0.1, 0.12, bh, 0.12);
        pushOnEdge(frameItems, entryEdge, 0, eg + bh / 2, 0.1, bw, 0.14, 0.12);
        // Cross-buck X-bracing on each sliding leaf
        for (const dir of [-1, 1]) {
          const x0 = dir < 0 ? -bw / 2 + 0.1 : 0.1;
          const x1 = dir < 0 ? -0.1 : bw / 2 - 0.1;
          pushFacadeDiag(frameItems, entryEdge, x0, eg + 0.15, x1, eg + bh / 2 - 0.1, 0.11, 0.11, 0.08);
          pushFacadeDiag(frameItems, entryEdge, x0, eg + bh / 2 - 0.1, x1, eg + 0.15, 0.11, 0.11, 0.08);
          pushFacadeDiag(frameItems, entryEdge, x0, eg + bh / 2 + 0.1, x1, eg + bh - 0.15, 0.11, 0.11, 0.08);
          pushFacadeDiag(frameItems, entryEdge, x0, eg + bh - 0.15, x1, eg + bh / 2 + 0.1, 0.11, 0.11, 0.08);
        }
        pushOnEdge(stoneItems, entryEdge, 0, eg - 0.06, 0.35, bw + 0.6, 0.2, 0.7);
      } else {
        pushDoor(darkItems, glassItems, trimItems, entryEdge, 0, eg, 1.8, 2.45, {
          double: false,
          transom: true,
          header: true,
          step: stoneItems,
          stepBottom: eg - 0.5,
        });
        // Simple pitched entry hood / small portico when not already covered by a porch on the same edge
        const porchEdge = spec.porchBearing !== undefined ? edgeFacing(edges, spec.porchBearing, 50) : null;
        if (spec.entryHood && porchEdge !== entryEdge && eaveY - eg > 3.1) {
          const hw = 2.65;
          const hd = 1.25;
          const hy = eg + 2.75;
          pushOnEdge(trimItems, entryEdge, 0, hy - 0.06, hd / 2, hw + 0.1, 0.16, hd + 0.06);
          roofParts.push({
            geom: hippedRoofGeom(hw, hd, 0.68, 0.24),
            pos: onEdge(entryEdge, 0, hy + 0.03, hd / 2),
            rotY: entryEdge.rotY,
          });
          for (const sx of [-1.05, 1.05]) {
            const [px, , pz] = onEdge(entryEdge, sx, 0, hd - 0.16);
            const py = campus.heightAt(px, pz) - 0.15;
            const ch = Math.max(0.8, hy - 0.12 - py);
            pushOnEdge(trimItems, entryEdge, sx, py + ch / 2, hd - 0.16, 0.16, ch, 0.16);
          }
        }
      }
    }

    // Optional covered porch with real sloped roof, posts, plinths & stone deck
    if (spec.porchBearing !== undefined) {
      const pe = edgeFacing(edges, spec.porchBearing, 50);
      if (pe && pe.len >= 6) {
        const pw = Math.min(pe.len - 1.8, b.kind === "bushbrown" ? 8.0 : 14.0);
        const pd = 2.55;
        const py = g + 2.98;
        const eg = sampleGround(campus, pe, 0, 0.6);
        const deckTop = eg - 0.04;
        const deckBot = Math.min(b.base - 0.5, eg - 0.6);
        pushOnEdge(stoneItems, pe, 0, (deckBot + deckTop) / 2, pd / 2, pw + 0.2, Math.max(0.22, deckTop - deckBot), pd + 0.18);
        pushOnEdge(trimItems, pe, 0, py - 0.08, pd / 2, pw + 0.14, 0.22, pd + 0.08);
        roofParts.push({
          geom: shedRoofGeom(pw, pd, 0.72, 0.28, 0.16),
          pos: onEdge(pe, 0, py + 0.02, pd / 2),
          rotY: pe.rotY,
        });
        const cols = Math.max(2, Math.round(pw / 3.0) + 1);
        for (let i = 0; i < cols; i++) {
          const sx = -pw / 2 + 0.28 + (i * (pw - 0.56)) / (cols - 1);
          const ch = Math.max(0.8, py - 0.16 - deckTop);
          pushOnEdge(trimItems, pe, sx, deckTop + ch / 2, pd - 0.2, 0.2, ch, 0.2);
          pushOnEdge(trimItems, pe, sx, deckTop + 0.1, pd - 0.2, 0.3, 0.2, 0.3);
          pushOnEdge(trimItems, pe, sx, py - 0.22, pd - 0.2, 0.28, 0.12, 0.28);
        }
      }
    }

    // Compound overhanging roofs via footprintRects
    const majorRects: { wx: number; wz: number; area: number }[] = [];
    if (spec.roofType !== "flat") {
      const rects = footprintRects(b, 0.95);
      for (const r of rects) {
        const w = r.x1 - r.x0;
        const d = r.z1 - r.z0;
        const [wx, wz] = frame.toWorld((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2);
        if (spec.roofType === "hip") {
          roofParts.push({
            geom: hippedRoofGeom(w, d, rise, 0.6),
            pos: [wx, eaveY + 0.02, wz],
            rotY: frame.rotY,
          });
        } else {
          addRectGableEnds(roofParts, triParts, trimItems, frame, r, eaveY, rise, 0.56, 0.48, 0.2);
        }
        if (w >= 4 && d >= 4) majorRects.push({ wx, wz, area: w * d });
      }
    }

    // Optional pitched dormers along the main edge
    if (spec.dormers && spec.roofType !== "flat") {
      const mainEdge = entryEdge && entryEdge.len >= 10 ? entryEdge : [...edges].sort((p, q) => q.len - p.len)[0];
      if (mainEdge) {
        const span = Math.min(mainEdge.len - 4.2, (spec.dormers - 1) * 4.2);
        for (let i = 0; i < spec.dormers; i++) {
          const s = spec.dormers === 1 ? 0 : -span / 2 + (i * span) / (spec.dormers - 1);
          addDormer(roofParts, trimItems, trimItems, darkItems, glassItems, mainEdge, s, eaveY, rise);
        }
      }
    }

    // Optional brick chimneys with corbeled caps anchored on real roof rect centers
    if (spec.chimneys && spec.roofType !== "flat" && majorRects.length > 0) {
      majorRects.sort((a, c) => c.area - a.area);
      const n = spec.chimneys;
      for (let i = 0; i < n; i++) {
        const mr = majorRects[i % majorRects.length];
        const frac = n === 1 || i < majorRects.length ? 0 : (i % 2 === 0 ? -1 : 1) * 0.18 * b.obb.length;
        const cx = mr.wx + Math.cos(frame.angle) * frac;
        const cz = mr.wz + Math.sin(frame.angle) * frac;
        const cy = eaveY + rise + 0.15;
        chimItems.push({ pos: [cx, cy, cz], size: [0.95, 2.5, 0.95], rot: [0, frame.rotY, 0] });
        pushChimneyCrown(chimItems, stoneItems, darkItems, cx, cy + 1.25, cz, 0.95, 0.95, frame.rotY);
      }
    }

    const mergedRoofGeom = mergeGeoms(roofParts);
    const mergedTriGeom = mergeGeoms(triParts);
    const disp: THREE.BufferGeometry[] = [];
    if (mergedRoofGeom) disp.push(mergedRoofGeom);
    if (mergedTriGeom) disp.push(mergedTriGeom);

    return {
      mats: { wall, roof, trim, stone, plinth, winFrame, shutter, dark, winGlass, chimMat, eaveY },
      batches: { trimItems, stoneItems, plinthItems, frameItems, shutterItems, darkItems, glassItems, chimItems },
      mergedRoof: mergedRoofGeom,
      mergedTri: mergedTriGeom,
      disposables: disp,
    };
  }, [b, campus, spec]);

  useDisposeGeometries(disposables);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={mats.eaveY} wall={mats.wall} roof={mats.roof} />
      <BoxBatch items={batches.plinthItems} material={mats.plinth} />
      <BoxBatch items={batches.stoneItems} material={mats.stone} />
      <BoxBatch items={batches.trimItems} material={mats.trim} />
      <BoxBatch items={batches.frameItems} material={mats.winFrame} />
      {mats.shutter && <BoxBatch items={batches.shutterItems} material={mats.shutter} />}
      <BoxBatch items={batches.chimItems} material={mats.chimMat} />
      <BoxBatch items={batches.darkItems} material={mats.dark} castShadow={false} />
      <BoxBatch items={batches.glassItems} material={mats.winGlass} castShadow={false} />
      {mergedRoof && <mesh geometry={mergedRoof} material={mats.roof} castShadow receiveShadow />}
      {mergedTri && <mesh geometry={mergedTri} material={mats.wall} castShadow receiveShadow />}
    </group>
  );
}
