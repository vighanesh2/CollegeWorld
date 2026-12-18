"use client";

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { BuildingData, Campus, XZ } from "@/lib/game/campus-data";
import { drapePatch, offset } from "@/lib/game/drape";
import { at, facing, mansionLayout, type MansionLayout } from "@/lib/game/mansion";
import { StaticShapes, type StaticShape } from "@/lib/game/static-colliders";
import { brickTexture } from "@/lib/game/textures";

/**
 * De Seversky Mansion, after the aerial reference photo (public/mansion.jpeg): red brick with
 * white stone quoins and cornice, a slate hipped roof with dormers and chimneys, white-framed
 * sash windows, a white two-storey portico, and the formal grounds in front of it (see
 * lib/game/mansion.ts for the layout). The walls themselves are the extruded OSM footprint
 * drawn by <Buildings>; this adds everything else.
 */

const STONE = "#eeeae0";
const SLATE = "#596069";
const PANE = "#26313a";
const HEDGE = "#3f6b32";
const CLIPPED = "#557f3a";
const GRAVEL = "#ddd4c1";
const WATER = "#6f9fb8";

const UP = new THREE.Vector3(0, 1, 0);

/* ------------------------------------------------------------------ roof */

type Rect = { x0: number; x1: number; z0: number; z1: number };

/**
 * The footprint is rectilinear in its bounding-box frame: snap it to a grid there, fill the
 * cells that are inside, and merge them greedily into rectangles. Each rectangle gets a hipped
 * roof with the same pitch, so where they meet the roofs intersect like a real compound roof.
 */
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

const PITCH = 0.62; // rise per metre (~32 degrees)
const EAVE = 0.5;

type RoofBits = {
  roof: THREE.BufferGeometry;
  chimneys: { x: number; z: number; y: number; h: number; rot: number }[];
  dormers: { x: number; z: number; y: number; rot: number }[];
};

function hipRoof(b: BuildingData): RoofBits {
  const { rects, toWorld, angle } = footprintRects(b);
  const pos: number[] = [];
  const y0 = b.top;
  const tri = (p: [number, number, number][]) => {
    // Order each triangle so it faces up/out.
    const [a, bb, c] = p;
    const ux = bb[0] - a[0], uz = bb[2] - a[2];
    const vx = c[0] - a[0], vz = c[2] - a[2];
    const ny = uz * vx - ux * vz; // y component of (b - a) x (c - a)
    const list = ny >= 0 ? [a, bb, c] : [a, c, bb];
    for (const q of list) pos.push(q[0], q[1], q[2]);
  };
  const chimneys: RoofBits["chimneys"] = [];
  const dormers: RoofBits["dormers"] = [];
  for (const r of rects) {
    const X0 = r.x0 - EAVE, X1 = r.x1 + EAVE, Z0 = r.z0 - EAVE, Z1 = r.z1 + EAVE;
    const dx = X1 - X0;
    const dz = Z1 - Z0;
    const alongX = dx >= dz;
    const half = (alongX ? dz : dx) / 2;
    const rise = Math.min(6.5, half * PITCH);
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
      tri([c00, c10, r1]); tri([c00, r1, r0]); // z0 side
      tri([c01, r0, r1]); tri([c01, r1, c11]); // z1 side
      tri([c00, r0, c01]); // x0 end
      tri([c10, c11, r1]); // x1 end
    } else {
      tri([c00, c01, r1]); tri([c00, r1, r0]); // x0 side
      tri([c10, r0, r1]); tri([c10, r1, c11]); // x1 side
      tri([c00, r0, c10]); // z0 end
      tri([c01, c11, r1]); // z1 end
    }

    const len = alongX ? dx : dz;
    const area = (r.x1 - r.x0) * (r.z1 - r.z0);
    // Chimneys near both ends of the ridge on the larger blocks.
    if (area > 140) {
      for (const k of [0.18, 0.82]) {
        const lx = alongX ? X0 + dx * k : (X0 + X1) / 2 + half * 0.35;
        const lz = alongX ? (Z0 + Z1) / 2 + half * 0.35 : Z0 + dz * k;
        const [x, z] = toWorld(lx, lz);
        chimneys.push({ x, z, y: y0, h: rise + 2.4, rot: -angle });
      }
    }
    // Dormers on both long slopes of blocks with a long enough ridge.
    const ridge = len - 2 * half;
    if (ridge > 7 && half > 4) {
      const n = Math.max(1, Math.floor(ridge / 5.5));
      const inset = 2.1; // plan distance from the eave line
      const yb = y0 + (inset - 1.2) * PITCH - 0.15; // front face (1.2 m out) sits on the slope
      for (let k = 0; k < n; k++) {
        const along = (alongX ? X0 : Z0) + half + ((k + 0.5) * ridge) / n;
        for (const side of [-1, 1]) {
          let lx: number, lz: number, rot: number;
          if (alongX) {
            lx = along;
            lz = side < 0 ? Z0 + inset : Z1 - inset;
            // local +z of the dormer faces out of the slope: world direction of local (0, side)
            rot = Math.atan2(side * -Math.sin(angle), side * Math.cos(angle));
          } else {
            lz = along;
            lx = side < 0 ? X0 + inset : X1 - inset;
            rot = Math.atan2(side * Math.cos(angle), side * Math.sin(angle));
          }
          const [x, z] = toWorld(lx, lz);
          dormers.push({ x, z, y: yb, rot });
        }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return { roof: g, chimneys, dormers };
}

/* --------------------------------------------------------- wall details */

type Edge = { x1: number; z1: number; x2: number; z2: number; len: number; u: XZ; n: XZ };

function edges(b: BuildingData): Edge[] {
  const pts = b.pts;
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    a += x1 * z2 - x2 * z1;
  }
  const sign = a > 0 ? 1 : -1;
  return pts.map(([x1, z1], i) => {
    const [x2, z2] = pts[(i + 1) % pts.length];
    const len = Math.hypot(x2 - x1, z2 - z1) || 1;
    const u: XZ = [(x2 - x1) / len, (z2 - z1) / len];
    return { x1, z1, x2, z2, len, u, n: [u[1] * sign, -u[0] * sign] as XZ };
  });
}

const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, rot: number) =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromAxisAngle(UP, rot),
    new THREE.Vector3(sx, sy, sz),
  );

