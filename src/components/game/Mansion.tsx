"use client";

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { glassMat, wallMat } from "@/lib/game/building-geom";
import type { BuildingData, Campus, XZ } from "@/lib/game/campus-data";
import { drapePatch, offset } from "@/lib/game/drape";
import { at, facing, mansionLayout, type MansionLayout } from "@/lib/game/mansion";
import { StaticShapes, type StaticShape } from "@/lib/game/static-colliders";

/**
 * NYIT de Seversky Mansion (Templeton Hall, Carrère & Hastings Georgian Revival),
 * refined directly against the aerial reference photo (`public/mansion.jpeg`):
 * warm red-brown brick (base extruded OSM footprint drawn by <Buildings>) with crisp
 * cream-white limestone alternating corner quoins, rusticated plinth/water table,
 * continuous belt course, layered cornice with modillion/dentil band, classical roofline
 * balustrade, weathered grey-slate compound hipped roof with ridge caps, restrained
 * pedimented dormers on secondary/rear slopes, tall corbeled brick chimneys with
 * terracotta pots, monumental tetrastyle limestone portico with raking-cornice pediment
 * and oval/round medallion, flanking formal terrace balustrades, tall multi-pane
 * white-framed sash windows (with projecting sills, flat lintels & keystones — no
 * shutters on the front brick bays, matching `public/mansion.jpeg`), and the formal
 * forecourt, tiered fountain, pleached trees, hedges, and axial garden.
 */

const STONE = "#f0ebe1";
const STONE_SHADE = "#ded6c6";
const FRAME = "#f7f5ef";
const SLATE = "#636a73";
const RIDGE = "#8e949c";
const BRICK = "#9f5440";
const POT = "#b56a4d";
const PANE = "#232f38";
const RECESS = "#151a1f";
const DOOR = "#242927";
const HEDGE = "#3b652f";
const CLIPPED = "#517b37";
const CYPRESS = "#2b4f27";
const TRUNK = "#5a4636";
const GRAVEL = "#d2d2ce";
const LAWN = "#5d9447";
const MULCH = "#6b4b3a";
const WATER = "#6b9cb6";

const UP = new THREE.Vector3(0, 1, 0);
const off = offset;

/* --------------------------------------------------------- shared helpers */

const unitBox = new THREE.BoxGeometry(1, 1, 1);
const unitCyl = new THREE.CylinderGeometry(1, 1, 1, 16);
const unitTaperCyl = new THREE.CylinderGeometry(0.86, 1, 1, 16);
const unitBall = new THREE.SphereGeometry(1, 10, 8);
const unitHead = new THREE.IcosahedronGeometry(1, 2);
const unitCone = new THREE.ConeGeometry(1, 1, 10);

const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, rot = 0) =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromAxisAngle(UP, rot),
    new THREE.Vector3(sx, sy, sz),
  );

const boxEuler = (x: number, y: number, z: number, sx: number, sy: number, sz: number, rx: number, ry: number, rz: number) =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, "YXZ")),
    new THREE.Vector3(sx, sy, sz),
  );

const localMat = (
  ox: number,
  oz: number,
  rotY: number,
  lx: number,
  y: number,
  lz: number,
  sx: number,
  sy: number,
  sz: number,
  localRz = 0,
) => {
  const c = Math.cos(rotY);
  const s = Math.sin(rotY);
  const wx = ox + lx * c + lz * s;
  const wz = oz - lx * s + lz * c;
  return boxEuler(wx, y, wz, sx, sy, sz, 0, rotY, localRz);
};

/* ------------------------------------------------------------------ roof */

type Rect = { x0: number; x1: number; z0: number; z1: number };

function footprintRects(b: BuildingData) {
  const { x: cx, z: cz, angle } = b.obb;
  const a: XZ = [Math.cos(angle), Math.sin(angle)];
  const c: XZ = [-Math.sin(angle), Math.cos(angle)];
  const local = b.pts.map(([x, z]) => [(x - cx) * a[0] + (z - cz) * a[1], (x - cx) * c[0] + (z - cz) * c[1]] as XZ);
  const snap = (vals: number[]) => {
    const sorted = [...vals].sort((p, q) => p - q);
    const groups: number[][] = [];
    for (const v of sorted) {
      const g = groups[groups.length - 1];
      if (g && v - g[g.length - 1] < 0.8) g.push(v);
      else groups.push([v]);
    }
    const reps = groups.map((g) => g.reduce((s, v) => s + v, 0) / g.length);
    return { reps, of: (v: number) => reps.reduce((best, r) => (Math.abs(r - v) < Math.abs(best - v) ? r : best), reps[0]) };
  };
  const sx = snap(local.map((p) => p[0]));
  const sz = snap(local.map((p) => p[1]));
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
  const xs = sx.reps;
  const zs = sz.reps;
  const nx = xs.length - 1;
  const nz = zs.length - 1;
  const fill = Array.from({ length: nz }, (_, j) =>
    Array.from({ length: nx }, (_, i) => inside((xs[i] + xs[i + 1]) / 2, (zs[j] + zs[j + 1]) / 2)),
  );
  const used = fill.map((row) => row.map(() => false));
  const rects: Rect[] = [];
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      if (!fill[j][i] || used[j][i]) continue;
      let i2 = i;
      while (i2 + 1 < nx && fill[j][i2 + 1] && !used[j][i2 + 1]) i2++;
      let j2 = j;
      const rowFree = (jj: number) => {
        for (let k = i; k <= i2; k++) if (!fill[jj][k] || used[jj][k]) return false;
        return true;
      };
      while (j2 + 1 < nz && rowFree(j2 + 1)) j2++;
      for (let jj = j; jj <= j2; jj++) for (let k = i; k <= i2; k++) used[jj][k] = true;
      rects.push({ x0: xs[i], x1: xs[i2 + 1], z0: zs[j], z1: zs[j2 + 1] });
    }
  }
  const toWorld = (lx: number, lz: number): XZ => [cx + lx * a[0] + lz * c[0], cz + lx * a[1] + lz * c[1]];
  return { rects, toWorld, angle };
}

const PITCH = 0.62;
const EAVE = 0.42;

type RoofBits = {
  roof: THREE.BufferGeometry;
  ridgeCaps: THREE.Matrix4[];
  chimneyBrick: THREE.Matrix4[];
  chimneyStone: THREE.Matrix4[];
  chimneyPots: THREE.Matrix4[];
  dormerStone: THREE.Matrix4[];
  dormerSlate: THREE.Matrix4[];
  dormerPane: THREE.Matrix4[];
  dormerRecess: THREE.Matrix4[];
  dormerFrame: THREE.Matrix4[];
};

