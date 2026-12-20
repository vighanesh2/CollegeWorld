/**
 * Runtime access to compiled world files (public/world/campus.json, public/world/manhattan.json),
 * produced offline from OpenStreetMap (ODbL) and USGS 3DEP elevation.
 * Scene convention: east +X, north -Z, up +Y, meters.
 */

import { inMansionGrounds, mansionLayout } from "./mansion";
import { inStadium, stadiumLayout } from "./stadium";

export type XZ = [number, number];
export type Verification = "verified" | "estimated" | "fictionalized" | "pending";

export type CampusId = "old-westbury" | "manhattan";
export type CampusTheme = "suburban" | "urban";

export type CampusMeta = {
  id: CampusId;
  label: string;
  subtitle: string;
  url: string;
  theme: CampusTheme;
};

export const CAMPUSES: Record<CampusId, CampusMeta> = {
  "old-westbury": {
    id: "old-westbury",
    label: "Old Westbury",
    subtitle: "Long Island, NY",
    url: "/world/campus.json",
    theme: "suburban",
  },
  manhattan: {
    id: "manhattan",
    label: "Manhattan",
    subtitle: "New York City, NY",
    url: "/world/manhattan.json",
    theme: "urban",
  },
};

export const CAMPUS_LIST: CampusMeta[] = [CAMPUSES["old-westbury"], CAMPUSES.manhattan];

export type BuildingKind =
  | "default"
  | "house"
  | "mansion"
  | "rubin"
  | "theobald"
  | "schure"
  | "salten"
  | "north"
  | "ferentinos"
  | "sac"
  | "recreation"
  | "balding"
  | "greenlodge"
  | "whitney"
  | "riland"
  | "serota"
  | "rockefeller"
  | "briic"
  | "education"
  | "foley"
  | "sculpture"
  | "stables_cottage"
  | "gerry"
  | "tower"
  | "simonson"
  | "bushbrown"
  | "marylai"
  | "tytel"
  | "print"
  | "barn"
  | "food"
  // Manhattan (NYIT NYC + surrounding landmarks)
  | "nyit_guiliano"
  | "nyit_tech"
  | "nyit_sab"
  | "nyit_33w60"
  | "nyit_beaumont"
  | "nyit_auditorium"
  | "nyc_columbus_monument"
  | "nyc_deutsche_bank"
  | "nyc_mad"
  | "nyc_1cpw"
  | "nyc_15cpw"
  | "nyc_met_opera"
  | "nyc_geffen"
  | "nyc_koch"
  | "nyc_hearst"
  | "nyc_220cps"
  | "nyc_generic";

export type BuildingData = {
  id: string;
  name: string | null;
  kind: BuildingKind;
  pts: XZ[];
  base: number;
  top: number;
  height: number;
  heightSource: string;
  obb: { x: number; z: number; angle: number; length: number; width: number };
  verification: Verification;
  sourceId: string;
  /** Optional OSM facade metadata (used by Manhattan batched architecture). */
  color?: string | null;
  material?: string | null;
  minHeight?: number;
  isPart?: boolean;
  /** True for NYIT university buildings inside the Manhattan urban context. */
  isCampus?: boolean;
};

export type RoadData = {
  kind: "road" | "foot";
  hw: string;
  w: number;
  pts: XZ[];
  name?: string | null;
  oneway?: boolean;
};
export type AreaKind = "parking" | "water" | "wood" | "court" | "track" | "pitch" | "sand" | "grass" | "plaza";
export type AreaData = { kind: AreaKind; pts: XZ[]; name?: string | null };

export type LandmarkData = {
  id: string;
  name: string;
  at: XZ;
  r: number;
  blurb: string;
  verification: Verification;
};

export type UrbanPropsData = {
  /** Subway entrance [x, z] positions (OSM railway=subway_entrance). */
  subways?: XZ[];
  /** Traffic signal [x, z, phaseGroup] positions. */
  signals?: [number, number, number][];
  /** Crosswalk [x, z, angleRad, widthM] positions. */
  crossings?: [number, number, number, number][];
  /** Decorative fountain basins (e.g. Revson Fountain, Columbus Circle). */
  fountains?: { pts: XZ[]; name?: string | null }[];
  /** Columbus Monument center. */
  monument?: { x: number; z: number; name: string };
};

export type ShuttleData = {
  road: XZ;
  stop: XZ;
  angle: number;
  normal: XZ;
  verification: Verification;
};

