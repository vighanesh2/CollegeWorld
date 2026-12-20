"use client";

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { pointInPolygon, type BuildingData, type BuildingKind, type Campus, type XZ } from "@/lib/game/campus-data";
import { applyLookToMaterial } from "@/lib/game/look-uniforms";
import { mulberry32 } from "@/lib/game/rng";
import { StaticShapes, type StaticShape } from "@/lib/game/static-colliders";
import { live } from "@/lib/store/game-store";

/**
 * Custom hero landmarks rendered individually by `ManhattanLandmarks.tsx`.
 * Note: `nyc_deutsche_bank`, `nyc_15cpw`, `nyc_220cps`, `nyc_hearst`, and `nyc_generic`
 * are intentionally rendered by `ManhattanCity` with matched procedural facade buckets
 * so `ManhattanLandmarks` can layer hero details on top without duplicating shells.
 */
export const MANHATTAN_CUSTOM_KINDS: ReadonlySet<BuildingKind> = new Set<BuildingKind>([
  "nyit_guiliano",
  "nyit_tech",
  "nyit_sab",
  "nyit_33w60",
  "nyit_beaumont",
  "nyit_auditorium",
  "nyc_columbus_monument",
  "nyc_mad",
  "nyc_1cpw",
  "nyc_met_opera",
  "nyc_geffen",
  "nyc_koch",
]);

type BucketId =
  | "glass_blue"
  | "glass_dark"
  | "glass_silver"
  | "limestone"
  | "brick_red"
  | "brick_buff"
  | "brownstone"
  | "travertine"
  | "concrete_mid"
  | "brick_gray"
  | "charcoal_brick";

type RoofBucketId = "roof_dark" | "roof_light";

const BUCKET_IDS: readonly BucketId[] = [
  "glass_blue",
  "glass_dark",
  "glass_silver",
  "limestone",
  "brick_red",
  "brick_buff",
  "brownstone",
  "travertine",
  "concrete_mid",
  "brick_gray",
  "charcoal_brick",
];

type BucketSpec = {
  id: BucketId;
  style: "curtain" | "masonry" | "fluted" | "ribbon" | "charcoal_brick";
  /** World meters covered by 1 UV repeat horizontally and vertically. */
  tileW: number;
  tileH: number;
  isGlass: boolean;
  metalness: number;
  roof: RoofBucketId;
  waterTowerEligible: boolean;
  seed: number;
  // Palette
  base: [number, number, number];
  accent: [number, number, number];
  trim: [number, number, number];
  glassTop: [number, number, number];
  glassBot: [number, number, number];
  mullion: [number, number, number];
  masonryKind?: "ashlar" | "brick" | "sandstone";
  litChance: number;
  pairedWindow?: boolean;
};

const BUCKET_SPECS: Record<BucketId, BucketSpec> = {
  glass_blue: {
    id: "glass_blue",
    style: "curtain",
    tileW: 12,
    tileH: 14.4,
    isGlass: true,
    metalness: 0.42,
    roof: "roof_dark",
    waterTowerEligible: false,
    seed: 101,
    // Sleek cool silver-blue-slate curtain wall (#4b6680) with crisp light-silver aluminum mullions (#98a8b8).
    base: [75, 102, 128],
    accent: [52, 72, 92],
    trim: [144, 160, 176],
    glassTop: [96, 124, 150],
    glassBot: [48, 68, 88],
    mullion: [152, 168, 184],
    litChance: 0.45,
  },
  glass_dark: {
    id: "glass_dark",
    style: "curtain",
    tileW: 12,
    tileH: 14.4,
    isGlass: true,
    metalness: 0.46,
    roof: "roof_dark",
    waterTowerEligible: false,
    seed: 103,
    base: [46, 44, 43],
    accent: [31, 29, 28],
    trim: [118, 114, 108],
    glassTop: [68, 68, 70],
    glassBot: [28, 28, 30],
    mullion: [142, 140, 136],
    litChance: 0.46,
  },
  glass_silver: {
    id: "glass_silver",
    style: "curtain",
    tileW: 12,
    tileH: 14,
    isGlass: true,
    metalness: 0.4,
    roof: "roof_light",
    waterTowerEligible: false,
    seed: 107,
    base: [122, 142, 158],
    accent: [92, 108, 122],
    trim: [194, 202, 208],
    glassTop: [138, 162, 180],
    glassBot: [72, 92, 110],
    mullion: [196, 204, 210],
    litChance: 0.44,
  },
  limestone: {
    id: "limestone",
    style: "masonry",
    tileW: 12,
    tileH: 14,
    isGlass: false,
    metalness: 0,
    roof: "roof_light",
    waterTowerEligible: false,
    seed: 109,
    // Rich warm Indiana limestone (#c2b69f) tuned so it stays photographic in direct sun.
    base: [194, 182, 159],
    accent: [164, 152, 132],
    trim: [208, 198, 178],
    glassTop: [46, 54, 62],
    glassBot: [22, 26, 32],
    mullion: [44, 46, 48],
    masonryKind: "ashlar",
    litChance: 0.35,
    pairedWindow: false,
  },
  brick_red: {
    id: "brick_red",
    style: "masonry",
    tileW: 12,
    tileH: 13.6,
    isGlass: false,
    metalness: 0,
    roof: "roof_dark",
    waterTowerEligible: true,
    seed: 113,
    base: [168, 86, 64],
    accent: [132, 64, 48],
    trim: [190, 178, 160],
    glassTop: [44, 52, 56],
    glassBot: [20, 24, 28],
    mullion: [34, 42, 38],
    masonryKind: "brick",
    litChance: 0.36,
    pairedWindow: true,
  },
  brick_buff: {
    id: "brick_buff",
    style: "masonry",
    tileW: 12,
    tileH: 13.8,
    isGlass: false,
    metalness: 0,
    roof: "roof_light",
    waterTowerEligible: true,
    seed: 127,
    base: [178, 156, 126],
    accent: [148, 126, 98],
    trim: [198, 186, 166],
    glassTop: [48, 54, 60],
    glassBot: [22, 26, 30],
    mullion: [48, 46, 42],
    masonryKind: "brick",
    litChance: 0.35,
    pairedWindow: false,
  },
  brownstone: {
    id: "brownstone",
    style: "masonry",
    tileW: 11.2,
    tileH: 14,
    isGlass: false,
    metalness: 0,
    roof: "roof_dark",
    waterTowerEligible: true,
    seed: 131,
    base: [143, 110, 84],
    accent: [110, 82, 62],
    trim: [168, 134, 106],
    glassTop: [40, 44, 48],
    glassBot: [18, 20, 24],
    mullion: [36, 32, 28],
    masonryKind: "sandstone",
    litChance: 0.36,
    pairedWindow: false,
  },
  travertine: {
    id: "travertine",
    style: "fluted",
    tileW: 14,
    tileH: 15.2,
    isGlass: false,
    metalness: 0,
    roof: "roof_light",
    waterTowerEligible: false,
    seed: 137,
    base: [203, 196, 184],
    accent: [176, 168, 154],
    trim: [214, 208, 196],
    glassTop: [54, 60, 68],
    glassBot: [24, 28, 34],
    mullion: [62, 58, 52],
    litChance: 0.4,
  },
  concrete_mid: {
    id: "concrete_mid",
    style: "ribbon",
    tileW: 12,
    tileH: 13.6,
    isGlass: false,
    metalness: 0.04,
    roof: "roof_dark",
    waterTowerEligible: true,
    seed: 139,
    base: [172, 166, 154],
    accent: [142, 136, 126],
    trim: [186, 180, 170],
    glassTop: [48, 58, 68],
    glassBot: [22, 28, 36],
    mullion: [128, 132, 136],
    litChance: 0.42,
  },
  brick_gray: {
    id: "brick_gray",
    style: "masonry",
    tileW: 12,
    tileH: 13.8,
    isGlass: false,
    metalness: 0,
    roof: "roof_light",
    waterTowerEligible: false,
    seed: 149,
    base: [156, 159, 162],
    accent: [128, 131, 136],
    trim: [178, 181, 184],
    glassTop: [46, 56, 66],
    glassBot: [20, 26, 34],
    mullion: [68, 72, 78],
    masonryKind: "brick",
    litChance: 0.37,
    pairedWindow: false,
  },
  charcoal_brick: {
    id: "charcoal_brick",
    style: "charcoal_brick",
    tileW: 12,
    tileH: 13.6,
    isGlass: false,
    metalness: 0.06,
    roof: "roof_dark",
    waterTowerEligible: false,
    seed: 157,
    // Modern warm wire-cut charcoal Norman brick (#464340), dark glass (#1f2832), bronze/pewter spandrels.
    base: [70, 67, 64],
    accent: [50, 47, 45],
    trim: [88, 79, 69],
    glassTop: [36, 46, 58],
    glassBot: [22, 29, 37],
    mullion: [54, 49, 44],
    masonryKind: "brick",
    litChance: 0.42,
  },
};

