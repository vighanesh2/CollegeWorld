import type { AreaKind, Campus, XZ } from "./campus-data";
import { mulberry32 } from "./rng";

/**
 * Paints the OSM ground cover (grass, woods, parking, roads, paths, courts, water) into one
 * canvas that is draped over the terrain. Also reused as the overview-map background.
 */

export const GROUND_PX = 2048;

const FILL: Record<AreaKind, string> = {
  grass: "#79a548",
  wood: "#5f7f3a",
  sand: "#cdbb8c",
  pitch: "#5f9d48",
  track: "#3b73b9",
  court: "#3f6b8f",
  parking: "#55585c",
  plaza: "#a8745e",
  water: "#4d7894",
};

const ORDER: AreaKind[] = ["grass", "wood", "sand", "pitch", "track", "court", "plaza", "parking", "water"];

const cached = new Map<string, HTMLCanvasElement>();
let mottleTile: HTMLCanvasElement | null = null;

function getMottleTile(): HTMLCanvasElement {
  if (mottleTile) return mottleTile;
  const size = 256;
  const tile = document.createElement("canvas");
  tile.width = tile.height = size;
  const tctx = tile.getContext("2d")!;
  tctx.fillStyle = "#6f9443";
  tctx.fillRect(0, 0, size, size);
  const rand = mulberry32(99);
  for (let i = 0; i < 420; i++) {
    const g = 110 + rand() * 50;
    tctx.fillStyle = `rgba(${(g * 0.6) | 0},${g | 0},${(g * 0.32) | 0},0.18)`;
    const r = 1 + rand() * 5;
    tctx.fillRect(rand() * size, rand() * size, r, r);
  }
  mottleTile = tile;
  return tile;
}

/**
 * `lines: true` also paints roads and footpaths (used for the overview map). The terrain uses
 * `lines: false` because roads are drawn there as crisp draped geometry (Roads.tsx).
 */
export function paintGround(campus: Campus, { lines = false } = {}): HTMLCanvasElement {
  const key = lines ? "lines" : "plain";
  const hit = cached.get(key);
  if (hit) return hit;
  const { xmin, xmax, zmin, zmax } = campus.bounds;
  const c = document.createElement("canvas");
  c.width = c.height = GROUND_PX;
  const ctx = c.getContext("2d")!;
  const sx = GROUND_PX / (xmax - xmin);
  const sz = GROUND_PX / (zmax - zmin);
  const X = (x: number) => (x - xmin) * sx;
  const Z = (z: number) => (z - zmin) * sz;
  const m = (sx + sz) / 2; // px per meter

  const poly = (pts: XZ[]) => {
    ctx.beginPath();
    pts.forEach(([x, z], i) => (i ? ctx.lineTo(X(x), Z(z)) : ctx.moveTo(X(x), Z(z))));
    ctx.closePath();
  };

  const meshed: AreaKind[] = ["plaza", "parking", "court", "track"];

  if (lines) {
    // Reuse the plain terrain canvas instead of re-painting base mottling and soft areas twice.
    ctx.drawImage(paintGround(campus, { lines: false }), 0, 0);
  } else {
    // Base: mottled meadow pattern so large lawns do not look flat.
    const pat = ctx.createPattern(getMottleTile(), "repeat");
    ctx.fillStyle = pat ?? "#6f9443";
    ctx.fillRect(0, 0, GROUND_PX, GROUND_PX);

    // Campus lawns read as mown grass.
    ctx.fillStyle = FILL.grass;
    poly(campus.campus);
    ctx.globalAlpha = 0.55;
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  // Hard surfaces are real geometry on the terrain (Surfaces.tsx); paint them only for the map.
  for (const kind of ORDER) {
    const isMeshed = meshed.includes(kind);
    if (lines ? !isMeshed : isMeshed) continue;
    for (const a of campus.areas) {
      if (a.kind !== kind) continue;
      ctx.fillStyle = FILL[kind];
      poly(a.pts);
      ctx.fill();
      if (kind === "court") {
        ctx.strokeStyle = "#e8eef2";
        ctx.lineWidth = Math.max(1, 0.1 * m);
        ctx.stroke();
      }
      if (kind === "parking") {
        ctx.strokeStyle = "#e3b52a";
        ctx.lineWidth = Math.max(1, 0.15 * m);
        ctx.stroke();
      }
    }
  }

  const stroke = (pts: XZ[], w: number, color: string, dash?: number[]) => {
    ctx.beginPath();
    pts.forEach(([x, z], i) => (i ? ctx.lineTo(X(x), Z(z)) : ctx.moveTo(X(x), Z(z))));
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, w * m);
    ctx.setLineDash(dash ?? []);
    ctx.stroke();
  };
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (!lines) {
    cached.set(key, c);
    return c;
  }

  // Curbs, then asphalt, then centre lines.
  for (const r of campus.roads) if (r.kind === "road") stroke(r.pts, r.w + 0.8, "#b9b2a4");
  for (const r of campus.roads) if (r.kind === "road") stroke(r.pts, r.w, "#45484c");
  for (const r of campus.roads)
    if (r.kind === "road" && r.w >= 7) stroke(r.pts, 0.15, "#e3c45a", r.hw === "primary" ? undefined : [3 * m, 3 * m]);
  // Concrete footpaths (ref-03 approach walk); bridleways/tracks as dirt.
  for (const r of campus.roads) {
    if (r.kind !== "foot") continue;
    const dirt = r.hw === "bridleway" || r.hw === "path";
    stroke(r.pts, r.w, dirt ? "#a8936e" : "#cdc6b8");
  }
  ctx.setLineDash([]);

  cached.set(key, c);
  return c;
}