/** Stone trim (quoins, cornice, belt course) and window frames/panes as instance matrices. */
function wallDetails(campus: Campus, L: MansionLayout) {
  const b = L.b;
  const stone: THREE.Matrix4[] = [];
  const frames: THREE.Matrix4[] = [];
  const panes: THREE.Matrix4[] = [];
  for (const e of edges(b)) {
    const rot = Math.atan2(e.n[0], e.n[1]);
    const mx = (e.x1 + e.x2) / 2;
    const mz = (e.z1 + e.z2) / 2;
    const g = campus.heightAt(mx, mz);
    // Cornice and belt course run the full edge (a little longer, so corners close).
    stone.push(box(mx + e.n[0] * 0.3, b.top - 0.35, mz + e.n[1] * 0.3, e.len + 0.9, 0.7, 0.6, rot));
    stone.push(box(mx + e.n[0] * 0.12, g + 4.3, mz + e.n[1] * 0.12, e.len + 0.4, 0.28, 0.24, rot));
    // Quoins at the start vertex of every edge.
    const hq = b.top - 0.7 - (b.base - 0.2);
    stone.push(box(e.x1, b.base - 0.2 + hq / 2, e.z1, 0.75, hq, 0.75, rot));
    if (e.len < 3) continue;
    const isFront = Math.abs(mx - L.mid[0]) < 0.01 && Math.abs(mz - L.mid[1]) < 0.01;
    const n = Math.max(1, Math.floor((e.len - 1) / 3.3));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) * (e.len / n);
      if (isFront && Math.abs(t - e.len / 2) < L.portico.width / 2 + 0.8) continue;
      const px = e.x1 + e.u[0] * t;
      const pz = e.z1 + e.u[1] * t;
      const gw = campus.heightAt(px, pz);
      const rows: [number, number][] = [
        [gw + 1.9, 2.1],
        [gw + 5.9, 2.0],
        [gw + 9.3, 1.3],
      ];
      for (const [y, h] of rows) {
        if (y + h / 2 > b.top - 1) continue;
        frames.push(box(px + e.n[0] * 0.05, y, pz + e.n[1] * 0.05, 1.5, h + 0.35, 1, rot));
        panes.push(box(px + e.n[0] * 0.08, y, pz + e.n[1] * 0.08, 1.12, h, 1, rot));
      }
    }
  }
  return { stone, frames, panes };
}

