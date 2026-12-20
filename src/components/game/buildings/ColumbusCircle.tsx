"use client";

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import type { Campus } from "@/lib/game/campus-data";
import { applyLookToMaterial } from "@/lib/game/look-uniforms";
import { StaticShapes, type StaticShape } from "@/lib/game/static-colliders";
import { live } from "@/lib/store/game-store";

/* ---------------- Deterministic PRNG (no sin()) ---------------- */

function hash2(ix: number, iy: number, seed = 41): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/* ---------------- Extruded ring & arc geometry helpers ---------------- */

/**
 * Full circular ring extruded vertically along +Y from `y = 0` to `y = height`.
 */
function makeRingExtrude(
  rInner: number,
  rOuter: number,
  height: number,
  segments = 72,
): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, rOuter, 0, Math.PI * 2, false);
  const hole = new THREE.Path();
  hole.absarc(0, 0, rInner, 0, Math.PI * 2, true);
  shape.holes.push(hole);
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: height,
    bevelEnabled: false,
    curveSegments: segments,
  });
  geom.rotateX(-Math.PI / 2);
  return geom;
}

/**
 * Partial circular arc annulus extruded vertically along +Y from `y = 0` to `y = height`.
 * Angles are in XZ polar radians: `x = r * cos(a)`, `z = r * sin(a)`.
 */
function makeArcExtrude(
  rInner: number,
  rOuter: number,
  height: number,
  aStart: number,
  aEnd: number,
  segments = 24,
): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  // RotateX(-PI/2) maps (u, v, z) -> (u, z, -v), so v = -r * sin(a).
  // Stepping aEnd -> aStart on the outer edge yields a CCW 2D contour.
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const a = aEnd + (aStart - aEnd) * t;
    const u = Math.cos(a) * rOuter;
    const v = -Math.sin(a) * rOuter;
    if (i === 0) shape.moveTo(u, v);
    else shape.lineTo(u, v);
  }
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const a = aStart + (aEnd - aStart) * t;
    const u = Math.cos(a) * rInner;
    const v = -Math.sin(a) * rInner;
    shape.lineTo(u, v);
  }
  shape.closePath();
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: height,
    bevelEnabled: false,
  });
  geom.rotateX(-Math.PI / 2);
  return geom;
}

/**
 * Open-ended curved vertical wall along XZ polar angles `[aStart, aEnd]`.
 * Centered vertically around `y = 0` with total height `height`.
 */
function makeArcWallCylinder(
  radius: number,
  height: number,
  aStart: number,
  aEnd: number,
  segments = 48,
): THREE.CylinderGeometry {
  // Three.js CylinderGeometry uses x = r*sin(theta), z = r*cos(theta).
  // Substituting theta = PI/2 - a matches x = r*cos(a), z = r*sin(a).
  const thetaStart = Math.PI / 2 - aEnd;
  const thetaLength = aEnd - aStart;
  return new THREE.CylinderGeometry(
    radius,
    radius,
    height,
    segments,
    1,
    true,
    thetaStart,
    thetaLength,
  );
}

/* ---------------- Procedural textures (zero text / logos) ---------------- */

function makePlazaGraniteTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const cx = size * 0.5;
  const cy = size * 0.5;
  const maxR = size * 0.5;

  // Base weathered warm-gray granite
  ctx.fillStyle = "#6d6a64";
  ctx.fillRect(0, 0, size, size);

  // Alternating concentric rings (outer -> inner)
  // Radius fractions relative to plaza outer radius (23.6 m)
  const rings: [number, string][] = [
    [1.0, "#535557"], // outer curb border
    [0.955, "#6d6a64"], // warm-gray granite ring
    [0.895, "#3f4144"], // dark slate accent ring
    [0.865, "#6d6a64"], // outer promenade
    [0.785, "#535557"], // mid charcoal promenade
    [0.705, "#6d6a64"], // planter walkway band
    [0.645, "#3f4144"], // dark slate accent ring
    [0.618, "#6d6a64"], // inner fountain promenade
    [0.545, "#535557"], // charcoal apron around fountain
    [0.48, "#3f4144"], // dark slate accent ring
    [0.455, "#6d6a64"],
    [0.34, "#535557"],
  ];

  for (const [frac, color] of rings) {
    ctx.beginPath();
    ctx.arc(cx, cy, frac * maxR, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }

  // Subtle concentric stone course variation
  ctx.lineWidth = 1;
  for (let i = 1; i <= 26; i++) {
    const r = (i / 26) * maxR;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = i % 3 === 0 ? "rgba(28, 30, 32, 0.36)" : "rgba(38, 39, 41, 0.22)";
    ctx.stroke();
  }

  // Crisp radial stone slab joint lines
  const radialCount = 48;
  for (let i = 0; i < radialCount; i++) {
    const a = (i / radialCount) * Math.PI * 2;
    const isMajor = i % 4 === 0;
    const r0 = isMajor ? 0.24 * maxR : i % 2 === 0 ? 0.48 * maxR : 0.72 * maxR;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(cx + Math.cos(a) * maxR, cy + Math.sin(a) * maxR);
    ctx.strokeStyle = isMajor ? "rgba(24, 26, 28, 0.38)" : "rgba(32, 34, 36, 0.22)";
    ctx.lineWidth = isMajor ? 1.4 : 0.9;
    ctx.stroke();
  }

  // Subtle fine granite speckle (deterministic)
  for (let i = 0; i < 6500; i++) {
    const x = hash2(i, 1, 701) * size;
    const y = hash2(i, 2, 701) * size;
    const tone = hash2(i, 3, 701);
    const sz = tone > 0.78 ? 2 : 1;
    if (tone > 0.56) ctx.fillStyle = "rgba(220, 216, 208, 0.085)";
    else if (tone < 0.38) ctx.fillStyle = "rgba(22, 24, 26, 0.11)";
    else continue;
    ctx.fillRect(x, y, sz, sz);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function makeMallAtriumTextures(): { map: THREE.CanvasTexture; emissive: THREE.CanvasTexture } {
  const w = 1024;
  const h = 1024;
  const c = document.createElement("canvas");
  const e = document.createElement("canvas");
  c.width = e.width = w;
  c.height = e.height = h;
  const ctx = c.getContext("2d")!;
  const ectx = e.getContext("2d")!;

  // Deep warm architectural interior backdrop
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, "#3a2a1d");
  bg.addColorStop(0.45, "#4c3826");
  bg.addColorStop(1, "#2f241c");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  ectx.fillStyle = "#18100a";
  ectx.fillRect(0, 0, w, h);

  // Upper half: grand warm amber-gold acoustic hall glow (Rose Theater atrium)
  const hallTop = Math.floor(h * 0.06);
  const hallBot = Math.floor(h * 0.44);
  const hallGrad = ctx.createLinearGradient(0, hallTop, 0, hallBot);
  hallGrad.addColorStop(0, "#7c4e24");
  hallGrad.addColorStop(0.5, "#c98b44");
  hallGrad.addColorStop(1, "#e8b66e");
  ctx.fillStyle = hallGrad;
  ctx.fillRect(w * 0.14, hallTop, w * 0.72, hallBot - hallTop);

  const hallEm = ectx.createLinearGradient(0, hallTop, 0, hallBot);
  hallEm.addColorStop(0, "#8f4e18");
  hallEm.addColorStop(0.5, "#ffae4c");
  hallEm.addColorStop(1, "#ffd896");
  ectx.fillStyle = hallEm;
  ectx.fillRect(w * 0.16, hallTop + 14, w * 0.68, hallBot - hallTop - 28);

  // Subtle curved acoustic wood-slat ribs across the upper hall
  for (let i = 0; i < 18; i++) {
    const x = w * 0.14 + (i / 17) * w * 0.72;
    ctx.fillStyle = "rgba(42, 26, 14, 0.42)";
    ctx.fillRect(x - 3, hallTop, 6, hallBot - hallTop);
    ectx.fillStyle = "rgba(28, 14, 4, 0.55)";
    ectx.fillRect(x - 2, hallTop, 4, hallBot - hallTop);
  }
  // Horizontal acoustic gallery balconies inside upper hall
  for (let b = 0; b < 3; b++) {
    const by = hallTop + ((b + 1) / 4) * (hallBot - hallTop);
    ctx.fillStyle = "#3d2d22";
    ctx.fillRect(w * 0.1, by, w * 0.8, 12);
    ectx.fillStyle = "#2b1c12";
    ectx.fillRect(w * 0.1, by, w * 0.8, 12);
    // Warm cove uplight strip
    ectx.fillStyle = "#ffe5b4";
    ectx.fillRect(w * 0.14, by - 5, w * 0.72, 4);
  }

  // Lower/mid 5 glowing interior shopping/atrium decks (y = 0.0 -> 1.0 top-to-bottom)
  const deckCount = 5;
  const decksTop = Math.floor(h * 0.44);
  const deckH = (h - decksTop) / deckCount;
  const cols = 12;
  const colW = w / cols;

  for (let d = 0; d < deckCount; d++) {
    const y0 = decksTop + d * deckH;
    // Recessed bright warm-cream illuminated ceiling strip
    const ceilGrad = ctx.createLinearGradient(0, y0, 0, y0 + deckH * 0.82);
    ceilGrad.addColorStop(0, "#fff2d6");
    ceilGrad.addColorStop(0.28, "#f0c98d");
    ceilGrad.addColorStop(0.7, "#b68856");
    ceilGrad.addColorStop(1, "#6b4f36");
    ctx.fillStyle = ceilGrad;
    ctx.fillRect(0, y0 + 14, w, deckH - 20);

    // Storefront bays with warm interior variation
    for (let col = 0; col < cols; col++) {
      const bx = col * colW + 8;
      const bw = colW - 16;
      const by = y0 + 22;
      const bh = deckH - 36;
      const v = hash2(col, d, 909);
      const isGround = d === deckCount - 1;
      const isCenter = col >= 4 && col <= 7;
      const lit = isGround || isCenter || v > 0.22;

      ctx.fillStyle = v > 0.65 ? "#f8dfba" : v > 0.35 ? "#e9c18a" : "#cfa26e";
      ctx.fillRect(bx, by, bw, bh);

      // Recessed boutique display wall tone (abstract color blocks, zero text)
      ctx.fillStyle = v > 0.7 ? "#d9c8b4" : v > 0.4 ? "#8e7560" : "#5a4d44";
      ctx.fillRect(bx + 10, by + bh * 0.38, bw - 20, bh * 0.56);

      if (lit) {
        const emGrad = ectx.createLinearGradient(0, by, 0, by + bh);
        emGrad.addColorStop(0, isGround ? "#fff4dc" : "#ffe6b8");
        emGrad.addColorStop(0.55, isCenter ? "#ffd082" : "#f5ba64");
        emGrad.addColorStop(1, "#b87930");
        ectx.fillStyle = emGrad;
        ectx.fillRect(bx + 3, by + 3, bw - 6, bh - 6);
      }

      // Recessed downlight dots along ceiling
      for (let k = 0; k < 3; k++) {
        const lx = bx + ((k + 0.5) / 3) * bw;
        ectx.fillStyle = "#fff8e8";
        ectx.beginPath();
        ectx.arc(lx, by + 7, 3.2, 0, Math.PI * 2);
        ectx.fill();
      }
    }

    // Thick brushed-aluminum / dark stone floor slab edge + glass railing highlight
    ctx.fillStyle = "#484d54";
    ctx.fillRect(0, y0, w, 15);
    ctx.fillStyle = "#9da5ae";
    ctx.fillRect(0, y0 + 13, w, 3);
    ectx.fillStyle = "#141210";
    ectx.fillRect(0, y0, w, 15);
    ectx.fillStyle = "#ffe8bc";
    ectx.fillRect(0, y0 + 15, w, 3);
  }

  // Diagonal criss-cross escalator truss ribbons across the central atrium well
  ctx.lineWidth = 10;
  ctx.strokeStyle = "#5c636b";
  ectx.lineWidth = 4;
  ectx.strokeStyle = "#fff0cc";
  for (let d = 0; d < deckCount - 1; d++) {
    const ya = decksTop + d * deckH + deckH * 0.92;
    const yb = decksTop + (d + 1) * deckH + deckH * 0.92;
    const dir = d % 2 === 0 ? 1 : -1;
    const x1 = w * (dir > 0 ? 0.34 : 0.66);
    const x2 = w * (dir > 0 ? 0.62 : 0.38);
    ctx.beginPath();
    ctx.moveTo(x1, ya);
    ctx.lineTo(x2, yb);
    ctx.stroke();

    ctx.lineWidth = 3;
    ctx.strokeStyle = "#cfd6de";
    ctx.beginPath();
    ctx.moveTo(x1, ya - 7);
    ctx.lineTo(x2, yb - 7);
    ctx.stroke();
    ctx.lineWidth = 10;
    ctx.strokeStyle = "#5c636b";

    ectx.beginPath();
    ectx.moveTo(x1, ya + 6);
    ectx.lineTo(x2, yb + 6);
    ectx.stroke();
  }

  // Subtle interior structural vertical mullions
  for (let col = 0; col <= cols; col++) {
    const x = col * colW;
    ctx.fillStyle = "rgba(38, 42, 48, 0.62)";
    ctx.fillRect(x - 4, 0, 8, h);
    ectx.fillStyle = "rgba(18, 16, 14, 0.72)";
    ectx.fillRect(x - 3, 0, 6, h);
  }

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const emissive = new THREE.CanvasTexture(e);
  emissive.colorSpace = THREE.SRGBColorSpace;
  emissive.anisotropy = 4;
  emissive.needsUpdate = true;
  return { map, emissive };
}

/* ---------------- Precomputed static layout specs ---------------- */

const DEG = Math.PI / 180;

type JetSpec = {
  x: number;
  z: number;
  angle: number;
  baseHeight: number;
  amp: number;
  tilt: number;
  radius: number;
  phase: number;
  isInner: boolean;
};

const JET_SPECS: JetSpec[] = (() => {
  const out: JetSpec[] = [];
  // Inner ring: 20 taller plumes at r = 7.2 m, height ~2.4-3.1 m, slightly angled inward
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    out.push({
      x: Math.cos(a) * 7.2,
      z: Math.sin(a) * 7.2,
      angle: a,
      baseHeight: 2.75,
      amp: 0.34,
      tilt: 0.14,
      radius: 0.14,
      phase: (i / 20) * Math.PI * 2,
      isInner: true,
    });
  }
  // Outer ring: 28 delicate vertical plumes at r = 10.6 m, height ~1.3-1.8 m
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2 + Math.PI / 28;
    out.push({
      x: Math.cos(a) * 10.6,
      z: Math.sin(a) * 10.6,
      angle: a,
      baseHeight: 1.55,
      amp: 0.24,
      tilt: 0.04,
      radius: 0.1,
      phase: (i / 28) * Math.PI * 2 + 1.1,
      isInner: false,
    });
  }
  return out;
})();