const WARM_LIGHTS: readonly string[] = ["#ffd48a", "#fff0d0", "#ffbe66"];

const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
const rgb = (c: [number, number, number], delta = 0) =>
  `rgb(${clampByte(c[0] + delta)},${clampByte(c[1] + delta)},${clampByte(c[2] + delta)})`;

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  return [canvas, ctx];
}

function wrapTexture(canvas: HTMLCanvasElement, colorSpace: THREE.ColorSpace): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = colorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function drawLitPane(
  ectx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
  brightness: number,
  shadeFrac: number,
  isOffice: boolean,
) {
  ectx.save();
  ectx.globalAlpha = brightness;
  const grad = ectx.createLinearGradient(0, y, 0, y + h);
  if (isOffice) {
    grad.addColorStop(0, "#ffffff");
    grad.addColorStop(0.22, color);
    grad.addColorStop(0.85, color);
    grad.addColorStop(1, "rgba(180,115,48,0.55)");
  } else {
    grad.addColorStop(0, "rgba(210,145,75,0.65)");
    grad.addColorStop(0.35, color);
    grad.addColorStop(0.92, color);
    grad.addColorStop(1, "rgba(165,100,42,0.5)");
  }
  ectx.fillStyle = grad;
  ectx.fillRect(x, y, w, h);

  if (shadeFrac > 0.05) {
    ectx.fillStyle = "rgba(0,0,0,0.68)";
    ectx.fillRect(x, y, w, h * shadeFrac);
  }
  ectx.restore();
}

function paintCurtainWall(
  spec: BucketSpec,
  ctx: CanvasRenderingContext2D,
  ectx: CanvasRenderingContext2D,
  rctx: CanvasRenderingContext2D,
  s: number,
) {
  const rand = mulberry32(spec.seed);
  const cols = 6;
  const rows = 4;
  const bw = s / cols;
  const fh = s / rows;
  const spandrelH = fh * 0.28;
  const visionH = fh - spandrelH;

  ctx.fillStyle = rgb(spec.base);
  ctx.fillRect(0, 0, s, s);
  ectx.fillStyle = "#000000";
  ectx.fillRect(0, 0, s, s);
  rctx.fillStyle = "rgb(72,72,72)";
  rctx.fillRect(0, 0, s, s);

  for (let r = 0; r < rows; r++) {
    const fy = r * fh;
    const floorLitBias = rand() < 0.42 ? 0.24 : -0.18;
    const floorTint = WARM_LIGHTS[Math.floor(rand() * WARM_LIGHTS.length)];
    let prevLit = rand() < spec.litChance;

    // Horizontal spandrel band (shadow box)
    const sGrad = ctx.createLinearGradient(0, fy, 0, fy + spandrelH);
    sGrad.addColorStop(0, rgb(spec.accent, 6));
    sGrad.addColorStop(0.55, rgb(spec.accent, -4));
    sGrad.addColorStop(1, rgb(spec.accent, -14));
    ctx.fillStyle = sGrad;
    ctx.fillRect(0, fy, s, spandrelH);

    // Subtle structural slab line inside spandrel
    ctx.fillStyle = "rgba(255,255,255,0.06)";
    ctx.fillRect(0, fy + spandrelH * 0.48, s, 2);

    rctx.fillStyle = "rgb(78,78,78)";
    rctx.fillRect(0, fy, s, spandrelH);

    for (let c = 0; c < cols; c++) {
      const bx = c * bw;
      const vy = fy + spandrelH;
      const paneShift = (rand() - 0.5) * 14;

      // Vision glass gradient
      const gGrad = ctx.createLinearGradient(0, vy, 0, vy + visionH);
      gGrad.addColorStop(0, rgb(spec.glassTop, paneShift));
      gGrad.addColorStop(0.55, rgb(spec.base, paneShift * 0.6));
      gGrad.addColorStop(1, rgb(spec.glassBot, paneShift * 0.5));
      ctx.fillStyle = gGrad;
      ctx.fillRect(bx + 2, vy + 2, bw - 4, visionH - 4);

      // Subtle interior floor-slab/ceiling dark band
      ctx.fillStyle = "rgba(8,14,22,0.26)";
      ctx.fillRect(bx + 2, vy + 2, bw - 4, 8);

      // Subtle blinds / interior variation
      const blind = rand() < 0.34 ? 0.16 + rand() * 0.36 : 0;
      if (blind > 0) {
        const bh = visionH * blind;
        ctx.fillStyle = "rgba(210,222,232,0.13)";
        ctx.fillRect(bx + 3, vy + 3, bw - 6, bh);
        ctx.fillStyle = "rgba(10,16,24,0.12)";
        for (let ly = vy + 6; ly < vy + 3 + bh; ly += 4) {
          ctx.fillRect(bx + 3, ly, bw - 6, 1);
        }
      }

      // Faint interior partition shadow
      if (rand() < 0.25) {
        ctx.fillStyle = "rgba(10,16,24,0.18)";
        ctx.fillRect(bx + bw * 0.52, vy + 10, bw * 0.42, visionH - 14);
      }

      // Glossy vision glass roughness
      const rv = clampByte(36 + rand() * 14);
      rctx.fillStyle = `rgb(${rv},${rv},${rv})`;
      rctx.fillRect(bx + 2, vy + 2, bw - 4, visionH - 4);

      // Correlated office night glow
      const pLit = Math.max(0.08, Math.min(0.86, spec.litChance + floorLitBias + (prevLit ? 0.16 : -0.1)));
      const lit = rand() < pLit;
      prevLit = lit;
      if (lit) {
        const lightCol = rand() < 0.72 ? floorTint : WARM_LIGHTS[Math.floor(rand() * WARM_LIGHTS.length)];
        // Balanced brightness because `isGlass: true` also adds subtle world-space night shimmer.
        const bright = 0.62 + rand() * 0.28;
        drawLitPane(ectx, bx + 4, vy + 4, bw - 8, visionH - 8, lightCol, bright, blind * 0.65, true);
      }
    }

    // Crisp horizontal aluminum transom rails
    ctx.fillStyle = rgb(spec.trim, 12);
    ctx.fillRect(0, fy, s, 2.5);
    ctx.fillStyle = "rgba(0,0,0,0.4)";
    ctx.fillRect(0, fy + 2.5, s, 1.5);

    ctx.fillStyle = rgb(spec.trim, 6);
    ctx.fillRect(0, fy + spandrelH - 1, s, 3);
    ctx.fillStyle = "rgba(0,0,0,0.45)";
    ctx.fillRect(0, fy + spandrelH + 2, s, 2);

    rctx.fillStyle = "rgb(112,112,112)";
    rctx.fillRect(0, fy, s, 4);
    rctx.fillRect(0, fy + spandrelH - 1, s, 4);

    ectx.fillStyle = "#000000";
    ectx.fillRect(0, fy, s, spandrelH + 3);
  }

  // Vertical mullions (primary piers every 2 bays)
  for (let c = 0; c <= cols; c++) {
    const x = c * bw;
    const isPrimary = c % 2 === 0;
    const mw = isPrimary ? 5.5 : 3;
    ctx.fillStyle = "rgba(0,0,0,0.42)";
    ctx.fillRect(x - mw / 2 - 1.5, 0, mw + 3, s);
    ctx.fillStyle = rgb(spec.mullion, isPrimary ? 10 : -4);
    ctx.fillRect(x - mw / 2, 0, mw, s);
    ctx.fillStyle = "rgba(255,255,255,0.22)";
    ctx.fillRect(x - mw / 2, 0, 1.2, s);

    rctx.fillStyle = isPrimary ? "rgb(122,122,122)" : "rgb(104,104,104)";
    rctx.fillRect(x - mw / 2, 0, mw, s);

    ectx.fillStyle = "#000000";
    ectx.fillRect(x - mw / 2 - 1, 0, mw + 2, s);
  }
}

