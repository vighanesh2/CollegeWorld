"use client";

import { useMemo } from "react";
import * as THREE from "three";
import type { BuildingEdge } from "@/lib/game/building-geom";
import { edgeFacing, edgesFacing, glassMat, obbFrame, onEdge, polygonEdges, wallMat } from "@/lib/game/building-geom";
import type { BuildingData, Campus, XZ } from "@/lib/game/campus-data";
import { BoxBatch, type BoxItem, FootprintMass, pushEdgeBand, pushOnEdge, pushPerimeterBand } from "./primitives";

type BuildingProps = { b: BuildingData; campus: Campus };

type CylinderItem = {
  pos: [number, number, number];
  radius: number;
  height: number;
};

type WindowBuckets = {
  recess: BoxItem[];
  glass: BoxItem[];
  frame: BoxItem[];
  sill?: BoxItem[];
};

function dot2(a: XZ, b: XZ): number {
  return a[0] * b[0] + a[1] * b[1];
}

function sub2(a: XZ, b: XZ): XZ {
  return [a[0] - b[0], a[1] - b[1]];
}

function sharedVertex(e1: BuildingEdge, e2: BuildingEdge): XZ {
  const pairs: [XZ, XZ][] = [
    [e1.a, e2.a],
    [e1.a, e2.b],
    [e1.b, e2.a],
    [e1.b, e2.b],
  ];
  let best = pairs[0];
  let bestD = Infinity;
  for (const p of pairs) {
    const d = Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return [(best[0][0] + best[1][0]) / 2, (best[0][1] + best[1][1]) / 2];
}

function groundAt(campus: Campus, e: BuildingEdge, s: number, out = 0.25): number {
  const p = onEdge(e, s, 0, out);
  return campus.heightAt(p[0], p[2]);
}

/** Convert a local-X pitch followed by world-Y yaw into Three.js default XYZ Euler angles. */
function yxzEuler(pitchX: number, yawY: number): [number, number, number] {
  const e = new THREE.Euler(pitchX, yawY, 0, "YXZ").reorder("XYZ");
  return [e.x, e.y, e.z];
}

/**
 * Horizontal ribbon window across [s0, s1] along `e.right`.
 * Layer offsets avoid any coplanar faces at out = 0 or between adjacent planes.
 */
function pushRibbonWindow(
  buckets: WindowBuckets,
  e: BuildingEdge,
  s0: number,
  s1: number,
  yCenter: number,
  height: number,
  mullionStep = 1.6,
  baseOut = 0,
  sillHeight = 0.12,
  sillDepth = 0.2,
  includeTransom = false,
) {
  const lo = Math.min(s0, s1);
  const hi = Math.max(s0, s1);
  const w = hi - lo;
  if (w < 0.7 || height < 0.4) return;
  const sMid = (lo + hi) / 2;

  // Dark recess backing: spans [0.015, 0.045] above baseOut
  pushOnEdge(buckets.recess, e, sMid, yCenter, baseOut + 0.03, w, height, 0.03);
  // Reflective glass: spans [0.052, 0.068] above baseOut
  pushOnEdge(buckets.glass, e, sMid, yCenter, baseOut + 0.06, Math.max(0.1, w - 0.12), Math.max(0.1, height - 0.12), 0.016);

  // Outer perimeter frame: spans [0.075, 0.145] above baseOut
  const frameOut = baseOut + 0.11;
  const frameD = 0.07;
  const bar = 0.09;
  pushOnEdge(buckets.frame, e, sMid, yCenter + height / 2 - bar / 2, frameOut, w + 0.04, bar, frameD);
  pushOnEdge(buckets.frame, e, sMid, yCenter - height / 2 + bar / 2, frameOut, w + 0.04, bar, frameD);
  pushOnEdge(buckets.frame, e, lo + bar / 2, yCenter, frameOut, bar, height, frameD);
  pushOnEdge(buckets.frame, e, hi - bar / 2, yCenter, frameOut, bar, height, frameD);

  // Interior vertical mullions
  const count = Math.max(1, Math.round(w / mullionStep));
  const step = w / count;
  for (let i = 1; i < count; i++) {
    pushOnEdge(buckets.frame, e, lo + step * i, yCenter, baseOut + 0.1, 0.055, height - bar, 0.05);
  }

  if (includeTransom && height >= 2.2) {
    pushOnEdge(buckets.frame, e, sMid, yCenter + height * 0.22, baseOut + 0.1, w - bar, 0.06, 0.05);
  }

  if (buckets.sill && sillHeight > 0 && sillDepth > 0) {
    pushOnEdge(
      buckets.sill,
      e,
      sMid,
      yCenter - height / 2 - sillHeight / 2 - 0.01,
      baseOut + sillDepth / 2 + 0.01,
      w + 0.18,
      sillHeight,
      sillDepth,
    );
  }
}

/** Single punched vertical or square window with optional cross mullion, sill, and apron/lintel. */
function pushPunchedWindow(
  buckets: WindowBuckets,
  e: BuildingEdge,
  s: number,
  yCenter: number,
  w: number,
  h: number,
  opts?: {
    baseOut?: number;
    cross?: boolean;
    transom?: boolean;
    sillH?: number;
    apronH?: number;
    lintelH?: number;
  },
) {
  const baseOut = opts?.baseOut ?? 0;
  pushOnEdge(buckets.recess, e, s, yCenter, baseOut + 0.03, w, h, 0.03);
  pushOnEdge(buckets.glass, e, s, yCenter, baseOut + 0.06, Math.max(0.1, w - 0.12), Math.max(0.1, h - 0.12), 0.016);

  const bar = 0.08;
  const frameOut = baseOut + 0.11;
  const frameD = 0.07;
  pushOnEdge(buckets.frame, e, s, yCenter + h / 2 - bar / 2, frameOut, w + 0.04, bar, frameD);
  pushOnEdge(buckets.frame, e, s, yCenter - h / 2 + bar / 2, frameOut, w + 0.04, bar, frameD);
  pushOnEdge(buckets.frame, e, s - w / 2 + bar / 2, yCenter, frameOut, bar, h, frameD);
  pushOnEdge(buckets.frame, e, s + w / 2 - bar / 2, yCenter, frameOut, bar, h, frameD);

  if (opts?.cross) {
    pushOnEdge(buckets.frame, e, s, yCenter, baseOut + 0.1, 0.055, h - bar, 0.05);
    pushOnEdge(buckets.frame, e, s, yCenter, baseOut + 0.1, w - bar, 0.055, 0.05);
  } else if (opts?.transom) {
    pushOnEdge(buckets.frame, e, s, yCenter + h * 0.12, baseOut + 0.1, w - bar, 0.055, 0.05);
  }

  if (buckets.sill) {
    const sillH = opts?.sillH ?? 0.14;
    if (sillH > 0) {
      pushOnEdge(buckets.sill, e, s, yCenter - h / 2 - sillH / 2 - 0.005, baseOut + 0.11, w + 0.22, sillH, 0.2);
    }
    if (opts?.apronH && opts.apronH > 0) {
      pushOnEdge(
        buckets.sill,
        e,
        s,
        yCenter - h / 2 - sillH - opts.apronH / 2 - 0.01,
        baseOut + 0.055,
        w + 0.04,
        opts.apronH,
        0.09,
      );
    }
    if (opts?.lintelH && opts.lintelH > 0) {
      pushOnEdge(buckets.sill, e, s, yCenter + h / 2 + opts.lintelH / 2 + 0.005, baseOut + 0.09, w + 0.22, opts.lintelH, 0.16);
    }
  }
}

/** Narrow full-height or multi-story vertical dark-glass slit window with horizontal transoms. */
function pushSlitWindow(
  buckets: WindowBuckets,
  e: BuildingEdge,
  s: number,
  yCenter: number,
  w: number,
  h: number,
  baseOut = 0,
  transomStep = 2.6,
) {
  pushOnEdge(buckets.recess, e, s, yCenter, baseOut + 0.03, w, h, 0.03);
  pushOnEdge(buckets.glass, e, s, yCenter, baseOut + 0.06, Math.max(0.1, w - 0.1), Math.max(0.1, h - 0.1), 0.016);

  const bar = 0.08;
  const frameOut = baseOut + 0.11;
  const frameD = 0.07;
  pushOnEdge(buckets.frame, e, s - w / 2 + bar / 2, yCenter, frameOut, bar, h, frameD);
  pushOnEdge(buckets.frame, e, s + w / 2 - bar / 2, yCenter, frameOut, bar, h, frameD);
  pushOnEdge(buckets.frame, e, s, yCenter + h / 2 - bar / 2, frameOut, w + 0.04, bar, frameD);
  pushOnEdge(buckets.frame, e, s, yCenter - h / 2 + bar / 2, frameOut, w + 0.04, bar, frameD);

  const count = Math.max(1, Math.round(h / transomStep));
  const step = h / count;
  const y0 = yCenter - h / 2;
  for (let i = 1; i < count; i++) {
    pushOnEdge(buckets.frame, e, s, y0 + step * i, baseOut + 0.1, w - bar, 0.055, 0.05);
  }
}

/** Recessed glazed double entrance doors with optional sidelights, transom, and pull handles. */
function pushDoubleDoor(
  buckets: WindowBuckets,
  e: BuildingEdge,
  s: number,
  yBottom: number,
  yTop: number,
  doorW: number,
  opts?: {
    totalW?: number;
    doorH?: number;
    baseOut?: number;
    handles?: BoxItem[];
  },
) {
  const totalH = Math.max(2.1, yTop - yBottom);
  const totalW = opts?.totalW ?? doorW;
  const doorH = Math.min(opts?.doorH ?? 2.35, totalH - 0.12);
  const baseOut = opts?.baseOut ?? 0;
  const yMid = (yBottom + yTop) / 2;

  pushOnEdge(buckets.recess, e, s, yMid, baseOut + 0.03, totalW, totalH, 0.03);
  pushOnEdge(buckets.glass, e, s, yMid, baseOut + 0.06, Math.max(0.2, totalW - 0.12), Math.max(0.2, totalH - 0.12), 0.016);

  const bar = 0.09;
  const fOut = baseOut + 0.12;
  const fD = 0.08;
  // Outer jambs, header, threshold
  pushOnEdge(buckets.frame, e, s - totalW / 2 + bar / 2, yMid, fOut, bar, totalH, fD);
  pushOnEdge(buckets.frame, e, s + totalW / 2 - bar / 2, yMid, fOut, bar, totalH, fD);
  pushOnEdge(buckets.frame, e, s, yTop - bar / 2, fOut, totalW + 0.04, bar, fD);
  pushOnEdge(buckets.frame, e, s, yBottom + 0.04, fOut, totalW + 0.04, 0.08, fD + 0.04);

  // Door leaf jambs & center meeting stile
  if (totalW > doorW + 0.25) {
    pushOnEdge(buckets.frame, e, s - doorW / 2, yMid, fOut, 0.08, totalH - bar, fD);
    pushOnEdge(buckets.frame, e, s + doorW / 2, yMid, fOut, 0.08, totalH - bar, fD);
  }
  pushOnEdge(buckets.frame, e, s, yBottom + doorH / 2, fOut, 0.075, doorH, fD);
  // Door header transom bar
  if (totalH > doorH + 0.15) {
    pushOnEdge(buckets.frame, e, s, yBottom + doorH, fOut, totalW - bar, 0.08, fD);
  }

  // Pull handles
  if (opts?.handles) {
    const hY = yBottom + Math.min(1.08, doorH * 0.46);
    pushOnEdge(opts.handles, e, s - 0.13, hY, baseOut + 0.18, 0.035, 0.42, 0.045);
    pushOnEdge(opts.handles, e, s + 0.13, hY, baseOut + 0.18, 0.035, 0.42, 0.045);
  }
}

/** Rotated box helper anchored in a local (cx, cz, rotY) frame. */
function pushLocalBox(
  list: BoxItem[],
  cx: number,
  cz: number,
  rotY: number,
  lx: number,
  yCenter: number,
  lz: number,
  w: number,
  h: number,
  d: number,
) {
  const cos = Math.cos(rotY);
  const sin = Math.sin(rotY);
  const wx = cx + lx * cos + lz * sin;
  const wz = cz - lx * sin + lz * cos;
  list.push({ pos: [wx, yCenter, wz], size: [w, h, d], rot: [0, rotY, 0] });
}

/** Rooftop louvered mechanical screen enclosure (louver walls + recessed dark core + cap rails). */
function pushLouveredScreen(
  screen: BoxItem[],
  core: BoxItem[],
  cx: number,
  cz: number,
  rotY: number,
  yBase: number,
  w: number,
  d: number,
  h: number,
) {
  const yMid = yBase + h / 2;
  const thick = 0.16;
  // Slightly recessed dark interior core
  pushLocalBox(core, cx, cz, rotY, 0, yBase + (h - 0.25) / 2, 0, Math.max(0.5, w - 0.55), h - 0.25, Math.max(0.5, d - 0.55));
  // Bottom and top frame rails
  for (const ry of [yBase + 0.09, yBase + h - 0.08]) {
    pushLocalBox(screen, cx, cz, rotY, 0, ry, d / 2 - thick / 2, w, 0.16, thick);
    pushLocalBox(screen, cx, cz, rotY, 0, ry, -d / 2 + thick / 2, w, 0.16, thick);
    pushLocalBox(screen, cx, cz, rotY, w / 2 - thick / 2, ry, 0, thick, 0.16, d - thick * 2);
    pushLocalBox(screen, cx, cz, rotY, -w / 2 + thick / 2, ry, 0, thick, 0.16, d - thick * 2);
  }
  // Corner posts
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      pushLocalBox(screen, cx, cz, rotY, sx * (w / 2 - 0.1), yMid, sz * (d / 2 - 0.1), 0.22, h, 0.22);
    }
  }
  // Horizontal louver blades
  const slats = Math.max(3, Math.floor((h - 0.36) / 0.28));
  for (let i = 1; i <= slats; i++) {
    const sy = yBase + 0.16 + ((h - 0.34) * i) / (slats + 1);
    pushLocalBox(screen, cx, cz, rotY, 0, sy, d / 2 - thick / 2, w - 0.2, 0.1, thick);
    pushLocalBox(screen, cx, cz, rotY, 0, sy, -d / 2 + thick / 2, w - 0.2, 0.1, thick);
    pushLocalBox(screen, cx, cz, rotY, w / 2 - thick / 2, sy, 0, thick, 0.1, d - 0.2);
    pushLocalBox(screen, cx, cz, rotY, -w / 2 + thick / 2, sy, 0, thick, 0.1, d - 0.2);
  }
}