/** 32 protective dark-iron perimeter bollards around r = 22.8 m in 4 arcs (8 per arc), leaving cardinal crosswalk openings. */
const BOLLARD_POSITIONS: [number, number][] = (() => {
  const out: [number, number][] = [];
  const centersDeg = [45, 135, 225, 315];
  const arcSpanDeg = 58;
  const perArc = 8;
  const r = 22.8;
  for (const cDeg of centersDeg) {
    const start = cDeg - arcSpanDeg * 0.5;
    for (let i = 0; i < perArc; i++) {
      const a = (start + (i / (perArc - 1)) * arcSpanDeg) * DEG;
      out.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
  }
  return out;
})();

/** 4 symmetrical diagonal planter arc centers (degrees). */
const PLANTER_CENTERS_DEG = [45, 135, 225, 315] as const;
const PLANTER_SPAN_RAD = 52 * DEG;

/** 8 slender ornamental honey-locust trees (2 per planter arc). */
const TREE_SPECS: { x: number; z: number; h: number; crownR: number; rot: number; key: string }[] = (() => {
  const out: { x: number; z: number; h: number; crownR: number; rot: number; key: string }[] = [];
  const offsetsDeg = [-13, 13];
  const r = 17.8;
  PLANTER_CENTERS_DEG.forEach((cDeg, qi) => {
    offsetsDeg.forEach((off, ti) => {
      const a = (cDeg + off) * DEG;
      const v = hash2(qi, ti, 313);
      out.push({
        x: Math.cos(a) * r,
        z: Math.sin(a) * r,
        h: 3.8 + v * 0.9,
        crownR: 1.85 + v * 0.4,
        rot: v * Math.PI * 2,
        key: `tree-${qi}-${ti}`,
      });
    });
  });
  return out;
})();

/** 8 curved warm-teak & granite benches tucked on the inner edge of each planter arc (2 per arc). */
const BENCH_SPECS: { x: number; z: number; rotY: number; key: string }[] = (() => {
  const out: { x: number; z: number; rotY: number; key: string }[] = [];
  const offsetsDeg = [-11, 11];
  const r = 15.85;
  PLANTER_CENTERS_DEG.forEach((cDeg, qi) => {
    offsetsDeg.forEach((off, bi) => {
      const a = (cDeg + off) * DEG;
      // Face inward toward the monument (-cos a, -sin a)
      const rotY = Math.atan2(-Math.cos(a), -Math.sin(a));
      out.push({
        x: Math.cos(a) * r,
        z: Math.sin(a) * r,
        rotY,
        key: `bench-${qi}-${bi}`,
      });
    });
  });
  return out;
})();

/** 3 pairs of staggered dark-bronze ship-prow beaks (rostra) along the fluted marble column. */
const ROSTRA_LEVELS = [
  { y: 8.8, yawOffset: 0 },
  { y: 11.8, yawOffset: Math.PI / 6 },
  { y: 14.8, yawOffset: -Math.PI / 6 },
] as const;

/* ---------------- Atrium layout computation ---------------- */

type AtriumSpec = {
  centerA: number;
  spanA: number;
  aStart: number;
  aEnd: number;
  rBacking: number;
  rGlass: number;
  rBackEmbed: number;
  baseY: number;
  height: number;
  trussAngles: number[];
  spandrelYs: number[];
};

function computeAtriumSpec(campus: Campus, mx: number, mz: number): AtriumSpec | null {
  const dbParts = campus.buildings.filter((b) => b.kind === "nyc_deutsche_bank");
  if (dbParts.length === 0) return null;

  const spanA = 54 * DEG;
  let globalMinR = Infinity;
  const westPts: { r: number; a: number }[] = [];

  for (const b of dbParts) {
    for (const [x, z] of b.pts) {
      const dx = x - mx;
      const dz = z - mz;
      const r = Math.hypot(dx, dz);
      if (r < 25 || r > 76) continue;
      let a = Math.atan2(dz, dx);
      if (a < 0) a += Math.PI * 2;
      if (a >= 132 * DEG && a <= 238 * DEG) {
        westPts.push({ r, a });
        if (r < globalMinR) globalMinR = r;
      }
    }
  }

  if (westPts.length === 0 || !Number.isFinite(globalMinR)) return null;

  // Locate the continuous east-facing curved edge closest to Columbus Circle
  const nearPts = westPts.filter((p) => p.r <= globalMinR + 1.3);
  let sumA = 0;
  for (const p of nearPts) sumA += p.a;
  const meanA = nearPts.length > 0 ? sumA / nearPts.length : Math.PI;
  // Blend slightly toward due west (PI) so the grand atrium faces straight across the circle
  const centerA = Math.min(182 * DEG, Math.max(166 * DEG, meanA * 0.55 + 176 * DEG * 0.45));
  const aStart = centerA - spanA * 0.5;
  const aEnd = centerA + spanA * 0.5;

  // Compute exact minimum radius inside our atrium span so the backing sits flush proud of the shell
  let spanMinR = globalMinR;
  let foundInSpan = false;
  for (const p of westPts) {
    if (p.a >= aStart - 2 * DEG && p.a <= aEnd + 2 * DEG) {
      if (!foundInSpan || p.r < spanMinR) {
        spanMinR = p.r;
        foundInSpan = true;
      }
    }
  }

  // Account for ManhattanCity's +/-0.09 m part expand so there is zero z-fighting
  const rBacking = spanMinR - 0.55;
  const rGlass = rBacking - 0.85;
  const rBackEmbed = spanMinR + 5.8;

  // Sample ground elevation along the atrium arc
  const cx = mx + Math.cos(centerA) * rGlass;
  const cz = mz + Math.sin(centerA) * rGlass;
  const baseY = Math.min(
    campus.heightAt(cx, cz),
    campus.heightAt(mx + Math.cos(aStart + 0.1) * rGlass, mz + Math.sin(aStart + 0.1) * rGlass),
    campus.heightAt(mx + Math.cos(aEnd - 0.1) * rGlass, mz + Math.sin(aEnd - 0.1) * rGlass),
  );

  // Match the mid-rise atrium height (~42 m / 150 ft)
  const midPart =
    dbParts.find((b) => b.id === "osm-way-1581135749") ??
    dbParts.find((b) => b.top - b.base >= 30 && b.top - b.base <= 60);
  const rawH = midPart ? midPart.top - baseY : 42;
  const height = Math.min(44, Math.max(38, rawH));

  // 12 vertical brushed-silver steel cable-net trusses evenly spaced across the arc
  const trussCount = 12;
  const trussAngles: number[] = [];
  for (let i = 0; i < trussCount; i++) {
    trussAngles.push(aStart + (i / (trussCount - 1)) * spanA);
  }

  // 5 horizontal silver-aluminum floor-slab spandrel bands
  const spandrelYs = [
    height * 0.14,
    height * 0.28,
    height * 0.42,
    height * 0.56,
    height * 0.78,
  ];

  return {
    centerA,
    spanA,
    aStart,
    aEnd,
    rBacking,
    rGlass,
    rBackEmbed,
    baseY,
    height,
    trussAngles,
    spandrelYs,
  };
}

/* ---------------- Main Exported Component ---------------- */

export function ColumbusCircle({ campus, shadows = true }: { campus: Campus; shadows?: boolean }) {
  const isUrban = campus.theme === "urban";
  const monument = isUrban ? campus.props?.monument : undefined;
  const mx = monument?.x ?? 0;
  const mz = monument?.z ?? 0;
  // Sample the perimeter ring (r = 21 m) rather than the exact center because the USGS DEM
  // contains a ~1.3 m mound under the monument pedestal; grounding to the perimeter keeps the
  // radial granite plaza flush with the roundabout roadway so players walk on top of it cleanly.
  const my = monument
    ? (() => {
        let sum = 0;
        const n = 8;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2;
          sum += campus.heightAt(mx + Math.cos(a) * 21, mz + Math.sin(a) * 21);
        }
        return sum / n;
      })()
    : 0;

  const atrium = useMemo(
    () => (monument ? computeAtriumSpec(campus, monument.x, monument.z) : null),
    [campus, monument],
  );

  const jetsRef = useRef<THREE.InstancedMesh>(null);
  const bollardsRef = useRef<THREE.InstancedMesh>(null);
  const waterMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const jetMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const atriumBackingMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const warmLedMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const dummyRef = useRef<THREE.Object3D | null>(null);

  const assets = useMemo(() => {
    if (!monument) return null;

    const geoms: THREE.BufferGeometry[] = [];
    const mats: THREE.Material[] = [];
    const texs: THREE.Texture[] = [];

    const regG = <T extends THREE.BufferGeometry>(g: T): T => {
      geoms.push(g);
      return g;
    };
    const regM = (
      m: THREE.MeshStandardMaterial,
      opts?: Parameters<typeof applyLookToMaterial>[1],
    ): THREE.MeshStandardMaterial => {
      applyLookToMaterial(m, opts ?? { bounce: 0.45 });
      mats.push(m);
      return m;
    };

    // Procedural textures
    const plazaTex = makePlazaGraniteTexture();
    texs.push(plazaTex);

    const mallTex = atrium ? makeMallAtriumTextures() : null;
    if (mallTex) texs.push(mallTex.map, mallTex.emissive);

    // ---- Island materials ----
    const plazaMat = regM(
      new THREE.MeshStandardMaterial({
        map: plazaTex,
        roughness: 0.88,
        metalness: 0.04,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      }),
      { bounce: 0.25 },
    );

    const curbGraniteMat = regM(
      new THREE.MeshStandardMaterial({ color: "#68655f", roughness: 0.84, metalness: 0.04 }),
      { bounce: 0.35 },
    );
    const darkGraniteMat = regM(
      new THREE.MeshStandardMaterial({ color: "#43464a", roughness: 0.72, metalness: 0.08 }),
      { bounce: 0.35 },
    );
    const midGraniteMat = regM(
      new THREE.MeshStandardMaterial({ color: "#585b5f", roughness: 0.78, metalness: 0.06 }),
      { bounce: 0.35 },
    );
    const marbleMat = regM(
      new THREE.MeshStandardMaterial({ color: "#cfc9be", roughness: 0.56, metalness: 0.03 }),
      { bounce: 0.48 },
    );
    const bronzeMat = regM(
      new THREE.MeshStandardMaterial({ color: "#4e3f2d", roughness: 0.38, metalness: 0.74 }),
      { bounce: 0.2 },
    );
    const ironMat = regM(
      new THREE.MeshStandardMaterial({ color: "#2d3136", roughness: 0.46, metalness: 0.62 }),
      { bounce: 0.2 },
    );
    const waterMat = regM(
      new THREE.MeshStandardMaterial({
        color: "#225e78",
        emissive: new THREE.Color("#2f94b8"),
        emissiveIntensity: 0.08,
        roughness: 0.08,
        metalness: 0.32,
        transparent: true,
        opacity: 0.88,
      }),
      { isGlass: false, bounce: 0.1 },
    );
    const jetMat = regM(
      new THREE.MeshStandardMaterial({
        color: "#e8f8ff",
        emissive: new THREE.Color("#9be6ff"),
        emissiveIntensity: 0.15,
        roughness: 0.2,
        metalness: 0.05,
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
      }),
      { bounce: 0.05 },
    );
    const soilMat = regM(
      new THREE.MeshStandardMaterial({ color: "#3d332a", roughness: 0.96, metalness: 0.0 }),
      { bounce: 0.1 },
    );
    const hedgeMat = regM(
      new THREE.MeshStandardMaterial({ color: "#345429", roughness: 0.88, metalness: 0.0 }),
      { bounce: 0.25 },
    );
    const barkMat = regM(
      new THREE.MeshStandardMaterial({ color: "#4b3b2d", roughness: 0.92, metalness: 0.0 }),
      { bounce: 0.2 },
    );
    const canopyMatA = regM(
      new THREE.MeshStandardMaterial({ color: "#4f7339", roughness: 0.84, metalness: 0.0 }),
      { bounce: 0.25 },
    );
    const canopyMatB = regM(
      new THREE.MeshStandardMaterial({ color: "#5d8242", roughness: 0.84, metalness: 0.0 }),
      { bounce: 0.25 },
    );
    const teakMat = regM(
      new THREE.MeshStandardMaterial({ color: "#8a5a34", roughness: 0.68, metalness: 0.04 }),
      { bounce: 0.28 },
    );

    // ---- Island geometries ----
    const curbGeom = regG(makeRingExtrude(23.0, 23.8, 0.22, 80));
    const skirtGeom = regG(makeRingExtrude(22.9, 23.82, 1.35, 80));
    // 3 stepped fountain seating ledges (r = 12.6 -> 14.0 m, rising 0.15 -> 0.58 m)
    const rimStep1 = regG(makeRingExtrude(13.52, 14.0, 0.2, 72));
    const rimStep2 = regG(makeRingExtrude(13.06, 13.56, 0.39, 72));
    const rimStep3 = regG(makeRingExtrude(12.58, 13.1, 0.58, 72));
    // Fountain basin bottom (dark charcoal so transparent teal water has depth)
    const basinFloor = regG(new THREE.RingGeometry(5.3, 12.72, 72));
    basinFloor.rotateX(-Math.PI / 2);
    const waterDisc = regG(new THREE.RingGeometry(5.45, 12.7, 72));
    waterDisc.rotateX(-Math.PI / 2);

    // Unit-height tapered jet plume shifted so y=0 is at the base nozzle
    const jetGeom = regG(new THREE.CylinderGeometry(0.055, 0.16, 1.0, 7, 1, false));
    jetGeom.translate(0, 0.5, 0);

    const bollardGeom = regG(new THREE.CylinderGeometry(0.095, 0.125, 0.86, 10));
    bollardGeom.translate(0, 0.43, 0);

    // Shared curved planter arc geometries (centered at angle 0, rotated per quadrant)
    const halfSpan = PLANTER_SPAN_RAD * 0.5;
    const planterWallGeom = regG(makeArcExtrude(16.4, 19.2, 0.45, -halfSpan, halfSpan, 24));
    const planterSoilGeom = regG(makeArcExtrude(16.65, 18.95, 0.08, -halfSpan + 0.02, halfSpan - 0.02, 20));
    const hedgeGeom = regG(makeArcExtrude(16.82, 18.78, 0.65, -halfSpan + 0.035, halfSpan - 0.035, 22));

    // ---- Atrium materials & geometries ----
    let atriumAssets: {
      backingGeom: THREE.CylinderGeometry;
      glassGeom: THREE.CylinderGeometry;
      podiumGeom: THREE.ExtrudeGeometry;
      roofCapGeom: THREE.ExtrudeGeometry;
      spandrelGeom: THREE.ExtrudeGeometry;
      apronGeom: THREE.ExtrudeGeometry;
      canopyGlassGeom: THREE.ExtrudeGeometry;
      canopyFrameGeom: THREE.ExtrudeGeometry;
      backingMat: THREE.MeshStandardMaterial;
      glassMat: THREE.MeshStandardMaterial;
      steelMat: THREE.MeshStandardMaterial;
      podiumMat: THREE.MeshStandardMaterial;
      warmLedMat: THREE.MeshStandardMaterial;
      bannerNavyMat: THREE.MeshStandardMaterial;
      bannerBurgundyMat: THREE.MeshStandardMaterial;
      vestibuleGlassMat: THREE.MeshStandardMaterial;
    } | null = null;

    if (atrium && mallTex) {
      const backingMat = regM(
        new THREE.MeshStandardMaterial({
          map: mallTex.map,
          emissive: new THREE.Color("#ffdfaa"),
          emissiveMap: mallTex.emissive,
          emissiveIntensity: 0.42,
          roughness: 0.62,
          metalness: 0.08,
          side: THREE.DoubleSide,
        }),
        { bounce: 0.25 },
      );

      const glassMat = regM(
        new THREE.MeshStandardMaterial({
          color: "#9bc0dc",
          roughness: 0.05,
          metalness: 0.35,
          transparent: true,
          opacity: 0.28,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
        { isGlass: true, glassGlow: false, bounce: 0.2 },
      );

      const steelMat = regM(
        new THREE.MeshStandardMaterial({
          color: "#c6ced6",
          roughness: 0.24,
          metalness: 0.84,
        }),
        { bounce: 0.25 },
      );

      const podiumMat = regM(
        new THREE.MeshStandardMaterial({
          color: "#383c42",
          roughness: 0.66,
          metalness: 0.14,
        }),
        { bounce: 0.3 },
      );

      const warmLedMat = regM(
        new THREE.MeshStandardMaterial({
          color: "#fff4dc",
          emissive: new THREE.Color("#ffdca0"),
          emissiveIntensity: 0.85,
          roughness: 0.2,
          metalness: 0.0,
        }),
        { bounce: 0.0 },
      );

      const bannerNavyMat = regM(
        new THREE.MeshStandardMaterial({
          color: "#1b3358",
          roughness: 0.72,
          metalness: 0.05,
          side: THREE.DoubleSide,
        }),
        { bounce: 0.15 },
      );

      const bannerBurgundyMat = regM(
        new THREE.MeshStandardMaterial({
          color: "#6e1f2d",
          roughness: 0.72,
          metalness: 0.05,
          side: THREE.DoubleSide,
        }),
        { bounce: 0.15 },
      );

      const vestibuleGlassMat = regM(
        new THREE.MeshStandardMaterial({
          color: "#a9cce3",
          roughness: 0.08,
          metalness: 0.28,
          transparent: true,
          opacity: 0.42,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
        { isGlass: true, glassGlow: false, bounce: 0.15 },
      );

      const backingGeom = regG(
        makeArcWallCylinder(atrium.rBacking, atrium.height, atrium.aStart, atrium.aEnd, 48),
      );
      const glassGeom = regG(
        makeArcWallCylinder(atrium.rGlass, atrium.height - 0.6, atrium.aStart + 0.004, atrium.aEnd - 0.004, 48),
      );
      // Dark-charcoal curved granite podium base frame & roof coping cap extending back into the building shell
      const podiumGeom = regG(
        makeArcExtrude(atrium.rGlass - 0.35, atrium.rBackEmbed, 1.35, atrium.aStart - 0.012, atrium.aEnd + 0.012, 48),
      );
      const roofCapGeom = regG(
        makeArcExtrude(atrium.rGlass - 0.45, atrium.rBackEmbed, 1.4, atrium.aStart - 0.012, atrium.aEnd + 0.012, 48),
      );
      const spandrelGeom = regG(
        makeArcExtrude(atrium.rGlass - 0.22, atrium.rBacking + 0.12, 0.56, atrium.aStart, atrium.aEnd, 48),
      );

      // Wide dark-granite forecourt apron & steps in front of the central entrance
      const apronHalf = 10.5 * DEG;
      const apronGeom = regG(
        makeArcExtrude(atrium.rGlass - 4.8, atrium.rGlass + 0.4, 0.42, atrium.centerA - apronHalf, atrium.centerA + apronHalf, 24),
      );

      // Cantilevered double-height glass-and-steel entrance canopy at y = 5.2 m, protruding 3.6 m
      const canopyHalf = 8.4 * DEG;
      const canopyFrameGeom = regG(
        makeArcExtrude(atrium.rGlass - 3.6, atrium.rGlass - 3.22, 0.34, atrium.centerA - canopyHalf, atrium.centerA + canopyHalf, 24),
      );
      const canopyGlassGeom = regG(
        makeArcExtrude(atrium.rGlass - 3.24, atrium.rGlass + 0.12, 0.09, atrium.centerA - canopyHalf + 0.004, atrium.centerA + canopyHalf - 0.004, 24),
      );

      atriumAssets = {
        backingGeom,
        glassGeom,
        podiumGeom,
        roofCapGeom,
        spandrelGeom,
        apronGeom,
        canopyGlassGeom,
        canopyFrameGeom,
        backingMat,
        glassMat,
        steelMat,
        podiumMat,
        warmLedMat,
        bannerNavyMat,
        bannerBurgundyMat,
        vestibuleGlassMat,
      };
    }

    return {
      geoms,
      mats,
      texs,
      plazaMat,
      curbGraniteMat,
      darkGraniteMat,
      midGraniteMat,
      marbleMat,
      bronzeMat,
      ironMat,
      waterMat,
      jetMat,
      soilMat,
      hedgeMat,
      barkMat,
      canopyMatA,
      canopyMatB,
      teakMat,
      curbGeom,
      skirtGeom,
      rimStep1,
      rimStep2,
      rimStep3,
      basinFloor,
      waterDisc,
      jetGeom,
      bollardGeom,
      planterWallGeom,
      planterSoilGeom,
      hedgeGeom,
      atrium: atriumAssets,
    };
  }, [monument, atrium]);

  // Register mutable animation material refs and dispose all GPU resources on unmount
  useEffect(() => {
    if (!assets) return;
    waterMatRef.current = assets.waterMat;
    jetMatRef.current = assets.jetMat;
    atriumBackingMatRef.current = assets.atrium?.backingMat ?? null;
    warmLedMatRef.current = assets.atrium?.warmLedMat ?? null;
    return () => {
      waterMatRef.current = null;
      jetMatRef.current = null;
      atriumBackingMatRef.current = null;
      warmLedMatRef.current = null;
      for (const g of assets.geoms) g.dispose();
      for (const m of assets.mats) m.dispose();
      for (const t of assets.texs) t.dispose();
    };
  }, [assets]);

  // Populate static perimeter bollards instanced mesh once
  useLayoutEffect(() => {
    const mesh = bollardsRef.current;
    if (!mesh || !assets) return;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < BOLLARD_POSITIONS.length; i++) {
      const [bx, bz] = BOLLARD_POSITIONS[i];
      dummy.position.set(bx, 0.09, bz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [assets]);

  // Animate 48 fountain water jets + night emissive glow for water, jets, atrium, and LED pylons
  useFrame(({ clock }) => {
    const nf = live.nightFactor;
    const t = clock.getElapsedTime();

    const waterMat = waterMatRef.current;
    if (waterMat) {
      waterMat.emissiveIntensity = 0.06 + nf * 0.62;
    }
    const jetMat = jetMatRef.current;
    if (jetMat) {
      jetMat.emissiveIntensity = 0.14 + nf * 0.95;
      jetMat.opacity = 0.54 + nf * 0.22;
    }
    const backingMat = atriumBackingMatRef.current;
    if (backingMat) {
      backingMat.emissiveIntensity = 0.28 + nf * 1.38;
    }
    const ledMat = warmLedMatRef.current;
    if (ledMat) {
      ledMat.emissiveIntensity = 0.55 + nf * 1.45;
    }

    const jets = jetsRef.current;
    if (!jets) return;
    if (!dummyRef.current) dummyRef.current = new THREE.Object3D();
    const dummy = dummyRef.current;

    for (let i = 0; i < JET_SPECS.length; i++) {
      const s = JET_SPECS[i];
      const wave =
        Math.sin(t * (s.isInner ? 2.6 : 3.2) - s.phase * 2.0) * 0.7 +
        Math.sin(t * 4.3 + s.phase * 3.0) * 0.3;
      const h = s.baseHeight + wave * s.amp;
      dummy.position.set(s.x, 0.42, s.z);
      // Rotate Y so local +X aligns radially outward, then tilt +Z inward toward the monument
      dummy.rotation.set(0, -s.angle, s.tilt);
      const rScale = s.radius / 0.14;
      dummy.scale.set(rScale, h, rScale);
      dummy.updateMatrix();
      jets.setMatrixAt(i, dummy.matrix);
    }
    jets.instanceMatrix.needsUpdate = true;
  });

  // Central fountain basin & monument collider (world coordinates)
  const colliders = useMemo<StaticShape[]>(() => {
    if (!monument) return [];
    return [
      {
        type: "cylinder",
        x: monument.x,
        y: my + 2.5,
        z: monument.z,
        halfHeight: 2.5,
        radius: 13.6,
      },
    ];
  }, [monument, my]);

  if (!monument || !assets) return null;

  return (
    <group>
      {/* Part 1: Columbus Circle Island (Olin / WET Design redesign) */}
      <group position={[mx, my, mz]}>
        {/* Concentric radial granite plaza */}
        <mesh
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, 0.09, 0]}
          material={assets.plazaMat}
          receiveShadow={shadows}
        >
          <circleGeometry args={[23.6, 72]} />
        </mesh>

        {/* Grounded skirt beneath the outer curb so the island never floats on DEM slope */}
        <mesh
          geometry={assets.skirtGeom}
          position={[0, -1.35, 0]}
          material={assets.darkGraniteMat}
          receiveShadow={shadows}
        />

        {/* Raised weathered granite outer curb ring */}
        <mesh
          geometry={assets.curbGeom}
          position={[0, 0, 0]}
          material={assets.curbGraniteMat}
          castShadow={shadows}
          receiveShadow={shadows}
        />

        {/* 32 low dark-iron protective perimeter bollards (1 draw call) */}
        <instancedMesh
          ref={bollardsRef}
          args={[assets.bollardGeom, assets.ironMat, BOLLARD_POSITIONS.length]}
          castShadow={shadows}
          receiveShadow={shadows}
        />

        {/* Stepped circular fountain basin seating ledges (r = 12.6 -> 14.0 m) */}
        <mesh
          geometry={assets.rimStep1}
          material={assets.darkGraniteMat}
          castShadow={shadows}
          receiveShadow={shadows}
        />
        <mesh
          geometry={assets.rimStep2}
          material={assets.midGraniteMat}
          castShadow={shadows}
          receiveShadow={shadows}
        />
        <mesh
          geometry={assets.rimStep3}
          material={assets.darkGraniteMat}
          castShadow={shadows}
          receiveShadow={shadows}
        />

        {/* Dark charcoal submerged basin floor + shimmering teal-blue water */}
        <mesh
          geometry={assets.basinFloor}
          position={[0, 0.14, 0]}
          material={assets.darkGraniteMat}
          receiveShadow={shadows}
        />
        <mesh
          geometry={assets.waterDisc}
          position={[0, 0.44, 0]}
          material={assets.waterMat}
          receiveShadow={shadows}
        />

        {/* Inner circular granite pedestal island (r = 5.5 m, 3 stepped tiers to y = 1.05 m) */}
        <mesh position={[0, 0.28, 0]} material={assets.darkGraniteMat} castShadow={shadows} receiveShadow={shadows}>
          <cylinderGeometry args={[5.5, 5.58, 0.56, 48]} />
        </mesh>
        <mesh position={[0, 0.68, 0]} material={assets.midGraniteMat} castShadow={shadows} receiveShadow={shadows}>
          <cylinderGeometry args={[4.95, 5.02, 0.24, 48]} />
        </mesh>
        <mesh position={[0, 0.925, 0]} material={assets.darkGraniteMat} castShadow={shadows} receiveShadow={shadows}>
          <cylinderGeometry args={[4.4, 4.46, 0.25, 48]} />
        </mesh>

        {/* Animated concentric double ring of 48 sparkling water jets (1 draw call) */}
        <instancedMesh
          ref={jetsRef}
          args={[assets.jetGeom, assets.jetMat, JET_SPECS.length]}
          frustumCulled={false}
        />

        {/* ---- Columbus Monument ---- */}
        <group>
          {/* Stepped octagonal charcoal-granite plinth (y = 1.05 -> 2.4 m) */}
          <mesh position={[0, 1.38, 0]} rotation={[0, Math.PI / 8, 0]} material={assets.darkGraniteMat} castShadow={shadows} receiveShadow={shadows}>
            <cylinderGeometry args={[3.55, 3.8, 0.66, 8]} />
          </mesh>
          <mesh position={[0, 1.9, 0]} rotation={[0, Math.PI / 8, 0]} material={assets.midGraniteMat} castShadow={shadows} receiveShadow={shadows}>
            <cylinderGeometry args={[3.15, 3.35, 0.38, 8]} />
          </mesh>
          <mesh position={[0, 2.245, 0]} rotation={[0, Math.PI / 8, 0]} material={assets.darkGraniteMat} castShadow={shadows} receiveShadow={shadows}>
            <cylinderGeometry args={[2.9, 3.05, 0.31, 8]} />
          </mesh>

          {/* Square carved warm-white marble pedestal (2.8 x 2.8 x 3.8 m, y = 2.4 -> 6.2 m) */}
          <mesh position={[0, 2.58, 0]} material={assets.marbleMat} castShadow={shadows} receiveShadow={shadows}>
            <boxGeometry args={[3.22, 0.36, 3.22]} />
          </mesh>
          <mesh position={[0, 4.3, 0]} material={assets.marbleMat} castShadow={shadows} receiveShadow={shadows}>
            <boxGeometry args={[2.8, 3.2, 2.8]} />
          </mesh>
          <mesh position={[0, 6.02, 0]} material={assets.marbleMat} castShadow={shadows} receiveShadow={shadows}>
            <boxGeometry args={[3.32, 0.36, 3.32]} />
          </mesh>

          {/* 4 recessed dark-bronze relief plaque panels */}
          {[0, Math.PI / 2, Math.PI, -Math.PI / 2].map((ry) => (
            <group key={`plaque-${ry}`} rotation={[0, ry, 0]}>
              <mesh position={[0, 4.3, 1.43]} material={assets.bronzeMat} castShadow={shadows}>
                <boxGeometry args={[1.65, 1.85, 0.1]} />
              </mesh>
              <mesh position={[0, 4.3, 1.49]} material={assets.ironMat}>
                <boxGeometry args={[1.38, 1.56, 0.04]} />
              </mesh>
            </group>
          ))}

          {/* Winged bronze Genius/angel figure + globe facing south (+Z) */}
          <group position={[0, 2.4, 2.08]}>
            {/* Small marble sub-plinth */}
            <mesh position={[0, 0.25, 0]} material={assets.marbleMat} castShadow={shadows}>
              <boxGeometry args={[1.35, 0.5, 0.95]} />
            </mesh>
            {/* Bronze globe */}
            <mesh position={[0.42, 0.96, 0.12]} material={assets.bronzeMat} castShadow={shadows}>
              <sphereGeometry args={[0.38, 14, 12]} />
            </mesh>
            {/* Draped angel torso */}
            <mesh position={[-0.14, 1.25, 0.02]} material={assets.bronzeMat} castShadow={shadows}>
              <cylinderGeometry args={[0.18, 0.34, 1.45, 10]} />
            </mesh>
            {/* Head */}
            <mesh position={[-0.14, 2.15, 0.06]} material={assets.bronzeMat} castShadow={shadows}>
              <sphereGeometry args={[0.2, 12, 10]} />
            </mesh>
            {/* Left & right swept wings */}
            <mesh position={[-0.46, 1.98, -0.22]} rotation={[0.28, -0.35, 0.42]} material={assets.bronzeMat} castShadow={shadows}>
              <boxGeometry args={[0.14, 1.38, 0.62]} />
            </mesh>
            <mesh position={[0.18, 1.98, -0.22]} rotation={[0.28, 0.35, -0.42]} material={assets.bronzeMat} castShadow={shadows}>
              <boxGeometry args={[0.14, 1.38, 0.62]} />
            </mesh>
          </group>

          {/* Column attic base + tall fluted marble rostral column (y = 6.2 -> 17.4 m) */}
          <mesh position={[0, 6.45, 0]} material={assets.marbleMat} castShadow={shadows} receiveShadow={shadows}>
            <cylinderGeometry args={[1.05, 1.22, 0.5, 24]} />
          </mesh>
          <mesh position={[0, 6.82, 0]} material={assets.marbleMat} castShadow={shadows} receiveShadow={shadows}>
            <cylinderGeometry args={[0.88, 1.04, 0.28, 24]} />
          </mesh>
          <mesh position={[0, 12.15, 0]} material={assets.marbleMat} castShadow={shadows} receiveShadow={shadows}>
            <cylinderGeometry args={[0.64, 0.78, 10.5, 24]} />
          </mesh>

          {/* 6 projecting dark-bronze ship-prow beaks (rostra) + bronze anchor medallions */}
          {ROSTRA_LEVELS.map((lvl) => (
            <group key={`rostra-${lvl.y}`} position={[0, lvl.y, 0]} rotation={[0, lvl.yawOffset, 0]}>
              <mesh material={assets.bronzeMat}>
                <cylinderGeometry args={[0.76, 0.78, 0.16, 20]} />
              </mesh>
              {[-1, 1].map((side) => (
                <group key={side} position={[side * 0.72, 0, 0]} rotation={[0, 0, -side * (Math.PI / 2 - 0.18)]}>
                  <mesh position={[0, 0.42, 0]} material={assets.bronzeMat} castShadow={shadows}>
                    <coneGeometry args={[0.22, 0.96, 6]} />
                  </mesh>
                  <mesh position={[0, 0.08, 0]} material={assets.ironMat}>
                    <cylinderGeometry args={[0.26, 0.28, 0.14, 8]} />
                  </mesh>
                </group>
              ))}
              {/* Tiny anchor medallions facing front/back */}
              {[-1, 1].map((side) => (
                <mesh key={`anch-${side}`} position={[0, 0, side * 0.77]} rotation={[Math.PI / 2, 0, 0]} material={assets.bronzeMat}>
                  <cylinderGeometry args={[0.16, 0.16, 0.08, 10]} />
                </mesh>
              ))}
            </group>
          ))}

          {/* Ornate stepped Corinthian capital (y = 17.4 -> 18.6 m) */}
          <mesh position={[0, 17.68, 0]} material={assets.marbleMat} castShadow={shadows} receiveShadow={shadows}>
            <cylinderGeometry args={[0.98, 0.66, 0.56, 16]} />
          </mesh>
          <mesh position={[0, 18.12, 0]} material={assets.marbleMat} castShadow={shadows} receiveShadow={shadows}>
            <cylinderGeometry args={[1.22, 0.96, 0.34, 12]} />
          </mesh>
          <mesh position={[0, 18.45, 0]} material={assets.marbleMat} castShadow={shadows} receiveShadow={shadows}>
            <boxGeometry args={[2.18, 0.3, 2.18]} />
          </mesh>

          {/* Heroic marble Christopher Columbus statue (y = 18.6 -> 22.6 m, facing south +Z) */}
          <group position={[0, 18.6, 0]}>
            {/* Statue base drum */}
            <mesh position={[0, 0.32, 0]} material={assets.marbleMat} castShadow={shadows}>
              <cylinderGeometry args={[0.68, 0.82, 0.64, 16]} />
            </mesh>
            {/* Robed lower body / cloak */}
            <mesh position={[0, 1.42, -0.02]} material={assets.marbleMat} castShadow={shadows}>
              <cylinderGeometry args={[0.38, 0.62, 1.65, 12]} />
            </mesh>
            {/* Torso */}
            <mesh position={[0, 2.58, 0.02]} material={assets.marbleMat} castShadow={shadows}>
              <cylinderGeometry args={[0.42, 0.36, 1.05, 12]} />
            </mesh>
            {/* Sweeping mantle / cape */}
            <mesh position={[0, 2.02, -0.24]} rotation={[0.16, 0, 0]} material={assets.marbleMat} castShadow={shadows}>
              <boxGeometry args={[0.98, 2.15, 0.34]} />
            </mesh>
            {/* Outstretched right arm */}
            <mesh position={[-0.56, 2.74, 0.24]} rotation={[0.55, 0.25, 0.85]} material={assets.marbleMat} castShadow={shadows}>
              <cylinderGeometry args={[0.11, 0.14, 0.95, 8]} />
            </mesh>
            {/* Left arm bent at hip */}
            <mesh position={[0.46, 2.52, 0.08]} rotation={[0.2, 0, -0.45]} material={assets.marbleMat} castShadow={shadows}>
              <cylinderGeometry args={[0.11, 0.13, 0.78, 8]} />
            </mesh>
            {/* Shoulders collar */}
            <mesh position={[0, 3.06, 0]} material={assets.marbleMat} castShadow={shadows}>
              <sphereGeometry args={[0.42, 12, 10]} />
            </mesh>
            {/* Head */}
            <mesh position={[0, 3.6, 0.06]} material={assets.marbleMat} castShadow={shadows}>
              <sphereGeometry args={[0.34, 14, 12]} />
            </mesh>
          </group>
        </group>

        {/* ---- 4 Symmetrical Curved Planter Beds & Boxwood Hedges ---- */}
        {PLANTER_CENTERS_DEG.map((deg) => (
          <group key={`planter-${deg}`} rotation={[0, -deg * DEG, 0]}>
            <mesh
              geometry={assets.planterWallGeom}
              position={[0, 0.08, 0]}
              material={assets.midGraniteMat}
              castShadow={shadows}
              receiveShadow={shadows}
            />
            <mesh
              geometry={assets.planterSoilGeom}
              position={[0, 0.48, 0]}
              material={assets.soilMat}
              receiveShadow={shadows}
            />
            <mesh
              geometry={assets.hedgeGeom}
              position={[0, 0.54, 0]}
              material={assets.hedgeMat}
              castShadow={shadows}
              receiveShadow={shadows}
            />
          </group>
        ))}

        {/* ---- 8 Slender Ornamental Honey-Locust Trees ---- */}
        {TREE_SPECS.map((tr) => (
          <group key={tr.key} position={[tr.x, 0.54, tr.z]} rotation={[0, tr.rot, 0]}>
            <mesh position={[0, tr.h * 0.48, 0]} material={assets.barkMat} castShadow={shadows}>
              <cylinderGeometry args={[0.1, 0.18, tr.h, 8]} />
            </mesh>
            {/* Airy layered multi-sphere canopy */}
            <mesh position={[0, tr.h + tr.crownR * 0.42, 0]} scale={[1.15, 0.72, 1.15]} material={assets.canopyMatA} castShadow={shadows}>
              <sphereGeometry args={[tr.crownR, 12, 10]} />
            </mesh>
            <mesh position={[tr.crownR * 0.52, tr.h + tr.crownR * 0.22, tr.crownR * 0.32]} scale={[1.05, 0.65, 1.05]} material={assets.canopyMatB} castShadow={shadows}>
              <sphereGeometry args={[tr.crownR * 0.72, 10, 8]} />
            </mesh>
            <mesh position={[-tr.crownR * 0.5, tr.h + tr.crownR * 0.28, -tr.crownR * 0.28]} scale={[1.05, 0.65, 1.05]} material={assets.canopyMatB} castShadow={shadows}>
              <sphereGeometry args={[tr.crownR * 0.68, 10, 8]} />
            </mesh>
            <mesh position={[-tr.crownR * 0.12, tr.h + tr.crownR * 0.85, tr.crownR * 0.14]} scale={[1.1, 0.62, 1.05]} material={assets.canopyMatA} castShadow={shadows}>
              <sphereGeometry args={[tr.crownR * 0.64, 10, 8]} />
            </mesh>
          </group>
        ))}

        {/* ---- 8 Warm-Teak & Granite Park Benches ---- */}
        {BENCH_SPECS.map((b) => (
          <group key={b.key} position={[b.x, 0.09, b.z]} rotation={[0, b.rotY, 0]}>
            {/* Teak seat slats */}
            <mesh position={[0, 0.48, 0]} material={assets.teakMat} castShadow={shadows} receiveShadow={shadows}>
              <boxGeometry args={[2.55, 0.1, 0.62]} />
            </mesh>
            {/* Subtle slanted backrest */}
            <mesh position={[0, 0.78, -0.26]} rotation={[-0.18, 0, 0]} material={assets.teakMat} castShadow={shadows}>
              <boxGeometry args={[2.55, 0.34, 0.08]} />
            </mesh>
            {/* 2 dark granite end-block supports */}
            <mesh position={[-1.02, 0.24, 0]} material={assets.darkGraniteMat} castShadow={shadows} receiveShadow={shadows}>
              <boxGeometry args={[0.24, 0.48, 0.58]} />
            </mesh>
            <mesh position={[1.02, 0.24, 0]} material={assets.darkGraniteMat} castShadow={shadows} receiveShadow={shadows}>
              <boxGeometry args={[0.24, 0.48, 0.58]} />
            </mesh>
          </group>
        ))}
      </group>

      {/* Part 2: The Shops at Columbus Circle Mall Atrium (10 Columbus Circle) */}
      {atrium && assets.atrium && (
        <group position={[mx, atrium.baseY, mz]}>
          {/* Warm glowing multi-level interior mall backing */}
          <mesh
            geometry={assets.atrium.backingGeom}
            position={[0, atrium.height * 0.5, 0]}
            material={assets.atrium.backingMat}
          />

          {/* Translucent reflective cool blue-silver cable-net glass (0.85 m in front of backing) */}
          <mesh
            geometry={assets.atrium.glassGeom}
            position={[0, atrium.height * 0.5, 0]}
            material={assets.atrium.glassMat}
          />

          {/* Dark-charcoal curved granite podium frame & roof coping cap (embeds cleanly into building shell) */}
          <mesh
            geometry={assets.atrium.podiumGeom}
            position={[0, -0.65, 0]}
            material={assets.atrium.podiumMat}
            receiveShadow={shadows}
          />
          <mesh
            geometry={assets.atrium.roofCapGeom}
            position={[0, atrium.height - 0.55, 0]}
            material={assets.atrium.podiumMat}
            castShadow={shadows}
            receiveShadow={shadows}
          />

          {/* Left & right solid dark-granite return piers sealing the atrium ends into the building */}
          {[atrium.aStart, atrium.aEnd].map((edgeA, idx) => {
            const rMid = (atrium.rGlass + atrium.rBackEmbed) * 0.5;
            const depth = atrium.rBackEmbed - atrium.rGlass + 0.4;
            return (
              <mesh
                key={`return-${idx}`}
                position={[Math.cos(edgeA) * rMid, atrium.height * 0.5 - 0.2, Math.sin(edgeA) * rMid]}
                rotation={[0, -edgeA, 0]}
                material={assets.atrium!.podiumMat}
                castShadow={shadows}
                receiveShadow={shadows}
              >
                <boxGeometry args={[depth, atrium.height + 0.8, 1.35]} />
              </mesh>
            );
          })}

          {/* 12 crisp vertical brushed-silver steel cable-net trusses (full atrium height) */}
          {atrium.trussAngles.map((ta, idx) => {
            const tx = Math.cos(ta) * (atrium.rGlass - 0.14);
            const tz = Math.sin(ta) * (atrium.rGlass - 0.14);
            return (
              <group key={`truss-${idx}`} position={[tx, atrium.height * 0.5, tz]} rotation={[0, -ta, 0]}>
                <mesh material={assets.atrium!.steelMat} castShadow={shadows}>
                  <boxGeometry args={[0.24, atrium.height, 0.24]} />
                </mesh>
                {/* Deeper rear structural cable-truss web */}
                <mesh position={[0.42, 0, 0]} material={assets.atrium!.steelMat}>
                  <boxGeometry args={[0.68, atrium.height, 0.09]} />
                </mesh>
              </group>
            );
          })}

          {/* 5 horizontal silver-aluminum floor-slab spandrel bands */}
          {atrium.spandrelYs.map((sy, idx) => (
            <mesh
              key={`spandrel-${idx}`}
              geometry={assets.atrium!.spandrelGeom}
              position={[0, sy, 0]}
              material={assets.atrium!.steelMat}
              castShadow={shadows}
              receiveShadow={shadows}
            />
          ))}

          {/* Wide dark-granite forecourt apron / steps */}
          <mesh
            geometry={assets.atrium.apronGeom}
            position={[0, -0.32, 0]}
            material={assets.atrium.podiumMat}
            receiveShadow={shadows}
          />

          {/* Grand cantilevered double-height glass-and-steel entrance canopy (y = 5.2 m, protruding 3.6 m) */}
          <mesh
            geometry={assets.atrium.canopyFrameGeom}
            position={[0, 5.14, 0]}
            material={assets.atrium.steelMat}
            castShadow={shadows}
            receiveShadow={shadows}
          />
          <mesh
            geometry={assets.atrium.canopyGlassGeom}
            position={[0, 5.26, 0]}
            material={assets.atrium.vestibuleGlassMat}
          />

          {/* 3 brushed-steel revolving/double-door glass entrance vestibules (h = 3.2 m) */}
          {[-4.2 * DEG, 0, 4.2 * DEG].map((off, idx) => {
            const va = atrium.centerA + off;
            const vr = atrium.rGlass - 0.72;
            return (
              <group
                key={`vestibule-${idx}`}
                position={[Math.cos(va) * vr, 0.1, Math.sin(va) * vr]}
                rotation={[0, -va, 0]}
              >
                {/* Glass enclosure */}
                <mesh position={[0, 1.6, 0]} material={assets.atrium!.vestibuleGlassMat}>
                  <boxGeometry args={[1.55, 3.2, 2.75]} />
                </mesh>
                {/* Brushed-steel roof lintel & corner jambs */}
                <mesh position={[0, 3.26, 0]} material={assets.atrium!.steelMat} castShadow={shadows}>
                  <boxGeometry args={[1.82, 0.22, 3.05]} />
                </mesh>
                <mesh position={[-0.78, 1.6, -1.36]} material={assets.atrium!.steelMat}>
                  <boxGeometry args={[0.14, 3.2, 0.14]} />
                </mesh>
                <mesh position={[-0.78, 1.6, 1.36]} material={assets.atrium!.steelMat}>
                  <boxGeometry args={[0.14, 3.2, 0.14]} />
                </mesh>
                {/* Warm glowing interior entryway ceiling soffit */}
                <mesh position={[0.15, 3.1, 0]} material={assets.atrium!.warmLedMat}>
                  <boxGeometry args={[1.3, 0.08, 2.45]} />
                </mesh>
                {/* Center revolving-door hub */}
                <mesh position={[-0.08, 1.55, 0]} material={assets.atrium!.steelMat}>
                  <cylinderGeometry args={[0.1, 0.1, 3.0, 10]} />
                </mesh>
              </group>
            );
          })}

          {/* 4 sleek dark-steel architectural uplight pylons with vertical warm-white LED strips */}
          {[-9.6 * DEG, -6.4 * DEG, 6.4 * DEG, 9.6 * DEG].map((off, idx) => {
            const pa = atrium.centerA + off;
            const pr = atrium.rGlass - 3.9;
            return (
              <group
                key={`pylon-${idx}`}
                position={[Math.cos(pa) * pr, 0.1, Math.sin(pa) * pr]}
                rotation={[0, -pa, 0]}
              >
                <mesh position={[0, 2.35, 0]} material={assets.ironMat} castShadow={shadows}>
                  <boxGeometry args={[0.38, 4.7, 0.72]} />
                </mesh>
                {/* Glowing warm-white vertical LED strips (facing Columbus Circle) */}
                <mesh position={[-0.2, 2.35, 0]} material={assets.atrium!.warmLedMat}>
                  <boxGeometry args={[0.04, 4.1, 0.16]} />
                </mesh>
                <mesh position={[0, 2.35, -0.37]} material={assets.atrium!.warmLedMat}>
                  <boxGeometry args={[0.1, 3.8, 0.03]} />
                </mesh>
                <mesh position={[0, 2.35, 0.37]} material={assets.atrium!.warmLedMat}>
                  <boxGeometry args={[0.1, 3.8, 0.03]} />
                </mesh>
              </group>
            );
          })}

          {/* 2 slim chrome flagpoles flanking the entrance with abstract burgundy & navy banners */}
          {[
            { off: -12.4 * DEG, isBurgundy: true },
            { off: 12.4 * DEG, isBurgundy: false },
          ].map(({ off, isBurgundy }, idx) => {
            const fa = atrium.centerA + off;
            const fr = atrium.rGlass - 4.3;
            return (
              <group
                key={`flagpole-${idx}`}
                position={[Math.cos(fa) * fr, 0.0, Math.sin(fa) * fr]}
                rotation={[0, -fa, 0]}
              >
                {/* Pole base collar */}
                <mesh position={[0, 0.35, 0]} material={assets.atrium!.podiumMat}>
                  <cylinderGeometry args={[0.24, 0.32, 0.7, 12]} />
                </mesh>
                {/* Slim chrome pole */}
                <mesh position={[0, 6.4, 0]} material={assets.atrium!.steelMat} castShadow={shadows}>
                  <cylinderGeometry args={[0.055, 0.095, 12.8, 10]} />
                </mesh>
                {/* Finial ball */}
                <mesh position={[0, 12.9, 0]} material={assets.atrium!.steelMat}>
                  <sphereGeometry args={[0.14, 10, 8]} />
                </mesh>
                {/* Crossbar + abstract dual-tone vertical color-field banner */}
                <mesh position={[0, 11.45, 0.55]} material={assets.atrium!.steelMat}>
                  <boxGeometry args={[0.06, 0.06, 1.1]} />
                </mesh>
                <mesh
                  position={[0, 9.55, 0.58]}
                  material={isBurgundy ? assets.atrium!.bannerBurgundyMat : assets.atrium!.bannerNavyMat}
                  castShadow={shadows}
                >
                  <boxGeometry args={[0.04, 3.7, 0.96]} />
                </mesh>
                <mesh
                  position={[0, 8.35, 0.58]}
                  material={isBurgundy ? assets.atrium!.bannerNavyMat : assets.atrium!.bannerBurgundyMat}
                >
                  <boxGeometry args={[0.05, 0.75, 0.96]} />
                </mesh>
              </group>
            );
          })}
        </group>
      )}

      {/* Central fountain basin & monument static collider */}
      <StaticShapes shapes={colliders} />
    </group>
  );
}