function paintMasonrySurface(
  spec: BucketSpec,
  ctx: CanvasRenderingContext2D,
  rctx: CanvasRenderingContext2D,
  s: number,
  rand: () => number,
) {
  ctx.fillStyle = rgb(spec.base);
  ctx.fillRect(0, 0, s, s);
  rctx.fillStyle = "rgb(236,236,236)";
  rctx.fillRect(0, 0, s, s);

  if (spec.masonryKind === "brick") {
    const rows = 64;
    const cols = 16;
    const bh = s / rows;
    const bw = s / cols;
    // Soft recessed mortar
    ctx.fillStyle = rgb(spec.accent, -16);
    ctx.fillRect(0, 0, s, s);
    for (let r = 0; r < rows; r++) {
      const off = r % 2 ? bw * 0.5 : 0;
      const rowDelta = (rand() - 0.5) * 8;
      for (let c = -1; c <= cols; c++) {
        const d = rowDelta + (rand() - 0.5) * 20;
        ctx.fillStyle = rgb(spec.base, d);
        ctx.fillRect(c * bw + off + 0.8, r * bh + 0.8, bw - 1.6, bh - 1.5);
        if (rand() < 0.08) {
          ctx.fillStyle = "rgba(255,255,255,0.08)";
          ctx.fillRect(c * bw + off + 0.8, r * bh + 0.8, bw - 1.6, 1.2);
        }
      }
    }
    rctx.fillStyle = "rgb(240,240,240)";
    rctx.fillRect(0, 0, s, s);
  } else if (spec.masonryKind === "ashlar") {
    const rows = 20;
    const cols = 8;
    const rh = s / rows;
    const cw = s / cols;
    ctx.fillStyle = rgb(spec.accent, -18);
    ctx.fillRect(0, 0, s, s);
    for (let r = 0; r < rows; r++) {
      const off = r % 2 ? cw * 0.5 : 0;
      for (let c = -1; c <= cols; c++) {
        const d = (rand() - 0.5) * 11;
        ctx.fillStyle = rgb(spec.base, d);
        ctx.fillRect(c * cw + off + 1, r * rh + 1, cw - 2, rh - 2);
      }
    }
    // Fine limestone grain
    for (let i = 0; i < 2200; i++) {
      const v = rand() < 0.5 ? "rgba(255,255,255,0.06)" : "rgba(60,54,46,0.05)";
      ctx.fillStyle = v;
      ctx.fillRect(rand() * s, rand() * s, 2, 2);
    }
    rctx.fillStyle = "rgb(228,228,228)";
    rctx.fillRect(0, 0, s, s);
  } else {
    // Sandstone / brownstone courses with subtle tooling
    const rows = 16;
    const cols = 6;
    const rh = s / rows;
    const cw = s / cols;
    ctx.fillStyle = rgb(spec.accent, -24);
    ctx.fillRect(0, 0, s, s);
    for (let r = 0; r < rows; r++) {
      const off = r % 2 ? cw * 0.5 : 0;
      for (let c = -1; c <= cols; c++) {
        const d = (rand() - 0.5) * 14;
        ctx.fillStyle = rgb(spec.base, d);
        ctx.fillRect(c * cw + off + 1.2, r * rh + 1.2, cw - 2.4, rh - 2.4);
      }
    }
    for (let i = 0; i < 3200; i++) {
      ctx.fillStyle = rand() < 0.5 ? "rgba(255,235,215,0.06)" : "rgba(38,24,14,0.08)";
      ctx.fillRect(rand() * s, rand() * s, 2, 2);
    }
    rctx.fillStyle = "rgb(238,238,238)";
    rctx.fillRect(0, 0, s, s);
  }
}

function paintMasonryPunched(
  spec: BucketSpec,
  ctx: CanvasRenderingContext2D,
  ectx: CanvasRenderingContext2D,
  rctx: CanvasRenderingContext2D,
  s: number,
) {
  const rand = mulberry32(spec.seed);
  paintMasonrySurface(spec, ctx, rctx, s, rand);

  ectx.fillStyle = "#000000";
  ectx.fillRect(0, 0, s, s);

  const cols = 4;
  const rows = 4;
  const bw = s / cols;
  const fh = s / rows;

  // Subtle beltcourse / stringcourse band on every 2nd or 4th floor
  const drawBelt = (y: number, h: number) => {
    ctx.fillStyle = rgb(spec.trim, 6);
    ctx.fillRect(0, y, s, h);
    ctx.fillStyle = "rgba(255,255,255,0.24)";
    ctx.fillRect(0, y, s, 1.5);
    ctx.fillStyle = "rgba(0,0,0,0.28)";
    ctx.fillRect(0, y + h, s, 3);
  };
  if (spec.id === "limestone" || spec.id === "brownstone") {
    drawBelt(0, 5);
    drawBelt(fh * 2, 4);
  } else if (spec.id === "brick_buff") {
    drawBelt(0, 4);
  }

  for (let r = 0; r < rows; r++) {
    const fy = r * fh;
    for (let c = 0; c < cols; c++) {
      const bx = c * bw;
      const winW = spec.pairedWindow ? bw * 0.56 : spec.id === "limestone" ? bw * 0.48 : bw * 0.46;
      const winH = spec.id === "brownstone" ? fh * 0.58 : fh * 0.54;
      const wx = bx + (bw - winW) * 0.5;
      const wy = fy + fh * 0.24;

      // Projecting lintel header
      const lintelH = spec.id === "limestone" ? 9 : 8;
      ctx.fillStyle = rgb(spec.trim, 4);
      ctx.fillRect(wx - 4, wy - lintelH, winW + 8, lintelH);
      ctx.fillStyle = "rgba(255,255,255,0.25)";
      ctx.fillRect(wx - 4, wy - lintelH, winW + 8, 1.5);
      ctx.fillStyle = "rgba(0,0,0,0.34)";
      ctx.fillRect(wx - 3, wy, winW + 6, 3);
      rctx.fillStyle = "rgb(198,198,198)";
      rctx.fillRect(wx - 4, wy - lintelH, winW + 8, lintelH);

      // Deep masonry reveal shadow
      ctx.fillStyle = "rgba(12,10,8,0.68)";
      ctx.fillRect(wx, wy, winW, winH);

      // Sash frame
      const pad = 4;
      ctx.fillStyle = rgb(spec.mullion);
      ctx.fillRect(wx + 2, wy + 3, winW - 4, winH - 4);
      rctx.fillStyle = "rgb(156,156,156)";
      rctx.fillRect(wx + 2, wy + 3, winW - 4, winH - 4);

      // Glass interior
      const gx = wx + pad + 1;
      const gy = wy + pad + 2;
      const gw = winW - (pad + 1) * 2;
      const gh = winH - pad * 2 - 2;

      const gGrad = ctx.createLinearGradient(0, gy, 0, gy + gh);
      const shift = (rand() - 0.5) * 10;
      gGrad.addColorStop(0, rgb(spec.glassTop, shift));
      gGrad.addColorStop(1, rgb(spec.glassBot, shift * 0.5));
      ctx.fillStyle = gGrad;
      ctx.fillRect(gx, gy, gw, gh);

      // Faint upper shade/curtain
      const shade = rand() < 0.35 ? 0.14 + rand() * 0.28 : 0;
      if (shade > 0) {
        ctx.fillStyle = "rgba(180,175,165,0.18)";
        ctx.fillRect(gx, gy, gw, gh * shade);
      }

      // Glossy glass in roughness map
      const rv = clampByte(44 + rand() * 14);
      rctx.fillStyle = `rgb(${rv},${rv},${rv})`;
      rctx.fillRect(gx, gy, gw, gh);

      // Night window glow
      const lit = rand() < spec.litChance;
      if (lit) {
        const col = WARM_LIGHTS[Math.floor(rand() * WARM_LIGHTS.length)];
        const bright = 0.68 + rand() * 0.3;
        drawLitPane(ectx, gx, gy, gw, gh, col, bright, shade * 0.75, false);
      }

      // Double-hung meeting rail & vertical muntin
      ctx.fillStyle = rgb(spec.mullion, 6);
      ectx.fillStyle = "#000000";
      const midY = gy + gh * 0.5 - 1.5;
      ctx.fillRect(gx, midY, gw, 3);
      ectx.fillRect(gx, midY, gw, 3);

      if (spec.pairedWindow) {
        const midX = gx + gw * 0.5 - 2;
        ctx.fillRect(midX, gy, 4, gh);
        ectx.fillRect(midX, gy, 4, gh);
      } else {
        const midX = gx + gw * 0.5 - 1;
        ctx.fillRect(midX, gy, 2, gh);
        ectx.fillRect(midX, gy, 2, gh);
      }

      // Projecting stone sill
      ctx.fillStyle = rgb(spec.trim, 10);
      ctx.fillRect(wx - 5, wy + winH - 1, winW + 10, 6);
      ctx.fillStyle = "rgba(255,255,255,0.28)";
      ctx.fillRect(wx - 5, wy + winH - 1, winW + 10, 1.5);
      ctx.fillStyle = "rgba(0,0,0,0.34)";
      ctx.fillRect(wx - 4, wy + winH + 5, winW + 8, 3.5);
      rctx.fillStyle = "rgb(192,192,192)";
      rctx.fillRect(wx - 5, wy + winH - 1, winW + 10, 6);
    }
  }
}

