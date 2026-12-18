import type * as THREE from "three";
import type { Campus } from "./campus-data";

/**
 * Height of what is actually drawn on the ground. Roads, paths, parking and plazas are draped a
 * few centimetres above the terrain (more on cambered ground), so anything that rides on
 * `campus.heightAt` alone sits visibly inside them.
 *
 * Surface meshes register here as they are built: each triangle writes, at every CELL-sized grid
 * point it covers, how far it sits above the terrain there (the highest surface wins).
 * `rideHeight` adds the bilinearly interpolated lift to the terrain height, so wheels roll up
 * onto a road over about one cell instead of stepping.
 */
const CELL = 1;
const OFF = 1 << 15;
const key = (i: number, j: number) => (i + OFF) * 65536 + (j + OFF);

const lifts = new WeakMap<Campus, Map<number, number>>();
function liftsOf(campus: Campus) {
  let m = lifts.get(campus);
  if (!m) lifts.set(campus, (m = new Map()));
  return m;
}

/** Register a draped surface (world-space positions, indexed or not). Idempotent. */
export function addSurface(campus: Campus, g: THREE.BufferGeometry) {
  const m = liftsOf(campus);
  const pos = g.getAttribute("position");
  const idx = g.index;
  const n = idx ? idx.count : pos.count;
  const v = (k: number) => (idx ? idx.getX(k) : k);
  for (let t = 0; t + 2 < n; t += 3) {
    const a = v(t), b = v(t + 1), c = v(t + 2);
    const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
    const bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
    const cx = pos.getX(c), cy = pos.getY(c), cz = pos.getZ(c);
    const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(det) < 1e-9) continue;
    const i0 = Math.ceil(Math.min(ax, bx, cx) / CELL), i1 = Math.floor(Math.max(ax, bx, cx) / CELL);
    const j0 = Math.ceil(Math.min(az, bz, cz) / CELL), j1 = Math.floor(Math.max(az, bz, cz) / CELL);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const x = i * CELL, z = j * CELL;
        const w0 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / det;
        const w1 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / det;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
        const lift = w0 * ay + w1 * by + w2 * cy - campus.heightAt(x, z);
        if (lift <= 0) continue;
        const k = key(i, j);
        if ((m.get(k) ?? 0) < lift) m.set(k, lift);
      }
    }
  }
}

/** Metres a drawn surface sits above the terrain at (x, z); 0 off any surface. */
export function surfaceLift(campus: Campus, x: number, z: number) {
  const m = lifts.get(campus);
  if (!m || !m.size) return 0;
  const fx = x / CELL, fz = z / CELL;
  const i = Math.floor(fx), j = Math.floor(fz);
  const u = fx - i, w = fz - j;
  const l00 = m.get(key(i, j)) ?? 0;
  const l10 = m.get(key(i + 1, j)) ?? 0;
  const l01 = m.get(key(i, j + 1)) ?? 0;
  const l11 = m.get(key(i + 1, j + 1)) ?? 0;
  return (l00 * (1 - u) + l10 * u) * (1 - w) + (l01 * (1 - u) + l11 * u) * w;
}

/** Height a wheel or foot rests at: the terrain, or the road/path/parking drawn on top of it. */
export const rideHeight = (campus: Campus, x: number, z: number) => campus.heightAt(x, z) + surfaceLift(campus, x, z);