export type CampusData = {
  version: number;
  id?: CampusId;
  theme?: CampusTheme;
  attribution: string;
  crs: string;
  origin: { easting: number; northing: number; datumElevation: number };
  bounds: { xmin: number; xmax: number; zmin: number; zmax: number };
  campus: XZ[];
  dem: { nx: number; nz: number; d: number; x0: number; z0: number; scale: number; data: string };
  buildings: BuildingData[];
  roads: RoadData[];
  areas: AreaData[];
  /** [x, z, height, crownRadius, kind (0 broadleaf, 1 conifer), colorIndex] */
  trees: [number, number, number, number, number, number][];
  /** [x, z, rotationY, colorIndex] */
  cars: [number, number, number, number][];
  landmarks: LandmarkData[];
  shuttle?: ShuttleData | null;
  spawn: { x: number; y: number; z: number; facing: number };
  props?: UrbanPropsData;
};

export type Campus = CampusData & {
  id: CampusId;
  theme: CampusTheme;
  heights: Float32Array;
  heightAt: (x: number, z: number) => number;
};

function decode(id: CampusId, data: CampusData): Campus {
  const { nx, nz, d, x0, z0, scale } = data.dem;
  const bin = atob(data.dem.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const raw = new Uint16Array(bytes.buffer);
  const heights = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) heights[i] = raw[i] * scale;

  const heightAt = (x: number, z: number) => {
    let fi = (x - x0) / d;
    let fj = (z - z0) / d;
    fi = Math.min(Math.max(fi, 0), nx - 1.001);
    fj = Math.min(Math.max(fj, 0), nz - 1.001);
    const i = Math.floor(fi);
    const j = Math.floor(fj);
    const tx = fi - i;
    const tz = fj - j;
    const h00 = heights[j * nx + i];
    const h10 = heights[j * nx + i + 1];
    const h01 = heights[(j + 1) * nx + i];
    const h11 = heights[(j + 1) * nx + i + 1];
    // Same two triangles per cell as the terrain mesh (split on the h10-h01 diagonal),
    // so anything placed with heightAt sits exactly on the rendered/collided surface.
    if (tx + tz <= 1) return h00 + (h10 - h00) * tx + (h01 - h00) * tz;
    return h11 + (h01 - h11) * (1 - tx) + (h10 - h11) * (1 - tz);
  };

  const theme: CampusTheme = data.theme ?? CAMPUSES[id].theme;

  // Keep the lawn-tree scatter out of the mansion's formal grounds and the stadium.
  let trees = data.trees;
  if (theme === "suburban") {
    const grounds = mansionLayout(data.buildings, data.landmarks);
    const stadium = stadiumLayout(data.areas, data.roads, data.buildings);
    trees = data.trees.filter(
      ([x, z]) => !(grounds && inMansionGrounds(grounds, x, z)) && !(stadium && inStadium(stadium, x, z)),
    );
  }

  return { ...data, id: data.id ?? id, theme, trees, heights, heightAt };
}

const promises = new Map<CampusId, Promise<Campus>>();
const loadedMap = new Map<CampusId, Campus>();
let activeId: CampusId = "old-westbury";

export function getCampusPromise(id: CampusId): Promise<Campus> | undefined {
  return promises.get(id);
}

/** Fetch once per campus, reporting honest byte progress (0..1) when the server sends a length. */
export function loadCampus(id: CampusId = "old-westbury", onProgress?: (p: number) => void): Promise<Campus> {
  activeId = id;
  const existing = promises.get(id);
  if (existing) {
    if (loadedMap.has(id)) onProgress?.(1);
    return existing;
  }
  const meta = CAMPUSES[id];
  const p = (async () => {
    const res = await fetch(meta.url, { cache: "no-cache" });
    if (!res.ok || !res.body) throw new Error(`World data failed to load (${res.status})`);
    const total = Number(res.headers.get("content-length")) || 0;
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      if (total) onProgress?.(Math.min(1, got / total));
    }
    const all = new Uint8Array(got);
    let o = 0;
    for (const c of chunks) {
      all.set(c, o);
      o += c.length;
    }
    onProgress?.(1);
    const decoded = decode(id, JSON.parse(new TextDecoder().decode(all)) as CampusData);
    loadedMap.set(id, decoded);
    return decoded;
  })();
  p.catch(() => {
    promises.delete(id);
  });
  promises.set(id, p);
  return p;
}

export function setActiveCampusId(id: CampusId) {
  activeId = id;
}

export function getCampus(id?: CampusId): Campus | null {
  return loadedMap.get(id ?? activeId) ?? null;
}

export function pointInPolygon(x: number, z: number, poly: XZ[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [x1, z1] = poly[i];
    const [x2, z2] = poly[j];
    if (z1 > z !== z2 > z && x < ((x2 - x1) * (z - z1)) / (z2 - z1) + x1) inside = !inside;
  }
  return inside;
}
