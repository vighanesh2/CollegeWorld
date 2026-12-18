import type { AreaData, BuildingData, RoadData, XZ } from "./campus-data";

/**
 * President's Stadium, after the aerial reference photo (public/athletics-football-field.jpg):
 * a standard 400 m track (blue, eight lanes) around an artificial-turf infield marked for
 * football, soccer and lacrosse, with a grandstand and press box along one straight.
 *
 * Laid out in a frame centred on the OSM "President Stadium" pitch: `a` along its long axis,
 * `b` across it. X / Y are distances along `a` / `b`.
 */
export type StadiumLayout = {
  c: XZ;
  a: XZ;
  b: XZ;
  /** Length of each straight (m). */
  straight: number;
  /** Inner edge radius of lane 1 (m). */
  ri: number;
  lanes: number;
  lane: number;
  /** Grandstand along one straight, outside the track. */
  stand: { side: 1 | -1; y0: number; len: number; rows: number; rowDepth: number; rise: number };
};

export const STADIUM_NAME = "President Stadium";

export const trackOuter = (S: StadiumLayout) => S.ri + S.lanes * S.lane;

export function toWorld(S: StadiumLayout, X: number, Y: number): XZ {
  return [S.c[0] + S.a[0] * X + S.b[0] * Y, S.c[1] + S.a[1] * X + S.b[1] * Y];
}

export function toLocal(S: StadiumLayout, x: number, z: number) {
  const dx = x - S.c[0];
  const dz = z - S.c[1];
  return { X: dx * S.a[0] + dz * S.a[1], Y: dx * S.b[0] + dz * S.b[1] };
}

/** Distance from the track's centre segment: the stadium shape is every point at distance < r. */
export function radial(S: StadiumLayout, X: number, Y: number) {
  return Math.hypot(Math.max(0, Math.abs(X) - S.straight / 2), Y);
}

/**
 * Local point on the oval of radius r at perimeter parameter u in [0, 1): first straight
 * (+Y side), the +X bend, the second straight, the -X bend. Same u gives matching points on
 * every radius, so rings between two radii mesh cleanly.
 */
export function ovalPoint(S: StadiumLayout, u: number, r: number): [number, number] {
  const h = S.straight / 2;
  const q = ((u % 1) + 1) % 1;
  const seg = Math.min(3, Math.floor(q * 4));
  const f = q * 4 - seg;
  if (seg === 0) return [-h + 2 * h * f, r];
  if (seg === 1) {
    const ang = Math.PI / 2 - Math.PI * f;
    return [h + Math.cos(ang) * r, Math.sin(ang) * r];
  }
  if (seg === 2) return [h - 2 * h * f, -r];
  const ang = -Math.PI / 2 - Math.PI * f;
  return [-h + Math.cos(ang) * r, Math.sin(ang) * r];
}

export function stadiumLayout(areas: AreaData[], roads: RoadData[], buildings: BuildingData[]): StadiumLayout | null {
  const pitch = areas.find((x) => x.name === STADIUM_NAME);
  if (!pitch || pitch.pts.length < 3) return null;
  const pts = pitch.pts;
  const c: XZ = [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  // Long axis = the pitch's longest edge.
  let best = { len: 0, a: [1, 0] as XZ };
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    const len = Math.hypot(x2 - x1, z2 - z1);
    if (len > best.len) best = { len, a: [(x2 - x1) / len, (z2 - z1) / len] };
  }
  const a = best.a;
  const b: XZ = [-a[1], a[0]];
  const base = { c, a, b, straight: 84.39, ri: 36.5, lanes: 4, lane: 1.22 };
  const stand = { len: 48, rows: 9, rowDepth: 0.85, rise: 0.42 };
  const y0 = base.ri + base.lanes * base.lane + 3;
  const depth = stand.rows * stand.rowDepth + 3; // rows plus the walkway / press box behind
  // Put the grandstand on the straight with the fewest roads and buildings in its footprint.
  const S0: StadiumLayout = { ...base, stand: { side: 1, y0, ...stand } };
  const crowd = (side: 1 | -1) => {
    let n = 0;
    const hit = ([x, z]: XZ) => {
      const { X, Y } = toLocal(S0, x, z);
      if (Math.abs(X) < stand.len / 2 + 4 && side * Y > y0 - 1 && side * Y < y0 + depth + 2) n++;
    };
    for (const r of roads) r.pts.forEach(hit);
    for (const bl of buildings) bl.pts.forEach(hit);
    return n;
  };
  const side: 1 | -1 = crowd(1) <= crowd(-1) ? 1 : -1;
  return { ...base, stand: { side, y0, ...stand } };
}

/** True inside the track oval or the grandstand footprint: no lawn trees or grass tufts here. */
export function inStadium(S: StadiumLayout, x: number, z: number, margin = 3) {
  const { X, Y } = toLocal(S, x, z);
  if (radial(S, X, Y) < trackOuter(S) + margin) return true;
  const st = S.stand;
  const depth = st.rows * st.rowDepth + 3;
  return Math.abs(X) < st.len / 2 + margin && st.side * Y > st.y0 - margin && st.side * Y < st.y0 + depth + margin;
}