function hipRoof(b: BuildingData, frontNormal?: XZ): RoofBits {
  const { rects, toWorld, angle } = footprintRects(b);
  const pos: number[] = [];
  const y0 = b.top + 0.04;
  const tri = (p: [number, number, number][]) => {
    const [a, bb, c] = p;
    const ux = bb[0] - a[0], uz = bb[2] - a[2];
    const vx = c[0] - a[0], vz = c[2] - a[2];
    const ny = uz * vx - ux * vz;
    const list = ny >= 0 ? [a, bb, c] : [a, c, bb];
    for (const q of list) pos.push(q[0], q[1], q[2]);
  };

  const ridgeCaps: THREE.Matrix4[] = [];
  const chimneyBrick: THREE.Matrix4[] = [];
  const chimneyStone: THREE.Matrix4[] = [];
  const chimneyPots: THREE.Matrix4[] = [];
  const dormerStone: THREE.Matrix4[] = [];
  const dormerSlate: THREE.Matrix4[] = [];
  const dormerPane: THREE.Matrix4[] = [];
  const dormerRecess: THREE.Matrix4[] = [];
  const dormerFrame: THREE.Matrix4[] = [];

  const maxArea = rects.reduce((m, r) => Math.max(m, (r.x1 - r.x0) * (r.z1 - r.z0)), 0);

  for (const r of rects) {
    const X0 = r.x0 - EAVE, X1 = r.x1 + EAVE, Z0 = r.z0 - EAVE, Z1 = r.z1 + EAVE;
    const dx = X1 - X0;
    const dz = Z1 - Z0;
    const alongX = dx >= dz;
    const half = (alongX ? dz : dx) / 2;
    const rise = Math.min(6.4, half * PITCH);
    const top = y0 + rise;
    const P = (lx: number, lz: number, y: number): [number, number, number] => {
      const [x, z] = toWorld(lx, lz);
      return [x, y, z];
    };
    let r0: [number, number, number], r1: [number, number, number];
    if (alongX) {
      const zc = (Z0 + Z1) / 2;
      r0 = P(X0 + half, zc, top);
      r1 = P(X1 - half, zc, top);
    } else {
      const xc = (X0 + X1) / 2;
      r0 = P(xc, Z0 + half, top);
      r1 = P(xc, Z1 - half, top);
    }
    const c00 = P(X0, Z0, y0), c10 = P(X1, Z0, y0), c11 = P(X1, Z1, y0), c01 = P(X0, Z1, y0);
    if (alongX) {
      tri([c00, c10, r1]); tri([c00, r1, r0]);
      tri([c01, r0, r1]); tri([c01, r1, c11]);
      tri([c00, r0, c01]);
      tri([c10, c11, r1]);
    } else {
      tri([c00, c01, r1]); tri([c00, r1, r0]);
      tri([c10, r0, r1]); tri([c10, r1, c11]);
      tri([c00, r0, c10]);
      tri([c01, c11, r1]);
    }

    const len = alongX ? dx : dz;
    const ridge = len - 2 * half;
    const area = (r.x1 - r.x0) * (r.z1 - r.z0);

    // Subtle crisp lead/stone ridge cap beam along the ridge crest.
    if (ridge > 0.6) {
      const rmx = (r0[0] + r1[0]) / 2;
      const rmz = (r0[2] + r1[2]) / 2;
      const rRot = alongX ? -angle : -angle + Math.PI / 2;
      ridgeCaps.push(box(rmx, top + 0.08, rmz, ridge + 0.2, 0.22, 0.34, rRot));
    }

    // Tall paneled Georgian brick chimneys with corbeled limestone caps & terracotta pots.
    if (area > 140) {
      const isMain = area >= maxArea * 0.9;
      const ks = isMain ? [0.16, 0.36, 0.64, 0.84] : [0.22, 0.78];
      for (const k of ks) {
        const lx = alongX ? X0 + dx * k : (X0 + X1) / 2 + half * 0.28;
        const lz = alongX ? (Z0 + Z1) / 2 + half * 0.28 : Z0 + dz * k;
        const [x, z] = toWorld(lx, lz);
        const rot = -angle;
        const ch = rise + (isMain ? 2.75 : 2.35);
        const cw = isMain ? 1.65 : 1.4;
        const cd = isMain ? 1.05 : 0.92;
        // Brick shaft & slightly wider base collar
        chimneyBrick.push(box(x, y0 + ch / 2, z, cw, ch, cd, rot));
        chimneyBrick.push(box(x, y0 + ch - 0.55, z, cw + 0.16, 0.32, cd + 0.16, rot));
        // 2-tier corbeled limestone cap
        chimneyStone.push(box(x, y0 + ch - 0.18, z, cw + 0.26, 0.22, cd + 0.26, rot));
        chimneyStone.push(box(x, y0 + ch + 0.08, z, cw + 0.42, 0.24, cd + 0.42, rot));
        // Terracotta chimney pots
        const potOffsets = isMain ? [-0.45, 0, 0.45] : [-0.32, 0.32];
        const cos = Math.cos(rot);
        const sin = Math.sin(rot);
        for (const po of potOffsets) {
          chimneyPots.push(box(x + po * cos, y0 + ch + 0.38, z - po * sin, 0.15, 0.42, 0.15, 0));
        }
      }
    }

    // Restrained pedimented dormers. Per `public/mansion.jpeg`, the main block's front
    // slate slope is clean without dormers, so place dormers on the rear and secondary slopes.
    if (ridge > 7 && half > 4) {
      const isMain = area >= maxArea * 0.9;
      const n = Math.max(1, Math.floor(ridge / 6.2));
      const inset = 2.3;
      const yb = y0 + (inset - 1.0) * PITCH - 0.05;
      for (let k = 0; k < n; k++) {
        const along = (alongX ? X0 : Z0) + half + ((k + 0.5) * ridge) / n;
        for (const side of [-1, 1]) {
          let lx: number, lz: number, nx: number, nz: number;
          if (alongX) {
            lx = along;
            lz = side < 0 ? Z0 + inset : Z1 - inset;
            nx = side * -Math.sin(angle);
            nz = side * Math.cos(angle);
          } else {
            lz = along;
            lx = side < 0 ? X0 + inset : X1 - inset;
            nx = side * Math.cos(angle);
            nz = side * Math.sin(angle);
          }
          if (isMain && frontNormal && nx * frontNormal[0] + nz * frontNormal[1] > 0.7) continue;
          const rot = Math.atan2(nx, nz);
          const [x, z] = toWorld(lx, lz);
          // Cheek box, gable slate roof, cornice cap, recessed multi-pane window
          dormerStone.push(localMat(x, z, rot, 0, yb + 0.95, 0, 1.55, 1.85, 2.3));
          dormerStone.push(localMat(x, z, rot, 0, yb + 1.92, 0.1, 1.8, 0.14, 2.48));
          dormerSlate.push(localMat(x, z, rot, 0, yb + 2.08, -0.06, 1.32, 1.32, 2.55, Math.PI / 4));
          dormerStone.push(localMat(x, z, rot, 0, yb + 0.24, 1.24, 1.26, 0.14, 0.22));
          dormerRecess.push(localMat(x, z, rot, 0, yb + 0.98, 1.175, 0.94, 1.26, 0.03));
          dormerPane.push(localMat(x, z, rot, 0, yb + 0.98, 1.2, 0.84, 1.16, 0.016));
          dormerFrame.push(localMat(x, z, rot, 0, yb + 0.98, 1.22, 0.05, 1.18, 0.04));
          dormerFrame.push(localMat(x, z, rot, 0, yb + 0.98, 1.22, 0.86, 0.05, 0.04));
        }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return {
    roof: g,
    ridgeCaps,
    chimneyBrick,
    chimneyStone,
    chimneyPots,
    dormerStone,
    dormerSlate,
    dormerPane,
    dormerRecess,
    dormerFrame,
  };
}

/* --------------------------------------------------------- wall details */

type Edge = { x1: number; z1: number; x2: number; z2: number; len: number; u: XZ; n: XZ; convexStart: boolean };

function edges(b: BuildingData): Edge[] {
  const pts = b.pts;
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    a += x1 * z2 - x2 * z1;
  }
  const sign = a > 0 ? 1 : -1;
  const dirs = pts.map(([x1, z1], i) => {
    const [x2, z2] = pts[(i + 1) % pts.length];
    const len = Math.hypot(x2 - x1, z2 - z1) || 1;
    return { x1, z1, x2, z2, len, u: [(x2 - x1) / len, (z2 - z1) / len] as XZ };
  });
  return dirs.map((d, i) => {
    const prev = dirs[(i - 1 + dirs.length) % dirs.length];
    // Cross product of prev.u and d.u in XZ; positive with `sign` means convex outer corner.
    const cross = prev.u[0] * d.u[1] - prev.u[1] * d.u[0];
    return {
      ...d,
      n: [d.u[1] * sign, -d.u[0] * sign] as XZ,
      convexStart: cross * sign > 0.2,
    };
  });
}

function pushWindow(
  recess: THREE.Matrix4[],
  panes: THREE.Matrix4[],
  frames: THREE.Matrix4[],
  stone: THREE.Matrix4[],
  px: number,
  pz: number,
  nx: number,
  nz: number,
  rot: number,
  y: number,
  w: number,
  h: number,
  tall = false,
) {
  const atOut = (out: number): [number, number] => [px + nx * out, pz + nz * out];
  // Dark recess backing, reflective glass, white 3D perimeter sash frame & multi-pane muntins
  const [rx, rz] = atOut(0.03);
  recess.push(box(rx, y, rz, w, h, 0.03, rot));
  const [gx, gz] = atOut(0.06);
  panes.push(box(gx, y, gz, w - 0.14, h - 0.14, 0.016, rot));

  const bar = 0.095;
  const fOut = 0.105;
  const fD = 0.065;
  const [fx, fz] = atOut(fOut);
  // Outer jambs, head, sill bar
  frames.push(localMat(fx, fz, rot, 0, y + h / 2 - bar / 2, 0, w + 0.06, bar, fD));
  frames.push(localMat(fx, fz, rot, 0, y - h / 2 + bar / 2, 0, w + 0.06, bar, fD));
  frames.push(localMat(fx, fz, rot, -w / 2 + bar / 2, y, 0, bar, h, fD));
  frames.push(localMat(fx, fz, rot, w / 2 - bar / 2, y, 0, bar, h, fD));
  // Georgian multi-pane sash bars (1 vertical muntin + meeting rail, plus extra rail on tall windows)
  frames.push(localMat(fx, fz, rot, 0, y, -0.01, 0.045, h - bar, 0.04));
  if (tall) {
    frames.push(localMat(fx, fz, rot, 0, y + h * 0.18, -0.01, w - bar, 0.055, 0.045));
    frames.push(localMat(fx, fz, rot, 0, y - h * 0.18, -0.01, w - bar, 0.045, 0.04));
  } else {
    frames.push(localMat(fx, fz, rot, 0, y + 0.04, -0.01, w - bar, 0.055, 0.045));
  }

  // Projecting limestone sill, flat-arch lintel, and proud central keystone
  const [sx, sz] = atOut(0.13);
  stone.push(box(sx, y - h / 2 - 0.09, sz, w + 0.34, 0.17, 0.24, rot));
  const [lx, lz] = atOut(0.105);
  stone.push(box(lx, y + h / 2 + 0.15, lz, w + 0.28, 0.28, 0.17, rot));
  const [kx, kz] = atOut(0.145);
  stone.push(box(kx, y + h / 2 + 0.17, kz, 0.34, 0.38, 0.22, rot));
}

/** Stone trim (quoins, plinth, belt course, dentiled cornice, balustrade) and windows. */
function wallDetails(campus: Campus, L: MansionLayout) {
  const b = L.b;
  const gRef = b.top - b.height;
  const stone: THREE.Matrix4[] = [];
  const stoneShade: THREE.Matrix4[] = [];
  const recess: THREE.Matrix4[] = [];
  const frames: THREE.Matrix4[] = [];
  const panes: THREE.Matrix4[] = [];

  const beltY = gRef + 5.1;
  const plinthTop = gRef + 0.85;
  const plinthH = Math.max(0.6, plinthTop - (b.base - 0.6));

  for (const e of edges(b)) {
    const rot = Math.atan2(e.n[0], e.n[1]);
    const mx = (e.x1 + e.x2) / 2;
    const mz = (e.z1 + e.z2) / 2;
    const isFront = Math.abs(mx - L.mid[0]) < 0.01 && Math.abs(mz - L.mid[1]) < 0.01;

    // 1. Limestone base plinth & water-table cap molding (grounds the red brick on sloped terrain)
    stoneShade.push(box(mx + e.n[0] * 0.07, b.base - 0.6 + plinthH / 2, mz + e.n[1] * 0.07, e.len + 0.18, plinthH, 0.14, rot));
    stone.push(box(mx + e.n[0] * 0.14, plinthTop + 0.08, mz + e.n[1] * 0.14, e.len + 0.32, 0.18, 0.28, rot));

    // 2. Continuous laser-level horizontal limestone belt course (stringcourse)
    stone.push(box(mx + e.n[0] * 0.12, beltY, mz + e.n[1] * 0.12, e.len + 0.36, 0.28, 0.24, rot));

    // 3. Layered classical cornice + frieze + repeating dentil/modillion band
    stone.push(box(mx + e.n[0] * 0.13, b.top - 0.82, mz + e.n[1] * 0.13, e.len + 0.42, 0.18, 0.26, rot));
    stoneShade.push(box(mx + e.n[0] * 0.09, b.top - 0.54, mz + e.n[1] * 0.09, e.len + 0.34, 0.38, 0.18, rot));
    stone.push(box(mx + e.n[0] * 0.36, b.top - 0.11, mz + e.n[1] * 0.36, e.len + 1.05, 0.26, 0.76, rot));

    const dentilStep = 0.68;
    const nDent = Math.max(1, Math.floor((e.len - 0.3) / dentilStep));
    for (let k = 0; k < nDent; k++) {
      const t = (k + 0.5) * (e.len / nDent);
      const dx = e.x1 + e.u[0] * t + e.n[0] * 0.26;
      const dz = e.z1 + e.u[1] * t + e.n[1] * 0.26;
      stone.push(box(dx, b.top - 0.33, dz, 0.19, 0.18, 0.38, rot));
    }

    // 4. Classical roofline balustrade along main eaves (skip behind portico pediment on front)
    const balOut = 0.22;
    const balBot = b.top + 0.1;
    const balTop = b.top + 0.82;
    const pushBalSpan = (t0: number, t1: number) => {
      const w = t1 - t0;
      if (w < 0.8) return;
      const tm = (t0 + t1) / 2;
      const bx = e.x1 + e.u[0] * tm + e.n[0] * balOut;
      const bz = e.z1 + e.u[1] * tm + e.n[1] * balOut;
      stone.push(box(bx, balBot, bz, w + 0.2, 0.16, 0.24, rot));
      stone.push(box(bx, balTop, bz, w + 0.24, 0.15, 0.32, rot));
      const nb = Math.max(1, Math.floor(w / 0.5));
      for (let k = 0; k < nb; k++) {
        const tb = t0 + ((k + 0.5) * w) / nb;
        const px = e.x1 + e.u[0] * tb + e.n[0] * balOut;
        const pz = e.z1 + e.u[1] * tb + e.n[1] * balOut;
        // Pedestal pier roughly every 9 balusters
        if (k > 0 && k < nb - 1 && k % 9 === 0) {
          stone.push(box(px, b.top + 0.46, pz, 0.52, 0.92, 0.42, rot));
          stone.push(box(px, b.top + 0.95, pz, 0.62, 0.09, 0.52, rot));
        } else {
          stone.push(box(px, b.top + 0.46, pz, 0.13, 0.56, 0.13, rot));
        }
      }
    };
    if (isFront) {
      const gap = L.portico.width / 2 + 0.4;
      pushBalSpan(0, e.len / 2 - gap);
      pushBalSpan(e.len / 2 + gap, e.len);
    } else if (e.len > 4.5) {
      pushBalSpan(0, e.len);
    }
    // Corner balustrade pedestal on outer corners
    if (e.convexStart) {
      stone.push(box(e.x1, b.top + 0.48, e.z1, 0.66, 0.96, 0.66, rot));
      stone.push(box(e.x1, b.top + 1.0, e.z1, 0.78, 0.1, 0.78, rot));
    }

    // 5. Alternating long-and-short rusticated limestone corner quoins on outer corners
    if (e.convexStart) {
      const qStep = 0.5;
      const qH = 0.42;
      let idx = 0;
      for (let qy = plinthTop + 0.38; qy < b.top - 1.0; qy += qStep) {
        const longX = idx % 2 === 0;
        const sx = longX ? 0.96 : 0.66;
        const sz = longX ? 0.66 : 0.96;
        (idx % 3 === 0 ? stoneShade : stone).push(box(e.x1, qy, e.z1, sx, qH, sz, rot));
        idx++;
      }
    }

    // 6. Two-story Georgian Revival tall multi-pane sash windows (no shutters on front, per photo)
    if (e.len < 3.4) continue;
    const n = Math.max(1, Math.floor((e.len - 1.4) / 3.45));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) * (e.len / n);
      if (isFront && Math.abs(t - e.len / 2) < L.portico.width / 2 + 1.1) continue;
      const px = e.x1 + e.u[0] * t;
      const pz = e.z1 + e.u[1] * t;
      const gw = campus.heightAt(px, pz);
      // Ground floor tall French-style sash window (only if above local terrain)
      const y1 = gRef + 2.85;
      if (y1 - 1.45 > gw + 0.15) {
        pushWindow(recess, panes, frames, stone, px, pz, e.n[0], e.n[1], rot, y1, 1.52, 2.85, true);
      }
      // Second floor tall sash window
      const y2 = gRef + 7.25;
      if (y2 + 1.4 < b.top - 1.1) {
        pushWindow(recess, panes, frames, stone, px, pz, e.n[0], e.n[1], rot, y2, 1.46, 2.55, false);
      }
    }
  }

  return { stone, stoneShade, recess, frames, panes };
}