function Instances({ mats, geometry, material, shadows }: { mats: THREE.Matrix4[]; geometry: THREE.BufferGeometry; material: THREE.Material; shadows?: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    mats.forEach((mat, i) => m.setMatrixAt(i, mat));
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
  }, [mats]);
  if (mats.length === 0) return null;
  return <instancedMesh ref={ref} args={[geometry, material, mats.length]} castShadow={shadows} receiveShadow />;
}

/* -------------------------------------------------------------- grounds */

const annulus = (campus: Campus, c: XZ, r0: number, r1: number, lift: number) =>
  drapePatch(campus, 72, Math.max(1, Math.ceil((r1 - r0) / 2)), (u, v) => {
    const ang = u * Math.PI * 2;
    const r = r0 + (r1 - r0) * v;
    return [c[0] + Math.cos(ang) * r, c[1] + Math.sin(ang) * r];
  }, lift);

/** Rectangle in the façade frame: t0..t1 out from the wall, s0..s1 along it. */
const strip = (campus: Campus, L: MansionLayout, t0: number, t1: number, s0: number, s1: number, lift: number) =>
  drapePatch(campus, Math.max(1, Math.ceil((t1 - t0) / 2.5)), Math.max(1, Math.ceil((s1 - s0) / 2.5)), (u, v) =>
    at(L, t0 + (t1 - t0) * u, s0 + (s1 - s0) * v), lift);

const off = offset;

/* ---------------------------------------------------------------- scene */

export function Mansion({ campus, shadows }: { campus: Campus; shadows: boolean }) {
  const L = useMemo(() => mansionLayout(campus.buildings, campus.landmarks), [campus]);
  if (!L) return null;
  return <MansionScene campus={campus} L={L} shadows={shadows} />;
}