function paintFlutedTravertine(
  spec: BucketSpec,
  ctx: CanvasRenderingContext2D,
  ectx: CanvasRenderingContext2D,
  rctx: CanvasRenderingContext2D,
  s: number,
) {
  const rand = mulberry32(spec.seed);
  const cols = 6;
  const rows = 4;
  const bw = s / cols;
  const fh = s / rows;
  const pierW = bw * 0.34;
  const bayW = bw - pierW;

  ctx.fillStyle = rgb(spec.base);
  ctx.fillRect(0, 0, s, s);
  ectx.fillStyle = "#000000";
  ectx.fillRect(0, 0, s, s);
  rctx.fillStyle = "rgb(218,218,218)";
  rctx.fillRect(0, 0, s, s);

  // Recessed glazed bays
  for (let c = 0; c < cols; c++) {
    const gx = c * bw + pierW * 0.5;
    for (let r = 0; r < rows; r++) {
      const fy = r * fh;
      const slabH = fh * 0.16;
      const vy = fy + slabH;
      const vh = fh - slabH;

      // Dark bronze horizontal spandrel
      ctx.fillStyle = rgb(spec.mullion, -10);
      ctx.fillRect(gx, fy, bayW, slabH);
      ctx.fillStyle = rgb(spec.trim, -4);
      ctx.fillRect(gx, fy, bayW, 3);

      // Recessed glass
      const gGrad = ctx.createLinearGradient(0, vy, 0, vy + vh);
      gGrad.addColorStop(0, rgb(spec.glassTop, (rand() - 0.5) * 10));
      gGrad.addColorStop(1, rgb(spec.glassBot));
      ctx.fillStyle = gGrad;
      ctx.fillRect(gx + 2, vy + 2, bayW - 4, vh - 4);

      const rv = clampByte(42 + rand() * 14);
      rctx.fillStyle = `rgb(${rv},${rv},${rv})`;
      rctx.fillRect(gx + 2, vy + 2, bayW - 4, vh - 4);

      if (rand() < spec.litChance) {
        const col = WARM_LIGHTS[Math.floor(rand() * WARM_LIGHTS.length)];
        drawLitPane(ectx, gx + 4, vy + 4, bayW - 8, vh - 8, col, 0.72 + rand() * 0.24, 0, true);
      }

      // Slender vertical mullion
      ctx.fillStyle = rgb(spec.mullion, 6);
      ctx.fillRect(gx + bayW * 0.5 - 1, vy, 2, vh);
      ectx.fillStyle = "#000000";
      ectx.fillRect(gx + bayW * 0.5 - 1, vy, 2, vh);
    }
  }

  // Projecting vertical fluted travertine piers
  for (let c = 0; c <= cols; c++) {
    const px = c * bw - pierW * 0.5;
    ctx.fillStyle = "rgba(0,0,0,0.32)";
    ctx.fillRect(px - 3, 0, pierW + 6, s);

    const pGrad = ctx.createLinearGradient(px, 0, px + pierW, 0);
    pGrad.addColorStop(0, rgb(spec.accent, -6));
    pGrad.addColorStop(0.2, rgb(spec.trim));
    pGrad.addColorStop(0.5, rgb(spec.base));
    pGrad.addColorStop(0.8, rgb(spec.trim, -4));
    pGrad.addColorStop(1, rgb(spec.accent, -10));
    ctx.fillStyle = pGrad;
    ctx.fillRect(px, 0, pierW, s);

    // Fluting grooves
    for (const frac of [0.3, 0.5, 0.7]) {
      ctx.fillStyle = "rgba(80,72,62,0.16)";
      ctx.fillRect(px + pierW * frac, 0, 2, s);
      ctx.fillStyle = "rgba(255,255,255,0.22)";
      ctx.fillRect(px + pierW * frac + 2, 0, 1.5, s);
    }

    // Subtle horizontal stone block seams
    for (let y = 0; y < s; y += 32) {
      ctx.fillStyle = "rgba(70,64,54,0.12)";
      ctx.fillRect(px, y, pierW, 1);
    }

    rctx.fillStyle = "rgb(212,212,212)";
    rctx.fillRect(px, 0, pierW, s);
    ectx.fillStyle = "#000000";
    ectx.fillRect(px - 1, 0, pierW + 2, s);
  }
}

function paintRibbonConcrete(
  spec: BucketSpec,
  ctx: CanvasRenderingContext2D,
  ectx: CanvasRenderingContext2D,
  rctx: CanvasRenderingContext2D,
  s: number,
) {
  const rand = mulberry32(spec.seed);
  const cols = 4;
  const rows = 4;
  const bw = s / cols;
  const fh = s / rows;
  const bandH = fh * 0.44;
  const winH = fh - bandH;

  ctx.fillStyle = rgb(spec.base);
  ctx.fillRect(0, 0, s, s);
  ectx.fillStyle = "#000000";
  ectx.fillRect(0, 0, s, s);
  rctx.fillStyle = "rgb(232,232,232)";
  rctx.fillRect(0, 0, s, s);

  // Subtle concrete speckle
  for (let i = 0; i < 3200; i++) {
    ctx.fillStyle = rand() < 0.5 ? "rgba(255,255,255,0.06)" : "rgba(48,44,38,0.07)";
    ctx.fillRect(rand() * s, rand() * s, 2, 2);
  }

  for (let r = 0; r < rows; r++) {
    const fy = r * fh;
    const wy = fy + bandH;

    // Precast concrete spandrel band shading & seams
    ctx.fillStyle = "rgba(255,255,255,0.22)";
    ctx.fillRect(0, fy, s, 2);
    ctx.fillStyle = rgb(spec.accent, -6);
    ctx.fillRect(0, fy + bandH - 4, s, 4);
    for (let c = 0; c < cols; c++) {
      ctx.fillStyle = "rgba(50,46,40,0.2)";
      ctx.fillRect(c * bw, fy, 2, bandH);
    }

    // Continuous dark ribbon glazing
    const subCols = 2;
    const sw = bw / subCols;
    let prevLit = rand() < spec.litChance;
    for (let i = 0; i < cols * subCols; i++) {
      const gx = i * sw;
      const gGrad = ctx.createLinearGradient(0, wy, 0, wy + winH);
      gGrad.addColorStop(0, rgb(spec.glassTop, (rand() - 0.5) * 12));
      gGrad.addColorStop(1, rgb(spec.glassBot));
      ctx.fillStyle = gGrad;
      ctx.fillRect(gx, wy, sw, winH);

      const shade = rand() < 0.3 ? 0.15 + rand() * 0.3 : 0;
      if (shade > 0) {
        ctx.fillStyle = "rgba(195,200,205,0.16)";
        ctx.fillRect(gx + 2, wy + 2, sw - 4, winH * shade);
      }

      const rv = clampByte(44 + rand() * 14);
      rctx.fillStyle = `rgb(${rv},${rv},${rv})`;
      rctx.fillRect(gx, wy, sw, winH);

      const lit = rand() < Math.max(0.1, Math.min(0.85, spec.litChance + (prevLit ? 0.14 : -0.08)));
      prevLit = lit;
      if (lit) {
        const col = WARM_LIGHTS[Math.floor(rand() * WARM_LIGHTS.length)];
        drawLitPane(ectx, gx + 3, wy + 3, sw - 6, winH - 6, col, 0.7 + rand() * 0.25, shade * 0.7, true);
      }

      // Vertical aluminum mullion
      ctx.fillStyle = rgb(spec.mullion, i % 2 === 0 ? 10 : -4);
      ctx.fillRect(gx - 1.5, wy, i % 2 === 0 ? 3.5 : 2, winH);
      ectx.fillStyle = "#000000";
      ectx.fillRect(gx - 1.5, wy, 3.5, winH);
    }

    // Closing mullion half-strip at x = s so horizontal RepeatWrapping is seamless
    ctx.fillStyle = rgb(spec.mullion, 10);
    ctx.fillRect(s - 1.5, wy, 2, winH);
    ectx.fillStyle = "#000000";
    ectx.fillRect(s - 1.5, wy, 2, winH);

    // Top drip shadow over ribbon window
    ctx.fillStyle = "rgba(0,0,0,0.42)";
    ctx.fillRect(0, wy, s, 4);
    ctx.fillStyle = rgb(spec.trim, 6);
    ctx.fillRect(0, wy + winH - 2, s, 2.5);
  }
}