/** Closed perimeter coping ring on top of a rectangular tower centered at (cx, cz, rotY). */
function pushRectCoping(
  list: BoxItem[],
  cx: number,
  cz: number,
  rotY: number,
  yCenter: number,
  w: number,
  d: number,
  h: number,
  depth: number,
) {
  const ow = w + depth * 0.6;
  const od = d + depth * 0.6;
  pushLocalBox(list, cx, cz, rotY, 0, yCenter, od / 2 - depth / 2, ow, h, depth);
  pushLocalBox(list, cx, cz, rotY, 0, yCenter, -od / 2 + depth / 2, ow, h, depth);
  pushLocalBox(list, cx, cz, rotY, ow / 2 - depth / 2, yCenter, 0, depth, h, od - depth * 2);
  pushLocalBox(list, cx, cz, rotY, -ow / 2 + depth / 2, yCenter, 0, depth, h, od - depth * 2);
}

/**
 * Raked parapet wedge prism centered on X ([-w/2, w/2]) and Z ([-d/2, d/2]),
 * bottom at y = 0, front (+Z, outward) height `frontH`, back (-Z, building side) height `backH`.
 */
function rakedWedgeGeom(w: number, d: number, frontH: number, backH: number): THREE.BufferGeometry {
  const shape = new THREE.Shape([
    new THREE.Vector2(-d / 2, 0),
    new THREE.Vector2(d / 2, 0),
    new THREE.Vector2(d / 2, Math.max(0.02, frontH)),
    new THREE.Vector2(-d / 2, Math.max(0.02, backH)),
  ]);
  const geom = new THREE.ExtrudeGeometry(shape, { depth: w, bevelEnabled: false });
  geom.translate(0, 0, -w / 2);
  geom.rotateY(-Math.PI / 2);
  geom.computeVertexNormals();
  return geom;
}