function Instances({
  mats,
  geometry,
  material,
  shadows,
}: {
  mats: THREE.Matrix4[];
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  shadows?: boolean;
}) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    mats.forEach((mat, i) => m.setMatrixAt(i, mat));
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
  }, [mats]);
  if (mats.length === 0) return null;
  return <instancedMesh ref={ref} args={[geometry, material, mats.length]} castShadow={shadows} receiveShadow frustumCulled={false} />;
}

/* -------------------------------------------------------------- grounds */

const annulus = (campus: Campus, c: XZ, r0: number, r1: number, lift: number) =>
  drapePatch(
    campus,
    72,
    Math.max(1, Math.ceil((r1 - r0) / 2)),
    (u, v) => {
      const ang = u * Math.PI * 2;
      const r = r0 + (r1 - r0) * v;
      return [c[0] + Math.cos(ang) * r, c[1] + Math.sin(ang) * r];
    },
    lift,
  );

const strip = (campus: Campus, L: MansionLayout, t0: number, t1: number, s0: number, s1: number, lift: number) =>
  drapePatch(
    campus,
    Math.max(1, Math.ceil((t1 - t0) / 2.5)),
    Math.max(1, Math.ceil((s1 - s0) / 2.5)),
    (u, v) => at(L, t0 + (t1 - t0) * u, s0 + (s1 - s0) * v),
    lift,
  );

