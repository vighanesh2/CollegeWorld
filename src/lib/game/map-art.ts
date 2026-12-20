import { pointInPolygon, type Campus } from "./campus-data";

/**
 * Illustrated map of the campus, drawn from our own OSM-derived data (never from the
 * university's map artwork). Geometry is turned into Path2D objects once, in world metres;
 * each view only sets a transform and fills them, so redrawing is cheap.
 */

export type LandmarkStyle = { color: string; glyph: string; category: string };

/** Our own colour coding by function. */
export const CATEGORIES: Record<string, { color: string; label: string }> = {
  academic: { color: "#d9553b", label: "Academic" },
  health: { color: "#2a9d8f", label: "Health sciences" },
  activities: { color: "#2f5aa8", label: "Activities & athletics" },
  admin: { color: "#3c7a4d", label: "Administration" },
  historic: { color: "#7b5ea7", label: "Historic" },
  transit: { color: "#1f2933", label: "Transport" },
};

export const LANDMARK_STYLE: Record<string, LandmarkStyle> = {
  serota: { category: "health", color: CATEGORIES.health.color, glyph: "E" },
  rockefeller: { category: "health", color: CATEGORIES.health.color, glyph: "K" },
  briic: { category: "health", color: CATEGORIES.health.color, glyph: "B" },
  foley: { category: "academic", color: CATEGORIES.academic.color, glyph: "F" },
  ferentinos: { category: "health", color: CATEGORIES.health.color, glyph: "F" },
  riland: { category: "health", color: CATEGORIES.health.color, glyph: "R" },
  rubin: { category: "academic", color: CATEGORIES.academic.color, glyph: "A" },
  schure: { category: "academic", color: CATEGORIES.academic.color, glyph: "H" },
  theobald: { category: "academic", color: CATEGORIES.academic.color, glyph: "T" },
  salten: { category: "academic", color: CATEGORIES.academic.color, glyph: "L" },
  education: { category: "academic", color: CATEGORIES.academic.color, glyph: "E" },
  sac: { category: "activities", color: CATEGORIES.activities.color, glyph: "S" },
  rec: { category: "activities", color: CATEGORIES.activities.color, glyph: "R" },
  stadium: { category: "activities", color: CATEGORIES.activities.color, glyph: "★" },
  gerry: { category: "admin", color: CATEGORIES.admin.color, glyph: "G" },
  seversky: { category: "historic", color: CATEGORIES.historic.color, glyph: "M" },
  shuttle: { category: "transit", color: CATEGORIES.transit.color, glyph: "B" },
  // Manhattan
  nyit_guiliano: { category: "academic", color: CATEGORIES.academic.color, glyph: "A" },
  nyit_tech: { category: "academic", color: CATEGORIES.academic.color, glyph: "B" },
  nyit_sab: { category: "activities", color: CATEGORIES.activities.color, glyph: "D" },
  nyit_33w60: { category: "admin", color: CATEGORIES.admin.color, glyph: "C" },
  nyit_auditorium: { category: "activities", color: CATEGORIES.activities.color, glyph: "E" },
  columbus_circle: { category: "historic", color: CATEGORIES.historic.color, glyph: "★" },
  deutsche_bank: { category: "transit", color: "#3b5570", glyph: "D" },
  mad_museum: { category: "historic", color: CATEGORIES.historic.color, glyph: "M" },
  one_cpw: { category: "transit", color: "#333a42", glyph: "1" },
  fifteen_cpw: { category: "transit", color: "#8b8478", glyph: "15" },
  central_park: { category: "admin", color: "#3c7a4d", glyph: "P" },
  met_opera: { category: "historic", color: CATEGORIES.historic.color, glyph: "O" },
  lincoln_center: { category: "historic", color: CATEGORIES.historic.color, glyph: "L" },
  cps_220: { category: "transit", color: "#8b8478", glyph: "2" },
};

const AREA_STYLE: Record<string, { fill: string; stroke?: string }> = {
  grass: { fill: "#b5d99a" },
  pitch: { fill: "#8fcb73", stroke: "#e9f6e0" },
  wood: { fill: "#86b871" },
  water: { fill: "#8fc8ec", stroke: "#5fa6d6" },
  parking: { fill: "#f3dcc0", stroke: "#e0bf98" },
  court: { fill: "#6f97c9", stroke: "#e8f0fa" },
  track: { fill: "#5f8fd0", stroke: "#dfe9f7" },
  sand: { fill: "#ecdba8" },
  plaza: { fill: "#eadcc6", stroke: "#d8c6a8" },
};
const AREA_ORDER = ["grass", "wood", "pitch", "sand", "water", "parking", "plaza", "track", "court"];

type BuildingArt = { path: Path2D; pts: [number, number][]; height: number; roof: string; wall: string; maxZ: number };