/**
 * Riland Academic Health Care Center (osm-way-595698564, 12-pt, H = 12.4 m).
 */
export function Riland({ b, campus }: BuildingProps) {
  const g = b.top - b.height;
  const top = b.top;

  const mats = useMemo(
    () => ({
      brick: wallMat("brick", "#7D5B49", 0.5),
      roof: wallMat("flat", "#4A4E54", 1, 0.94),
      coping: wallMat("flat", "#3B3734", 1, 0.72, 0.2),
      recess: wallMat("flat", "#1A1D20", 1, 0.95),
      frame: wallMat("flat", "#2E2A27", 1, 0.55, 0.35),
      glass: glassMat("#2A343C", 0.16, 0.48),
      cobaltTile: wallMat("flat", "#1D3C8F", 1, 0.25, 0.08),
      cobaltMetal: wallMat("flat", "#1D3C8F", 1, 0.35, 0.3),
      soffit: wallMat("flat", "#D6D8DC", 1, 0.85),
      screen: wallMat("flat", "#B2B6BA", 1, 0.65, 0.25),
    }),
    [],
  );

  const data = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const brick: BoxItem[] = [];
    const roof: BoxItem[] = [];
    const coping: BoxItem[] = [];
    const recess: BoxItem[] = [];
    const frame: BoxItem[] = [];
    const glass: BoxItem[] = [];
    const cobaltTile: BoxItem[] = [];
    const cobaltMetal: BoxItem[] = [];
    const soffit: BoxItem[] = [];
    const screen: BoxItem[] = [];
    const buckets: WindowBuckets = { recess, glass, frame, sill: coping };

    // Perimeter dark-bronze coping
    pushPerimeterBand(coping, edges, top + 0.08, 0.18, 0.32, 0.02);

    // Identify key facade edges by bearing and sorted length
    const neEdges = edgesFacing(edges, 45, 25).sort((a, c) => c.len - a.len);
    const seEdges = edgesFacing(edges, 135, 25).sort((a, c) => c.len - a.len);
    const swEdges = edgesFacing(edges, 225, 25).sort((a, c) => c.len - a.len);
    const nwEdges = edgesFacing(edges, 315, 25).sort((a, c) => c.len - a.len);

    const e0 = neEdges[0]; // L ~ 29.4 (NE)
    const e1 = seEdges[0]; // L ~ 28.9 (SE NE-of-bump)
    const e5 = seEdges[1]; // L ~ 20.2 (SE SW-of-bump)
    const e3 = seEdges[2]; // L ~ 9.6  (SE stair tower front)
    const e6 = swEdges[0]; // L ~ 30.5 (SW)
    const e11 = nwEdges[0]; // L ~ 28.7 (NW NE-of-bump)
    const e7 = nwEdges[1]; // L ~ 19.5 (NW SW-of-bump)
    const e9 = nwEdges[2]; // L ~ 10.4 (NW stair tower front)

    // Short side return edges of bumps (closest to e5 / e11)
    const e4 = swEdges.find((e) => e !== e6 && e5 && Math.hypot(e.mid[0] - e5.mid[0], e.mid[1] - e5.mid[1]) < 15);
    const e10 = neEdges.find((e) => e !== e0 && e11 && Math.hypot(e.mid[0] - e11.mid[0], e.mid[1] - e11.mid[1]) < 18);

    const floorYs = [g + 2.2, g + 6.0, g + 9.8];

    // Helper for ribbon windows on a facade edge, skipping an optional ground-floor entrance range
    const addFacadeRibbons = (e: BuildingEdge | undefined, skipFloor0?: [number, number]) => {
      if (!e) return;
      const half = e.len / 2 - 2.4;
      if (half <= 0.6) return;
      for (let fi = 0; fi < floorYs.length; fi++) {
        const y = floorYs[fi];
        if (fi === 0 && skipFloor0) {
          const [sk0, sk1] = skipFloor0;
          if (sk0 > -half + 1.0) pushRibbonWindow(buckets, e, -half, Math.min(half, sk0), y, 1.65, 1.6, 0, 0.14, 0.22);
          if (sk1 < half - 1.0) pushRibbonWindow(buckets, e, Math.max(-half, sk1), half, y, 1.65, 1.6, 0, 0.14, 0.22);
        } else {
          pushRibbonWindow(buckets, e, -half, half, y, 1.65, 1.6, 0, 0.14, 0.22);
        }
      }
    };

    // SE entrance zone on e5 (adjacent to SE stair tower via e4)
    let e5Skip: [number, number] | undefined;
    if (e5 && e4) {
      const sign = dot2(sub2(e4.mid, e5.mid), e5.right) >= 0 ? 1 : -1;
      const bumpEnd = sign * (e5.len / 2);
      const fasciaCenter = bumpEnd - sign * 5.7;
      const doorS = bumpEnd - sign * 5.2;
      const gy = Math.min(g, groundAt(campus, e5, doorS));
      pushDoubleDoor(buckets, e5, doorS, gy - 0.15, g + 2.9, 2.2, { totalW: 4.8, doorH: 2.35 });
      // Flush vertical glazed cobalt-blue tile fascia over SE entrance
      pushOnEdge(cobaltTile, e5, fasciaCenter, g + 3.6, 0.08, 11.0, 1.35, 0.08);
      // Thin dark trim under and over cobalt tile fascia
      pushOnEdge(coping, e5, fasciaCenter, g + 4.3, 0.11, 11.1, 0.08, 0.12);
      pushOnEdge(coping, e5, fasciaCenter, g + 2.9, 0.11, 11.1, 0.08, 0.12);
      const zoneStart = bumpEnd - sign * 11.6;
      e5Skip = [Math.min(bumpEnd, zoneStart), Math.max(bumpEnd, zoneStart)];
    }

    // NW quad entrance zone on e11 (adjacent to NW stair tower via e10)
    let e11Skip: [number, number] | undefined;
    if (e11 && e10) {
      const sign = dot2(sub2(e10.mid, e11.mid), e11.right) >= 0 ? 1 : -1;
      const bumpEnd = sign * (e11.len / 2);
      const canopyW = 14.0;
      const canopyD = 2.8;
      const canopyH = 0.48;
      const canopyY = g + 3.45;
      const canopyCenter = bumpEnd - sign * (canopyW / 2);
      const doorS = bumpEnd - sign * 5.6;
      const gy = Math.min(g, groundAt(campus, e11, doorS));
      pushDoubleDoor(buckets, e11, doorS, gy - 0.15, g + 3.05, 2.4, { totalW: 5.4, doorH: 2.4 });

      // Main projecting cobalt-blue metal canopy along e11 + pale soffit underneath
      pushOnEdge(cobaltMetal, e11, canopyCenter, canopyY, canopyD / 2 + 0.02, canopyW, canopyH, canopyD);
      pushOnEdge(soffit, e11, canopyCenter, canopyY - canopyH / 2 - 0.02, canopyD / 2 + 0.02, canopyW - 0.24, 0.04, canopyD - 0.24);

      // Wrap-around return arm along e10 (starting just beyond e11 canopy depth to avoid overlap)
      const e10Sign = dot2(sub2(e11.mid, e10.mid), e10.right) >= 0 ? 1 : -1;
      const e10Corner = e10Sign * (e10.len / 2);
      const wrapLen = Math.max(1.5, e10.len - canopyD + 0.02);
      const wrapCenter = e10Corner - e10Sign * (canopyD + wrapLen / 2 - 0.02);
      pushOnEdge(cobaltMetal, e10, wrapCenter, canopyY, canopyD / 2 + 0.02, wrapLen, canopyH, canopyD);
      pushOnEdge(soffit, e10, wrapCenter, canopyY - canopyH / 2 - 0.02, canopyD / 2 + 0.02, wrapLen - 0.2, 0.04, canopyD - 0.24);

      // Short corner return wrapping onto e9 front edge
      if (e9) {
        const e9Sign = dot2(sub2(e10.mid, e9.mid), e9.right) >= 0 ? 1 : -1;
        const e9Corner = e9Sign * (e9.len / 2);
        const retW = 2.6 + canopyD;
        const retD = 1.6;
        const retCenter = e9Corner + e9Sign * (canopyD / 2 - 1.3);
        pushOnEdge(cobaltMetal, e9, retCenter, canopyY, retD / 2 + 0.02, retW, canopyH, retD);
        pushOnEdge(soffit, e9, retCenter, canopyY - canopyH / 2 - 0.02, retD / 2 + 0.02, retW - 0.2, 0.04, retD - 0.2);
      }

      const zoneStart = bumpEnd - sign * (canopyW + 0.4);
      e11Skip = [Math.min(bumpEnd, zoneStart), Math.max(bumpEnd, zoneStart)];
    }

    addFacadeRibbons(e0);
    addFacadeRibbons(e1);
    addFacadeRibbons(e5, e5Skip);
    addFacadeRibbons(e6);
    addFacadeRibbons(e7);
    addFacadeRibbons(e11, e11Skip);

    // Tall 2-story vertical corner slits (1.0 x 6.5 m) near main outer corners
    const slitY = g + 6.8;
    for (const e of [e0, e6]) {
      if (!e || e.len < 8) continue;
      pushSlitWindow(buckets, e, -(e.len / 2 - 1.25), slitY, 1.0, 6.5, 0, 2.2);
      pushSlitWindow(buckets, e, e.len / 2 - 1.25, slitY, 1.0, 6.5, 0, 2.2);
    }

    // Two projecting brick stair towers (SE e3 and NW e9) extending to top + 2.6 with raked crown
    const wedges: { pos: [number, number, number]; rotY: number; geom: THREE.BufferGeometry }[] = [];
    for (const te of [e3, e9]) {
      if (!te) continue;
      const tw = te.len + 0.04;
      const td = 7.04;
      const extY0 = top - 0.2;
      const extY1 = top + 2.6;
      const extH = extY1 - extY0;
      const center = onEdge(te, 0, extY0 + extH / 2, -3.5);
      brick.push({ pos: center, size: [tw, extH, td], rot: [0, te.rotY, 0] });

      // Raked parapet crown prism rising toward the building side (-Z)
      const frontH = 0.08;
      const backH = 1.1;
      wedges.push({
        pos: [center[0], extY1, center[2]],
        rotY: te.rotY,
        geom: rakedWedgeGeom(tw, td, frontH, backH),
      });

      // Dark-bronze coping around raked crown (front, back, and two sloped side edges)
      const capD = 0.34;
      const capH = 0.16;
      pushLocalBox(coping, center[0], center[2], te.rotY, 0, extY1 + frontH + capH / 2, td / 2 - capD / 2 + 0.05, tw + 0.2, capH, capD);
      pushLocalBox(coping, center[0], center[2], te.rotY, 0, extY1 + backH + capH / 2, -td / 2 + capD / 2 - 0.05, tw + 0.2, capH, capD);
      const slopeLen = Math.hypot(td + 0.1, backH - frontH);
      const slopeAngle = Math.atan2(backH - frontH, td);
      const midSlopeY = extY1 + (frontH + backH) / 2 + capH / 2;
      const cos = Math.cos(te.rotY);
      const sin = Math.sin(te.rotY);
      for (const sx of [-1, 1]) {
        const lx = sx * (tw / 2 - capD / 2 + 0.05);
        coping.push({
          pos: [center[0] + lx * cos, midSlopeY, center[2] - lx * sin],
          size: [capD, capH, slopeLen],
          rot: yxzEuler(slopeAngle, te.rotY),
        });
      }

      // Two full-height narrow vertical dark-glass stair slots on front face
      for (const sx of [-1.75, 1.75]) {
        pushSlitWindow(buckets, te, sx, g + 7.5, 0.9, 11.5, 0.02, 2.3);
      }
    }

    // Central rooftop light-gray louvered mechanical screen (~14 x 10 x 2.2 m)
    const f = obbFrame(b);
    const sw = b.obb.length >= b.obb.width ? 14 : 10;
    const sd = b.obb.length >= b.obb.width ? 10 : 14;
    pushLouveredScreen(screen, roof, f.cx, f.cz, f.rotY, top + 0.02, sw, sd, 2.2);

    return { brick, roof, coping, recess, frame, glass, cobaltTile, cobaltMetal, soffit, screen, wedges };
  }, [b, campus, g, top]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={top} wall={mats.brick} roof={mats.roof} />
      <BoxBatch items={data.brick} material={mats.brick} />
      <BoxBatch items={data.roof} material={mats.roof} />
      <BoxBatch items={data.coping} material={mats.coping} />
      <BoxBatch items={data.recess} material={mats.recess} castShadow={false} />
      <BoxBatch items={data.frame} material={mats.frame} />
      <BoxBatch items={data.glass} material={mats.glass} castShadow={false} />
      <BoxBatch items={data.cobaltTile} material={mats.cobaltTile} castShadow={false} />
      <BoxBatch items={data.cobaltMetal} material={mats.cobaltMetal} />
      <BoxBatch items={data.soffit} material={mats.soffit} castShadow={false} />
      <BoxBatch items={data.screen} material={mats.screen} />
      {data.wedges.map((w, i) => (
        <mesh
          key={i}
          geometry={w.geom}
          material={mats.brick}
          position={w.pos}
          rotation={[0, w.rotY, 0]}
          castShadow
          receiveShadow
        />
      ))}
    </group>
  );
}