function paintCharcoalBrick(
  spec: BucketSpec,
  ctx: CanvasRenderingContext2D,
  ectx: CanvasRenderingContext2D,
  rctx: CanvasRenderingContext2D,
  s: number,
) {
  const rand = mulberry32(spec.seed);
  // Elongated warm wire-cut charcoal Norman brick with subtle recessed mortar
  ctx.fillStyle = rgb(spec.accent, -14);
  ctx.fillRect(0, 0, s, s);
  rctx.fillStyle = "rgb(238,238,238)";
  rctx.fillRect(0, 0, s, s);
  ectx.fillStyle = "#000000";
  ectx.fillRect(0, 0, s, s);

  const brickRows = 72;
  const brickCols = 12;
  const brH = s / brickRows;
  const brW = s / brickCols;
  for (let r = 0; r < brickRows; r++) {
    const off = r % 2 ? brW * 0.5 : 0;
    const rowShift = (rand() - 0.5) * 5;
    for (let c = -1; c <= brickCols; c++) {
      const d = rowShift + (rand() - 0.5) * 16;
      const warm = (rand() - 0.5) * 4;
      const rr = clampByte(spec.base[0] + d + warm);
      const gg = clampByte(spec.base[1] + d);
      const bb = clampByte(spec.base[2] + d - warm * 0.6);
      const x = c * brW + off + 0.7;
      const y = r * brH + 0.7;
      const w = brW - 1.4;
      const h = brH - 1.4;
      ctx.fillStyle = `rgb(${rr},${gg},${bb})`;
      ctx.fillRect(x, y, w, h);
      if (rand() < 0.14) {
        ctx.fillStyle = rand() < 0.5 ? "rgba(255,244,232,0.05)" : "rgba(12,10,9,0.1)";
        ctx.fillRect(x, y, w, h * 0.35);
      }
    }
  }
  // Subtle wire-cut surface texture grain
  for (let i = 0; i < 1800; i++) {
    ctx.fillStyle = rand() < 0.5 ? "rgba(255,245,235,0.035)" : "rgba(10,10,10,0.07)";
    ctx.fillRect(rand() * s, rand() * s, 2.5, 1);
  }

  const cols = 4;
  const rows = 4;
  const bw = s / cols;
  const fh = s / rows;
  const spandrelH = fh * 0.16;
  const sillH = 4;
  const winW = bw * 0.68;
  const winH = fh - spandrelH - sillH;

  for (let r = 0; r < rows; r++) {
    const fy = r * fh;
    const floorBias = rand() < 0.4 ? 0.14 : -0.1;
    for (let c = 0; c < cols; c++) {
      const bx = c * bw;
      const wx = bx + (bw - winW) * 0.5;
      const wy = fy + spandrelH;

      // Warm bronze / dark-pewter metal spandrel band recessed between proud charcoal brick piers
      const spGrad = ctx.createLinearGradient(0, fy, 0, fy + spandrelH);
      spGrad.addColorStop(0, rgb(spec.trim, 10));
      spGrad.addColorStop(0.5, rgb(spec.trim, -2));
      spGrad.addColorStop(1, rgb(spec.trim, -14));
      ctx.fillStyle = spGrad;
      ctx.fillRect(wx - 1.5, fy, winW + 3, spandrelH);
      ctx.fillStyle = "rgba(255,236,214,0.14)";
      ctx.fillRect(wx - 1.5, fy + 0.5, winW + 3, 1.5);
      ctx.fillStyle = "rgba(0,0,0,0.45)";
      ctx.fillRect(wx - 1.5, fy + spandrelH - 2, winW + 3, 2);
      rctx.fillStyle = "rgb(112,112,112)";
      rctx.fillRect(wx - 1.5, fy, winW + 3, spandrelH);

      // Deep masonry reveal shadow
      ctx.fillStyle = "rgba(8,8,10,0.74)";
      ctx.fillRect(wx - 1, wy, winW + 2, winH);

      // Slim dark-bronze perimeter frame
      ctx.fillStyle = rgb(spec.mullion);
      ctx.fillRect(wx + 1.5, wy + 1.5, winW - 3, winH - 2.5);
      rctx.fillStyle = "rgb(120,120,120)";
      rctx.fillRect(wx + 1.5, wy + 1.5, winW - 3, winH - 2.5);

      // Tall sleek floor-to-ceiling dark glass (#1f2832 center)
      const gx = wx + 3.5;
      const gy = wy + 3;
      const gw = winW - 7;
      const gh = winH - 4.5;
      const shift = (rand() - 0.5) * 10;
      const gGrad = ctx.createLinearGradient(0, gy, 0, gy + gh);
      gGrad.addColorStop(0, rgb(spec.glassTop, shift));
      gGrad.addColorStop(0.5, rgb([31, 40, 50], shift * 0.6));
      gGrad.addColorStop(1, rgb(spec.glassBot, shift * 0.5));
      ctx.fillStyle = gGrad;
      ctx.fillRect(gx, gy, gw, gh);

      // Subtle upper interior roller shade
      const shade = rand() < 0.36 ? 0.14 + rand() * 0.3 : 0;
      if (shade > 0) {
        ctx.fillStyle = "rgba(186,182,174,0.14)";
        ctx.fillRect(gx, gy, gw, gh * shade);
      }

      // Glossy vision glass roughness
      const rv = clampByte(38 + rand() * 14);
      rctx.fillStyle = `rgb(${rv},${rv},${rv})`;
      rctx.fillRect(gx, gy, gw, gh);

      // Warm night window glow
      const lit = rand() < Math.max(0.12, Math.min(0.8, spec.litChance + floorBias));
      if (lit) {
        const col = WARM_LIGHTS[Math.floor(rand() * WARM_LIGHTS.length)];
        const bright = 0.72 + rand() * 0.26;
        drawLitPane(ectx, gx + 1, gy + 1, gw - 2, gh - 2, col, bright, shade * 0.72, false);
      }

      // Slender dark-bronze vertical center mullion and upper transom
      const midX = gx + gw * 0.5 - 1.25;
      const transY = gy + gh * 0.28 - 1;
      ctx.fillStyle = rgb(spec.mullion, 6);
      ectx.fillStyle = "#000000";
      ctx.fillRect(midX, gy, 2.5, gh);
      ectx.fillRect(midX, gy, 2.5, gh);
      ctx.fillRect(gx, transY, gw, 2.2);
      ectx.fillRect(gx, transY, gw, 2.2);

      // Sleek bronze/pewter sill cap
      ctx.fillStyle = rgb(spec.trim, 6);
      ctx.fillRect(wx - 1.5, wy + winH, winW + 3, sillH);
      ctx.fillStyle = "rgba(255,236,214,0.16)";
      ctx.fillRect(wx - 1.5, wy + winH, winW + 3, 1);
      rctx.fillStyle = "rgb(116,116,116)";
      rctx.fillRect(wx - 1.5, wy + winH, winW + 3, sillH);
    }
  }
}

function createFacadeTextures(spec: BucketSpec) {
  const size = 512;
  const [albedoC, ctx] = makeCanvas(size);
  const [emissiveC, ectx] = makeCanvas(size);
  const [roughC, rctx] = makeCanvas(size);

  if (spec.style === "curtain") paintCurtainWall(spec, ctx, ectx, rctx, size);
  else if (spec.style === "fluted") paintFlutedTravertine(spec, ctx, ectx, rctx, size);
  else if (spec.style === "ribbon") paintRibbonConcrete(spec, ctx, ectx, rctx, size);
  else if (spec.style === "charcoal_brick") paintCharcoalBrick(spec, ctx, ectx, rctx, size);
  else paintMasonryPunched(spec, ctx, ectx, rctx, size);

  return {
    map: wrapTexture(albedoC, THREE.SRGBColorSpace),
    emissiveMap: wrapTexture(emissiveC, THREE.SRGBColorSpace),
    roughnessMap: wrapTexture(roughC, THREE.NoColorSpace),
  };
}

function createRoofTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  const rand = mulberry32(211);
  ctx.fillStyle = "#d8d8d6";
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 4800; i++) {
    const v = clampByte(188 + rand() * 62);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(rand() * size, rand() * size, 2, 2);
  }
  ctx.strokeStyle = "rgba(90,90,90,0.16)";
  ctx.lineWidth = 1.5;
  for (let i = 0; i < size; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();
  }
  return wrapTexture(c, THREE.SRGBColorSpace);
}

type ManhattanAssets = {
  wallMats: Record<BucketId, THREE.MeshStandardMaterial>;
  roofMats: Record<RoofBucketId, THREE.MeshStandardMaterial>;
  pentMat: THREE.MeshStandardMaterial;
  stiltMat: THREE.MeshStandardMaterial;
  barrelMat: THREE.MeshStandardMaterial;
  coneMat: THREE.MeshStandardMaterial;
  pentGeom: THREE.BoxGeometry;
  stiltGeom: THREE.BoxGeometry;
  barrelGeom: THREE.CylinderGeometry;
  coneGeom: THREE.ConeGeometry;
  textures: THREE.Texture[];
};

function createManhattanAssets(gradMinY: number, gradMaxY: number): ManhattanAssets {
  const textures: THREE.Texture[] = [];
  const wallMats = {} as Record<BucketId, THREE.MeshStandardMaterial>;

  for (const id of BUCKET_IDS) {
    const spec = BUCKET_SPECS[id];
    const { map, emissiveMap, roughnessMap } = createFacadeTextures(spec);
    textures.push(map, emissiveMap, roughnessMap);
    const mat = new THREE.MeshStandardMaterial({
      color: "#ffffff",
      map,
      roughness: 1.0,
      roughnessMap,
      metalness: spec.isGlass ? Math.min(spec.metalness, 0.24) : spec.metalness,
      emissive: new THREE.Color("#ffffff"),
      emissiveMap,
      emissiveIntensity: 0,
      side: THREE.FrontSide,
    });
    applyLookToMaterial(mat, {
      isGlass: spec.isGlass,
      glassGlow: false,
      bounce: spec.isGlass ? 0.35 : 0.95,
      gradMinY,
      gradMaxY,
      gradDark: spec.isGlass ? 0.08 : 0.14,
    });
    wallMats[id] = mat;
  }

  const roofTex = createRoofTexture();
  textures.push(roofTex);
  const roofMats: Record<RoofBucketId, THREE.MeshStandardMaterial> = {
    roof_dark: applyLookToMaterial(
      new THREE.MeshStandardMaterial({ color: "#5a5c60", map: roofTex, roughness: 0.94, metalness: 0 }),
      { bounce: 0.15 },
    ),
    roof_light: applyLookToMaterial(
      new THREE.MeshStandardMaterial({ color: "#8e8d88", map: roofTex, roughness: 0.92, metalness: 0 }),
      { bounce: 0.15 },
    ),
  };

  const pentMat = applyLookToMaterial(
    new THREE.MeshStandardMaterial({ color: "#686a6e", roughness: 0.92, metalness: 0.04 }),
    { bounce: 0.25 },
  );
  const stiltMat = applyLookToMaterial(
    new THREE.MeshStandardMaterial({ color: "#2d3035", roughness: 0.72, metalness: 0.35 }),
    { bounce: 0.15 },
  );
  const barrelMat = applyLookToMaterial(
    new THREE.MeshStandardMaterial({ color: "#8c5d3c", roughness: 0.88, metalness: 0 }),
    { bounce: 0.3 },
  );
  const coneMat = applyLookToMaterial(
    new THREE.MeshStandardMaterial({ color: "#323438", roughness: 0.86, metalness: 0.08 }),
    { bounce: 0.15 },
  );

  return {
    wallMats,
    roofMats,
    pentMat,
    stiltMat,
    barrelMat,
    coneMat,
    pentGeom: new THREE.BoxGeometry(1, 1, 1),
    stiltGeom: new THREE.BoxGeometry(1.9, 2.5, 1.9),
    barrelGeom: new THREE.CylinderGeometry(1.5, 1.58, 3.1, 10),
    coneGeom: new THREE.ConeGeometry(1.74, 1.35, 10),
    textures,
  };
}

function disposeManhattanAssets(a: ManhattanAssets) {
  for (const id of BUCKET_IDS) a.wallMats[id].dispose();
  a.roofMats.roof_dark.dispose();
  a.roofMats.roof_light.dispose();
  a.pentMat.dispose();
  a.stiltMat.dispose();
  a.barrelMat.dispose();
  a.coneMat.dispose();
  a.pentGeom.dispose();
  a.stiltGeom.dispose();
  a.barrelGeom.dispose();
  a.coneGeom.dispose();
  for (const t of a.textures) t.dispose();
}

function hashId(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

function hexToHsl(raw: string | null | undefined): { h: number; s: number; l: number } | null {
  if (!raw) return null;
  let hex = raw.trim();
  if (!hex.startsWith("#")) return null;
  hex = hex.slice(1);
  if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
  if (hex.length !== 6) return null;
  const n = Number.parseInt(hex, 16);
  if (Number.isNaN(n)) return null;
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) * 0.5;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return { h, s, l };
}

function pickWeighted(r: number, items: readonly [BucketId, number][]): BucketId {
  let acc = 0;
  for (const [id, w] of items) {
    acc += w;
    if (r <= acc) return id;
  }
  return items[items.length - 1][0];
}

const CHARCOAL_BRICK_IDS = new Set([
  "osm-way-265344255", // Anagram Columbus Circle
  "osm-way-1168164622", // Anagram Columbus Circle tower part
  "osm-way-265152155", // 6 Columbus
]);

const BRICK_BUFF_IDS = new Set([
  "osm-way-265344257", // The Shefa School
  "osm-way-287515944", // 27 Columbus Ave / Alan's Marketplace
  "osm-way-287515942",
  "osm-way-287515943",
]);

/** Tiny OSM fragment extruded into a stray brick shaft beside 1 Central Park West. */
const OMIT_BUILDING_IDS = new Set(["osm-way-1113528027"]);

function pickBucket(b: BuildingData): BucketId {
  const minH = b.minHeight ?? 0;
  const name = b.name ?? "";
  if (CHARCOAL_BRICK_IDS.has(b.id) || /anagram|6 columbus/i.test(name)) return "charcoal_brick";
  if (b.id === "osm-way-265354535" || /allegro/i.test(name)) return "brick_red";
  if (BRICK_BUFF_IDS.has(b.id) || /shefa/i.test(name)) return "brick_buff";
  if (b.kind === "nyc_deutsche_bank") return "glass_blue";
  if (b.kind === "nyc_15cpw" || b.kind === "nyc_220cps") return "limestone";
  if (b.kind === "nyc_hearst") return minH > 20 ? "glass_silver" : "limestone";

  const hsl = hexToHsl(b.color);
  const mat = b.material?.trim().toLowerCase() ?? "";
  const r = hashId(b.id);
  const totalH = minH + Math.max(0, b.top - b.base);

  if (mat === "glass" || mat === "mirror") {
    if (hsl) {
      if (hsl.h >= 190 && hsl.h <= 250 && hsl.s >= 0.14 && hsl.l >= 0.16 && hsl.l <= 0.5) return "glass_blue";
      if (hsl.l < 0.28) return "glass_dark";
      if (hsl.l > 0.52) return "glass_silver";
      return "glass_blue";
    }
    return pickWeighted(r, [
      ["glass_blue", 0.45],
      ["glass_silver", 0.3],
      ["glass_dark", 0.25],
    ]);
  }
  if (mat === "marble") return "travertine";
  if (mat === "stone" || mat === "limestone") return "limestone";
  if (mat === "brick") {
    if (hsl) {
      if (hsl.s < 0.12) return hsl.l < 0.38 ? "brownstone" : hsl.l > 0.78 ? "limestone" : "brick_gray";
      if (hsl.h <= 22 || hsl.h >= 340) return hsl.l < 0.36 ? "brownstone" : "brick_red";
      if (hsl.h <= 46) return hsl.l < 0.5 ? "brownstone" : "brick_buff";
      return hsl.l > 0.62 ? "brick_buff" : "concrete_mid";
    }
    return pickWeighted(r, [
      ["brick_red", 0.45],
      ["brick_buff", 0.35],
      ["brownstone", 0.2],
    ]);
  }
  if (mat === "concrete" || mat === "plaster" || mat === "cement_block") {
    return hsl && hsl.h >= 160 && hsl.h <= 250 ? "brick_gray" : "concrete_mid";
  }
  if (mat === "metal") return totalH > 45 ? "glass_silver" : "brick_gray";

  if (hsl) {
    if (hsl.h >= 185 && hsl.h <= 255 && hsl.s >= 0.14) {
      if (hsl.l < 0.16) return "glass_dark";
      return hsl.l < 0.5 ? "glass_blue" : "glass_silver";
    }
    if (hsl.l < 0.28) return "glass_dark";
    if (hsl.l >= 0.87) {
      if (hsl.s < 0.12) return "limestone";
      if (hsl.h <= 48 && hsl.s > 0.45) return "brick_buff";
      return "travertine";
    }
    if (hsl.s < 0.11) {
      if (hsl.l >= 0.83) return "limestone";
      if (hsl.l >= 0.56) return hsl.h >= 120 && hsl.h <= 270 ? "brick_gray" : "concrete_mid";
      return "concrete_mid";
    }
    if (hsl.h <= 22 || hsl.h >= 340) return hsl.l < 0.38 ? "brownstone" : "brick_red";
    if (hsl.h <= 58) {
      if (hsl.l < 0.48) return "brownstone";
      if (hsl.l >= 0.78 && hsl.s > 0.3) return "brick_buff";
      return hsl.s < 0.2 ? "concrete_mid" : "brick_buff";
    }
    if (hsl.h <= 80) return hsl.l > 0.78 ? "travertine" : "concrete_mid";
    return "concrete_mid";
  }

  if (totalH > 90) {
    return pickWeighted(r, [
      ["glass_blue", 0.28],
      ["glass_silver", 0.22],
      ["glass_dark", 0.18],
      ["limestone", 0.18],
      ["brick_buff", 0.14],
    ]);
  }
  if (totalH >= 25) {
    return pickWeighted(r, [
      ["brick_buff", 0.28],
      ["brick_red", 0.24],
      ["limestone", 0.18],
      ["concrete_mid", 0.18],
      ["brick_gray", 0.12],
    ]);
  }
  return pickWeighted(r, [
    ["brick_red", 0.34],
    ["brownstone", 0.28],
    ["brick_buff", 0.22],
    ["concrete_mid", 0.16],
  ]);
}