export type MapArt = {
  campusPath: Path2D;
  areas: { kind: string; path: Path2D }[];
  trees: Path2D;
  roadsCasing: { path: Path2D; w: number }[];
  roads: { path: Path2D; w: number; foot: boolean }[];
  buildings: BuildingArt[];
  parkingBadges: [number, number][];
};

const cache = new WeakMap<Campus, MapArt>();

const polyPath = (pts: [number, number][]) => {
  const p = new Path2D();
  pts.forEach(([x, z], i) => (i ? p.lineTo(x, z) : p.moveTo(x, z)));
  p.closePath();
  return p;
};

export function mapArt(campus: Campus): MapArt {
  const hit = cache.get(campus);
  if (hit) return hit;

  const areas = AREA_ORDER.flatMap((kind) =>
    campus.areas.filter((a) => a.kind === kind).map((a) => ({ kind, path: polyPath(a.pts as [number, number][]) })),
  );

  const trees = new Path2D();
  for (const [x, z, , r] of campus.trees) {
    const rr = Math.max(1.2, r * 0.55);
    trees.moveTo(x + rr, z);
    trees.arc(x, z, rr, 0, Math.PI * 2);
  }

  // Roads grouped by width so each group is one stroke call.
  const byWidth = new Map<string, { path: Path2D; w: number; foot: boolean }>();
  for (const r of campus.roads) {
    const foot = r.kind === "foot";
    const w = foot ? Math.max(1.6, r.w) : r.w;
    const key = `${foot}-${w}`;
    if (!byWidth.has(key)) byWidth.set(key, { path: new Path2D(), w, foot });
    const p = byWidth.get(key)!.path;
    r.pts.forEach(([x, z], i) => (i ? p.lineTo(x, z) : p.moveTo(x, z)));
  }
  const roads = [...byWidth.values()].sort((a, b) => Number(b.foot) - Number(a.foot) || a.w - b.w);
  const roadsCasing = roads.filter((r) => !r.foot).map((r) => ({ path: r.path, w: r.w + 1.8 }));

  const isUrban = campus.theme === "urban";
  const buildings: BuildingArt[] = [];
  for (const b of campus.buildings) {
    if (b.pts.length < 3) continue;
    if (isUrban && b.isPart && (b.minHeight ?? 0) > 5) continue;
    if (b.id === "osm-way-1113528027") continue;
    const pts = b.pts as [number, number][];
    const lm = campus.landmarks.find((l) => pointInPolygon(l.at[0], l.at[1], pts));
    const style = lm ? LANDMARK_STYLE[lm.id] : undefined;
    let roof = "#d98e72";
    if (style) roof = style.color;
    else if (isUrban && b.isCampus) roof = "#d9553b";
    else if (isUrban && b.kind === "nyc_generic") roof = "#d2cec6";
    else if (b.kind === "house") roof = "#e9ddc8";
    else if (b.kind === "mansion") roof = CATEGORIES.historic.color;
    buildings.push({
      path: polyPath(pts),
      pts,
      height: b.height ?? 10,
      roof,
      wall: shade(roof, -0.28),
      maxZ: Math.max(...pts.map((p) => p[1])),
    });
  }
  buildings.sort((a, b) => a.maxZ - b.maxZ);

  const parkingBadges = campus.areas
    .filter(
      (a) =>
        a.kind === "parking" &&
        a.pts.length >= 3 &&
        (a.pts as [number, number][]).some(([x, z]) => pointInPolygon(x, z, campus.campus)),
    )
    .filter((a) => polygonArea(a.pts as [number, number][]) > 900)
    .map((a) => centroid(a.pts as [number, number][]));

  const art: MapArt = {
    campusPath: polyPath(campus.campus as [number, number][]),
    areas,
    trees,
    roadsCasing,
    roads,
    buildings,
    parkingBadges,
  };
  cache.set(campus, art);
  return art;
}

function polygonArea(pts: [number, number][]) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    a += x1 * z2 - x2 * z1;
  }
  return Math.abs(a / 2);
}

function centroid(pts: [number, number][]): [number, number] {
  let x = 0;
  let z = 0;
  for (const p of pts) {
    x += p[0];
    z += p[1];
  }
  return [x / pts.length, z / pts.length];
}