/**
 * Serota Academic Center (osm-way-595698561, 6-pt, H = 9.4 m).
 */
export function Serota({ b, campus }: BuildingProps) {
  const g = b.top - b.height;
  const top = b.top;

  const mats = useMemo(
    () => ({
      brick: wallMat("brick", "#5E352F", 0.5),
      roof: wallMat("flat", "#50545B", 1, 0.94),
      limestone: wallMat("flat", "#DDD4BC", 1, 0.84),
      pavilion: wallMat("flat", "#E5DDC7", 1, 0.82),
      plinth: wallMat("fieldstone", "#D5CCB4", 0.5),
      recess: wallMat("flat", "#171A1E", 1, 0.95),
      frame: wallMat("flat", "#2D2F32", 1, 0.52, 0.35),
      silver: wallMat("flat", "#D0D3D6", 1, 0.35, 0.65),
      glass: glassMat("#24303A", 0.16, 0.46),
      screen: wallMat("flat", "#B8BCC0", 1, 0.65, 0.25),
    }),
    [],
  );

  const data = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const brick: BoxItem[] = [];
    const roof: BoxItem[] = [];
    const limestone: BoxItem[] = [];
    const pavilion: BoxItem[] = [];
    const plinth: BoxItem[] = [];
    const recess: BoxItem[] = [];
    const frame: BoxItem[] = [];
    const silver: BoxItem[] = [];
    const glass: BoxItem[] = [];
    const screen: BoxItem[] = [];
    const columns: CylinderItem[] = [];

    const winBuckets: WindowBuckets = { recess, glass, frame, sill: limestone };
    const pavBuckets: WindowBuckets = { recess, glass, frame: silver };

    // Perimeter pale cream limestone coping & cornice band
    pushPerimeterBand(limestone, edges, top + 0.1, 0.22, 0.34, 0.02);
    pushPerimeterBand(limestone, edges, top - 0.55, 0.18, 0.24, 0.04);

    // Identify edges
    const e0 = edgeFacing(edges, 315, 25); // NW L ~ 37.8
    const e1 = edgeFacing(edges, 45, 25); // NE L ~ 36.5
    const seEdges = edgesFacing(edges, 135, 25).sort((a, c) => c.len - a.len);
    const swEdges = edgesFacing(edges, 225, 25).sort((a, c) => c.len - a.len);
    const e2 = seEdges[0]; // SE pond L ~ 34.0
    const e4 = seEdges[1]; // SE step return L ~ 3.8
    const e5 = swEdges[0]; // SW main quad L ~ 27.9
    const e3 = swEdges[1]; // SW stepped corner L ~ 8.6

    // Stepped-up south blind corner tower over e3 notch (top to top + 2.8)
    if (e3) {
      const tw = e3.len + 0.04;
      const td = 7.54;
      const y0 = top - 0.1;
      const y1 = top + 2.8;
      const h = y1 - y0;
      const pos = onEdge(e3, 0, y0 + h / 2, -3.75);
      brick.push({ pos, size: [tw, h, td], rot: [0, e3.rotY, 0] });
      pushLocalBox(roof, pos[0], pos[2], e3.rotY, 0, y1 + 0.02, 0, tw - 0.1, 0.05, td - 0.1);
      pushRectCoping(limestone, pos[0], pos[2], e3.rotY, y1 + 0.11, tw, td, 0.22, 0.34);
      pushRectCoping(limestone, pos[0], pos[2], e3.rotY, y1 - 0.5, tw, td, 0.16, 0.22);
    }

    // Stepped-up east blind corner tower at junction of e1 & e2 (top to top + 2.8)
    if (e1 && e2) {
      const v = sharedVertex(e1, e2);
      const size = 7.54;
      const inset = size / 2 - 0.02;
      const cx = v[0] - (e1.n[0] + e2.n[0]) * inset;
      const cz = v[1] - (e1.n[1] + e2.n[1]) * inset;
      const y0 = top - 0.1;
      const y1 = top + 2.8;
      const h = y1 - y0;
      brick.push({ pos: [cx, y0 + h / 2, cz], size: [size, h, size], rot: [0, e2.rotY, 0] });
      pushLocalBox(roof, cx, cz, e2.rotY, 0, y1 + 0.02, 0, size - 0.1, 0.05, size - 0.1);
      pushRectCoping(limestone, cx, cz, e2.rotY, y1 + 0.11, size, size, 0.22, 0.34);
      pushRectCoping(limestone, cx, cz, e2.rotY, y1 - 0.5, size, size, 0.16, 0.22);
    }

    // Pale cream limestone 2-story SW entrance pavilion on e5 (adjacent to e4) + 9 rhythmic windows
    if (e5) {
      const e4Sign = e4 && dot2(sub2(e4.mid, e5.mid), e5.right) < 0 ? -1 : 1;
      const pavW = 5.8;
      const pavD = 0.56;
      const pavS = e4Sign * (e5.len / 2 - 3.4);
      const gy = Math.min(g, groundAt(campus, e5, pavS, 0.5));
      const porchTop = g + 3.4;

      // Two flanking ground-floor piers framing the recessed porch (4.6 m clear width)
      const pierW = 0.6;
      const pierH = porchTop - (gy - 0.4);
      for (const sx of [-1, 1]) {
        pushOnEdge(pavilion, e5, pavS + sx * (pavW / 2 - pierW / 2), gy - 0.4 + pierH / 2, pavD / 2, pierW, pierH, pavD);
      }

      // Upper 2nd-story pavilion block
      const upperTop = top + 0.14;
      const upperH = upperTop - porchTop;
      pushOnEdge(pavilion, e5, pavS, porchTop + upperH / 2, pavD / 2, pavW, upperH, pavD);

      // Lintel band above porch and crisp cornice cap at roof
      pushOnEdge(limestone, e5, pavS, porchTop + 0.14, pavD / 2 + 0.08, pavW + 0.28, 0.28, pavD + 0.2);
      pushOnEdge(limestone, e5, pavS, upperTop + 0.14, pavD / 2 + 0.1, pavW + 0.44, 0.28, pavD + 0.28);

      // 1 cylindrical cream limestone column supporting the upper pavilion lintel
      const colH = porchTop - (gy - 0.1);
      const colPos = onEdge(e5, pavS, gy - 0.1 + colH / 2, 0.36);
      columns.push({ pos: colPos, radius: 0.28, height: colH });

      // Silver-framed double glass entrance doors recessed inside porch
      pushDoubleDoor(pavBuckets, e5, pavS, gy - 0.15, porchTop - 0.08, 2.2, { totalW: 4.4, doorH: 2.35, handles: silver });
      // Dark soffit under upper pavilion porch lintel
      pushOnEdge(recess, e5, pavS, porchTop - 0.03, pavD / 2, pavW - pierW * 2, 0.05, pavD - 0.04);

      // 1 large square 2nd-floor window centered on pavilion front face
      pushPunchedWindow(pavBuckets, e5, pavS, g + 6.0, 2.4, 2.4, { baseOut: pavD, cross: true });
      pushOnEdge(limestone, e5, pavS, g + 6.0 - 1.28, pavD + 0.1, 2.66, 0.16, 0.22);

      // 9 evenly spaced tall narrow vertical windows across remaining burgundy-brick stretch
      const stretchLo = e4Sign > 0 ? -e5.len / 2 + 1.35 : pavS + pavW / 2 + 1.35;
      const stretchHi = e4Sign > 0 ? pavS - pavW / 2 - 1.35 : e5.len / 2 - 1.35;
      const bays = 9;
      for (let i = 0; i < bays; i++) {
        const s = stretchLo + ((stretchHi - stretchLo) * i) / (bays - 1);
        pushPunchedWindow(winBuckets, e5, s, g + 2.0, 1.05, 2.45, { sillH: 0.14, apronH: 0.36, transom: true });
        pushPunchedWindow(winBuckets, e5, s, g + 6.1, 1.05, 2.35, { sillH: 0.14, apronH: 0.36, transom: true });
      }
    }

    // SE pond facade (e2): rusticated split-face limestone plinth + 5 sparse limestone-trimmed bays
    if (e2) {
      const plinthTop = g + 2.1;
      const plinthH = plinthTop - (b.base - 1);
      pushEdgeBand(plinth, e2, b.base - 1 + plinthH / 2, plinthH, 0.2, 0.09, -0.02);
      pushEdgeBand(limestone, e2, plinthTop + 0.08, 0.16, 0.28, 0.12, -0.04);

      const bays = 5;
      const lo = -e2.len / 2 + 8.5;
      const hi = e2.len / 2 - 8.5;
      for (let i = 0; i < bays; i++) {
        const s = lo + ((hi - lo) * i) / (bays - 1);
        pushPunchedWindow(winBuckets, e2, s, g + 3.2, 1.05, 1.75, { sillH: 0.14, lintelH: 0.18, transom: true });
        pushPunchedWindow(winBuckets, e2, s, g + 6.2, 1.05, 2.35, { sillH: 0.14, apronH: 0.34, lintelH: 0.18, transom: true });
      }
    }

    // NW (e0, 8 bays) & NE (e1, 7 bays) matching restrained limestone-trimmed tall windows
    const addSideBays = (e: BuildingEdge | null, bays: number, marginStart: number, marginEnd: number) => {
      if (!e || e.len < marginStart + marginEnd + 4) return;
      const lo = -e.len / 2 + marginStart;
      const hi = e.len / 2 - marginEnd;
      for (let i = 0; i < bays; i++) {
        const s = lo + ((hi - lo) * i) / (bays - 1);
        pushPunchedWindow(winBuckets, e, s, g + 2.0, 1.05, 2.4, { sillH: 0.14, apronH: 0.34, transom: true });
        pushPunchedWindow(winBuckets, e, s, g + 6.1, 1.05, 2.35, { sillH: 0.14, apronH: 0.34, transom: true });
      }
    };
    addSideBays(e0, 8, 4.2, 4.2);
    if (e1 && e2) {
      const eastSign = dot2(sub2(sharedVertex(e1, e2), e1.mid), e1.right) >= 0 ? 1 : -1;
      addSideBays(e1, 7, eastSign < 0 ? 8.8 : 4.2, eastSign > 0 ? 8.8 : 4.2);
    }

    // Low rooftop RTU screened by pale-gray louver wall
    const f = obbFrame(b);
    pushLouveredScreen(screen, roof, f.cx, f.cz, f.rotY, top + 0.02, 9.0, 6.2, 1.65);

    return { brick, roof, limestone, pavilion, plinth, recess, frame, silver, glass, screen, columns };
  }, [b, campus, g, top]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={top} wall={mats.brick} roof={mats.roof} />
      <BoxBatch items={data.brick} material={mats.brick} />
      <BoxBatch items={data.roof} material={mats.roof} />
      <BoxBatch items={data.limestone} material={mats.limestone} />
      <BoxBatch items={data.pavilion} material={mats.pavilion} />
      <BoxBatch items={data.plinth} material={mats.plinth} />
      <BoxBatch items={data.recess} material={mats.recess} castShadow={false} />
      <BoxBatch items={data.frame} material={mats.frame} />
      <BoxBatch items={data.silver} material={mats.silver} />
      <BoxBatch items={data.glass} material={mats.glass} castShadow={false} />
      <BoxBatch items={data.screen} material={mats.screen} />
      {data.columns.map((c, i) => (
        <mesh key={i} position={c.pos} material={mats.pavilion} castShadow receiveShadow>
          <cylinderGeometry args={[c.radius, c.radius, c.height, 20]} />
        </mesh>
      ))}
    </group>
  );
}