type GeomAccum = {
  pos: number[];
  norm: number[];
  uv: number[];
  idx: number[];
};

const makeAccum = (): GeomAccum => ({ pos: [], norm: [], uv: [], idx: [] });

function cleanPolygon(raw: XZ[]): XZ[] {
  const out: XZ[] = [];
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) >= 0.04) out.push(p);
  }
  if (out.length > 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(last[0] - first[0], last[1] - first[1]) < 0.04) out.pop();
  }
  return out;
}

function signedAreaXZ(pts: XZ[]): number {
  let twice = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    twice += x1 * z2 - x2 * z1;
  }
  return twice * 0.5;
}

/**
 * Extrudes a closed XZ footprint from `base` to `top` with outward-facing FrontSide normals
 * and world-space metric UVs. Stacked `building:part`s align vertically via `minHeight`.
 */
function appendBuildingGeometry(
  wallBuf: GeomAccum,
  roofBuf: GeomAccum,
  rawPts: XZ[],
  base: number,
  top: number,
  minHeight: number,
  uvScaleU: number,
  uvScaleV: number,
  uOffset: number,
  normalOffset = 0,
): number {
  const pts = cleanPolygon(rawPts);
  const n = pts.length;
  const h = top - base;
  if (n < 3 || h <= 0.05) return 0;

  const area = signedAreaXZ(pts);
  const absArea = Math.abs(area);
  if (absArea < 0.5) return 0;

  // Orient polygon so signed area < 0 (CCW viewed from +Y):
  // edge a -> b runs left-to-right when viewed from outside, and outward normal is (-uz, 0, ux).
  const ordered = area > 0 ? [...pts].reverse() : pts;
  const v0 = minHeight * uvScaleV;
  const v1 = (minHeight + h) * uvScaleV;

  let uCursor = uOffset;
  for (let i = 0; i < n; i++) {
    const [x1, z1] = ordered[i];
    const [x2, z2] = ordered[(i + 1) % n];
    const dx = x2 - x1;
    const dz = z2 - z1;
    const len = Math.hypot(dx, dz);
    if (len < 0.05) continue;

    const nx = -dz / len;
    const nz = dx / len;
    const ox = nx * normalOffset;
    const oz = nz * normalOffset;
    const u0 = uCursor * uvScaleU;
    uCursor += len;
    const u1 = uCursor * uvScaleU;

    const vi = wallBuf.pos.length / 3;
    wallBuf.pos.push(x1 + ox, base, z1 + oz, x2 + ox, base, z2 + oz, x2 + ox, top, z2 + oz, x1 + ox, top, z1 + oz);
    wallBuf.norm.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
    wallBuf.uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
    wallBuf.idx.push(vi, vi + 1, vi + 2, vi, vi + 2, vi + 3);
  }

  // Roof cap at `top` with guaranteed +Y upward triangle winding
  const contour = ordered.map(([x, z]) => new THREE.Vector2(x, -z));
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  if (tris.length > 0) {
    const rBase = roofBuf.pos.length / 3;
    for (let i = 0; i < n; i++) {
      const [x, z] = ordered[i];
      roofBuf.pos.push(x, top, z);
      roofBuf.norm.push(0, 1, 0);
      roofBuf.uv.push(x * 0.125, z * 0.125);
    }
    for (let i = 0; i < tris.length; i++) {
      const [ia, ib, ic] = tris[i];
      const a = ordered[ia];
      const b = ordered[ib];
      const c = ordered[ic];
      const ny = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
      if (ny >= 0) roofBuf.idx.push(rBase + ia, rBase + ib, rBase + ic);
      else roofBuf.idx.push(rBase + ia, rBase + ic, rBase + ib);
    }
  }

  return absArea;
}