/* ---------------------------------------------------------------- scene */

export function Mansion({ campus, shadows }: { campus: Campus; shadows: boolean }) {
  const L = useMemo(() => mansionLayout(campus.buildings, campus.landmarks), [campus]);
  if (!L) return null;
  return <MansionScene campus={campus} L={L} shadows={shadows} />;
}

function MansionScene({ campus, L, shadows }: { campus: Campus; L: MansionLayout; shadows: boolean }) {
  // Shared cached materials from building-geom.ts (do NOT dispose).
  const shared = useMemo(
    () => ({
      stone: wallMat("flat", STONE, 1, 0.8),
      stoneShade: wallMat("flat", STONE_SHADE, 1, 0.86),
      frame: wallMat("flat", FRAME, 1, 0.58),
      slate: wallMat("flat", SLATE, 1, 0.78),
      ridge: wallMat("flat", RIDGE, 1, 0.68, 0.2),
      brick: wallMat("brick", BRICK, 0.5, 0.92),
      pot: wallMat("flat", POT, 1, 0.86),
      recess: wallMat("flat", RECESS, 1, 0.96),
      pane: glassMat(PANE, 0.16, 0.45),
      door: wallMat("flat", DOOR, 1, 0.48),
      hedge: wallMat("flat", HEDGE, 1, 0.98),
      clipped: wallMat("flat", CLIPPED, 1, 0.98),
      cypress: wallMat("flat", CYPRESS, 1, 0.98),
      trunk: wallMat("flat", TRUNK, 1, 0.96),
      water: glassMat(WATER, 0.08, 0.35),
      flowerPink: wallMat("flat", "#e58fb3", 1, 0.9),
      flowerWhite: wallMat("flat", "#f6f1e6", 1, 0.9),
    }),
    [],
  );

  // Local polygon-offset materials for draped ground patches (disposed on unmount).
  const drapedMat = useMemo(
    () => ({
      gravel: new THREE.MeshStandardMaterial({ color: GRAVEL, roughness: 0.96, ...off(-3) }),
      lawn: new THREE.MeshStandardMaterial({ color: LAWN, roughness: 0.98, ...off(-5) }),
      mulch: new THREE.MeshStandardMaterial({ color: MULCH, roughness: 1, ...off(-5) }),
      rim: new THREE.MeshStandardMaterial({ color: STONE, roughness: 0.82, ...off(-6) }),
    }),
    [],
  );
  useEffect(() => {
    return () => {
      for (const m of Object.values(drapedMat)) m.dispose();
    };
  }, [drapedMat]);

  const roof = useMemo(() => hipRoof(L.b, L.n), [L]);
  useEffect(() => () => roof.roof.dispose(), [roof]);

  // Nearby small outbuildings get matching slate hipped roofs.
  const outbuildingRoofs = useMemo(
    () =>
      campus.buildings
        .filter((o) => o.kind === "default" && Math.hypot(o.obb.x - L.b.obb.x, o.obb.z - L.b.obb.z) < 70 && o.obb.length < 30)
        .map((o) => hipRoof(o).roof),
    [campus, L],
  );
  useEffect(() => {
    return () => {
      for (const g of outbuildingRoofs) g.dispose();
    };
  }, [outbuildingRoofs]);

  const walls = useMemo(() => wallDetails(campus, L), [campus, L]);

  /* Formal grounds geometry: forecourt, approach, island, path, garden. */
  const ground = useMemo(() => {
    const cc = at(L, L.court.t);
    const gc = at(L, L.garden.t);
    return {
      court: annulus(campus, cc, L.island + 0.5, L.court.r, 0.06),
      courtRim: annulus(campus, cc, L.court.r, L.court.r + 0.45, 0.08),
      approach: strip(campus, L, -0.5, L.court.t - L.court.r + 2, -(L.portico.width / 2 + 4.5), L.portico.width / 2 + 4.5, 0.05),
      islandLawn: annulus(campus, cc, 0, L.island, 0.08),
      islandRim: annulus(campus, cc, L.island, L.island + 0.5, 0.1),
      path: strip(campus, L, L.path.t0 - 1, L.path.t1 + 0.5, -L.path.w / 2, L.path.w / 2, 0.05),
      gardenRing: annulus(campus, gc, L.garden.r - 0.45, L.garden.r + 0.45, 0.06),
      gardenBed: annulus(campus, gc, 0, 2.8, 0.07),
    };
  }, [campus, L]);
  useEffect(() => {
    return () => {
      for (const g of Object.values(ground)) g.dispose();
    };
  }, [ground]);

  /* Hedges, pleached trees, columnar cypresses flanking the portico, fountain, urn, flowers. */
  const planting = useMemo(() => {
    const hedges: THREE.Matrix4[] = [];
    const crowns: THREE.Matrix4[] = [];
    const trunks: THREE.Matrix4[] = [];
    const cypresses: THREE.Matrix4[] = [];
    const pink: THREE.Matrix4[] = [];
    const white: THREE.Matrix4[] = [];
    const shapes: StaticShape[] = [];
    const rot = facing(L);
    const R = L.court.r;

    const [ccx, ccz] = at(L, L.court.t);
    const segs: [number, number, number, number, number][] = [];
    for (const r of campus.roads) {
      if (r.kind !== "road") continue;
      for (let i = 0; i < r.pts.length - 1; i++) {
        const [ax, az] = r.pts[i];
        const [bx, bz] = r.pts[i + 1];
        if (Math.min(Math.hypot(ax - ccx, az - ccz), Math.hypot(bx - ccx, bz - ccz)) < 200) segs.push([ax, az, bx, bz, r.w / 2]);
      }
    }
    const onRoad = (x: number, z: number, margin: number) =>
      segs.some(([ax, az, bx, bz, hw]) => {
        const vx = bx - ax, vz = bz - az;
        const k = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz || 1)));
        return Math.hypot(x - (ax + vx * k), z - (az + vz * k)) < hw + margin;
      });
    const hedgeBox = (t0: number, t1: number, s0: number, s1: number, h: number) => {
      const [x, z] = at(L, (t0 + t1) / 2, (s0 + s1) / 2);
      const ends = [at(L, t0, s0), at(L, t1, s1), at(L, t0, s1), at(L, t1, s0)].map(([ex, ez]) => campus.heightAt(ex, ez));
      const lo = Math.min(...ends) - 0.15;
      const hh = h + Math.max(...ends) - lo - 0.15;
      const sx = Math.abs(s1 - s0);
      const sz = Math.abs(t1 - t0);
      hedges.push(box(x, lo + hh / 2, z, sx, hh, sz, rot));
      shapes.push({ type: "box", x, y: lo + hh / 2, z, hx: sx / 2, hy: hh / 2, hz: sz / 2, rotY: rot });
    };
    const hedge = (t0: number, t1: number, s0: number, s1: number, h: number) => {
      const alongT = Math.abs(t1 - t0) >= Math.abs(s1 - s0);
      const len = alongT ? Math.abs(t1 - t0) : Math.abs(s1 - s0);
      const n = Math.max(1, Math.ceil(len));
      let start = -1;
      for (let k = 0; k <= n; k++) {
        const f = (k + 0.5) / n;
        const [x, z] = alongT ? at(L, t0 + (t1 - t0) * f, (s0 + s1) / 2) : at(L, (t0 + t1) / 2, s0 + (s1 - s0) * f);
        const open = k === n || onRoad(x, z, 1.5);
        if (!open && start < 0) start = k;
        if (open && start >= 0) {
          const a = start / n, b = k / n;
          if ((b - a) * len > 0.8) {
            if (alongT) hedgeBox(t0 + (t1 - t0) * a, t0 + (t1 - t0) * b, s0, s1, h);
            else hedgeBox(t0, t1, s0 + (s1 - s0) * a, s0 + (s1 - s0) * b, h);
          }
          start = -1;
        }
      }
    };
    const pleached = (t: number, s: number) => {
      const [x, z] = at(L, t, s);
      if (onRoad(x, z, 2.2)) return;
      const g = campus.heightAt(x, z);
      trunks.push(box(x, g + 1.2, z, 0.16, 2.4, 0.16, 0));
      crowns.push(box(x, g + 3.3, z, 1.35, 1.15, 1.35, rot));
      shapes.push({ type: "cylinder", x, y: g + 1.4, z, halfHeight: 1.4, radius: 0.22 });
    };

    for (const side of [-1, 1]) {
      const s0 = side * (R + 1.4);
      const s1 = side * (R + 2.6);
      hedge(L.court.t - R - 1, L.court.t + R + 1, Math.min(s0, s1), Math.max(s0, s1), 1.2);
      for (let t = L.court.t - R; t <= L.court.t + R + 0.1; t += 4) pleached(t, side * (R + 4.8));
      // Tall columnar evergreens tucked beside the portico & terrace (visible in public/mansion.jpeg)
      for (const sOff of [L.portico.width / 2 + 1.35, L.portico.width / 2 + 4.9]) {
        const [ex, ez] = at(L, 1.15, side * sOff);
        const eg = campus.heightAt(ex, ez);
        cypresses.push(box(ex, eg + 2.35, ez, 0.72, 4.7, 0.72, 0));
      }
    }
    const tf = L.court.t + R + 1.6;
    const gap = L.path.w / 2 + 1.2;
    for (const side of [-1, 1]) {
      const a = side * gap;
      const b = side * (R + 9);
      hedge(tf - 0.6, tf + 0.6, Math.min(a, b), Math.max(a, b), 1.0);
      for (let s = gap + 2; s <= R + 9; s += 4.4) pleached(tf + 2.6, side * s);
      const p0 = side * (L.path.w / 2 + 0.7);
      const p1 = side * (L.path.w / 2 + 1.5);
      hedge(L.path.t0 + 3, L.path.t0 + 12, Math.min(p0, p1), Math.max(p0, p1), 0.8);
    }

    // Tiered classical forecourt fountain (water discs strictly castShadow={false})
    const [fx, fz] = at(L, L.court.t);
    const fg = campus.heightAt(fx, fz);
    const fountain = [
      { m: "stone", y: fg + 0.1, r: 2.68, h: 0.2 },
      { m: "stone", y: fg + 0.42, r: 2.42, h: 0.64 },
      { m: "stoneShade", y: fg + 0.78, r: 2.58, h: 0.14 },
      { m: "water", y: fg + 0.7, r: 2.18, h: 0.08 },
      { m: "stone", y: fg + 1.0, r: 0.52, h: 0.56 },
      { m: "stone", y: fg + 1.55, r: 0.3, h: 0.9 },
      { m: "stone", y: fg + 2.02, r: 1.18, h: 0.24 },
      { m: "stoneShade", y: fg + 2.16, r: 1.26, h: 0.08 },
      { m: "water", y: fg + 2.12, r: 1.02, h: 0.05 },
      { m: "stone", y: fg + 2.52, r: 0.18, h: 0.72 },
      { m: "stone", y: fg + 2.95, r: 0.24, h: 0.26 },
    ] as const;
    shapes.push({ type: "cylinder", x: fx, y: fg + 0.45, z: fz, halfHeight: 0.45, radius: 2.55 });

    for (let i = 0; i < 60; i++) {
      const ang = (i / 60) * Math.PI * 2;
      const rr = 3.25 + (i % 2) * 0.38;
      const x = fx + Math.cos(ang) * rr;
      const z = fz + Math.sin(ang) * rr;
      (i % 3 === 0 ? white : pink).push(box(x, campus.heightAt(x, z) + 0.22, z, 0.2, 0.17, 0.2, 0));
    }

    const [gx, gz] = at(L, L.garden.t);
    const gg = campus.heightAt(gx, gz);
    for (let i = 0; i < 44; i++) {
      const ang = i * 2.399;
      const rr = 0.95 + Math.sqrt(i / 44) * 1.65;
      const x = gx + Math.cos(ang) * rr;
      const z = gz + Math.sin(ang) * rr;
      (i % 4 === 0 ? white : pink).push(box(x, campus.heightAt(x, z) + 0.22, z, 0.2, 0.17, 0.2, 0));
    }
    const urn = [
      { m: "stoneShade", y: gg + 0.12, r: 0.72, h: 0.24 },
      { m: "stone", y: gg + 0.62, r: 0.48, h: 0.85 },
      { m: "stone", y: gg + 1.24, r: 0.78, h: 0.46 },
      { m: "stoneShade", y: gg + 1.5, r: 0.88, h: 0.1 },
    ] as const;
    shapes.push({ type: "cylinder", x: gx, y: gg + 0.65, z: gz, halfHeight: 0.65, radius: 0.8 });
    return { hedges, crowns, trunks, cypresses, pink, white, shapes, fountain, urn, fx, fz, gx, gz };
  }, [campus, L]);

  /* Monumental tetrastyle portico + flanking formal terrace balustrade & steps. */
  const portico = useMemo(() => {
    const [px, pz] = L.mid;
    const rot = facing(L);
    const g = campus.heightAt(...at(L, L.portico.depth / 2));
    const W = L.portico.width;
    const D = L.portico.depth;
    const floor = g + 0.62;
    const entTop = L.b.top;
    const colH = entTop - 1.38 - floor;
    const cols = [-0.41, -0.145, 0.145, 0.41].map((k) => k * W * 0.96);

    const shapes: StaticShape[] = cols.map((cx) => {
      const [x, z] = at(L, D - 0.68, cx);
      return { type: "cylinder", x, y: floor + colH / 2, z, halfHeight: colH / 2, radius: 0.44 };
    });

    const pedH = 2.65;
    const pedW = W / 2 + 0.65;
    const pedShape = new THREE.Shape([new THREE.Vector2(-pedW, 0), new THREE.Vector2(pedW, 0), new THREE.Vector2(0, pedH)]);
    const pediment = new THREE.ExtrudeGeometry(pedShape, { depth: 0.28, bevelEnabled: false });

    const roofShape = new THREE.Shape([
      new THREE.Vector2(-pedW - 0.16, 0),
      new THREE.Vector2(pedW + 0.16, 0),
      new THREE.Vector2(0, pedH + 0.18),
    ]);
    const porticoRoof = new THREE.ExtrudeGeometry(roofShape, { depth: D + 0.6, bevelEnabled: false });

    // Flanking formal terrace balustrades & portico dentils batched into world-space matrices
    const pStone: THREE.Matrix4[] = [];
    const pShade: THREE.Matrix4[] = [];
    const pFrame: THREE.Matrix4[] = [];
    const pPane: THREE.Matrix4[] = [];
    const pRecess: THREE.Matrix4[] = [];

    // Portico entablature dentils across front & sides
    for (let sx = -W / 2 - 0.4; sx <= W / 2 + 0.41; sx += 0.56) {
      pStone.push(localMat(px, pz, rot, sx, entTop - 0.34, D + 0.18, 0.18, 0.18, 0.34));
    }
    for (const side of [-1, 1]) {
      for (let sz = 0.5; sz <= D + 0.1; sz += 0.56) {
        pStone.push(localMat(px, pz, rot, side * (W / 2 + 0.58), entTop - 0.34, sz, 0.34, 0.18, 0.18));
      }
    }

    // Flanking low formal terrace platforms & balustrades beside the portico
    const wingW = 5.4;
    const wingD = 2.6;
    for (const side of [-1, 1]) {
      const wx0 = side * (W / 2 + 0.6);
      const wx1 = side * (W / 2 + 0.6 + wingW);
      const wMid = (wx0 + wx1) / 2;
      pShade.push(localMat(px, pz, rot, wMid, floor - 0.38, wingD / 2, wingW, 0.76, wingD));
      pStone.push(localMat(px, pz, rot, wMid, floor + 0.04, wingD / 2, wingW + 0.16, 0.1, wingD + 0.16));
      // Front balustrade rail & balusters
      pStone.push(localMat(px, pz, rot, wMid, floor + 0.18, wingD - 0.14, wingW, 0.14, 0.22));
      pStone.push(localMat(px, pz, rot, wMid, floor + 0.84, wingD - 0.14, wingW + 0.1, 0.14, 0.28));
      const nb = 9;
      for (let i = 0; i < nb; i++) {
        const bx = wx0 + ((i + 0.5) * (wx1 - wx0)) / nb;
        pStone.push(localMat(px, pz, rot, bx, floor + 0.51, wingD - 0.14, 0.13, 0.54, 0.13));
      }
      // Outer end pier + return rail
      pStone.push(localMat(px, pz, rot, wx1, floor + 0.5, wingD - 0.14, 0.48, 1.0, 0.48));
      pStone.push(localMat(px, pz, rot, wx1, floor + 1.04, wingD - 0.14, 0.58, 0.08, 0.58));
      pStone.push(localMat(px, pz, rot, wx1, floor + 0.84, wingD / 2, 0.24, 0.14, wingD));
      pStone.push(localMat(px, pz, rot, wx1, floor + 0.18, wingD / 2, 0.2, 0.14, wingD));
      // Portico side balustrade between front corner pier and wall
      const psx = side * (W / 2 + 0.36);
      pStone.push(localMat(px, pz, rot, psx, floor + 0.18, D / 2 + 0.6, 0.22, 0.14, D - 1.4));
      pStone.push(localMat(px, pz, rot, psx, floor + 0.84, D / 2 + 0.6, 0.28, 0.14, D - 1.4));
      // Step cheek walls flanking the central front steps
      const stepW = W * 0.64;
      const cx = side * (stepW / 2 + 0.24);
      pShade.push(localMat(px, pz, rot, cx, g + 0.42, D + 0.9, 0.46, 0.95, 1.9));
      pStone.push(localMat(px, pz, rot, cx, g + 0.94, D + 0.9, 0.56, 0.1, 2.02));
    }

    // 3 grand second-floor multi-pane windows inside the portico bay
    for (const k of [-1, 0, 1]) {
      const wx = k * W * 0.29;
      const [fx, fz] = at(L, 0.28, wx);
      pushWindow(pRecess, pPane, pFrame, pStone, fx, fz, L.n[0], L.n[1], rot, floor + 6.3, 1.45, 2.45, false);
    }

    // Ground-floor flanking tall sidelight windows beside the central arched doorway
    for (const side of [-1, 1]) {
      const wx = side * W * 0.29;
      const [fx, fz] = at(L, 0.28, wx);
      pushWindow(pRecess, pPane, pFrame, pStone, fx, fz, L.n[0], L.n[1], rot, floor + 2.2, 1.38, 2.75, true);
    }

    const rakingLen = Math.hypot(pedW + 0.28, pedH + 0.16);
    const rakingAng = Math.atan2(pedH, pedW);

    return {
      px,
      pz,
      g,
      W,
      D,
      floor,
      entTop,
      colH,
      cols,
      shapes,
      pediment,
      porticoRoof,
      pedW,
      pedH,
      rakingLen,
      rakingAng,
      rot,
      pStone,
      pShade,
      pFrame,
      pPane,
      pRecess,
    };
  }, [campus, L]);
  useEffect(() => {
    return () => {
      portico.pediment.dispose();
      portico.porticoRoof.dispose();
    };
  }, [portico]);

  // Merge all instanced box batches by material to minimize draw calls.
  const batches = useMemo(
    () => ({
      stone: [...walls.stone, ...roof.chimneyStone, ...roof.dormerStone, ...portico.pStone],
      stoneShade: [...walls.stoneShade, ...portico.pShade],
      recess: [...walls.recess, ...roof.dormerRecess, ...portico.pRecess],
      frame: [...walls.frames, ...roof.dormerFrame, ...portico.pFrame],
      pane: [...walls.panes, ...roof.dormerPane, ...portico.pPane],
    }),
    [walls, roof, portico],
  );

  const colliders = useMemo(() => [...planting.shapes, ...portico.shapes], [planting, portico]);

  return (
    <group>
      {/* Compound slate hipped roof, ridge caps, dormers & tall brick chimneys */}
      <mesh geometry={roof.roof} material={shared.slate} castShadow={shadows} receiveShadow />
      {outbuildingRoofs.map((g, i) => (
        <mesh key={`o${i}`} geometry={g} material={shared.slate} castShadow={shadows} receiveShadow />
      ))}
      <Instances mats={roof.ridgeCaps} geometry={unitBox} material={shared.ridge} shadows={false} />
      <Instances mats={roof.chimneyBrick} geometry={unitBox} material={shared.brick} shadows={shadows} />
      <Instances mats={roof.chimneyPots} geometry={unitCyl} material={shared.pot} shadows={shadows} />
      <Instances mats={roof.dormerSlate} geometry={unitBox} material={shared.slate} shadows={shadows} />

      {/* Batched limestone trim, balustrades, quoins, cornice, dentils & windows */}
      <Instances mats={batches.stone} geometry={unitBox} material={shared.stone} shadows={shadows} />
      <Instances mats={batches.stoneShade} geometry={unitBox} material={shared.stoneShade} shadows={shadows} />
      <Instances mats={batches.recess} geometry={unitBox} material={shared.recess} shadows={false} />
      <Instances mats={batches.frame} geometry={unitBox} material={shared.frame} shadows={false} />
      <Instances mats={batches.pane} geometry={unitBox} material={shared.pane} shadows={false} />

      {/* Monumental tetrastyle limestone portico */}
      <group position={[portico.px, 0, portico.pz]} rotation={[0, portico.rot, 0]}>
        {/* Limestone-clad center bay back wall */}
        <mesh
          geometry={unitBox}
          material={shared.stone}
          position={[0, (portico.entTop + portico.g) / 2, 0.14]}
          scale={[portico.W + 0.2, portico.entTop - portico.g, 0.28]}
          receiveShadow
        />
        {/* Engaged outer pilasters against the limestone bay */}
        {[-1, 1].map((side) => (
          <mesh
            key={`pil${side}`}
            geometry={unitBox}
            material={shared.stoneShade}
            position={[side * (portico.W / 2 - 0.15), portico.floor + portico.colH / 2, 0.34]}
            scale={[0.56, portico.colH, 0.22]}
            castShadow={shadows}
            receiveShadow
          />
        ))}
        {/* Raised portico podium & 4 broad graduated limestone steps */}
        <mesh
          geometry={unitBox}
          material={shared.stoneShade}
          position={[0, portico.floor - 0.42, portico.D / 2]}
          scale={[portico.W + 1.2, 0.84, portico.D]}
          receiveShadow
        />
        <mesh
          geometry={unitBox}
          material={shared.stone}
          position={[0, portico.floor + 0.03, portico.D / 2]}
          scale={[portico.W + 1.34, 0.08, portico.D + 0.14]}
          receiveShadow
        />
        {[0, 1, 2, 3].map((k) => (
          <mesh
            key={k}
            geometry={unitBox}
            material={shared.stone}
            position={[0, portico.floor - 0.08 - k * 0.15, portico.D + 0.24 + k * 0.42]}
            scale={[portico.W * 0.64, 0.16, 0.44]}
            receiveShadow
          />
        ))}
        {/* 4 tapered classical columns with plinths, torus bases & flared capitals */}
        {portico.cols.map((x) => (
          <group key={x} position={[x, 0, portico.D - 0.68]}>
            <mesh geometry={unitTaperCyl} material={shared.frame} position={[0, portico.floor + portico.colH / 2, 0]} scale={[0.41, portico.colH - 0.7, 0.41]} castShadow={shadows} receiveShadow />
            <mesh geometry={unitBox} material={shared.stone} position={[0, portico.floor + 0.18, 0]} scale={[1.08, 0.36, 1.08]} receiveShadow />
            <mesh geometry={unitCyl} material={shared.stoneShade} position={[0, portico.floor + 0.42, 0]} scale={[0.48, 0.16, 0.48]} />
            <mesh geometry={unitCyl} material={shared.stoneShade} position={[0, portico.floor + portico.colH - 0.42, 0]} scale={[0.46, 0.16, 0.46]} />
            <mesh geometry={unitTaperCyl} material={shared.stone} position={[0, portico.floor + portico.colH - 0.24, 0]} rotation={[Math.PI, 0, 0]} scale={[0.52, 0.3, 0.52]} />
            <mesh geometry={unitBox} material={shared.stone} position={[0, portico.floor + portico.colH - 0.08, 0]} scale={[1.12, 0.2, 1.12]} />
          </group>
        ))}
        {/* Layered entablature: architrave, frieze, overhang cornice & pale soffit */}
        <mesh geometry={unitBox} material={shared.stone} position={[0, portico.entTop - 1.22, portico.D / 2 - 0.08]} scale={[portico.W + 1.0, 0.28, portico.D + 0.48]} castShadow={shadows} receiveShadow />
        <mesh geometry={unitBox} material={shared.stoneShade} position={[0, portico.entTop - 0.72, portico.D / 2 - 0.08]} scale={[portico.W + 0.86, 0.72, portico.D + 0.34]} castShadow={shadows} receiveShadow />
        <mesh geometry={unitBox} material={shared.stone} position={[0, portico.entTop - 0.14, portico.D / 2]} scale={[portico.W + 1.56, 0.32, portico.D + 0.96]} castShadow={shadows} receiveShadow />
        {/* Slate gable roof behind pediment + recessed limestone tympanum + raking cornice */}
        <mesh geometry={portico.porticoRoof} material={shared.slate} position={[0, portico.entTop + 0.02, -0.45]} castShadow={shadows} receiveShadow />
        <mesh geometry={portico.pediment} material={shared.stoneShade} position={[0, portico.entTop, portico.D + 0.16]} castShadow={shadows} receiveShadow />
        {/* Projecting raking cornice edges forming deep pediment shadow */}
        {[-1, 1].map((side) => (
          <mesh
            key={`rk${side}`}
            geometry={unitBox}
            material={shared.stone}
            position={[side * (portico.pedW / 2), portico.entTop + portico.pedH / 2 + 0.12, portico.D + 0.36]}
            rotation={[0, 0, -side * portico.rakingAng]}
            scale={[portico.rakingLen, 0.28, 0.44]}
            castShadow={shadows}
          />
        ))}
        {/* Carved circular medallion/oculus centered in the tympanum */}
        <mesh geometry={unitCyl} material={shared.stone} position={[0, portico.entTop + portico.pedH * 0.38, portico.D + 0.46]} rotation={[Math.PI / 2, 0, 0]} scale={[0.58, 0.14, 0.58]} />
        <mesh geometry={unitCyl} material={shared.recess} position={[0, portico.entTop + portico.pedH * 0.38, portico.D + 0.52]} rotation={[Math.PI / 2, 0, 0]} scale={[0.38, 0.06, 0.38]} />
        {/* Grand entrance doorway with molded surround, double doors & semicircular fanlight */}
        <mesh geometry={unitBox} material={shared.frame} position={[0, portico.floor + 2.15, 0.32]} scale={[2.45, 4.3, 0.12]} />
        <mesh geometry={unitBox} material={shared.door} position={[0, portico.floor + 1.65, 0.39]} scale={[2.0, 3.3, 0.06]} />
        <mesh geometry={unitBox} material={shared.frame} position={[0, portico.floor + 1.65, 0.43]} scale={[0.06, 3.3, 0.03]} />
        <mesh geometry={unitCyl} material={shared.pane} position={[0, portico.floor + 3.3, 0.4]} rotation={[Math.PI / 2, 0, 0]} scale={[0.98, 0.06, 0.98]} />
        <mesh geometry={unitBox} material={shared.frame} position={[0, portico.floor + 3.3, 0.44]} scale={[2.06, 0.1, 0.05]} />
      </group>

      {/* Forecourt, approach, island, path & axial garden */}
      <mesh geometry={ground.court} material={drapedMat.gravel} receiveShadow />
      <mesh geometry={ground.courtRim} material={drapedMat.rim} receiveShadow />
      <mesh geometry={ground.approach} material={drapedMat.gravel} receiveShadow />
      <mesh geometry={ground.path} material={drapedMat.gravel} receiveShadow />
      <mesh geometry={ground.islandLawn} material={drapedMat.lawn} receiveShadow />
      <mesh geometry={ground.islandRim} material={drapedMat.rim} receiveShadow />
      <mesh geometry={ground.gardenRing} material={drapedMat.rim} receiveShadow />
      <mesh geometry={ground.gardenBed} material={drapedMat.mulch} receiveShadow />

      {/* Tiered fountain & garden urn (flat water discs strictly castShadow={false}) */}
      {planting.fountain.map((p, i) => (
        <mesh
          key={`f${i}`}
          geometry={unitCyl}
          material={p.m === "water" ? shared.water : p.m === "stoneShade" ? shared.stoneShade : shared.stone}
          position={[planting.fx, p.y, planting.fz]}
          scale={[p.r, p.h, p.r]}
          castShadow={p.m !== "water" && shadows}
          receiveShadow
        />
      ))}
      {planting.urn.map((p, i) => (
        <mesh
          key={`u${i}`}
          geometry={unitCyl}
          material={p.m === "stoneShade" ? shared.stoneShade : shared.stone}
          position={[planting.gx, p.y, planting.gz]}
          scale={[p.r, p.h, p.r]}
          castShadow={shadows}
          receiveShadow
        />
      ))}

      {/* Formal planting */}
      <Instances mats={planting.hedges} geometry={unitBox} material={shared.hedge} shadows={shadows} />
      <Instances mats={planting.crowns} geometry={unitHead} material={shared.clipped} shadows={shadows} />
      <Instances mats={planting.trunks} geometry={unitBox} material={shared.trunk} shadows={shadows} />
      <Instances mats={planting.cypresses} geometry={unitCone} material={shared.cypress} shadows={shadows} />
      <Instances mats={planting.pink} geometry={unitBall} material={shared.flowerPink} shadows={false} />
      <Instances mats={planting.white} geometry={unitBall} material={shared.flowerWhite} shadows={false} />

      <StaticShapes shapes={colliders} />
    </group>
  );
}