export function shade(hex: string, amt: number) {
  const n = parseInt(hex.slice(1), 16);
  const f = (c: number) => Math.round(Math.min(255, Math.max(0, amt < 0 ? c * (1 + amt) : c + (255 - c) * amt)));
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

/**
 * Draw the base map with the current ctx transform mapping world metres to pixels.
 * `pxPerM` controls line widths and detail; `extrude` raises buildings in pseudo-3D (north-up only).
 */
export function drawBaseMap(ctx: CanvasRenderingContext2D, campus: Campus, pxPerM: number, extrude: boolean) {
  const art = mapArt(campus);
  if (campus.theme === "urban") {
    ctx.save();
    ctx.fillStyle = "rgba(47, 90, 168, 0.08)";
    ctx.fill(art.campusPath);
    ctx.strokeStyle = "rgba(47, 90, 168, 0.55)";
    ctx.lineWidth = 2 / pxPerM;
    ctx.setLineDash([8 / pxPerM, 5 / pxPerM]);
    ctx.stroke(art.campusPath);
    ctx.restore();
  } else {
    ctx.fillStyle = "#cfe0b6";
    ctx.fill(art.campusPath);
    ctx.strokeStyle = "rgba(90,120,70,0.35)";
    ctx.lineWidth = 2 / pxPerM;
    ctx.stroke(art.campusPath);
  }

  for (const a of art.areas) {
    const st = AREA_STYLE[a.kind];
    ctx.fillStyle = st.fill;
    ctx.fill(a.path);
    if (st.stroke) {
      ctx.strokeStyle = st.stroke;
      ctx.lineWidth = Math.max(0.6, 1.2 / pxPerM);
      ctx.stroke(a.path);
    }
  }
  if (pxPerM > 0.45) {
    ctx.fillStyle = "rgba(62,120,58,0.55)";
    ctx.fill(art.trees);
  }

  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const minW = 1.4 / pxPerM; // keep thin roads visible when zoomed out
  for (const r of art.roadsCasing) {
    ctx.strokeStyle = "#8d96a0";
    ctx.lineWidth = Math.max(r.w, minW * 2);
    ctx.stroke(r.path);
  }
  for (const r of art.roads) {
    ctx.strokeStyle = r.foot ? "#f6f0e4" : "#ffffff";
    ctx.lineWidth = Math.max(r.w, r.foot ? minW * 0.7 : minW * 1.4);
    ctx.stroke(r.path);
  }

  for (const b of art.buildings) {
    if (extrude) {
      const h = Math.min(b.height, 30) * 0.55;
      // walls: one quad per edge, base -> roof (roof is shifted "up" = -z on a north-up map)
      for (let i = 0; i < b.pts.length; i++) {
        const [x1, z1] = b.pts[i];
        const [x2, z2] = b.pts[(i + 1) % b.pts.length];
        ctx.beginPath();
        ctx.moveTo(x1, z1);
        ctx.lineTo(x2, z2);
        ctx.lineTo(x2, z2 - h);
        ctx.lineTo(x1, z1 - h);
        ctx.closePath();
        ctx.fillStyle = b.wall;
        ctx.fill();
      }
      ctx.save();
      ctx.translate(0, -h);
      ctx.fillStyle = b.roof;
      ctx.fill(b.path);
      ctx.strokeStyle = shade(b.roof, -0.4);
      ctx.lineWidth = 1 / pxPerM;
      ctx.stroke(b.path);
      ctx.restore();
    } else {
      ctx.fillStyle = b.roof;
      ctx.fill(b.path);
      ctx.strokeStyle = shade(b.roof, -0.35);
      ctx.lineWidth = 1 / pxPerM;
      ctx.stroke(b.path);
    }
  }
}

/** Hexagon badge (screen space). */
export function drawBadge(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, glyph: string, dim = false) {
  ctx.save();
  ctx.globalAlpha = dim ? 0.55 : 1;
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 6 + (i * Math.PI) / 3;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.shadowColor = "rgba(0,0,0,0.35)";
  ctx.shadowBlur = r * 0.5;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.lineWidth = Math.max(1.5, r * 0.16);
  ctx.strokeStyle = "#fff";
  ctx.stroke();
  ctx.fillStyle = "#fff";
  ctx.font = `700 ${r * 1.05}px ui-sans-serif, system-ui`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(glyph, x, y + r * 0.05);
  ctx.restore();
}

/** Player arrow (screen space), pointing along `angle` (0 = up). */
export function drawPlayerArrow(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, s: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(0, -s);
  ctx.lineTo(s * 0.72, s * 0.85);
  ctx.lineTo(0, s * 0.45);
  ctx.lineTo(-s * 0.72, s * 0.85);
  ctx.closePath();
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#1b2430";
  ctx.lineWidth = s * 0.22;
  ctx.shadowColor = "rgba(0,0,0,0.45)";
  ctx.shadowBlur = s * 0.6;
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.fill();
  ctx.restore();
}

/* ------------------------------------------------------------------ GPS route */

type Graph = { xs: Float64Array; zs: Float64Array; adj: number[][] };
const graphs = new WeakMap<Campus, Graph>();

/** Road + footpath network: points every few metres, joined where lines meet or cross close by. */
function graphOf(campus: Campus): Graph {
  const hit = graphs.get(campus);
  if (hit) return hit;
  const xs: number[] = [];
  const zs: number[] = [];
  const adj: number[][] = [];
  const grid = new Map<string, number[]>();
  const CELL = 6;
  const key = (x: number, z: number) => `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
  const add = (x: number, z: number) => {
    // merge with an existing node within 3 m (junctions and shared OSM nodes)
    const gx = Math.floor(x / CELL);
    const gz = Math.floor(z / CELL);
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++)
        for (const i of grid.get(`${gx + dx},${gz + dz}`) ?? []) if (Math.hypot(xs[i] - x, zs[i] - z) < 3) return i;
    const i = xs.length;
    xs.push(x);
    zs.push(z);
    adj.push([]);
    const k = key(x, z);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k)!.push(i);
    return i;
  };
  for (const r of campus.roads) {
    if (r.hw === "bridleway") continue;
    let prev = -1;
    for (let s = 0; s < r.pts.length; s++) {
      const [x, z] = r.pts[s];
      if (s > 0) {
        // densify long segments so crossings get nodes
        const [px, pz] = r.pts[s - 1];
        const n = Math.floor(Math.hypot(x - px, z - pz) / 8);
        for (let j = 1; j <= n; j++) {
          const t = j / (n + 1);
          const i = add(px + (x - px) * t, pz + (z - pz) * t);
          if (prev >= 0 && prev !== i) {
            adj[prev].push(i);
            adj[i].push(prev);
          }
          prev = i;
        }
      }
      const i = add(x, z);
      if (prev >= 0 && prev !== i) {
        adj[prev].push(i);
        adj[i].push(prev);
      }
      prev = i;
    }
  }
  const g = { xs: Float64Array.from(xs), zs: Float64Array.from(zs), adj };
  graphs.set(campus, g);
  return g;
}

function nearestNode(g: Graph, x: number, z: number) {
  let best = 0;
  let bd = Infinity;
  for (let i = 0; i < g.xs.length; i++) {
    const d = (g.xs[i] - x) ** 2 + (g.zs[i] - z) ** 2;
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return best;
}

/** Shortest route along roads and paths (A*), as world points from `from` to `to`. */
export function findRoute(campus: Campus, from: [number, number], to: [number, number]): [number, number][] {
  const g = graphOf(campus);
  if (g.xs.length === 0) return [from, to];
  const s = nearestNode(g, from[0], from[1]);
  const t = nearestNode(g, to[0], to[1]);
  const n = g.xs.length;
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  const h = (i: number) => Math.hypot(g.xs[i] - g.xs[t], g.zs[i] - g.zs[t]);
  // binary heap of [f, node]
  const heap: [number, number][] = [];
  const push = (f: number, i: number) => {
    heap.push([f, i]);
    let k = heap.length - 1;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (heap[p][0] <= heap[k][0]) break;
      [heap[p], heap[k]] = [heap[k], heap[p]];
      k = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let k = 0;
      for (;;) {
        const l = 2 * k + 1;
        const r = l + 1;
        let m = k;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === k) break;
        [heap[m], heap[k]] = [heap[k], heap[m]];
        k = m;
      }
    }
    return top;
  };
  dist[s] = 0;
  push(h(s), s);
  let steps = 0;
  while (heap.length && steps++ < 60000) {
    const [, u] = pop();
    if (done[u]) continue;
    done[u] = 1;
    if (u === t) break;
    for (const v of g.adj[u]) {
      const nd = dist[u] + Math.hypot(g.xs[u] - g.xs[v], g.zs[u] - g.zs[v]);
      if (nd < dist[v]) {
        dist[v] = nd;
        prev[v] = u;
        push(nd + h(v), v);
      }
    }
  }
  if (prev[t] < 0 && s !== t) return [from, to]; // disconnected: straight line
  const out: [number, number][] = [to];
  for (let i = t; i >= 0; i = prev[i]) out.push([g.xs[i], g.zs[i]]);
  out.push(from);
  return out.reverse();
}

/** GPS route from the player to the waypoint, recomputed when either moves noticeably. */
const gps = { key: "", route: [] as [number, number][], fx: Infinity, fz: Infinity };
export function routeToWaypoint(campus: Campus, x: number, z: number, wp: [number, number] | null) {
  if (!wp) return null;
  const key = `${campus.id}:${wp[0]},${wp[1]}`;
  if (key !== gps.key || Math.hypot(x - gps.fx, z - gps.fz) > 12) {
    gps.key = key;
    gps.fx = x;
    gps.fz = z;
    gps.route = findRoute(campus, [x, z], wp);
  }
  return gps.route;
}
