import type { BuildingData, LandmarkData, XZ } from "./campus-data";

/**
 * De Seversky Mansion grounds (after the aerial reference photo): a red-brick Georgian house with
 * a white columned portico, a circular gravel forecourt around a fountain framed by clipped hedges
 * and pleached trees, and a long axial path down the lawn to a round garden.
 *
 * Everything is laid out in a frame attached to the façade: `u` runs along the front wall, `n`
 * points out of it (away from the house), and `t` / `s` are distances along `n` / `u` from the
 * middle of the front wall.
 */
export type MansionLayout = {
  b: BuildingData;
  /** Middle of the front wall. */
  mid: XZ;
  /** Unit vector along the front wall. */
  u: XZ;
  /** Unit outward normal of the front wall. */
  n: XZ;
  /** Length of the front wall (m). */
  wall: number;
  /** Portico: width along the wall and depth out from it. */
  portico: { width: number; depth: number };
  /** Forecourt circle (centre distance from the wall, radius). */
  court: { t: number; r: number };
  /** Fountain island in the middle of the forecourt. */
  island: number;
  /** Axial path from the forecourt to the garden. */
  path: { t0: number; t1: number; w: number };
  /** Round garden at the end of the path. */
  garden: { t: number; r: number };
};

export const MANSION_LANDMARK = "seversky";

/** World point at façade-frame coordinates (t out from the wall, s along it). */
export function at(L: MansionLayout, t: number, s = 0): XZ {
  return [L.mid[0] + L.n[0] * t + L.u[0] * s, L.mid[1] + L.n[1] * t + L.u[1] * s];
}

/** Façade-frame coordinates of a world point. */
export function frame(L: MansionLayout, x: number, z: number) {
  const dx = x - L.mid[0];
  const dz = z - L.mid[1];
  return { t: dx * L.n[0] + dz * L.n[1], s: dx * L.u[0] + dz * L.u[1] };
}

/** Rotation about +Y that turns local +Z onto the façade's outward normal. */
export function facing(L: MansionLayout) {
  return Math.atan2(L.n[0], L.n[1]);
}

/**
 * The front wall is the longest footprint edge whose outward normal points toward the landmark
 * approach point (which the geodata pipeline puts on the side facing the nearest road/path).
 */
export function mansionLayout(buildings: BuildingData[], landmarks: LandmarkData[]): MansionLayout | null {
  const b = buildings.find((x) => x.kind === "mansion");
  if (!b) return null;
  const pts = b.pts;
  const toward = landmarks.find((l) => l.id === MANSION_LANDMARK)?.at ?? [b.obb.x, b.obb.z + 1];
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    area += x1 * z2 - x2 * z1;
  }
  const sign = area > 0 ? 1 : -1;
  const tx = toward[0] - b.obb.x;
  const tz = toward[1] - b.obb.z;
  const tl = Math.hypot(tx, tz) || 1;
  let best: { len: number; mid: XZ; u: XZ; n: XZ } | null = null;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    const len = Math.hypot(x2 - x1, z2 - z1);
    if (len < 6) continue;
    const u: XZ = [(x2 - x1) / len, (z2 - z1) / len];
    const n: XZ = [u[1] * sign, -u[0] * sign];
    if ((n[0] * tx + n[1] * tz) / tl < 0.7) continue;
    if (!best || len > best.len) best = { len, mid: [(x1 + x2) / 2, (z1 + z2) / 2], u, n };
  }
  if (!best) return null;
  const courtR = 16;
  const portico = { width: Math.min(11, best.len * 0.32), depth: 4.2 };
  const courtT = portico.depth + 3 + courtR;
  const gardenR = 8.5;
  const pathT0 = courtT + courtR;
  const gardenT = pathT0 + 48 + gardenR;
  return {
    b,
    mid: best.mid,
    u: best.u,
    n: best.n,
    wall: best.len,
    portico,
    court: { t: courtT, r: courtR },
    island: 4.2,
    path: { t0: pathT0, t1: gardenT - gardenR, w: 3.2 },
    garden: { t: gardenT, r: gardenR },
  };
}

/** True inside the formal grounds, where the lawn-tree scatter must not put trees. */
export function inMansionGrounds(L: MansionLayout, x: number, z: number) {
  const { t, s } = frame(L, x, z);
  const { court, garden, path } = L;
  if (Math.hypot(t - court.t, s) < court.r + 9) return true; // forecourt, hedges, pleached rows
  if (t > -2 && t < court.t && Math.abs(s) < court.r + 9) return true; // between house and court
  if (t > path.t0 && t < path.t1 && Math.abs(s) < 7) return true; // axial path
  return Math.hypot(t - garden.t, s) < garden.r + 6;
}

/** True on the mansion's gravel, paths and planted beds (no grass tufts there). */
export function onMansionPaving(L: MansionLayout, x: number, z: number) {
  const { t, s } = frame(L, x, z);
  const { court, garden, path, portico } = L;
  if (Math.hypot(t - court.t, s) < court.r + 0.5) return true; // forecourt and fountain island
  if (t > -1 && t < court.t && Math.abs(s) < portico.width / 2 + 3.5) return true; // approach
  if (t > path.t0 - 1.5 && t < path.t1 + 1 && Math.abs(s) < path.w / 2 + 0.4) return true; // path
  const dg = Math.hypot(t - garden.t, s);
  return dg < 3.2 || Math.abs(dg - garden.r) < 0.8; // central bed and stone ring
}