function MansionScene({ campus, L, shadows }: { campus: Campus; L: MansionLayout; shadows: boolean }) {
  const mat = useMemo(() => {
    const brick = brickTexture().clone();
    brick.repeat.set(0.5, 0.5);
    brick.needsUpdate = true;
    return {
      stone: new THREE.MeshStandardMaterial({ color: STONE, roughness: 0.8 }),
      slate: new THREE.MeshStandardMaterial({ color: SLATE, roughness: 0.75, side: THREE.DoubleSide, flatShading: true }),
      frame: new THREE.MeshStandardMaterial({ color: "#f7f5ef", roughness: 0.6 }),
      pane: new THREE.MeshStandardMaterial({ color: PANE, roughness: 0.2, metalness: 0.4 }),
      brick: new THREE.MeshStandardMaterial({ map: brick, roughness: 0.9 }),
      hedge: new THREE.MeshStandardMaterial({ color: HEDGE, roughness: 1 }),
      clipped: new THREE.MeshStandardMaterial({ color: CLIPPED, roughness: 1 }),
      trunk: new THREE.MeshStandardMaterial({ color: "#5a4636", roughness: 1 }),
      gravel: new THREE.MeshStandardMaterial({ color: GRAVEL, roughness: 1, ...off(-3) }),
      lawn: new THREE.MeshStandardMaterial({ color: "#5d9447", roughness: 1, ...off(-5) }),
      mulch: new THREE.MeshStandardMaterial({ color: "#6b4b3a", roughness: 1, ...off(-5) }),
      rim: new THREE.MeshStandardMaterial({ color: STONE, roughness: 0.8, ...off(-6) }),
      water: new THREE.MeshStandardMaterial({ color: WATER, roughness: 0.1, metalness: 0.3 }),
      door: new THREE.MeshStandardMaterial({ color: "#2a2f2c", roughness: 0.5 }),
      flowerPink: new THREE.MeshStandardMaterial({ color: "#e58fb3", roughness: 0.9 }),
      flowerWhite: new THREE.MeshStandardMaterial({ color: "#f6f1e6", roughness: 0.9 }),
    };
  }, []);
  useEffect(() => {
    return () => {
      mat.brick.map?.dispose();
      for (const m of Object.values(mat)) m.dispose();
    };
  }, [mat]);
  const geo = useMemo(
    () => ({
      box: new THREE.BoxGeometry(1, 1, 1),
      plane: new THREE.PlaneGeometry(1, 1),
      cyl: new THREE.CylinderGeometry(1, 1, 1, 16),
      ball: new THREE.SphereGeometry(1, 8, 6),
      head: new THREE.IcosahedronGeometry(1, 2),
    }),
    [],
  );
  useEffect(() => {
    return () => {
      for (const g of Object.values(geo)) g.dispose();
    };
  }, [geo]);

  const roof = useMemo(() => hipRoof(L.b), [L]);
  useEffect(() => () => roof.roof.dispose(), [roof]);
  // Small outbuildings beside the house get the same slate hipped roof instead of a flat top.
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

  /* Grounds geometry: forecourt, approach, island, path, garden. */
  const ground = useMemo(() => {
    const cc = at(L, L.court.t);
    const gc = at(L, L.garden.t);
    return {
      court: annulus(campus, cc, L.island + 0.5, L.court.r, 0.06),
      approach: strip(campus, L, -0.5, L.court.t - L.court.r + 2, -(L.portico.width / 2 + 3), L.portico.width / 2 + 3, 0.05),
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

  /* Hedges, pleached trees, fountain parts, flowers, plus their colliders. */
  const planting = useMemo(() => {
    const hedges: THREE.Matrix4[] = [];
    const crowns: THREE.Matrix4[] = [];
    const trunks: THREE.Matrix4[] = [];
    const pink: THREE.Matrix4[] = [];
    const white: THREE.Matrix4[] = [];
    const shapes: StaticShape[] = [];
    const rot = facing(L);
    const R = L.court.r;
    // Roads that run into the forecourt: hedges and tree rows leave gaps for them.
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
    /** A clipped hedge, split into pieces wherever a road crosses it. */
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
    const pleached = (t: number, s: number) => {
      const [x, z] = at(L, t, s);
      if (onRoad(x, z, 2.2)) return;
      const g = campus.heightAt(x, z);
      trunks.push(box(x, g + 1.2, z, 0.16, 2.4, 0.16, 0));
      crowns.push(box(x, g + 3.3, z, 1.35, 1.15, 1.35, rot)); // clipped round head (sphere radii)
      shapes.push({ type: "cylinder", x, y: g + 1.4, z, halfHeight: 1.4, radius: 0.22 });
    };
    // Clipped hedges hugging both sides of the forecourt, with double rows of pleached trees behind.
    for (const side of [-1, 1]) {
      const s0 = side * (R + 1.4);
      const s1 = side * (R + 2.6);
      hedge(L.court.t - R - 1, L.court.t + R + 1, Math.min(s0, s1), Math.max(s0, s1), 1.2);
      for (let t = L.court.t - R; t <= L.court.t + R + 0.1; t += 4) pleached(t, side * (R + 4.8));
    }
    // Front hedge across the lawn, open for the path, lined with pleached trees.
    const tf = L.court.t + R + 1.6;
    const gap = L.path.w / 2 + 1.2;
    for (const side of [-1, 1]) {
      const a = side * gap;
      const b = side * (R + 9);
      hedge(tf - 0.6, tf + 0.6, Math.min(a, b), Math.max(a, b), 1.0);
      for (let s = gap + 2; s <= R + 9; s += 4.4) pleached(tf + 2.6, side * s);
      // Low hedges flanking the first stretch of the path.
      const p0 = side * (L.path.w / 2 + 0.7);
      const p1 = side * (L.path.w / 2 + 1.5);
      hedge(L.path.t0 + 3, L.path.t0 + 12, Math.min(p0, p1), Math.max(p0, p1), 0.8);
    }

    // Forecourt fountain: basin, water, pedestal, bowl, finial.
    const [fx, fz] = at(L, L.court.t);
    const fg = campus.heightAt(fx, fz);
    const fountain = [
      { m: "stone", y: fg + 0.35, r: 2.4, h: 0.7 },
      { m: "water", y: fg + 0.62, r: 2.15, h: 0.1 },
      { m: "stone", y: fg + 1.2, r: 0.35, h: 1.4 },
      { m: "stone", y: fg + 1.95, r: 1.1, h: 0.3 },
      { m: "water", y: fg + 2.1, r: 0.95, h: 0.06 },
      { m: "stone", y: fg + 2.5, r: 0.18, h: 0.9 },
    ] as const;
    shapes.push({ type: "cylinder", x: fx, y: fg + 0.4, z: fz, halfHeight: 0.4, radius: 2.4 });
    // Flowers ringing the fountain on the island.
    for (let i = 0; i < 56; i++) {
      const ang = (i / 56) * Math.PI * 2;
      const rr = 3.3 + (i % 2) * 0.35;
      const x = fx + Math.cos(ang) * rr;
      const z = fz + Math.sin(ang) * rr;
      (i % 3 === 0 ? white : pink).push(box(x, campus.heightAt(x, z) + 0.22, z, 0.2, 0.17, 0.2, 0));
    }
    // Garden: a central bed with an urn on a plinth.
    const [gx, gz] = at(L, L.garden.t);
    const gg = campus.heightAt(gx, gz);
    for (let i = 0; i < 40; i++) {
      const ang = i * 2.399;
      const rr = 0.9 + Math.sqrt(i / 40) * 1.7;
      const x = gx + Math.cos(ang) * rr;
      const z = gz + Math.sin(ang) * rr;
      (i % 4 === 0 ? white : pink).push(box(x, campus.heightAt(x, z) + 0.22, z, 0.2, 0.17, 0.2, 0));
    }
    const urn = [
      { m: "stone", y: gg + 0.5, r: 0.55, h: 1.0 },
      { m: "stone", y: gg + 1.25, r: 0.75, h: 0.5 },
    ] as const;
    shapes.push({ type: "cylinder", x: gx, y: gg + 0.6, z: gz, halfHeight: 0.6, radius: 0.75 });
    return { hedges, crowns, trunks, pink, white, shapes, fountain, urn, fx, fz, gx, gz };
  }, [campus, L]);

  /* Portico in the façade's local frame (origin at the wall's middle, +z out of the wall). */
  const portico = useMemo(() => {
    const [px, pz] = L.mid;
    const g = campus.heightAt(...at(L, L.portico.depth / 2));
    const W = L.portico.width;
    const D = L.portico.depth;
    const floor = g + 0.45;
    const entTop = L.b.top;
    const colH = entTop - 1.3 - floor;
    const cols = [-0.42, -0.14, 0.14, 0.42].map((k) => k * W * 0.95);
    const shapes: StaticShape[] = cols.map((cx) => {
      const [x, z] = at(L, D - 0.7, cx);
      return { type: "cylinder", x, y: floor + colH / 2, z, halfHeight: colH / 2, radius: 0.45 };
    });
    const ped = new THREE.Shape([new THREE.Vector2(-W / 2 - 0.6, 0), new THREE.Vector2(W / 2 + 0.6, 0), new THREE.Vector2(0, 2.6)]);
    const pediment = new THREE.ExtrudeGeometry(ped, { depth: D + 0.6, bevelEnabled: false });
    return { px, pz, g, W, D, floor, entTop, colH, cols, shapes, pediment, rot: facing(L) };
  }, [campus, L]);
  useEffect(() => () => portico.pediment.dispose(), [portico]);

  const colliders = useMemo(() => [...planting.shapes, ...portico.shapes], [planting, portico]);

  return (
    <group>
      {/* Roof, dormers, chimneys */}
      <mesh geometry={roof.roof} material={mat.slate} castShadow={shadows} receiveShadow />
      {outbuildingRoofs.map((g, i) => (
        <mesh key={`o${i}`} geometry={g} material={mat.slate} castShadow={shadows} receiveShadow />
      ))}
      {roof.dormers.map((d, i) => (
        <group key={`d${i}`} position={[d.x, d.y, d.z]} rotation={[0, d.rot, 0]}>
          <mesh geometry={geo.box} material={mat.stone} position={[0, 0.95, 0]} scale={[1.7, 1.9, 2.4]} castShadow={shadows} />
          <mesh geometry={geo.box} material={mat.slate} position={[0, 2.05, -0.1]} rotation={[0, 0, Math.PI / 4]} scale={[1.45, 1.45, 2.6]} />
          <mesh geometry={geo.plane} material={mat.pane} position={[0, 0.95, 1.21]} scale={[0.95, 1.3, 1]} />
        </group>
      ))}
      {roof.chimneys.map((c, i) => (
        <group key={`c${i}`} position={[c.x, c.y, c.z]} rotation={[0, c.rot, 0]}>
          <mesh geometry={geo.box} material={mat.brick} position={[0, c.h / 2, 0]} scale={[1.5, c.h, 0.95]} castShadow={shadows} />
          <mesh geometry={geo.box} material={mat.stone} position={[0, c.h + 0.12, 0]} scale={[1.75, 0.25, 1.2]} />
        </group>
      ))}

      {/* Stone trim and windows */}
      <Instances mats={walls.stone} geometry={geo.box} material={mat.stone} shadows={shadows} />
      <Instances mats={walls.frames} geometry={geo.plane} material={mat.frame} />
      <Instances mats={walls.panes} geometry={geo.plane} material={mat.pane} />

      {/* Portico: limestone centre bay, podium, steps, columns, entablature, pediment, door */}
      <group position={[portico.px, 0, portico.pz]} rotation={[0, portico.rot, 0]}>
        <mesh geometry={geo.box} material={mat.stone} position={[0, (portico.entTop + portico.g) / 2, 0.12]} scale={[portico.W, portico.entTop - portico.g, 0.3]} receiveShadow />
        <mesh geometry={geo.box} material={mat.stone} position={[0, portico.g + 0.1, portico.D / 2]} scale={[portico.W + 1.2, 0.7, portico.D]} receiveShadow />
        {[0, 1, 2].map((k) => (
          <mesh key={k} geometry={geo.box} material={mat.stone} position={[0, portico.g + 0.32 - k * 0.15, portico.D + 0.35 + k * 0.4]} scale={[portico.W * 0.6, 0.3, 0.4]} receiveShadow />
        ))}
        {portico.cols.map((x) => (
          <group key={x} position={[x, 0, portico.D - 0.7]}>
            <mesh geometry={geo.cyl} material={mat.frame} position={[0, portico.floor + portico.colH / 2, 0]} scale={[0.42, portico.colH, 0.42]} castShadow={shadows} />
            <mesh geometry={geo.box} material={mat.stone} position={[0, portico.floor + 0.18, 0]} scale={[1.05, 0.36, 1.05]} />
            <mesh geometry={geo.box} material={mat.stone} position={[0, portico.floor + portico.colH - 0.2, 0]} scale={[1.05, 0.4, 1.05]} />
          </group>
        ))}
        <mesh geometry={geo.box} material={mat.stone} position={[0, portico.entTop - 0.65, portico.D / 2 - 0.1]} scale={[portico.W + 1.2, 1.3, portico.D + 0.6]} castShadow={shadows} />
        <mesh geometry={portico.pediment} material={mat.stone} position={[0, portico.entTop, -0.4]} castShadow={shadows} />
        <mesh geometry={geo.box} material={mat.door} position={[0, portico.floor + 1.6, 0.29]} scale={[1.9, 3.2, 0.05]} />
        <mesh geometry={geo.cyl} material={mat.pane} position={[0, portico.floor + 3.2, 0.29]} rotation={[Math.PI / 2, 0, 0]} scale={[0.95, 0.05, 0.95]} />
        {[-1, 0, 1].map((k) => (
          <group key={k} position={[k * portico.W * 0.3, portico.floor + 5.6, 0.29]}>
            <mesh geometry={geo.plane} material={mat.frame} scale={[1.5, 2.3, 1]} />
            <mesh geometry={geo.plane} material={mat.pane} position={[0, 0, 0.02]} scale={[1.12, 1.95, 1]} />
          </group>
        ))}
      </group>

      {/* Forecourt, approach, island, path and garden surfaces */}
      <mesh geometry={ground.court} material={mat.gravel} receiveShadow />
      <mesh geometry={ground.approach} material={mat.gravel} receiveShadow />
      <mesh geometry={ground.path} material={mat.gravel} receiveShadow />
      <mesh geometry={ground.islandLawn} material={mat.lawn} receiveShadow />
      <mesh geometry={ground.islandRim} material={mat.rim} receiveShadow />
      <mesh geometry={ground.gardenRing} material={mat.rim} receiveShadow />
      <mesh geometry={ground.gardenBed} material={mat.mulch} receiveShadow />

      {/* Fountain and urn */}
      {planting.fountain.map((p, i) => (
        <mesh key={`f${i}`} geometry={geo.cyl} material={p.m === "water" ? mat.water : mat.stone} position={[planting.fx, p.y, planting.fz]} scale={[p.r, p.h, p.r]} castShadow={shadows && p.m !== "water"} />
      ))}
      {planting.urn.map((p, i) => (
        <mesh key={`u${i}`} geometry={geo.cyl} material={mat.stone} position={[planting.gx, p.y, planting.gz]} scale={[p.r, p.h, p.r]} castShadow={shadows} />
      ))}

      {/* Planting */}
      <Instances mats={planting.hedges} geometry={geo.box} material={mat.hedge} shadows={shadows} />
      <Instances mats={planting.crowns} geometry={geo.head} material={mat.clipped} shadows={shadows} />
      <Instances mats={planting.trunks} geometry={geo.box} material={mat.trunk} />
      <Instances mats={planting.pink} geometry={geo.ball} material={mat.flowerPink} />
      <Instances mats={planting.white} geometry={geo.ball} material={mat.flowerWhite} />

      <StaticShapes shapes={colliders} />
    </group>
  );
}
