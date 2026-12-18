"use client";

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { BuildingEdge } from "@/lib/game/building-geom";
import { edgeFacing, edgesFacing, glassMat, obbFrame, onEdge, polygonEdges, wallMat } from "@/lib/game/building-geom";
import type { BuildingData, Campus, XZ } from "@/lib/game/campus-data";
import { BoxBatch, type BoxItem, FootprintMass, pushEdgeBand, pushOnEdge, pushPerimeterBand } from "./primitives";

type BuildingProps = { b: BuildingData; campus: Campus };

const unitCyl = new THREE.CylinderGeometry(1, 1, 1, 16);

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
  head?: BoxItem[];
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
  if (buckets.head) {
    pushOnEdge(buckets.head, e, sMid, yCenter + height / 2 + 0.04, baseOut + 0.09, w + 0.12, 0.07, 0.16);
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
    sillD?: number;
    apronH?: number;
    lintelH?: number;
    lintelD?: number;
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
    const sillD = opts?.sillD ?? 0.22;
    if (sillH > 0) {
      pushOnEdge(buckets.sill, e, s, yCenter - h / 2 - sillH / 2 - 0.005, baseOut + sillD / 2 + 0.01, w + 0.24, sillH, sillD);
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
      const lintelD = opts.lintelD ?? 0.18;
      pushOnEdge(
        buckets.sill,
        e,
        s,
        yCenter + h / 2 + opts.lintelH / 2 + 0.005,
        baseOut + lintelD / 2 + 0.01,
        w + 0.26,
        opts.lintelH,
        lintelD,
      );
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
      brick: wallMat("brick", "#946D57", 0.5),
      roof: wallMat("flat", "#4C5056", 1, 0.94),
      coping: wallMat("flat", "#363230", 1, 0.72, 0.2),
      sill: wallMat("flat", "#D8D2C6", 1, 0.8),
      concrete: wallMat("flat", "#C8C4BC", 1, 0.86),
      recess: wallMat("flat", "#181C20", 1, 0.95),
      frame: wallMat("flat", "#2A2724", 1, 0.52, 0.36),
      silver: wallMat("flat", "#D6DADF", 1, 0.32, 0.72),
      column: wallMat("flat", "#E0E3E6", 1, 0.45, 0.42),
      glass: glassMat("#2A3640", 0.15, 0.48),
      cobaltTile: wallMat("flat", "#2348A8", 1, 0.24, 0.08),
      cobaltMetal: wallMat("flat", "#2348A8", 1, 0.34, 0.28),
      soffit: wallMat("flat", "#E2E4E8", 1, 0.82),
      screen: wallMat("flat", "#B4B8BC", 1, 0.65, 0.25),
    }),
    [],
  );

  const data = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const brick: BoxItem[] = [];
    const roof: BoxItem[] = [];
    const coping: BoxItem[] = [];
    const sill: BoxItem[] = [];
    const concrete: BoxItem[] = [];
    const recess: BoxItem[] = [];
    const frame: BoxItem[] = [];
    const silver: BoxItem[] = [];
    const glass: BoxItem[] = [];
    const cobaltTile: BoxItem[] = [];
    const cobaltMetal: BoxItem[] = [];
    const soffit: BoxItem[] = [];
    const screen: BoxItem[] = [];
    const columns: CylinderItem[] = [];
    const buckets: WindowBuckets = { recess, glass, frame, sill, head: coping };

    // Perimeter dark-bronze coping & subtle precast ground water table
    pushPerimeterBand(coping, edges, top + 0.09, 0.2, 0.34, 0.02);
    pushPerimeterBand(coping, edges, top - 0.36, 0.07, 0.08, 0.03);
    pushPerimeterBand(concrete, edges, g + 0.12, 0.24, 0.12, 0.05);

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

    // Helper for crisp continuous horizontal ribbon windows on a facade edge
    const addFacadeRibbons = (e: BuildingEdge | undefined, skipFloor0?: [number, number]) => {
      if (!e) return;
      const half = e.len / 2 - 2.3;
      if (half <= 0.6) return;
      for (let fi = 0; fi < floorYs.length; fi++) {
        const y = floorYs[fi];
        if (fi === 0 && skipFloor0) {
          const [sk0, sk1] = skipFloor0;
          if (sk0 > -half + 1.0) pushRibbonWindow(buckets, e, -half, Math.min(half, sk0), y, 1.68, 1.55, 0, 0.15, 0.24);
          if (sk1 < half - 1.0) pushRibbonWindow(buckets, e, Math.max(-half, sk1), half, y, 1.68, 1.55, 0, 0.15, 0.24);
        } else {
          pushRibbonWindow(buckets, e, -half, half, y, 1.68, 1.55, 0, 0.15, 0.24);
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
      pushDoubleDoor(buckets, e5, doorS, gy - 0.15, g + 2.9, 2.25, { totalW: 5.0, doorH: 2.35, handles: silver });
      // Concrete entry threshold apron
      pushOnEdge(concrete, e5, doorS, gy - 0.04, 1.05, 6.2, 0.18, 2.0);
      // Glazed cobalt-blue (#2348A8) tile fascia over SE entrance
      pushOnEdge(cobaltTile, e5, fasciaCenter, g + 3.65, 0.09, 11.2, 1.42, 0.1);
      // Crisp dark trim under and over cobalt tile fascia + shallow protective brow
      pushOnEdge(coping, e5, fasciaCenter, g + 4.39, 0.12, 11.3, 0.09, 0.16);
      pushOnEdge(coping, e5, fasciaCenter, g + 2.91, 0.16, 11.3, 0.1, 0.28);
      // Subtle vertical tile-panel reveal seams
      for (const ds of [-3.6, 0, 3.6]) {
        pushOnEdge(coping, e5, fasciaCenter + ds, g + 3.65, 0.145, 0.03, 1.38, 0.02);
      }
      const zoneStart = bumpEnd - sign * 11.6;
      e5Skip = [Math.min(bumpEnd, zoneStart), Math.max(bumpEnd, zoneStart)];
    }

    // NW quad entrance zone on e11 (adjacent to NW stair tower via e10)
    let e11Skip: [number, number] | undefined;
    if (e11 && e10) {
      const sign = dot2(sub2(e10.mid, e11.mid), e11.right) >= 0 ? 1 : -1;
      const bumpEnd = sign * (e11.len / 2);
      const canopyW = 14.2;
      const canopyD = 3.0;
      const canopyH = 0.52;
      const canopyY = g + 3.5;
      const canopyBot = canopyY - canopyH / 2 - 0.04;
      const canopyCenter = bumpEnd - sign * (canopyW / 2);
      const doorS = bumpEnd - sign * 5.8;
      const gy = Math.min(g, groundAt(campus, e11, doorS));

      // Recessed dark-framed glass vestibule entry with flanking brick-frame surround & concrete apron
      pushDoubleDoor(buckets, e11, doorS, gy - 0.12, g + 3.18, 2.45, { totalW: 6.2, doorH: 2.45, handles: silver });
      for (const sx of [-2.15, 2.15]) {
        pushOnEdge(frame, e11, doorS + sx, (gy - 0.12 + g + 3.18) / 2, 0.11, 0.06, g + 3.18 - (gy - 0.12) - 0.1, 0.06);
      }
      pushOnEdge(coping, e11, doorS, g + 3.22, 0.16, 6.45, 0.1, 0.24);
      pushOnEdge(concrete, e11, doorS, gy - 0.04, 1.75, 10.6, 0.18, 3.4);

      // Main projecting cobalt-blue (#2348A8) metal canopy along e11 + crisp coping + pale soffit
      pushOnEdge(cobaltMetal, e11, canopyCenter, canopyY, canopyD / 2 + 0.02, canopyW, canopyH, canopyD);
      pushOnEdge(coping, e11, canopyCenter, canopyY + canopyH / 2 + 0.03, canopyD / 2 + 0.02, canopyW + 0.12, 0.07, canopyD + 0.12);
      pushOnEdge(soffit, e11, canopyCenter, canopyBot + 0.02, canopyD / 2 + 0.02, canopyW - 0.26, 0.04, canopyD - 0.26);

      // 4 crisp slim cylindrical columns supporting the outer edge of the NW canopy
      const colOffsets = [1.4, 3.2, 8.6, 13.4];
      for (const offDist of colOffsets) {
        const cs = bumpEnd - sign * offDist;
        const cGy = groundAt(campus, e11, cs, canopyD - 0.35);
        const colH = canopyBot - (cGy - 0.12);
        if (colH > 1.2) {
          columns.push({
            pos: onEdge(e11, cs, cGy - 0.12 + colH / 2, canopyD - 0.35),
            radius: 0.15,
            height: colH,
          });
          // Subtle base collar plinth
          pushOnEdge(coping, e11, cs, cGy + 0.08, canopyD - 0.35, 0.42, 0.2, 0.42);
        }
      }

      // Wrap-around return arm along e10 + supporting column
      const e10Sign = dot2(sub2(e11.mid, e10.mid), e10.right) >= 0 ? 1 : -1;
      const e10Corner = e10Sign * (e10.len / 2);
      const wrapLen = Math.max(1.5, e10.len - canopyD + 0.02);
      const wrapCenter = e10Corner - e10Sign * (canopyD + wrapLen / 2 - 0.02);
      pushOnEdge(cobaltMetal, e10, wrapCenter, canopyY, canopyD / 2 + 0.02, wrapLen, canopyH, canopyD);
      pushOnEdge(coping, e10, wrapCenter, canopyY + canopyH / 2 + 0.03, canopyD / 2 + 0.02, wrapLen + 0.06, 0.07, canopyD + 0.12);
      pushOnEdge(soffit, e10, wrapCenter, canopyBot + 0.02, canopyD / 2 + 0.02, wrapLen - 0.2, 0.04, canopyD - 0.26);

      const e10ColS = wrapCenter - e10Sign * (wrapLen * 0.28);
      const e10Gy = groundAt(campus, e10, e10ColS, canopyD - 0.35);
      const e10ColH = canopyBot - (e10Gy - 0.12);
      if (e10ColH > 1.2) {
        columns.push({
          pos: onEdge(e10, e10ColS, e10Gy - 0.12 + e10ColH / 2, canopyD - 0.35),
          radius: 0.15,
          height: e10ColH,
        });
        pushOnEdge(coping, e10, e10ColS, e10Gy + 0.08, canopyD - 0.35, 0.42, 0.2, 0.42);
      }

      // Short corner return wrapping onto e9 front edge
      if (e9) {
        const e9Sign = dot2(sub2(e10.mid, e9.mid), e9.right) >= 0 ? 1 : -1;
        const e9Corner = e9Sign * (e9.len / 2);
        const retW = 2.6 + canopyD;
        const retD = 1.65;
        const retCenter = e9Corner + e9Sign * (canopyD / 2 - 1.3);
        pushOnEdge(cobaltMetal, e9, retCenter, canopyY, retD / 2 + 0.02, retW, canopyH, retD);
        pushOnEdge(coping, e9, retCenter, canopyY + canopyH / 2 + 0.03, retD / 2 + 0.02, retW + 0.08, 0.07, retD + 0.12);
        pushOnEdge(soffit, e9, retCenter, canopyBot + 0.02, retD / 2 + 0.02, retW - 0.2, 0.04, retD - 0.26);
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
      for (const sPos of [-(e.len / 2 - 1.2), e.len / 2 - 1.2]) {
        pushSlitWindow(buckets, e, sPos, slitY, 1.0, 6.5, 0, 2.2);
        pushOnEdge(sill, e, sPos, slitY - 3.33, 0.13, 1.24, 0.16, 0.24);
        pushOnEdge(coping, e, sPos, slitY + 3.3, 0.1, 1.2, 0.1, 0.16);
      }
    }

    // Two bold projecting brick stair towers (SE e3 and NW e9) rising to 15.0 m (top + 2.6) with raked crown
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

      // Raked/beveled parapet crown prism rising toward the building side (-Z)
      const frontH = 0.1;
      const backH = 1.15;
      wedges.push({
        pos: [center[0], extY1, center[2]],
        rotY: te.rotY,
        geom: rakedWedgeGeom(tw, td, frontH, backH),
      });

      // Dark-bronze coping around raked crown (front, back, and two sloped side edges)
      const capD = 0.36;
      const capH = 0.18;
      pushLocalBox(coping, center[0], center[2], te.rotY, 0, extY1 + frontH + capH / 2, td / 2 - capD / 2 + 0.05, tw + 0.22, capH, capD);
      pushLocalBox(coping, center[0], center[2], te.rotY, 0, extY1 + backH + capH / 2, -td / 2 + capD / 2 - 0.05, tw + 0.22, capH, capD);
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

      // Two full-height narrow vertical dark-glass stair slots on front face with light sill & dark head
      for (const sx of [-1.75, 1.75]) {
        pushSlitWindow(buckets, te, sx, g + 7.6, 0.95, 11.8, 0.02, 2.25);
        pushOnEdge(sill, te, sx, g + 7.6 - 5.98, 0.14, 1.2, 0.16, 0.24);
        pushOnEdge(coping, te, sx, g + 7.6 + 5.95, 0.11, 1.18, 0.12, 0.18);
      }
    }

    // Central + secondary rooftop light-gray louvered mechanical screens
    const f = obbFrame(b);
    const alongX = b.obb.length >= b.obb.width;
    const sw = alongX ? 14 : 10;
    const sd = alongX ? 10 : 14;
    pushLouveredScreen(screen, roof, f.cx, f.cz, f.rotY, top + 0.02, sw, sd, 2.2);
    const secOff = alongX ? -13.5 : 0;
    const secOffZ = alongX ? 0 : -13.5;
    const [scx, scz] = f.toWorld(secOff, secOffZ);
    pushLouveredScreen(screen, roof, scx, scz, f.rotY, top + 0.02, alongX ? 6.4 : 4.6, alongX ? 4.6 : 6.4, 1.55);

    return { brick, roof, coping, sill, concrete, recess, frame, silver, glass, cobaltTile, cobaltMetal, soffit, screen, columns, wedges };
  }, [b, campus, g, top]);

  useEffect(() => {
    return () => {
      for (const w of data.wedges) w.geom.dispose();
    };
  }, [data.wedges]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={top} wall={mats.brick} roof={mats.roof} />
      <BoxBatch items={data.brick} material={mats.brick} />
      <BoxBatch items={data.roof} material={mats.roof} />
      <BoxBatch items={data.coping} material={mats.coping} />
      <BoxBatch items={data.sill} material={mats.sill} />
      <BoxBatch items={data.concrete} material={mats.concrete} castShadow={false} />
      <BoxBatch items={data.recess} material={mats.recess} castShadow={false} />
      <BoxBatch items={data.frame} material={mats.frame} />
      <BoxBatch items={data.silver} material={mats.silver} castShadow={false} />
      <BoxBatch items={data.glass} material={mats.glass} castShadow={false} />
      <BoxBatch items={data.cobaltTile} material={mats.cobaltTile} castShadow={false} />
      <BoxBatch items={data.cobaltMetal} material={mats.cobaltMetal} />
      <BoxBatch items={data.soffit} material={mats.soffit} castShadow={false} />
      <BoxBatch items={data.screen} material={mats.screen} />
      {data.columns.map((c, i) => (
        <mesh
          key={`col${i}`}
          geometry={unitCyl}
          position={c.pos}
          scale={[c.radius, c.height, c.radius]}
          material={mats.column}
          castShadow
          receiveShadow
        />
      ))}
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
      brick: wallMat("brick", "#7D453D", 0.5),
      roof: wallMat("flat", "#50545B", 1, 0.94),
      limestone: wallMat("flat", "#E2DAC4", 1, 0.82),
      pavilion: wallMat("flat", "#EAE3CF", 1, 0.8),
      plinth: wallMat("fieldstone", "#C8BEA5", 0.5),
      recess: wallMat("flat", "#171A1E", 1, 0.95),
      frame: wallMat("flat", "#2D2F32", 1, 0.52, 0.35),
      silver: wallMat("flat", "#D4D7DA", 1, 0.34, 0.66),
      glass: glassMat("#24303A", 0.15, 0.48),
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
    pushPerimeterBand(limestone, edges, top + 0.11, 0.24, 0.38, 0.03);
    pushPerimeterBand(limestone, edges, top - 0.54, 0.19, 0.26, 0.05);

    // Identify edges
    const e0 = edgeFacing(edges, 315, 25); // NW L ~ 37.8
    const e1 = edgeFacing(edges, 45, 25); // NE L ~ 36.5
    const seEdges = edgesFacing(edges, 135, 25).sort((a, c) => c.len - a.len);
    const swEdges = edgesFacing(edges, 225, 25).sort((a, c) => c.len - a.len);
    const e2 = seEdges[0]; // SE pond L ~ 34.0
    const e4 = seEdges[1]; // SE step return L ~ 3.8
    const e5 = swEdges[0]; // SW main quad L ~ 27.9
    const e3 = swEdges[1]; // SW stepped corner L ~ 8.6

    // Low limestone water-table base course around non-pond facades
    for (const e of [e0, e1, e3, e4]) {
      if (e) pushEdgeBand(limestone, e, g + 0.14, 0.28, 0.14, 0.05, -0.02);
    }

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
      pushRectCoping(limestone, pos[0], pos[2], e3.rotY, y1 + 0.12, tw, td, 0.24, 0.38);
      pushRectCoping(limestone, pos[0], pos[2], e3.rotY, y1 - 0.5, tw, td, 0.18, 0.24);
      pushRectCoping(limestone, pos[0], pos[2], e3.rotY, top + 0.12, tw, td, 0.16, 0.22);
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
      pushRectCoping(limestone, cx, cz, e2.rotY, y1 + 0.12, size, size, 0.24, 0.38);
      pushRectCoping(limestone, cx, cz, e2.rotY, y1 - 0.5, size, size, 0.18, 0.24);
      pushRectCoping(limestone, cx, cz, e2.rotY, top + 0.12, size, size, 0.16, 0.22);
    }

    // Pale cream limestone 2-story SW entrance pavilion on e5 (adjacent to e4) + 9 rhythmic slit windows
    if (e5) {
      const e4Sign = e4 && dot2(sub2(e4.mid, e5.mid), e5.right) < 0 ? -1 : 1;
      const pavW = 6.0;
      const pavD = 1.12;
      const pavS = e4Sign * (e5.len / 2 - 3.5);
      const gy = Math.min(g, groundAt(campus, e5, pavS, 0.7));
      const porchTop = g + 3.45;

      // Two flanking ground-floor piers framing the deep recessed dark-glass vestibule
      const pierW = 0.64;
      const pierH = porchTop - (gy - 0.4);
      for (const sx of [-1, 1]) {
        pushOnEdge(pavilion, e5, pavS + sx * (pavW / 2 - pierW / 2), gy - 0.4 + pierH / 2, pavD / 2, pierW, pierH, pavD);
        pushOnEdge(limestone, e5, pavS + sx * (pavW / 2 - pierW / 2), gy + 0.14, pavD / 2, pierW + 0.1, 0.28, pavD + 0.1);
      }

      // Upper 2nd-story pavilion block
      const upperTop = top + 0.18;
      const upperH = upperTop - porchTop;
      pushOnEdge(pavilion, e5, pavS, porchTop + upperH / 2, pavD / 2, pavW, upperH, pavD);

      // Lintel band above porch and crisp cornice cap at roof
      pushOnEdge(limestone, e5, pavS, porchTop + 0.15, pavD / 2 + 0.09, pavW + 0.32, 0.3, pavD + 0.22);
      pushOnEdge(limestone, e5, pavS, upperTop + 0.15, pavD / 2 + 0.12, pavW + 0.48, 0.3, pavD + 0.32);

      // Single bold cylindrical cream limestone column supporting the upper pavilion lintel
      const colH = porchTop - (gy - 0.08);
      const colOut = pavD - 0.32;
      const colPos = onEdge(e5, pavS, gy - 0.08 + colH / 2, colOut);
      columns.push({ pos: colPos, radius: 0.3, height: colH });
      pushOnEdge(limestone, e5, pavS, gy + 0.14, colOut, 0.76, 0.28, 0.76);
      pushOnEdge(limestone, e5, pavS, porchTop - 0.12, colOut, 0.78, 0.22, 0.78);

      // Silver-framed double glass entrance doors recessed inside the porch + limestone entry apron
      pushDoubleDoor(pavBuckets, e5, pavS, gy - 0.12, porchTop - 0.08, 2.25, { totalW: 4.6, doorH: 2.38, handles: silver });
      pushOnEdge(recess, e5, pavS, porchTop - 0.03, pavD / 2, pavW - pierW * 2, 0.05, pavD - 0.04);
      pushOnEdge(limestone, e5, pavS, gy - 0.04, 1.35, pavW + 0.6, 0.18, 2.6);

      // 1 large square 2nd-floor window centered on pavilion front face with deep sill & lintel
      pushPunchedWindow(pavBuckets, e5, pavS, g + 6.05, 2.45, 2.45, { baseOut: pavD, cross: true });
      pushOnEdge(limestone, e5, pavS, g + 6.05 - 1.31, pavD + 0.13, 2.74, 0.18, 0.26);
      pushOnEdge(limestone, e5, pavS, g + 6.05 + 1.32, pavD + 0.11, 2.74, 0.2, 0.22);

      // 9 evenly spaced narrow vertical slit windows with deep sills & lintels across burgundy brick
      const stretchLo = e4Sign > 0 ? -e5.len / 2 + 1.35 : pavS + pavW / 2 + 1.35;
      const stretchHi = e4Sign > 0 ? pavS - pavW / 2 - 1.35 : e5.len / 2 - 1.35;
      // Water table running along the brick portion of e5
      const wtMid = (stretchLo + stretchHi) / 2;
      pushOnEdge(limestone, e5, wtMid, g + 0.14, 0.05, Math.abs(stretchHi - stretchLo) + 2.4, 0.28, 0.14);

      const bays = 9;
      for (let i = 0; i < bays; i++) {
        const s = stretchLo + ((stretchHi - stretchLo) * i) / (bays - 1);
        pushPunchedWindow(winBuckets, e5, s, g + 2.05, 1.0, 2.45, {
          sillH: 0.16,
          sillD: 0.26,
          apronH: 0.36,
          lintelH: 0.24,
          lintelD: 0.22,
          transom: true,
        });
        pushPunchedWindow(winBuckets, e5, s, g + 6.15, 1.0, 2.35, {
          sillH: 0.16,
          sillD: 0.26,
          apronH: 0.36,
          lintelH: 0.24,
          lintelD: 0.22,
          transom: true,
        });
      }
    }

    // SE pond facade (e2): rusticated fieldstone plinth/base course + 5 sparse limestone-trimmed bays
    if (e2) {
      const plinthTop = g + 2.15;
      const plinthH = plinthTop - (b.base - 1);
      pushEdgeBand(plinth, e2, b.base - 1 + plinthH / 2, plinthH, 0.22, 0.1, -0.02);
      pushEdgeBand(limestone, e2, plinthTop + 0.09, 0.18, 0.32, 0.14, -0.04);

      const bays = 5;
      const lo = -e2.len / 2 + 8.5;
      const hi = e2.len / 2 - 8.5;
      for (let i = 0; i < bays; i++) {
        const s = lo + ((hi - lo) * i) / (bays - 1);
        pushPunchedWindow(winBuckets, e2, s, g + 3.25, 1.05, 1.75, {
          sillH: 0.16,
          sillD: 0.26,
          lintelH: 0.22,
          lintelD: 0.22,
          transom: true,
        });
        pushPunchedWindow(winBuckets, e2, s, g + 6.2, 1.05, 2.35, {
          sillH: 0.16,
          sillD: 0.26,
          apronH: 0.34,
          lintelH: 0.22,
          lintelD: 0.22,
          transom: true,
        });
      }
    }

    // NW (e0, 8 bays) & NE (e1, 7 bays) matching restrained limestone-trimmed narrow windows
    const addSideBays = (e: BuildingEdge | null, bays: number, marginStart: number, marginEnd: number) => {
      if (!e || e.len < marginStart + marginEnd + 4) return;
      const lo = -e.len / 2 + marginStart;
      const hi = e.len / 2 - marginEnd;
      for (let i = 0; i < bays; i++) {
        const s = lo + ((hi - lo) * i) / (bays - 1);
        pushPunchedWindow(winBuckets, e, s, g + 2.05, 1.0, 2.4, {
          sillH: 0.16,
          sillD: 0.24,
          apronH: 0.34,
          lintelH: 0.22,
          lintelD: 0.2,
          transom: true,
        });
        pushPunchedWindow(winBuckets, e, s, g + 6.15, 1.0, 2.35, {
          sillH: 0.16,
          sillD: 0.24,
          apronH: 0.34,
          lintelH: 0.22,
          lintelD: 0.2,
          transom: true,
        });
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
        <mesh
          key={i}
          geometry={unitCyl}
          position={c.pos}
          scale={[c.radius, c.height, c.radius]}
          material={mats.pavilion}
          castShadow
          receiveShadow
        />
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
      brick: wallMat("brick", "#92634F", 0.5),
      brickShade: wallMat("brick", "#845744", 0.5),
      roof: wallMat("flat", "#4A4E54", 1, 0.94),
      coping: wallMat("flat", "#363230", 1, 0.72, 0.2),
      concrete: wallMat("flat", "#C4BEB4", 1, 0.85),
      recess: wallMat("flat", "#171A1E", 1, 0.95),
      frame: wallMat("flat", "#262524", 1, 0.55, 0.35),
      silver: wallMat("flat", "#D4D8DC", 1, 0.32, 0.7),
      glass: glassMat("#222B33", 0.15, 0.46),
      soffit: wallMat("flat", "#D4D0C8", 1, 0.82),
      column: wallMat("flat", "#F0EEE8", 1, 0.72),
      solar: glassMat("#1F2730", 0.14, 0.65),
    }),
    [],
  );

  const data = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const brick: BoxItem[] = [];
    const brickShade: BoxItem[] = [];
    const roof: BoxItem[] = [];
    const coping: BoxItem[] = [];
    const concrete: BoxItem[] = [];
    const recess: BoxItem[] = [];
    const frame: BoxItem[] = [];
    const silver: BoxItem[] = [];
    const glass: BoxItem[] = [];
    const soffit: BoxItem[] = [];
    const columnTrim: BoxItem[] = [];
    const solar: BoxItem[] = [];
    const columns: CylinderItem[] = [];
    const buckets: WindowBuckets = { recess, glass, frame };

    // Double-stepped perimeter dark coping + subtle upper horizontal shadow reveal
    pushPerimeterBand(coping, edges, top + 0.1, 0.22, 0.36, 0.03);
    pushPerimeterBand(coping, edges, top - 0.58, 0.09, 0.1, 0.04);

    const e2 = edgeFacing(edges, 45, 25); // NE L ~ 30.7
    const e3 = edgeFacing(edges, 135, 25); // SE front quad L ~ 30.1
    const e4 = edgeFacing(edges, 225, 25); // SW blank L ~ 30.6
    const nwEdges = edgesFacing(edges, 315, 25).sort((a, c) => c.len - a.len);
    const e1 = nwEdges[0]; // NW L ~ 16.3
    const e7 = nwEdges[2]; // NW projecting stair notch L ~ 6.46

    // Continuous concrete-capped ground water table on all non-portico edges
    const wtTop = g + 0.44;
    const wtH = Math.max(0.5, wtTop - (b.base - 0.6));
    const addWaterTable = (e: BuildingEdge | null | undefined, skipRange?: [number, number]) => {
      if (!e) return;
      const pushSeg = (s0: number, s1: number) => {
        const w = s1 - s0;
        if (w < 0.3) return;
        const sm = (s0 + s1) / 2;
        pushOnEdge(brickShade, e, sm, b.base - 0.6 + wtH / 2, 0.06, w + 0.08, wtH, 0.12);
        pushOnEdge(concrete, e, sm, wtTop + 0.07, 0.11, w + 0.16, 0.14, 0.22);
      };
      const half = e.len / 2;
      if (skipRange) {
        pushSeg(-half, Math.min(half, skipRange[0]));
        pushSeg(Math.max(-half, skipRange[1]), half);
      } else {
        pushSeg(-half, half);
      }
    };
    for (const e of edges) {
      if (e === e3) continue;
      addWaterTable(e);
    }

    // Helper for subtle vertical brick control-joint pilasters (keeps monolithic character while reading like real masonry)
    const addPilasters = (e: BuildingEdge | null, count: number, margin: number, yBot = wtTop + 0.14, skipRange?: [number, number]) => {
      if (!e || e.len < margin * 2 + 2) return;
      const lo = -e.len / 2 + margin;
      const hi = e.len / 2 - margin;
      const yTop = top - 0.64;
      const h = yTop - yBot;
      if (h < 1) return;
      for (let i = 0; i < count; i++) {
        const s = count === 1 ? 0 : lo + ((hi - lo) * i) / (count - 1);
        const inSkip = skipRange && s > skipRange[0] && s < skipRange[1];
        const py0 = inSkip ? g + 4.9 : yBot;
        const ph = yTop - py0;
        if (ph < 1) continue;
        pushOnEdge(brickShade, e, s, py0 + ph / 2, 0.06, 0.44, ph, 0.12);
        // Thin dark vertical control-joint shadow line along pilaster edge
        pushOnEdge(recess, e, s + 0.24, py0 + ph / 2, 0.025, 0.04, ph, 0.03);
      }
    };

    // SW (e4): stark monolithic windowless brick articulated with rhythmic vertical pilasters & belt reveal
    addPilasters(e4, 5, 3.2);
    if (e4) {
      pushEdgeBand(coping, e4, g + 4.2, 0.08, 0.07, 0.04, 0.1);
    }

    // SE (e3): stark monolithic upper floors + crisp horizontal reveal + deep recessed portico & wide steps
    if (e3) {
      const porticoW = 12.0;
      const porticoTop = g + 3.9;
      const porticoD = 1.85;
      addWaterTable(e3, [-porticoW / 2 - 0.55, porticoW / 2 + 0.55]);
      addPilasters(e3, 5, 3.2, wtTop + 0.14, [-porticoW / 2 - 0.5, porticoW / 2 + 0.5]);
      pushEdgeBand(coping, e3, g + 4.05, 0.1, 0.07, 0.04, 0.1);

      const gy = Math.min(g, groundAt(campus, e3, 0, 1.2));
      const floorY = gy + 0.45;
      const pH = porticoTop - (gy - 0.25);

      // Flanking narrow brick cheek piers framing the recessed portico bay
      for (const sx of [-1, 1]) {
        pushOnEdge(brick, e3, sx * (porticoW / 2 + 0.24), gy - 0.25 + pH / 2, porticoD / 2, 0.48, pH, porticoD);
      }

      // Deeply recessed dark shadow bay
      pushOnEdge(recess, e3, 0, gy - 0.25 + pH / 2, 0.03, porticoW, pH, 0.03);

      // Floor-to-ceiling dark-framed glass storefront with double entrance doors & silver handles
      const sfW = porticoW - 0.28;
      const sfH = porticoTop - 0.1 - floorY;
      pushOnEdge(glass, e3, 0, floorY + sfH / 2, 0.06, sfW, sfH, 0.016);
      pushOnEdge(frame, e3, 0, porticoTop - 0.08, 0.12, sfW + 0.08, 0.1, 0.08);
      pushOnEdge(frame, e3, 0, floorY + 0.05, 0.12, sfW + 0.08, 0.1, 0.1);
      pushOnEdge(frame, e3, 0, floorY + 2.45, 0.11, sfW, 0.075, 0.06);

      const xs = [-sfW / 2, -4.3, -2.85, -1.35, 0, 1.35, 2.85, 4.3, sfW / 2];
      for (const sx of xs) {
        const isCenter = sx === 0;
        const mH = isCenter ? 2.45 : sfH;
        const mY = floorY + mH / 2;
        pushOnEdge(frame, e3, sx, mY, 0.12, Math.abs(sx) === sfW / 2 ? 0.12 : 0.075, mH, 0.08);
      }
      // Pull handles on center double doors
      pushOnEdge(silver, e3, -0.14, floorY + 1.12, 0.19, 0.04, 0.46, 0.05);
      pushOnEdge(silver, e3, 0.14, floorY + 1.12, 0.19, 0.04, 0.46, 0.05);

      // Projecting portico header: pale soffit, brick fascia, dark coping cap
      const hdrW = porticoW + 1.05;
      pushOnEdge(soffit, e3, 0, porticoTop + 0.16, porticoD / 2 + 0.01, hdrW, 0.32, porticoD);
      pushOnEdge(recess, e3, 0, porticoTop + 0.34, porticoD / 2 + 0.01, hdrW - 0.04, 0.05, porticoD - 0.04);
      pushOnEdge(brick, e3, 0, porticoTop + 0.62, porticoD / 2 + 0.01, hdrW, 0.52, porticoD);
      pushOnEdge(coping, e3, 0, porticoTop + 0.94, porticoD / 2 + 0.02, hdrW + 0.16, 0.14, porticoD + 0.12);

      // 2 bold white cylindrical columns standing 1.45 m in front of storefront with plinths & collars
      for (const sx of [-3.1, 3.1]) {
        const colH = porticoTop - floorY;
        columns.push({
          pos: onEdge(e3, sx, floorY + colH / 2, porticoD - 0.38),
          radius: 0.3,
          height: colH,
        });
        pushOnEdge(columnTrim, e3, sx, floorY + 0.14, porticoD - 0.38, 0.74, 0.28, 0.74);
        pushOnEdge(columnTrim, e3, sx, porticoTop - 0.1, porticoD - 0.38, 0.76, 0.2, 0.76);
      }

      // Raised concrete portico landing + 3 wide crisp entrance steps with low flanking cheek curbs
      const stepW = porticoW + 0.7;
      pushOnEdge(concrete, e3, 0, floorY - 0.32, porticoD / 2, stepW, 0.64, porticoD + 0.08);
      for (let k = 0; k < 3; k++) {
        pushOnEdge(concrete, e3, 0, floorY - 0.08 - k * 0.15, porticoD + 0.24 + k * 0.44, stepW, 0.16, 0.46);
      }
      for (const sx of [-1, 1]) {
        pushOnEdge(concrete, e3, sx * (stepW / 2 + 0.2), gy + 0.32, porticoD + 0.68, 0.38, 0.76, 1.48);
      }
    }

    // NE (e2) & NW (e1): sparse narrow vertical slit windows on upper floors + subtle pilasters
    const addSlits = (e: BuildingEdge | null, count: number, margin: number) => {
      if (!e || e.len < margin * 2 + 2) return;
      const lo = -e.len / 2 + margin;
      const hi = e.len / 2 - margin;
      for (let i = 0; i < count; i++) {
        const s = count === 1 ? 0 : lo + ((hi - lo) * i) / (count - 1);
        pushSlitWindow(buckets, e, s, g + 7.2, 0.58, 6.4, 0, 2.2);
        pushOnEdge(concrete, e, s, g + 7.2 - 3.27, 0.12, 0.78, 0.14, 0.2);
      }
    };
    addSlits(e2, 4, 6.2);
    addPilasters(e2, 3, 9.2);
    addSlits(e1, 3, 3.4);

    // Notched 3-story vertical corner stair piers (top to top + 1.5)
    const towerY0 = top - 0.1;
    const towerY1 = top + 1.5;
    const towerH = towerY1 - towerY0;

    if (e7) {
      const tw = 6.54;
      const td = 5.54;
      const pos = onEdge(e7, 0, towerY0 + towerH / 2, -2.75);
      brick.push({ pos, size: [tw, towerH, td], rot: [0, e7.rotY, 0] });
      pushLocalBox(roof, pos[0], pos[2], e7.rotY, 0, towerY1 + 0.02, 0, tw - 0.1, 0.05, td - 0.1);
      pushRectCoping(coping, pos[0], pos[2], e7.rotY, towerY1 + 0.09, tw, td, 0.2, 0.34);
      pushRectCoping(coping, pos[0], pos[2], e7.rotY, towerY1 - 0.42, tw, td, 0.08, 0.1);
      pushSlitWindow(buckets, e7, 0, g + 7.0, 0.72, 10.5, 0.02, 2.4);
    }

    if (e2 && e3) {
      const v = sharedVertex(e2, e3);
      const tw = 6.54;
      const td = 5.54;
      const cx = v[0] - e2.n[0] * (tw / 2 - 0.02) - e3.n[0] * (td / 2 - 0.02);
      const cz = v[1] - e2.n[1] * (tw / 2 - 0.02) - e3.n[1] * (td / 2 - 0.02);
      brick.push({ pos: [cx, towerY0 + towerH / 2, cz], size: [tw, towerH, td], rot: [0, e3.rotY, 0] });
      pushLocalBox(roof, cx, cz, e3.rotY, 0, towerY1 + 0.02, 0, tw - 0.1, 0.05, td - 0.1);
      pushRectCoping(coping, cx, cz, e3.rotY, towerY1 + 0.09, tw, td, 0.2, 0.34);
      pushRectCoping(coping, cx, cz, e3.rotY, towerY1 - 0.42, tw, td, 0.08, 0.1);
      const cornerSign = dot2(sub2(v, e2.mid), e2.right) >= 0 ? 1 : -1;
      const slotS = cornerSign * (e2.len / 2 - td / 2);
      pushSlitWindow(buckets, e2, slotS, g + 7.0, 0.72, 10.5, 0.02, 2.4);
    }

    // Small central rooftop dark solar/skylight array (~8 x 6 x 0.35 m) with mullion grid
    const f = obbFrame(b);
    pushLocalBox(coping, f.cx, f.cz, f.rotY, 0, top + 0.18, 0, 8.0, 0.32, 6.0);
    solar.push({
      pos: [f.cx, top + 0.44, f.cz],
      size: [7.8, 0.14, 5.8],
      rot: yxzEuler(0.1, f.rotY),
    });
    for (const gx of [-1.9, 0, 1.9]) {
      const [wx, wz] = f.toWorld(gx, 0);
      coping.push({
        pos: [wx, top + 0.52, wz],
        size: [0.08, 0.06, 5.8],
        rot: yxzEuler(0.1, f.rotY),
      });
    }

    return { brick, brickShade, roof, coping, concrete, recess, frame, silver, glass, soffit, columnTrim, solar, columns };
  }, [b, campus, g, top]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={top} wall={mats.brick} roof={mats.roof} />
      <BoxBatch items={data.brick} material={mats.brick} />
      <BoxBatch items={data.brickShade} material={mats.brickShade} />
      <BoxBatch items={data.roof} material={mats.roof} />
      <BoxBatch items={data.coping} material={mats.coping} />
      <BoxBatch items={data.concrete} material={mats.concrete} />
      <BoxBatch items={data.recess} material={mats.recess} castShadow={false} />
      <BoxBatch items={data.frame} material={mats.frame} />
      <BoxBatch items={data.silver} material={mats.silver} castShadow={false} />
      <BoxBatch items={data.glass} material={mats.glass} castShadow={false} />
      <BoxBatch items={data.soffit} material={mats.soffit} />
      <BoxBatch items={data.columnTrim} material={mats.column} />
      <BoxBatch items={data.solar} material={mats.solar} />
      {data.columns.map((c, i) => (
        <mesh
          key={i}
          geometry={unitCyl}
          position={c.pos}
          scale={[c.radius, c.height, c.radius]}
          material={mats.column}
          castShadow
          receiveShadow
        />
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
      brick: wallMat("brick", "#8C6650", 0.5),
      roof: wallMat("flat", "#ECEEF0", 1, 0.88),
      fascia: wallMat("flat", "#F2EFE9", 1, 0.68),
      coping: wallMat("flat", "#353230", 1, 0.55, 0.35),
      plinth: wallMat("flat", "#C8C5BE", 1, 0.86),
      soffit: wallMat("flat", "#2A2724", 1, 0.88),
      brightSoffit: wallMat("flat", "#ECEEF0", 1, 0.78),
      recess: wallMat("flat", "#161B20", 1, 0.95),
      frame: wallMat("flat", "#232120", 1, 0.46, 0.4),
      glass: glassMat("#24333E", 0.14, 0.52),
      silver: wallMat("flat", "#D6DADF", 1, 0.32, 0.75),
      rtu: wallMat("flat", "#C4C8CC", 1, 0.62, 0.28),
    }),
    [],
  );

  const data = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const brick: BoxItem[] = [];
    const fascia: BoxItem[] = [];
    const coping: BoxItem[] = [];
    const plinth: BoxItem[] = [];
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

    const addRectBand = (list: BoxItem[], y: number, h: number, d: number, out: number) => {
      const outerReach = out + d / 2;
      for (const e of [e1, e3]) {
        if (e) pushEdgeBand(list, e, y, h, d, out, -outerReach);
      }
      for (const e of [e0, e2]) {
        if (e) pushEdgeBand(list, e, y, h, d, out, 0);
      }
    };

    // Crisp cantilevered off-white (#F2EFE9) fascia with clean top & bottom dark shadow-gap reveals
    const copingH = 0.12;
    const copingD = 0.98;
    const copingOut = 0.49;
    const copingY = top - 0.02;

    const topGapH = 0.06;
    const topGapY = copingY - copingH / 2 - topGapH / 2;

    const fasciaH = 1.06;
    const fasciaD = 0.92;
    const fasciaOut = 0.46;
    const fasciaY = topGapY - topGapH / 2 - fasciaH / 2;

    const botGapH = 0.06;
    const botGapY = fasciaY - fasciaH / 2 - botGapH / 2;

    const soffitH = 0.08;
    const soffitD = 0.86;
    const soffitOut = 0.43;
    const soffitY = botGapY - botGapH / 2 - soffitH / 2;

    addRectBand(coping, copingY, copingH, copingD, copingOut);
    addRectBand(recess, topGapY, topGapH, fasciaD - 0.1, fasciaOut - 0.05);
    addRectBand(fascia, fasciaY, fasciaH, fasciaD, fasciaOut);
    addRectBand(recess, botGapY, botGapH, fasciaD - 0.12, fasciaOut - 0.06);
    addRectBand(soffit, soffitY, soffitH, soffitD, soffitOut);

    // Continuous concrete plinth/apron wrapping the low-slung pavilion
    const plinthTop = g + 0.14;
    const plinthH = Math.max(0.45, plinthTop - (b.base - 0.6));
    addRectBand(plinth, b.base - 0.6 + plinthH / 2, plinthH, 1.72, 0.86);

    // Helper for bold projecting warm-brick piers breaking above the white fascia with dark caps
    const pierW = 0.62;
    const pierD = 1.38;
    const pierTop = top + 0.34;
    const addPier = (e: BuildingEdge, s: number) => {
      const gy = Math.min(g, groundAt(campus, e, s, pierD * 0.7));
      const y0 = gy - 0.45;
      const h = pierTop - y0;
      pushOnEdge(brick, e, s, y0 + h / 2, pierD / 2, pierW, h, pierD);
      pushOnEdge(coping, e, s, pierTop + 0.055, pierD / 2, pierW + 0.1, 0.11, pierD + 0.1);
    };

    const windowTop = Math.min(g + 3.04, soffitY - soffitH / 2 - 0.02);
    const windowBot = plinthTop + 0.02;

    // 10 bold projecting warm-brick piers & 9 continuous floor-to-ceiling glazing bays along both long sides
    for (const [edge, isFront] of [
      [e3, true],
      [e1, false],
    ] as [BuildingEdge | null, boolean][]) {
      if (!edge) continue;
      const pierCount = 10;
      const margin = 0.36;
      const pierS: number[] = [];
      for (let i = 0; i < pierCount; i++) {
        const s = -edge.len / 2 + margin + ((edge.len - margin * 2) * i) / (pierCount - 1);
        pierS.push(s);
        addPier(edge, s);
      }

      for (let i = 0; i < pierCount - 1; i++) {
        const sLo = pierS[i] + pierW / 2 + 0.03;
        const sHi = pierS[i + 1] - pierW / 2 - 0.03;
        const bayW = sHi - sLo;
        const bayS = (sLo + sHi) / 2;
        const isMainEntrance = isFront && i === 4;

        // Subtle mid-bay vertical ACM panel seam reveal on the off-white fascia
        pushOnEdge(recess, edge, bayS, fasciaY, fasciaOut + fasciaD / 2 + 0.008, 0.03, fasciaH - 0.04, 0.016);

        if (isMainEntrance) {
          // Recessed NE main entrance bay with bright pale soffit & wide concrete entry apron
          pushOnEdge(brightSoffit, edge, bayS, soffitY - soffitH / 2 - 0.03, soffitOut, bayW + 0.06, 0.06, soffitD - 0.02);
          pushDoubleDoor(buckets, edge, bayS, plinthTop, windowTop, 2.4, {
            totalW: bayW,
            doorH: 2.45,
            handles: silver,
          });
          for (const sx of [-2.25, 2.25]) {
            pushOnEdge(frame, edge, bayS + sx, (plinthTop + windowTop) / 2, 0.11, 0.06, windowTop - plinthTop - 0.1, 0.06);
          }
          // Wider welcoming concrete entry apron pad
          pushOnEdge(plinth, edge, bayS, plinthTop - 0.14, 2.45, 8.2, 0.28, 3.2);
        } else {
          // Continuous floor-to-ceiling dark-mullioned glazing spanning pier-to-pier
          const h = windowTop - windowBot;
          pushRibbonWindow(buckets, edge, sLo, sHi, windowBot + h / 2, h, 1.25, 0, 0.08, 0.16, true);
        }
      }
    }

    // Short ends (e0 NW, e2 SE): 4 projecting brick piers, 2 full-height glazing bays & 1 double exit door
    for (const edge of [e0, e2]) {
      if (!edge) continue;
      const pierCount = 4;
      const margin = 2.0;
      const pierS: number[] = [];
      for (let i = 0; i < pierCount; i++) {
        const s = -edge.len / 2 + margin + ((edge.len - margin * 2) * i) / (pierCount - 1);
        pierS.push(s);
        addPier(edge, s);
      }
      for (let i = 0; i < pierCount - 1; i++) {
        const sLo = pierS[i] + pierW / 2 + 0.03;
        const sHi = pierS[i + 1] - pierW / 2 - 0.03;
        const bayS = (sLo + sHi) / 2;
        if (i === 1) {
          pushDoubleDoor(buckets, edge, bayS, plinthTop, Math.min(windowTop - 0.04, plinthTop + 2.55), 2.2, {
            totalW: Math.min(3.8, sHi - sLo - 0.4),
            doorH: 2.32,
            handles: silver,
          });
        } else {
          const h = windowTop - windowBot;
          pushRibbonWindow(buckets, edge, sLo, sHi, windowBot + h / 2, h, 1.18, 0, 0.08, 0.16, true);
        }
      }
    }

    // 2 neat modern silver-gray RTUs on low concrete curbs on the bright-white TPO roof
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
      pushLocalBox(plinth, f.cx, f.cz, f.rotY, lx, top + 0.1, lz, bw + 0.24, 0.2, bd + 0.24);
      pushLocalBox(rtu, f.cx, f.cz, f.rotY, lx, top + 0.2 + rh / 2, lz, bw, rh, bd);
      pushLocalBox(coping, f.cx, f.cz, f.rotY, lx, top + 0.2 + rh + 0.045, lz, bw + 0.12, 0.09, bd + 0.12);
      pushLocalBox(recess, f.cx, f.cz, f.rotY, lx, top + 0.2 + rh * 0.52, lz + bd / 2 + 0.015, bw * 0.65, rh * 0.48, 0.02);
      pushLocalBox(recess, f.cx, f.cz, f.rotY, lx, top + 0.2 + rh * 0.52, lz - bd / 2 - 0.015, bw * 0.65, rh * 0.48, 0.02);
    }

    return { brick, fascia, coping, plinth, soffit, brightSoffit, recess, frame, glass, silver, rtu };
  }, [b, campus, g, top]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={top} wall={mats.brick} roof={mats.roof} />
      <BoxBatch items={data.brick} material={mats.brick} />
      <BoxBatch items={data.fascia} material={mats.fascia} />
      <BoxBatch items={data.coping} material={mats.coping} />
      <BoxBatch items={data.plinth} material={mats.plinth} castShadow={false} />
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