/**
 * Rockefeller Hall (osm-way-595698559, 8-pt, H = 12.0 m).
 */
export function Rockefeller({ b, campus }: BuildingProps) {
  const g = b.top - b.height;
  const top = b.top;

  const mats = useMemo(
    () => ({
      brick: wallMat("brick", "#7D5B46", 0.5),
      roof: wallMat("flat", "#4A4E54", 1, 0.94),
      coping: wallMat("flat", "#3A3634", 1, 0.72, 0.2),
      recess: wallMat("flat", "#171A1E", 1, 0.95),
      frame: wallMat("flat", "#262524", 1, 0.55, 0.35),
      glass: glassMat("#222B33", 0.16, 0.45),
      soffit: wallMat("flat", "#C6C2BA", 1, 0.85),
      column: wallMat("flat", "#EAE8E2", 1, 0.75),
      solar: glassMat("#1F2730", 0.14, 0.65),
    }),
    [],
  );

  const data = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const brick: BoxItem[] = [];
    const roof: BoxItem[] = [];
    const coping: BoxItem[] = [];
    const recess: BoxItem[] = [];
    const frame: BoxItem[] = [];
    const glass: BoxItem[] = [];
    const soffit: BoxItem[] = [];
    const solar: BoxItem[] = [];
    const columns: CylinderItem[] = [];
    const buckets: WindowBuckets = { recess, glass, frame };

    // Perimeter dark coping
    pushPerimeterBand(coping, edges, top + 0.08, 0.18, 0.32, 0.02);

    const e2 = edgeFacing(edges, 45, 25); // NE L ~ 30.7
    const e3 = edgeFacing(edges, 135, 25); // SE front quad L ~ 30.1
    const e4 = edgeFacing(edges, 225, 25); // SW blank L ~ 30.6
    const nwEdges = edgesFacing(edges, 315, 25).sort((a, c) => c.len - a.len);
    const e1 = nwEdges[0]; // NW L ~ 16.3
    // Projecting NW stair notch front edge (e7, L ~ 6.46, shortest NW edge)
    const e7 = nwEdges[2];

    // SW (e4): completely blank monolithic brick with subtle ground plinth shadow line
    if (e4) {
      pushEdgeBand(coping, e4, g + 0.12, 0.22, 0.06, 0.04, 0.05);
    }

    // SE (e3): stark blank upper floors + crisp horizontal reveal line + recessed ground portico
    if (e3) {
      pushEdgeBand(coping, e3, g + 4.0, 0.1, 0.06, 0.04, 0.1);
      pushEdgeBand(coping, e3, g + 0.12, 0.22, 0.06, 0.04, 0.05);

      const porticoW = 11.5;
      const porticoTop = g + 3.8;
      const gy = Math.min(g, groundAt(campus, e3, 0, 0.8));
      const pH = porticoTop - (gy - 0.25);

      // Deeply recessed dark shadow bay
      pushOnEdge(recess, e3, 0, gy - 0.25 + pH / 2, 0.03, porticoW, pH, 0.03);

      // Floor-to-ceiling dark-framed glass storefront with double entrance doors in center
      const sfW = porticoW - 0.35;
      const sfH = porticoTop - 0.1 - gy;
      pushOnEdge(glass, e3, 0, gy + sfH / 2, 0.06, sfW, sfH, 0.016);
      pushOnEdge(frame, e3, 0, porticoTop - 0.08, 0.12, sfW + 0.08, 0.1, 0.08);
      pushOnEdge(frame, e3, 0, gy + 0.05, 0.12, sfW + 0.08, 0.1, 0.1);
      pushOnEdge(frame, e3, 0, g + 2.45, 0.11, sfW, 0.07, 0.06);

      // Mullions across storefront (including center door jambs and meeting stile)
      const xs = [-sfW / 2, -4.2, -2.8, -1.35, 0, 1.35, 2.8, 4.2, sfW / 2];
      for (const sx of xs) {
        const isCenter = sx === 0;
        const mH = isCenter ? g + 2.45 - gy : sfH;
        const mY = isCenter ? gy + mH / 2 : gy + sfH / 2;
        pushOnEdge(frame, e3, sx, mY, 0.12, Math.abs(sx) === sfW / 2 ? 0.12 : 0.075, mH, 0.08);
      }

      // Projecting concrete/brick header soffit (1.2 m deep)
      pushOnEdge(soffit, e3, 0, porticoTop + 0.16, 0.61, porticoW + 0.7, 0.34, 1.2);
      pushOnEdge(brick, e3, 0, porticoTop + 0.56, 0.61, porticoW + 0.7, 0.46, 1.2);
      pushOnEdge(coping, e3, 0, porticoTop + 0.84, 0.62, porticoW + 0.82, 0.12, 1.28);

      // 2 slender white cylindrical columns at s = +-3.2, standing 0.9 m in front of storefront
      for (const sx of [-3.2, 3.2]) {
        const cGy = groundAt(campus, e3, sx, 0.96);
        const colH = porticoTop - (cGy - 0.15);
        columns.push({
          pos: onEdge(e3, sx, cGy - 0.15 + colH / 2, 0.96),
          radius: 0.22,
          height: colH,
        });
      }
    }

    // NE (e2) & NW (e1): very sparse narrow vertical slit windows on upper floors
    const addSlits = (e: BuildingEdge | null, count: number, margin: number) => {
      if (!e || e.len < margin * 2 + 2) return;
      const lo = -e.len / 2 + margin;
      const hi = e.len / 2 - margin;
      for (let i = 0; i < count; i++) {
        const s = count === 1 ? 0 : lo + ((hi - lo) * i) / (count - 1);
        pushSlitWindow(buckets, e, s, g + 7.2, 0.55, 6.4, 0, 2.2);
      }
    };
    addSlits(e2, 4, 6.2);
    addSlits(e1, 3, 3.4);

    // Notched 3-story vertical corner stair piers (top to top + 1.5)
    const towerY0 = top - 0.1;
    const towerY1 = top + 1.5;
    const towerH = towerY1 - towerY0;

    // West/NW notch stair pier over e7
    if (e7) {
      const tw = 6.54;
      const td = 5.54;
      const pos = onEdge(e7, 0, towerY0 + towerH / 2, -2.75);
      brick.push({ pos, size: [tw, towerH, td], rot: [0, e7.rotY, 0] });
      pushLocalBox(roof, pos[0], pos[2], e7.rotY, 0, towerY1 + 0.02, 0, tw - 0.1, 0.05, td - 0.1);
      pushRectCoping(coping, pos[0], pos[2], e7.rotY, towerY1 + 0.08, tw, td, 0.18, 0.3);
      pushSlitWindow(buckets, e7, 0, g + 7.0, 0.7, 10.5, 0.02, 2.4);
    }

    // East/SE corner stair pier at junction of e2 & e3
    if (e2 && e3) {
      const v = sharedVertex(e2, e3);
      const tw = 6.54; // along e3
      const td = 5.54; // along e2
      const cx = v[0] - e2.n[0] * (tw / 2 - 0.02) - e3.n[0] * (td / 2 - 0.02);
      const cz = v[1] - e2.n[1] * (tw / 2 - 0.02) - e3.n[1] * (td / 2 - 0.02);
      brick.push({ pos: [cx, towerY0 + towerH / 2, cz], size: [tw, towerH, td], rot: [0, e3.rotY, 0] });
      pushLocalBox(roof, cx, cz, e3.rotY, 0, towerY1 + 0.02, 0, tw - 0.1, 0.05, td - 0.1);
      pushRectCoping(coping, cx, cz, e3.rotY, towerY1 + 0.08, tw, td, 0.18, 0.3);
      // Full-height narrow vertical dark-glass slot on the NE (e2) side of the corner pier
      const cornerSign = dot2(sub2(v, e2.mid), e2.right) >= 0 ? 1 : -1;
      const slotS = cornerSign * (e2.len / 2 - td / 2);
      pushSlitWindow(buckets, e2, slotS, g + 7.0, 0.7, 10.5, 0.02, 2.4);
    }

    // Small central rooftop dark solar/skylight array (~8 x 6 x 0.35 m, slightly tilted on dark frame)
    const f = obbFrame(b);
    pushLocalBox(coping, f.cx, f.cz, f.rotY, 0, top + 0.18, 0, 8.0, 0.32, 6.0);
    solar.push({
      pos: [f.cx, top + 0.44, f.cz],
      size: [7.8, 0.14, 5.8],
      rot: yxzEuler(0.1, f.rotY),
    });

    return { brick, roof, coping, recess, frame, glass, soffit, solar, columns };
  }, [b, campus, g, top]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={top} wall={mats.brick} roof={mats.roof} />
      <BoxBatch items={data.brick} material={mats.brick} />
      <BoxBatch items={data.roof} material={mats.roof} />
      <BoxBatch items={data.coping} material={mats.coping} />
      <BoxBatch items={data.recess} material={mats.recess} castShadow={false} />
      <BoxBatch items={data.frame} material={mats.frame} />
      <BoxBatch items={data.glass} material={mats.glass} castShadow={false} />
      <BoxBatch items={data.soffit} material={mats.soffit} />
      <BoxBatch items={data.solar} material={mats.solar} />
      {data.columns.map((c, i) => (
        <mesh key={i} position={c.pos} material={mats.column} castShadow receiveShadow>
          <cylinderGeometry args={[c.radius, c.radius, c.height, 20]} />
        </mesh>
      ))}
    </group>
  );
}