function finalizeGeometry(buf: GeomAccum): THREE.BufferGeometry | null {
  if (buf.idx.length === 0) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(buf.pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(buf.norm, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(buf.uv, 2));
  const vertCount = buf.pos.length / 3;
  const indexArr = vertCount > 65535 ? new Uint32Array(buf.idx) : new Uint16Array(buf.idx);
  g.setIndex(new THREE.BufferAttribute(indexArr, 1));
  g.computeBoundingSphere();
  return g;
}

type BakedCity = {
  wallGeoms: { id: BucketId; geom: THREE.BufferGeometry }[];
  roofGeoms: { id: RoofBucketId; geom: THREE.BufferGeometry }[];
  pentMatrices: THREE.Matrix4[];
  stiltMatrices: THREE.Matrix4[];
  barrelMatrices: THREE.Matrix4[];
  coneMatrices: THREE.Matrix4[];
  colliders: StaticShape[];
  allGeoms: THREE.BufferGeometry[];
};

function bakeCity(campus: Campus): BakedCity {
  const wallBufs = {} as Record<BucketId, GeomAccum>;
  for (const id of BUCKET_IDS) wallBufs[id] = makeAccum();
  const roofBufs: Record<RoofBucketId, GeomAccum> = {
    roof_dark: makeAccum(),
    roof_light: makeAccum(),
  };

  type FootprintMeta = {
    b: BuildingData;
    bucket: BucketId;
    area: number;
    radius: number;
  };

  const metas: FootprintMeta[] = [];
  const colliders: StaticShape[] = [];

  for (const b of campus.buildings) {
    if (OMIT_BUILDING_IDS.has(b.id)) continue;
    const h = b.top - b.base;
    if (h <= 0.05 || !b.pts || b.pts.length < 3) continue;
    const minH = b.minHeight ?? 0;
    // Footprint walls, not the oriented box: many Manhattan lots are angled or
    // concave, and the OBB spilled across the roadway and blocked walking,
    // cycling, and driving.
    if (minH < 3.0 && b.pts.length >= 3) {
      colliders.push({
        type: "prism",
        pts: b.pts,
        y0: b.base - 1.4,
        y1: Math.max(b.top, b.base + 2.6),
      });
    }
    if (MANHATTAN_CUSTOM_KINDS.has(b.kind)) continue;

    const bucket = pickBucket(b);
    const spec = BUCKET_SPECS[bucket];
    const uOffset = hashId(b.id) * 48;

    const area = appendBuildingGeometry(
      wallBufs[bucket],
      roofBufs[spec.roof],
      b.pts,
      b.base,
      b.top,
      minH,
      1 / spec.tileW,
      1 / spec.tileH,
      uOffset,
      b.isPart ? (hashId(b.id) - 0.5) * 0.18 : 0,
    );

    if (area > 0) {
      metas.push({
        b,
        bucket,
        area,
        radius: Math.hypot(b.obb.length, b.obb.width) * 0.52,
      });
    }
  }

  // Helper to ensure rooftop details sit on exposed roofs (not buried under a taller setback).
  const isCoveredByTaller = (self: BuildingData, x: number, z: number, top: number) => {
    for (let i = 0; i < metas.length; i++) {
      const m = metas[i];
      if (m.b === self || m.b.top <= top + 1.5 || m.b.base > top + 8) continue;
      const dx = x - m.b.obb.x;
      const dz = z - m.b.obb.z;
      if (dx * dx + dz * dz > m.radius * m.radius) continue;
      if (pointInPolygon(x, z, m.b.pts)) return true;
    }
    return false;
  };

  const pentMatrices: THREE.Matrix4[] = [];
  const stiltMatrices: THREE.Matrix4[] = [];
  const barrelMatrices: THREE.Matrix4[] = [];
  const coneMatrices: THREE.Matrix4[] = [];

  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const one = new THREE.Vector3(1, 1, 1);

  for (const m of metas) {
    const { b, bucket, area } = m;
    const o = b.obb;
    const h = b.top - b.base;
    const r1 = hashId(`${b.id}|roof`);
    const r2 = hashId(`${b.id}|wt`);
    const spec = BUCKET_SPECS[bucket];

    let hasPent = false;
    let pw = 0;
    let pl = 0;

    if (h >= 18 && area >= 220 && o.width >= 8 && o.length >= 8) {
      if (pointInPolygon(o.x, o.z, b.pts) && !isCoveredByTaller(b, o.x, o.z, b.top)) {
        pw = Math.min(14, o.width * 0.38);
        pl = Math.min(14, o.length * 0.38);
        const ph = 2.8 + r1 * 1.7;
        quat.setFromAxisAngle(up, -o.angle);
        pos.set(o.x, b.top + ph * 0.5, o.z);
        scale.set(pl, ph, pw);
        pentMatrices.push(new THREE.Matrix4().compose(pos, quat, scale));
        hasPent = true;
      }
    }

    if (spec.waterTowerEligible && h >= 20 && h <= 75 && area >= 250 && r2 < 0.35 && o.width >= 10 && o.length >= 10) {
      const cosA = Math.cos(o.angle);
      const sinA = Math.sin(o.angle);
      const sx = r1 < 0.5 ? 1 : -1;
      const sz = hashId(`${b.id}|wts`) < 0.5 ? 1 : -1;
      const offL = sx * Math.min(o.length * 0.5 - 2.6, Math.max(pl * 0.5 + 2.2, o.length * 0.26));
      const offW = sz * Math.min(o.width * 0.5 - 2.6, Math.max(pw * 0.5 + 2.2, o.width * 0.26));

      const candidates: [number, number][] = hasPent
        ? [
            [offL, offW],
            [-offL, offW],
            [offL, -offW],
          ]
        : [
            [offL, offW],
            [0, 0],
          ];

      for (const [lx, lz] of candidates) {
        if (hasPent && Math.abs(lx) < pl * 0.5 + 1.8 && Math.abs(lz) < pw * 0.5 + 1.8) continue;
        const wx = o.x + cosA * lx - sinA * lz;
        const wz = o.z + sinA * lx + cosA * lz;
        if (!pointInPolygon(wx, wz, b.pts) || isCoveredByTaller(b, wx, wz, b.top)) continue;
        quat.setFromAxisAngle(up, -o.angle);
        pos.set(wx, b.top + 1.25, wz);
        stiltMatrices.push(new THREE.Matrix4().compose(pos, quat, one));
        pos.set(wx, b.top + 2.5 + 1.55, wz);
        barrelMatrices.push(new THREE.Matrix4().compose(pos, quat, one));
        pos.set(wx, b.top + 5.6 + 0.675, wz);
        coneMatrices.push(new THREE.Matrix4().compose(pos, quat, one));
        break;
      }
    }
  }

  const wallGeoms: { id: BucketId; geom: THREE.BufferGeometry }[] = [];
  const roofGeoms: { id: RoofBucketId; geom: THREE.BufferGeometry }[] = [];
  const allGeoms: THREE.BufferGeometry[] = [];

  for (const id of BUCKET_IDS) {
    const geom = finalizeGeometry(wallBufs[id]);
    if (geom) {
      wallGeoms.push({ id, geom });
      allGeoms.push(geom);
    }
  }
  for (const id of ["roof_dark", "roof_light"] as const) {
    const geom = finalizeGeometry(roofBufs[id]);
    if (geom) {
      roofGeoms.push({ id, geom });
      allGeoms.push(geom);
    }
  }

  return {
    wallGeoms,
    roofGeoms,
    pentMatrices,
    stiltMatrices,
    barrelMatrices,
    coneMatrices,
    colliders,
    allGeoms,
  };
}

function StaticInstanced({
  geometry,
  material,
  matrices,
  castShadow,
  receiveShadow,
}: {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  matrices: THREE.Matrix4[];
  castShadow: boolean;
  receiveShadow: boolean;
}) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh || matrices.length === 0) return;
    for (let i = 0; i < matrices.length; i++) mesh.setMatrixAt(i, matrices[i]);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [matrices]);

  if (matrices.length === 0) return null;
  return (
    <instancedMesh
      ref={ref}
      args={[geometry, material, matrices.length]}
      castShadow={castShadow}
      receiveShadow={receiveShadow}
    />
  );
}

/**
 * Batched procedural 3D architecture renderer for Manhattan's context buildings and
 * stacked `building:part` setbacks (~10 facade buckets + 2 roof buckets + instanced rooftop details).
 */
export function ManhattanCity({ campus, shadows }: { campus: Campus; shadows: boolean }) {
  const gradMinY = Math.round(campus.spawn.y) - 8;
  const gradMaxY = gradMinY + 20;

  const assets = useMemo(() => createManhattanAssets(gradMinY, gradMaxY), [gradMinY, gradMaxY]);
  const baked = useMemo(() => bakeCity(campus), [campus]);

  const assetsRef = useRef<ManhattanAssets>(assets);
  const lastNightRef = useRef(-1);

  useLayoutEffect(() => {
    assetsRef.current = assets;
    lastNightRef.current = -1;
  }, [assets]);

  useEffect(() => {
    return () => {
      disposeManhattanAssets(assets);
    };
  }, [assets]);

  useEffect(() => {
    return () => {
      for (const g of baked.allGeoms) g.dispose();
    };
  }, [baked]);

  useFrame(() => {
    const nf = live.nightFactor;
    if (Math.abs(nf - lastNightRef.current) < 0.001) return;
    lastNightRef.current = nf;
    const wallMats = assetsRef.current.wallMats;
    const active = nf >= 0.001;
    for (let i = 0; i < BUCKET_IDS.length; i++) {
      const id = BUCKET_IDS[i];
      wallMats[id].emissiveIntensity = active ? nf * (BUCKET_SPECS[id].isGlass ? 1.15 : 0.95) : 0;
    }
  });

  return (
    <group name="manhattan-city">
      {baked.wallGeoms.map(({ id, geom }) => (
        <mesh
          key={id}
          geometry={geom}
          material={assets.wallMats[id]}
          castShadow={shadows}
          receiveShadow
        />
      ))}
      {baked.roofGeoms.map(({ id, geom }) => (
        <mesh
          key={id}
          geometry={geom}
          material={assets.roofMats[id]}
          castShadow={shadows}
          receiveShadow
        />
      ))}
      <StaticInstanced
        geometry={assets.pentGeom}
        material={assets.pentMat}
        matrices={baked.pentMatrices}
        castShadow={shadows}
        receiveShadow
      />
      <StaticInstanced
        geometry={assets.stiltGeom}
        material={assets.stiltMat}
        matrices={baked.stiltMatrices}
        castShadow={shadows}
        receiveShadow={false}
      />
      <StaticInstanced
        geometry={assets.barrelGeom}
        material={assets.barrelMat}
        matrices={baked.barrelMatrices}
        castShadow={shadows}
        receiveShadow
      />
      <StaticInstanced
        geometry={assets.coneGeom}
        material={assets.coneMat}
        matrices={baked.coneMatrices}
        castShadow={shadows}
        receiveShadow={false}
      />
      <StaticShapes shapes={baked.colliders} />
    </group>
  );
}