/**
 * BRIIC — Biomedical Research, Innovation, and Imaging Center (osm-way-595698562, 4-pt, H = 4.4 m, 2025 renovation).
 */
export function Briic({ b, campus }: BuildingProps) {
  const g = b.top - b.height;
  const top = b.top;

  const mats = useMemo(
    () => ({
      brick: wallMat("brick", "#6F5141", 0.5),
      roof: wallMat("flat", "#E4E6E8", 1, 0.9),
      fascia: wallMat("flat", "#EFECE6", 1, 0.72),
      coping: wallMat("flat", "#353230", 1, 0.55, 0.35),
      soffit: wallMat("flat", "#2F2B28", 1, 0.88),
      brightSoffit: wallMat("flat", "#E8EAEB", 1, 0.8),
      recess: wallMat("flat", "#161B20", 1, 0.95),
      frame: wallMat("flat", "#252321", 1, 0.48, 0.38),
      glass: glassMat("#26343F", 0.14, 0.52),
      silver: wallMat("flat", "#D4D8DC", 1, 0.32, 0.75),
      rtu: wallMat("flat", "#C4C8CC", 1, 0.62, 0.28),
    }),
    [],
  );

  const data = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const brick: BoxItem[] = [];
    const fascia: BoxItem[] = [];
    const coping: BoxItem[] = [];
    const soffit: BoxItem[] = [];
    const brightSoffit: BoxItem[] = [];
    const recess: BoxItem[] = [];
    const frame: BoxItem[] = [];
    const glass: BoxItem[] = [];
    const silver: BoxItem[] = [];
    const rtu: BoxItem[] = [];
    const buckets: WindowBuckets = { recess, glass, frame, sill: frame };

    const e0 = edgeFacing(edges, 315, 25); // NW short L ~ 26.4
    const e1 = edgeFacing(edges, 225, 25); // SW long L ~ 68.6
    const e2 = edgeFacing(edges, 135, 25); // SE short L ~ 26.4
    const e3 = edgeFacing(edges, 45, 25); // NE long front quad L ~ 68.6

    // Clean non-overlapping perimeter fascia, coping, and dark soffit overhang (long edges wrap corners)
    const fasciaH = 1.15;
    const fasciaD = 0.75;
    const fasciaOut = 0.38;
    const fasciaY = top - 0.08 - fasciaH / 2;
    const copingH = 0.12;
    const copingD = 0.8;
    const copingOut = 0.4;
    const copingY = top - 0.02;
    const soffitH = 0.08;
    const soffitD = 0.72;
    const soffitOut = 0.365;
    const soffitY = top - 0.08 - fasciaH - soffitH / 2;

    const addRectBand = (list: BoxItem[], y: number, h: number, d: number, out: number) => {
      const outerReach = out + d / 2;
      for (const e of [e1, e3]) {
        if (e) pushEdgeBand(list, e, y, h, d, out, -outerReach);
      }
      for (const e of [e0, e2]) {
        if (e) pushEdgeBand(list, e, y, h, d, out, 0);
      }
    };
    addRectBand(fascia, fasciaY, fasciaH, fasciaD, fasciaOut);
    addRectBand(coping, copingY, copingH, copingD, copingOut);
    addRectBand(soffit, soffitY, soffitH, soffitD, soffitOut);

    // Helper for projecting brick piers breaking above the white fascia with thin dark caps
    const pierW = 0.58;
    const pierD = 1.25;
    const pierTop = top + 0.32;
    const addPier = (e: BuildingEdge, s: number) => {
      const gy = Math.min(g, groundAt(campus, e, s, pierD * 0.7));
      const y0 = gy - 0.45;
      const h = pierTop - y0;
      pushOnEdge(brick, e, s, y0 + h / 2, pierD / 2, pierW, h, pierD);
      pushOnEdge(coping, e, s, pierTop + 0.05, pierD / 2, pierW + 0.08, 0.1, pierD + 0.08);
    };

    const windowTop = Math.min(g + 3.06, soffitY - soffitH / 2 - 0.02);

    // 10 projecting piers & 9 glazing bays along BOTH long sides (e3 NE, e1 SW)
    for (const [edge, isFront] of [
      [e3, true],
      [e1, false],
    ] as [BuildingEdge | null, boolean][]) {
      if (!edge) continue;
      const pierCount = 10;
      const margin = 0.35;
      const pierS: number[] = [];
      for (let i = 0; i < pierCount; i++) {
        const s = -edge.len / 2 + margin + ((edge.len - margin * 2) * i) / (pierCount - 1);
        pierS.push(s);
        addPier(edge, s);
      }

      for (let i = 0; i < pierCount - 1; i++) {
        const bayS = (pierS[i] + pierS[i + 1]) / 2;
        const gy = Math.min(g, groundAt(campus, edge, bayS, 0.4));
        const isMainEntrance = isFront && i === 4;

        if (isMainEntrance) {
          // Recessed NE main entrance bay
          const bayW = 6.2;
          pushOnEdge(brightSoffit, edge, bayS, soffitY - soffitH / 2 - 0.035, soffitOut, 6.75, 0.06, soffitD - 0.02);
          pushDoubleDoor(buckets, edge, bayS, gy - 0.1, windowTop, 2.35, {
            totalW: bayW,
            doorH: 2.45,
            handles: silver,
          });
          // Extra vertical mullions dividing the wide sidelights
          for (const sx of [-2.15, 2.15]) {
            pushOnEdge(frame, edge, bayS + sx, (gy - 0.1 + windowTop) / 2, 0.11, 0.06, windowTop - (gy - 0.1) - 0.1, 0.06);
          }
        } else if (i % 2 === 0) {
          // Full-height dark-bronze-framed lab curtain-wall bay (~6.2 m wide)
          const yBot = Math.min(g + 0.05, gy);
          const h = windowTop - yBot;
          pushRibbonWindow(buckets, edge, bayS - 3.1, bayS + 3.1, yBot + h / 2, h, 1.25, 0, 0.08, 0.16, true);
        } else {
          // Ribbon window over a 0.85 m brick kneewall
          const yBot = g + 0.85;
          const h = windowTop - yBot;
          pushRibbonWindow(buckets, edge, bayS - 3.1, bayS + 3.1, yBot + h / 2, h, 1.25, 0, 0.1, 0.18);
        }
      }
    }

    // Short ends (e0 NW, e2 SE): 4 projecting brick piers each, 2 ribbon windows & 1 double exit door
    for (const edge of [e0, e2]) {
      if (!edge) continue;
      const pierCount = 4;
      const margin = 2.2;
      const pierS: number[] = [];
      for (let i = 0; i < pierCount; i++) {
        const s = -edge.len / 2 + margin + ((edge.len - margin * 2) * i) / (pierCount - 1);
        pierS.push(s);
        addPier(edge, s);
      }
      for (let i = 0; i < pierCount - 1; i++) {
        const bayS = (pierS[i] + pierS[i + 1]) / 2;
        if (i === 1) {
          const gy = Math.min(g, groundAt(campus, edge, bayS, 0.4));
          pushDoubleDoor(buckets, edge, bayS, gy - 0.1, Math.min(windowTop - 0.1, gy + 2.45), 2.1, {
            doorH: 2.3,
            handles: silver,
          });
        } else {
          const yBot = g + 1.0;
          const h = windowTop - 0.05 - yBot;
          pushRibbonWindow(buckets, edge, bayS - 2.3, bayS + 2.3, yBot + h / 2, h, 1.15, 0, 0.1, 0.16);
        }
      }
    }

    // 2 neat modern silver-gray RTUs near center on bright-white roof
    const f = obbFrame(b);
    const alongX = b.obb.length >= b.obb.width;
    const rtus: [number, number, number, number][] = [
      [-6.5, 4.8, 3.2, 1.35],
      [6.5, 4.0, 2.8, 1.15],
    ];
    for (const [offset, rw, rd, rh] of rtus) {
      const lx = alongX ? offset : 0;
      const lz = alongX ? 0 : offset;
      const bw = alongX ? rw : rd;
      const bd = alongX ? rd : rw;
      pushLocalBox(rtu, f.cx, f.cz, f.rotY, lx, top + rh / 2 + 0.01, lz, bw, rh, bd);
      pushLocalBox(coping, f.cx, f.cz, f.rotY, lx, top + rh + 0.05, lz, bw + 0.12, 0.08, bd + 0.12);
      pushLocalBox(recess, f.cx, f.cz, f.rotY, lx, top + rh * 0.52, lz + bd / 2 + 0.015, bw * 0.65, rh * 0.48, 0.02);
      pushLocalBox(recess, f.cx, f.cz, f.rotY, lx, top + rh * 0.52, lz - bd / 2 - 0.015, bw * 0.65, rh * 0.48, 0.02);
    }

    return { brick, fascia, coping, soffit, brightSoffit, recess, frame, glass, silver, rtu };
  }, [b, campus, g, top]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={top} wall={mats.brick} roof={mats.roof} />
      <BoxBatch items={data.brick} material={mats.brick} />
      <BoxBatch items={data.fascia} material={mats.fascia} />
      <BoxBatch items={data.coping} material={mats.coping} />
      <BoxBatch items={data.soffit} material={mats.soffit} castShadow={false} />
      <BoxBatch items={data.brightSoffit} material={mats.brightSoffit} castShadow={false} />
      <BoxBatch items={data.recess} material={mats.recess} castShadow={false} />
      <BoxBatch items={data.frame} material={mats.frame} />
      <BoxBatch items={data.glass} material={mats.glass} castShadow={false} />
      <BoxBatch items={data.silver} material={mats.silver} />
      <BoxBatch items={data.rtu} material={mats.rtu} />
    </group>
  );
}
