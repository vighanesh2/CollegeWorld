"use client";

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { edgeFacing, edgesFacing, onEdge, polygonEdges, type BuildingEdge } from "@/lib/game/building-geom";
import { pointInPolygon, type BuildingData, type Campus, type XZ } from "@/lib/game/campus-data";
import { applyLookToMaterial } from "@/lib/game/look-uniforms";
import { StaticShapes, type StaticShape } from "@/lib/game/static-colliders";
import { live } from "@/lib/store/game-store";

/* ---------------- Deterministic geometry & placement helpers ---------------- */

function findBuilding(
  campus: Campus,
  id: string,
  fallbackKind: BuildingData["kind"] | null,
  fallbackXZ: XZ,
  maxDist = 25,
): BuildingData | null {
  const byId = campus.buildings.find((b) => b.id === id);
  if (byId) return byId;

  if (fallbackKind) {
    let best: BuildingData | null = null;
    let bestD = maxDist;
    for (const b of campus.buildings) {
      if (b.kind !== fallbackKind) continue;
      const d = Math.hypot(b.obb.x - fallbackXZ[0], b.obb.z - fallbackXZ[1]);
      if (d < bestD) {
        best = b;
        bestD = d;
      }
    }
    if (best) return best;
  }

  let best: BuildingData | null = null;
  let bestD = maxDist;
  for (const b of campus.buildings) {
    if ((b.minHeight ?? 0) >= 2) continue;
    const d = Math.hypot(b.obb.x - fallbackXZ[0], b.obb.z - fallbackXZ[1]);
    if (d < bestD) {
      best = b;
      bestD = d;
    }
  }
  return best;
}

/** Shift along `edge.right` toward `targetXZ`, clamped so `width` fits inside `edge.len`. */
function shiftToward(edge: BuildingEdge, targetXZ: XZ, width: number, margin = 0.6): number {
  const maxS = Math.max(0, edge.len * 0.5 - width * 0.5 - margin);
  const raw = (targetXZ[0] - edge.mid[0]) * edge.right[0] + (targetXZ[1] - edge.mid[1]) * edge.right[1];
  return Math.max(-maxS, Math.min(maxS, raw));
}

/** Minimum terrain height across a storefront span so its kickplate never floats on a slope. */
function groundY(campus: Campus, edge: BuildingEdge, s: number, width: number): number {
  const hw = width * 0.45;
  const p0 = onEdge(edge, s - hw, 0, 0.25);
  const p1 = onEdge(edge, s, 0, 0.25);
  const p2 = onEdge(edge, s + hw, 0, 0.25);
  return Math.min(campus.heightAt(p0[0], p0[2]), campus.heightAt(p1[0], p1[2]), campus.heightAt(p2[0], p2[2]));
}

/** Closest point & signed clearance from `(px, pz)` to segment `a -> b`. */
function closestOnSeg(px: number, pz: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const t = l2 > 1e-6 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
  const cx = ax + t * dx;
  const cz = az + t * dz;
  return { cx, cz, dist: Math.hypot(px - cx, pz - cz) };
}

function insideAnyBuilding(x: number, z: number, buildings: BuildingData[]): BuildingData | null {
  for (const b of buildings) {
    if ((b.minHeight ?? 0) >= 3) continue;
    const r = Math.max(b.obb.length, b.obb.width) * 0.65 + 1.5;
    if (Math.abs(x - b.obb.x) > r || Math.abs(z - b.obb.z) > r) continue;
    if (pointInPolygon(x, z, b.pts)) return b;
  }
  return null;
}

/** Keep halal carts clear of building footprints, drivable roadbeds, and subway entrances. */
function resolveCartPosition(campus: Campus, startX: number, startZ: number, rotY: number): [number, number] {
  let x = startX;
  let z = startZ;

  // Preferred outward facing unit vector from the cart's serving side (local +Z)
  const faceX = Math.sin(rotY);
  const faceZ = Math.cos(rotY);
  // Sidewalk-back direction (away from the street the cart faces)
  const backX = -faceX;
  const backZ = -faceZ;

  const drivable = campus.roads.filter((r) => r.kind === "road");
  const subways = campus.props?.subways ?? [];

  for (let iter = 0; iter < 6; iter++) {
    let moved = false;

    // 1. Push out of any building footprint (2-4 m outward)
    const hitB = insideAnyBuilding(x, z, campus.buildings);
    if (hitB) {
      let dx = x - hitB.obb.x;
      let dz = z - hitB.obb.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.05) {
        dx = faceX;
        dz = faceZ;
      } else {
        dx /= len;
        dz /= len;
      }
      x += dx * 2.4;
      z += dz * 2.4;
      moved = true;
    }

    // 2. Push off drivable road centerlines onto the nearest safe sidewalk
    let worstClear = Infinity;
    let pushX = 0;
    let pushZ = 0;
    const minClear = 1.15;
    for (const r of drivable) {
      const halfW = r.w * 0.5;
      for (let i = 0; i < r.pts.length - 1; i++) {
        const { cx, cz, dist } = closestOnSeg(x, z, r.pts[i][0], r.pts[i][1], r.pts[i + 1][0], r.pts[i + 1][1]);
        const clear = dist - halfW;
        if (clear < worstClear) {
          worstClear = clear;
          const dx = x - cx;
          const dz = z - cz;
          const d = Math.hypot(dx, dz);
          if (d > 0.05) {
            pushX = dx / d;
            pushZ = dz / d;
          } else {
            pushX = backX;
            pushZ = backZ;
          }
          // When a point sits near a road centerline, push onto the intended sidewalk behind the cart
          if (d < halfW * 0.65 && pushX * backX + pushZ * backZ < 0.2) {
            pushX = backX;
            pushZ = backZ;
          }
        }
      }
    }
    if (worstClear < minClear) {
      const need = minClear - worstClear;
      const tx = x + pushX * need;
      const tz = z + pushZ * need;
      if (!insideAnyBuilding(tx, tz, campus.buildings)) {
        x = tx;
        z = tz;
      } else {
        x += backX * need;
        z += backZ * need;
      }
      moved = true;
    }

    // 3. Keep clear of subway entrances
    for (const [sx, sz] of subways) {
      const dx = x - sx;
      const dz = z - sz;
      const d = Math.hypot(dx, dz);
      if (d < 3.2) {
        const ux = d > 0.05 ? dx / d : backX;
        const uz = d > 0.05 ? dz / d : backZ;
        x = sx + ux * 3.4;
        z = sz + uz * 3.4;
        moved = true;
      }
    }

    if (!moved) break;
  }

  return [x, z];
}

/* ---------------- Procedural Canvas Textures (ZERO text / logos) ---------------- */

function makeStripedAwningTexture(colorA: string, colorB: string, trimColor: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext("2d");
  if (ctx) {
    const stripes = 8;
    const sw = c.width / stripes;
    for (let i = 0; i < stripes; i++) {
      ctx.fillStyle = i % 2 === 0 ? colorA : colorB;
      ctx.fillRect(i * sw, 0, sw, c.height);
    }
    // Subtle fabric weave shading
    ctx.fillStyle = "rgba(0,0,0,0.06)";
    for (let y = 0; y < c.height; y += 6) {
      ctx.fillRect(0, y, c.width, 1);
    }
    // Crisp lower trim stripe
    ctx.fillStyle = trimColor;
    ctx.fillRect(0, c.height - 14, c.width, 8);
    ctx.fillStyle = colorA;
    ctx.fillRect(0, c.height - 6, c.width, 6);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function makeUmbrellaTexture(colorA: string, colorB: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext("2d");
  if (ctx) {
    // 8 vertical bands map onto ConeGeometry(r, h, 8) as 8 crisp alternating wedges
    const wedges = 8;
    const ww = c.width / wedges;
    for (let i = 0; i < wedges; i++) {
      ctx.fillStyle = i % 2 === 0 ? colorA : colorB;
      ctx.fillRect(i * ww, 0, ww, c.height);
      // Subtle seam crease
      ctx.fillStyle = "rgba(0,0,0,0.16)";
      ctx.fillRect(i * ww, 0, 2, c.height);
    }
    // Clean bottom fringe / scalloped trim accent (no text)
    ctx.fillStyle = "#f4f1ea";
    ctx.fillRect(0, c.height - 14, c.width, 5);
    for (let i = 0; i < wedges; i++) {
      ctx.fillStyle = i % 2 === 0 ? colorB : colorA;
      ctx.fillRect(i * ww, c.height - 9, ww, 9);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function makeMenuBoardTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext("2d");
  if (ctx) {
    // Warm cream/yellow backlit fascia background
    ctx.fillStyle = "#fff5d6";
    ctx.fillRect(0, 0, c.width, c.height);
    // Bold crimson header bar & bottom accent bar (pure geometric, zero text)
    ctx.fillStyle = "#c81e1e";
    ctx.fillRect(0, 0, c.width, 13);
    ctx.fillStyle = "#d97706";
    ctx.fillRect(0, c.height - 8, c.width, 8);
    // Colorful geometric dish-tile blocks & abstract bar accents
    const palette = ["#f59e0b", "#b91c1c", "#16a34a", "#ea580c", "#ca8a04", "#dc2626"];
    const cols = 6;
    const pad = 6;
    const tileW = (c.width - pad * (cols + 1)) / cols;
    for (let i = 0; i < cols; i++) {
      const x = pad + i * (tileW + pad);
      ctx.fillStyle = palette[i % palette.length];
      ctx.fillRect(x, 18, tileW, 20);
      // Tiny abstract light highlight circle/bar inside each dish tile
      ctx.fillStyle = "#fef3c7";
      ctx.fillRect(x + 4, 24, tileW - 8, 5);
      // Abstract price/row stripe below (no lettering)
      ctx.fillStyle = i % 2 === 0 ? "#991b1b" : "#1f2937";
      ctx.fillRect(x + 2, 43, tileW - 4, 4);
      ctx.fillStyle = "#b45309";
      ctx.fillRect(x + 6, 49, tileW - 12, 3);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/* ---------------- Storefront specification ---------------- */

type InteriorStyle = "retail" | "deli" | "cafe" | "bank" | "bankEmerald" | "furniture";
type AwningStyle = "canopy" | "striped" | "solid";

type StorefrontPlacement = {
  key: string;
  position: [number, number, number];
  rotY: number;
  width: number;
  height: number;
  frameColor: string;
  kickplateColor: string;
  fasciaColor: string;
  trimColor: string;
  accentStripeColor?: string;
  awningStyle: AwningStyle;
  awningColor: string;
  awningDepth: number;
  interiorStyle: InteriorStyle;
  doorCount: 0 | 1 | 2;
  hasMidTransom: boolean;
  hasProduceStand?: boolean;
};

/* ---------------- Shared material/geometry pool ---------------- */

type GlowEntry = {
  mat: THREE.MeshStandardMaterial;
  day: number;
  night: number;
};

function makeLookMat(
  params: THREE.MeshStandardMaterialParameters,
  lookOpts?: Parameters<typeof applyLookToMaterial>[1],
): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial(params);
  applyLookToMaterial(m, lookOpts ?? { bounce: 0.65, gradMinY: -2, gradMaxY: 12, gradDark: 0.1 });
  return m;
}

function createSharedAssets() {
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  const glows: GlowEntry[] = [];

  const trackG = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackM = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };
  const trackT = <T extends THREE.Texture>(t: T): T => {
    textures.push(t);
    return t;
  };
  const trackGlow = (mat: THREE.MeshStandardMaterial, day: number, night: number) => {
    glows.push({ mat, day, night });
    return mat;
  };

  // Shared unit primitives
  const box = trackG(new THREE.BoxGeometry(1, 1, 1));
  const cyl = trackG(new THREE.CylinderGeometry(1, 1, 1, 12));
  const cone = trackG(new THREE.ConeGeometry(1, 1, 8));
  const sphere = trackG(new THREE.SphereGeometry(1, 10, 8));
  const wheelGeo = trackG(new THREE.CylinderGeometry(0.24, 0.24, 0.12, 14));
  wheelGeo.rotateX(Math.PI / 2);
  const rimGeo = trackG(new THREE.CylinderGeometry(0.13, 0.13, 0.135, 10));
  rimGeo.rotateX(Math.PI / 2);
  const umbrellaGeo = trackG(new THREE.ConeGeometry(1.48, 0.42, 8, 1, true));
  const steamGeo = trackG(new THREE.SphereGeometry(0.14, 8, 6));

  // Procedural textures
  const deliAwningTex = trackT(makeStripedAwningTexture("#1b4d31", "#e2d7c0", "#d4a942"));
  deliAwningTex.repeat.set(3.5, 1);
  const deliAwningShortTex = trackT(makeStripedAwningTexture("#1b4d31", "#e2d7c0", "#d4a942"));
  deliAwningShortTex.repeat.set(2, 1);

  const umbYellowRed = trackT(makeUmbrellaTexture("#facc15", "#dc2626"));
  const umbYellowBlue = trackT(makeUmbrellaTexture("#facc15", "#1d4ed8"));
  const umbOrangeWhite = trackT(makeUmbrellaTexture("#f97316", "#f8fafc"));
  const menuTex = trackT(makeMenuBoardTexture());

  // Color-keyed storefront opaque material cache
  const solidCache = new Map<string, THREE.MeshStandardMaterial>();
  const solid = (hex: string, roughness = 0.72, metalness = 0.08) => {
    const key = `${hex}|${roughness}|${metalness}`;
    const hit = solidCache.get(key);
    if (hit) return hit;
    const m = trackM(makeLookMat({ color: hex, roughness, metalness }));
    solidCache.set(key, m);
    return m;
  };

  // Storefront glass & hardware
  const storeGlass = trackM(
    makeLookMat(
      {
        color: "#b8d0e0",
        roughness: 0.08,
        metalness: 0.45,
        transparent: true,
        opacity: 0.26,
        depthWrite: false,
      },
      { isGlass: true, glassGlow: false, bounce: 0.2 },
    ),
  );
  const steel = trackM(makeLookMat({ color: "#c2c7cc", roughness: 0.24, metalness: 0.78 }));
  const chrome = trackM(makeLookMat({ color: "#e2e6ea", roughness: 0.16, metalness: 0.88 }));
  const darkSkirt = trackM(makeLookMat({ color: "#22262b", roughness: 0.65, metalness: 0.25 }));
  const rubber = trackM(makeLookMat({ color: "#191b1f", roughness: 0.92, metalness: 0.02 }));
  const woodCrate = trackM(makeLookMat({ color: "#9c6b3b", roughness: 0.86, metalness: 0 }));
  const oak = trackM(makeLookMat({ color: "#b88a58", roughness: 0.7, metalness: 0.02 }));
  const flowerBucket = trackM(makeLookMat({ color: "#173c28", roughness: 0.62, metalness: 0.08 }));

  // Striped awning materials
  const deliAwningMat = trackM(
    makeLookMat({ map: deliAwningTex, roughness: 0.85, metalness: 0, side: THREE.DoubleSide }),
  );
  const deliAwningShortMat = trackM(
    makeLookMat({ map: deliAwningShortTex, roughness: 0.85, metalness: 0, side: THREE.DoubleSide }),
  );

  // Interior glow backing materials (brighten at dusk/night in useFrame)
  const glowWarm = trackGlow(
    trackM(
      makeLookMat({
        color: "#f6ddb2",
        emissive: "#ffbe6b",
        emissiveIntensity: 0.28,
        roughness: 0.85,
      }),
    ),
    0.28,
    1.25,
  );
  const glowRetail = trackGlow(
    trackM(
      makeLookMat({
        color: "#f5f4f0",
        emissive: "#fff8ec",
        emissiveIntensity: 0.34,
        roughness: 0.78,
      }),
    ),
    0.34,
    1.35,
  );
  const glowCool = trackGlow(
    trackM(
      makeLookMat({
        color: "#ddebf7",
        emissive: "#c7e2ff",
        emissiveIntensity: 0.3,
        roughness: 0.8,
      }),
    ),
    0.3,
    1.2,
  );
  const glowEmerald = trackGlow(
    trackM(
      makeLookMat({
        color: "#e2f5e8",
        emissive: "#b9f2cb",
        emissiveIntensity: 0.3,
        roughness: 0.8,
      }),
    ),
    0.3,
    1.15,
  );
  const ledStrip = trackGlow(
    trackM(
      new THREE.MeshStandardMaterial({
        color: "#ffffff",
        emissive: "#fffaf0",
        emissiveIntensity: 0.75,
        roughness: 0.3,
      }),
    ),
    0.75,
    1.85,
  );
  const ledWarm = trackGlow(
    trackM(
      new THREE.MeshStandardMaterial({
        color: "#fff0c8",
        emissive: "#ffc966",
        emissiveIntensity: 0.65,
        roughness: 0.3,
      }),
    ),
    0.65,
    1.75,
  );
  const atmScreen = trackGlow(
    trackM(
      new THREE.MeshStandardMaterial({
        color: "#7dd3fc",
        emissive: "#38bdf8",
        emissiveIntensity: 0.6,
        roughness: 0.25,
      }),
    ),
    0.6,
    1.5,
  );
  const atmScreenGreen = trackGlow(
    trackM(
      new THREE.MeshStandardMaterial({
        color: "#86efac",
        emissive: "#22c55e",
        emissiveIntensity: 0.6,
        roughness: 0.25,
      }),
    ),
    0.6,
    1.5,
  );

  // Halal cart specific materials
  const sneezeGuard = trackM(
    makeLookMat(
      {
        color: "#dbeafe",
        roughness: 0.1,
        metalness: 0.25,
        transparent: true,
        opacity: 0.32,
        depthWrite: false,
      },
      { isGlass: true, glassGlow: false, bounce: 0.1 },
    ),
  );
  const cartInteriorGlow = trackGlow(
    trackM(
      makeLookMat({
        color: "#ffe7b3",
        emissive: "#ffbd59",
        emissiveIntensity: 0.42,
        roughness: 0.6,
      }),
    ),
    0.42,
    1.65,
  );
  const menuMat = trackGlow(
    trackM(
      makeLookMat({
        map: menuTex,
        emissiveMap: menuTex,
        emissive: "#fff4d6",
        emissiveIntensity: 0.45,
        roughness: 0.35,
      }),
    ),
    0.45,
    1.45,
  );
  const umbMats = {
    yr: trackM(makeLookMat({ map: umbYellowRed, roughness: 0.78, side: THREE.DoubleSide })),
    yb: trackM(makeLookMat({ map: umbYellowBlue, roughness: 0.78, side: THREE.DoubleSide })),
    ow: trackM(makeLookMat({ map: umbOrangeWhite, roughness: 0.78, side: THREE.DoubleSide })),
  };
  const steamMat = trackM(
    new THREE.MeshBasicMaterial({
      color: "#fff8ee",
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    }),
  );

  return {
    geometries,
    materials,
    textures,
    glows,
    box,
    cyl,
    cone,
    sphere,
    wheelGeo,
    rimGeo,
    umbrellaGeo,
    steamGeo,
    solid,
    storeGlass,
    steel,
    chrome,
    darkSkirt,
    rubber,
    woodCrate,
    oak,
    flowerBucket,
    deliAwningMat,
    deliAwningShortMat,
    glowWarm,
    glowRetail,
    glowCool,
    glowEmerald,
    ledStrip,
    ledWarm,
    atmScreen,
    atmScreenGreen,
    sneezeGuard,
    cartInteriorGlow,
    menuMat,
    umbMats,
    steamMat,
  };
}

type SharedAssets = ReturnType<typeof createSharedAssets>;

/* ---------------- Reusable 3D Storefront Assembly ---------------- */

function Storefront({ spec, assets, shadows }: { spec: StorefrontPlacement; assets: SharedAssets; shadows: boolean }) {
  const { width, height } = spec;
  const fasciaH = height >= 6 ? 1.32 : height >= 5 ? 1.05 : 0.92;
  const kickH = 0.42;
  const sink = 0.25;
  const glassBottom = kickH;
  const glassTop = height - fasciaH;
  const glassH = Math.max(1.8, glassTop - glassBottom);
  const frameDepth = 0.44;
  const glassZ = 0.36;

  const frameMat = assets.solid(spec.frameColor, 0.48, 0.38);
  const kickMat = assets.solid(spec.kickplateColor, 0.62, 0.12);
  const fasciaMat = assets.solid(spec.fasciaColor, 0.58, 0.1);
  const trimMat = assets.solid(spec.trimColor, 0.42, 0.25);
  const accentMat = spec.accentStripeColor ? assets.solid(spec.accentStripeColor, 0.5, 0.12) : null;
  const awningMat =
    spec.awningStyle === "striped"
      ? width > 11
        ? assets.deliAwningMat
        : assets.deliAwningShortMat
      : assets.solid(spec.awningColor, 0.72, 0.1);

  const backGlowMat =
    spec.interiorStyle === "retail"
      ? assets.glowRetail
      : spec.interiorStyle === "bank"
        ? assets.glowCool
        : spec.interiorStyle === "bankEmerald"
          ? assets.glowEmerald
          : assets.glowWarm;

  // Bay & mullion layout
  const bayCount = Math.max(3, Math.round(width / 2.2));
  const bayW = (width - 0.36) / bayCount;
  const mullionXs: number[] = [];
  for (let i = 1; i < bayCount; i++) {
    mullionXs.push(-width * 0.5 + 0.18 + i * bayW);
  }

  // Door centers (aligned cleanly away from outer edges)
  const doorCenters: number[] =
    spec.doorCount === 2
      ? [-width * 0.24, width * 0.24]
      : spec.doorCount === 1
        ? [spec.hasProduceStand ? width * 0.28 : 0]
        : [];
  const doorW = Math.min(1.95, bayW * 0.92);
  const doorH = Math.min(2.45, glassH - 0.3);

  const isNearDoor = (x: number, pad = 1.25) => doorCenters.some((dc) => Math.abs(x - dc) < doorW * 0.5 + pad);

  // Interior bay centers (for shelving, counters, sofas, ATMs)
  const interiorBays: number[] = [];
  for (let i = 0; i < bayCount; i++) {
    const cx = -width * 0.5 + 0.18 + (i + 0.5) * bayW;
    if (!isNearDoor(cx, 0.25)) interiorBays.push(cx);
  }

  // Awning pitch
  const awningSlope = spec.awningStyle === "canopy" ? 0 : 0.44;
  const awningY = glassTop + (spec.awningStyle === "canopy" ? 0.08 : -0.02);

  // Produce stand colors (deterministic)
  const produceColors = [
    ["#f97316", "#fb923c", "#ea580c"], // oranges
    ["#22c55e", "#4ade80", "#16a34a"], // greens
    ["#ef4444", "#f87171", "#dc2626"], // red apples/tomatoes
  ];
  const produceYellow = assets.solid("#facc15", 0.58, 0.02);
  const flowerColors = ["#f43f5e", "#facc15", "#a855f7", "#fb7185", "#fde047"];

  return (
    <group position={spec.position} rotation={[0, spec.rotY, 0]}>
      {/* Recessed glowing interior backing wall */}
      <mesh
        geometry={assets.box}
        material={backGlowMat}
        position={[0, glassBottom + glassH * 0.5, 0.02]}
        scale={[width - 0.24, glassH, 0.04]}
      />

      {/* Interior ceiling soffit & glowing light strips */}
      <mesh
        geometry={assets.box}
        material={assets.solid("#e6e4de", 0.85, 0)}
        position={[0, glassTop - 0.04, frameDepth * 0.45]}
        scale={[width - 0.24, 0.06, frameDepth * 0.85]}
      />
      <mesh
        geometry={assets.box}
        material={spec.interiorStyle === "retail" || spec.interiorStyle === "bank" ? assets.ledStrip : assets.ledWarm}
        position={[0, glassTop - 0.09, 0.2]}
        scale={[width - 0.8, 0.045, 0.08]}
      />

      {/* Granite / stone kickplate (sunk slightly so it never floats on slopes) */}
      <mesh
        geometry={assets.box}
        material={kickMat}
        position={[0, (kickH - sink) * 0.5, frameDepth * 0.54]}
        scale={[width + 0.06, kickH + sink, frameDepth + 0.08]}
        castShadow={shadows}
        receiveShadow={shadows}
      />

      {/* Outer anodized frame: left/right pilasters & bottom/top window rails */}
      <mesh
        geometry={assets.box}
        material={frameMat}
        position={[-width * 0.5 + 0.11, height * 0.5, frameDepth * 0.5]}
        scale={[0.22, height + sink * 0.4, frameDepth]}
        castShadow={shadows}
        receiveShadow={shadows}
      />
      <mesh
        geometry={assets.box}
        material={frameMat}
        position={[width * 0.5 - 0.11, height * 0.5, frameDepth * 0.5]}
        scale={[0.22, height + sink * 0.4, frameDepth]}
        castShadow={shadows}
        receiveShadow={shadows}
      />
      <mesh
        geometry={assets.box}
        material={frameMat}
        position={[0, glassBottom + 0.04, glassZ]}
        scale={[width - 0.2, 0.09, 0.14]}
      />
      <mesh
        geometry={assets.box}
        material={frameMat}
        position={[0, glassTop - 0.04, glassZ]}
        scale={[width - 0.2, 0.11, 0.16]}
      />

      {/* Vertical mullions */}
      {mullionXs.map((mx, i) => (
        <mesh
          key={`m-${i}`}
          geometry={assets.box}
          material={frameMat}
          position={[mx, glassBottom + glassH * 0.5, glassZ]}
          scale={[0.085, glassH, 0.14]}
        />
      ))}

      {/* Optional horizontal mid-transom for tall 2-story glass */}
      {spec.hasMidTransom && (
        <mesh
          geometry={assets.box}
          material={frameMat}
          position={[0, glassBottom + glassH * 0.54, glassZ + 0.01]}
          scale={[width - 0.24, 0.12, 0.16]}
        />
      )}

      {/* 3D Interior Silhouettes (visible behind translucent glass) */}
      {spec.interiorStyle === "retail" &&
        interiorBays.map((cx, i) => (
          <group key={`ret-${i}`} position={[cx, glassBottom, 0]}>
            {/* White & crimson retail gondola shelving */}
            <mesh
              geometry={assets.box}
              material={assets.solid("#eceae4", 0.72, 0)}
              position={[0, 1.05, 0.13]}
              scale={[bayW * 0.78, 2.0, 0.14]}
            />
            <mesh
              geometry={assets.box}
              material={assets.solid("#c81014", 0.55, 0.05)}
              position={[0, 1.98, 0.16]}
              scale={[bayW * 0.76, 0.18, 0.16]}
            />
            {[0.55, 1.02, 1.48].map((sy, j) => (
              <mesh
                key={j}
                geometry={assets.box}
                material={assets.solid((i + j) % 2 === 0 ? "#d9383c" : "#d4d4d8", 0.75, 0)}
                position={[0, sy, 0.2]}
                scale={[bayW * 0.68, 0.16, 0.1]}
              />
            ))}
            {/* Upper 2nd-level hanging red geometric light baffle */}
            {glassH > 4.2 && i % 2 === 0 && (
              <mesh
                geometry={assets.box}
                material={assets.solid("#c81014", 0.6, 0.05)}
                position={[0, glassH - 0.65, 0.14]}
                scale={[bayW * 0.7, 0.28, 0.08]}
              />
            )}
          </group>
        ))}

      {spec.interiorStyle === "deli" &&
        interiorBays.map((cx, i) => (
          <group key={`deli-${i}`} position={[cx, glassBottom, 0]}>
            {/* Illuminated lower hot-bar / salad counter */}
            <mesh
              geometry={assets.box}
              material={assets.solid("#264f36", 0.68, 0.08)}
              position={[0, 0.55, 0.2]}
              scale={[bayW * 0.86, 1.05, 0.18]}
            />
            <mesh
              geometry={assets.box}
              material={assets.steel}
              position={[0, 1.1, 0.21]}
              scale={[bayW * 0.88, 0.08, 0.2]}
            />
            {/* Colorful stacked rear deli shelf rows */}
            {[1.45, 1.88, 2.3].map((sy, j) => (
              <group key={j}>
                <mesh
                  geometry={assets.box}
                  material={assets.woodCrate}
                  position={[0, sy, 0.1]}
                  scale={[bayW * 0.82, 0.05, 0.1]}
                />
                <mesh
                  geometry={assets.box}
                  material={assets.solid(
                    ["#d97706", "#b91c1c", "#15803d", "#eab308", "#92400e"][(i + j * 2) % 5],
                    0.65,
                    0,
                  )}
                  position={[-bayW * 0.18, sy + 0.12, 0.11]}
                  scale={[bayW * 0.34, 0.18, 0.08]}
                />
                <mesh
                  geometry={assets.box}
                  material={assets.solid(
                    ["#f59e0b", "#16a34a", "#dc2626", "#ca8a04", "#047857"][(i + j + 1) % 5],
                    0.65,
                    0,
                  )}
                  position={[bayW * 0.2, sy + 0.12, 0.11]}
                  scale={[bayW * 0.3, 0.18, 0.08]}
                />
              </group>
            ))}
            {/* Warm hanging pendant lamp */}
            <mesh
              geometry={assets.cyl}
              material={assets.darkSkirt}
              position={[0, glassH - 0.36, 0.22]}
              scale={[0.015, 0.55, 0.015]}
            />
            <mesh
              geometry={assets.cone}
              material={assets.ledWarm}
              position={[0, glassH - 0.68, 0.22]}
              scale={[0.16, 0.14, 0.16]}
            />
          </group>
        ))}

      {spec.interiorStyle === "cafe" &&
        interiorBays.map((cx, i) => (
          <group key={`cafe-${i}`} position={[cx, glassBottom, 0]}>
            {/* Navy accent wall strip */}
            <mesh
              geometry={assets.box}
              material={assets.solid("#0b3252", 0.72, 0.05)}
              position={[0, glassH * 0.56, 0.05]}
              scale={[bayW * 0.88, 0.55, 0.04]}
            />
            {/* Sleek café lounge table / counter bar */}
            <mesh
              geometry={assets.box}
              material={assets.oak}
              position={[0, 0.78, 0.2]}
              scale={[bayW * (i % 2 === 0 ? 0.72 : 0.45), 0.07, 0.18]}
            />
            <mesh
              geometry={assets.cyl}
              material={assets.darkSkirt}
              position={[0, 0.39, 0.2]}
              scale={[0.04, 0.76, 0.04]}
            />
            {/* Pendant lamp */}
            <mesh
              geometry={assets.sphere}
              material={assets.ledWarm}
              position={[0, glassH - 0.62, 0.22]}
              scale={[0.13, 0.13, 0.13]}
            />
          </group>
        ))}

      {(spec.interiorStyle === "bank" || spec.interiorStyle === "bankEmerald") &&
        interiorBays.map((cx, i) => (
          <group key={`bank-${i}`} position={[cx, glassBottom, 0]}>
            {/* Recessed ATM kiosk monolith */}
            <mesh
              geometry={assets.box}
              material={assets.solid(spec.interiorStyle === "bank" ? "#1e293b" : "#1f3a29", 0.52, 0.25)}
              position={[0, 1.05, 0.13]}
              scale={[bayW * 0.48, 1.95, 0.14]}
            />
            {/* Glowing ATM screen rectangle */}
            <mesh
              geometry={assets.box}
              material={spec.interiorStyle === "bank" ? assets.atmScreen : assets.atmScreenGreen}
              position={[0, 1.38, 0.21]}
              scale={[bayW * 0.28, 0.36, 0.02]}
            />
            {/* Slim stainless keypad shelf */}
            <mesh
              geometry={assets.box}
              material={assets.steel}
              position={[0, 1.08, 0.22]}
              scale={[bayW * 0.32, 0.06, 0.06]}
            />
            {/* Subtle horizontal brand accent band behind ATMs */}
            {i % 2 === 1 && (
              <mesh
                geometry={assets.box}
                material={assets.solid(spec.interiorStyle === "bank" ? "#0e4b8a" : "#128533", 0.55, 0.08)}
                position={[0, 2.38, 0.06]}
                scale={[bayW * 0.85, 0.22, 0.03]}
              />
            )}
          </group>
        ))}

      {spec.interiorStyle === "furniture" &&
        interiorBays.map((cx, i) => (
          <group key={`furn-${i}`} position={[cx, glassBottom, 0]}>
            {/* Warm woven area rug */}
            <mesh
              geometry={assets.box}
              material={assets.solid(i % 2 === 0 ? "#c8b89d" : "#a89882", 0.92, 0)}
              position={[0, 0.04, 0.2]}
              scale={[bayW * 0.82, 0.04, 0.24]}
            />
            {/* Modern low sofa or oak credenza */}
            {i % 2 === 0 ? (
              <group position={[0, 0.06, 0.18]}>
                <mesh
                  geometry={assets.box}
                  material={assets.solid("#7c6f64", 0.88, 0)}
                  position={[0, 0.26, 0]}
                  scale={[bayW * 0.72, 0.32, 0.18]}
                />
                <mesh
                  geometry={assets.box}
                  material={assets.solid("#685d53", 0.88, 0)}
                  position={[0, 0.52, -0.06]}
                  scale={[bayW * 0.72, 0.36, 0.08]}
                />
                <mesh
                  geometry={assets.box}
                  material={assets.solid("#d9a468", 0.82, 0)}
                  position={[-bayW * 0.22, 0.48, 0.02]}
                  scale={[0.24, 0.22, 0.08]}
                />
              </group>
            ) : (
              <group position={[0, 0.06, 0.17]}>
                <mesh
                  geometry={assets.box}
                  material={assets.oak}
                  position={[0, 0.42, 0]}
                  scale={[bayW * 0.68, 0.56, 0.16]}
                />
                {/* Floor / table lamp silhouette */}
                <mesh
                  geometry={assets.cyl}
                  material={assets.solid("#b08d57", 0.35, 0.65)}
                  position={[bayW * 0.2, 1.15, 0.02]}
                  scale={[0.022, 0.95, 0.022]}
                />
                <mesh
                  geometry={assets.cyl}
                  material={assets.ledWarm}
                  position={[bayW * 0.2, 1.66, 0.02]}
                  scale={[0.16, 0.22, 0.16]}
                />
              </group>
            )}
            {/* Upper gallery oak slat panel */}
            <mesh
              geometry={assets.box}
              material={assets.oak}
              position={[0, glassH * 0.66, 0.06]}
              scale={[bayW * 0.78, 0.72, 0.04]}
            />
          </group>
        ))}

      {/* Translucent reflective display glass */}
      <mesh
        geometry={assets.box}
        material={assets.storeGlass}
        position={[0, glassBottom + glassH * 0.5, glassZ]}
        scale={[width - 0.26, glassH - 0.06, 0.025]}
      />

      {/* Double-door entries with brushed-steel vertical pull bars */}
      {doorCenters.map((dc, i) => (
        <group key={`door-${i}`} position={[dc, 0, glassZ + 0.02]}>
          {/* Door outer frame & transom */}
          <mesh
            geometry={assets.box}
            material={frameMat}
            position={[-doorW * 0.5, doorH * 0.5, 0]}
            scale={[0.09, doorH, 0.18]}
          />
          <mesh
            geometry={assets.box}
            material={frameMat}
            position={[doorW * 0.5, doorH * 0.5, 0]}
            scale={[0.09, doorH, 0.18]}
          />
          <mesh
            geometry={assets.box}
            material={frameMat}
            position={[0, doorH, 0]}
            scale={[doorW + 0.1, 0.1, 0.18]}
          />
          {/* Center meeting stile */}
          <mesh
            geometry={assets.box}
            material={frameMat}
            position={[0, doorH * 0.5, 0.02]}
            scale={[0.055, doorH, 0.1]}
          />
          {/* Brushed-steel pull bars */}
          <mesh
            geometry={assets.cyl}
            material={assets.chrome}
            position={[-0.14, 1.15, 0.09]}
            scale={[0.018, 0.72, 0.018]}
          />
          <mesh
            geometry={assets.cyl}
            material={assets.chrome}
            position={[0.14, 1.15, 0.09]}
            scale={[0.018, 0.72, 0.018]}
          />
        </group>
      ))}

      {/* Bold horizontal fascia band + sleek geometric trim (ZERO text/logos) */}
      <mesh
        geometry={assets.box}
        material={fasciaMat}
        position={[0, glassTop + fasciaH * 0.5, frameDepth * 0.58]}
        scale={[width + 0.08, fasciaH, frameDepth + 0.14]}
        castShadow={shadows}
        receiveShadow={shadows}
      />
      <mesh
        geometry={assets.box}
        material={trimMat}
        position={[0, height + 0.03, frameDepth * 0.64]}
        scale={[width + 0.18, 0.09, frameDepth + 0.22]}
        castShadow={shadows}
      />
      <mesh
        geometry={assets.box}
        material={trimMat}
        position={[0, glassTop + 0.03, frameDepth * 0.64]}
        scale={[width + 0.16, 0.08, frameDepth + 0.2]}
      />
      {accentMat && (
        <mesh
          geometry={assets.box}
          material={accentMat}
          position={[0, glassTop + fasciaH * 0.24, frameDepth + 0.13]}
          scale={[width - 0.1, 0.11, 0.04]}
        />
      )}

      {/* Cantilevered canopy OR sloped canvas awning */}
      {spec.awningStyle === "canopy" ? (
        <group position={[0, awningY, frameDepth + spec.awningDepth * 0.5]}>
          <mesh
            geometry={assets.box}
            material={awningMat}
            scale={[width + 0.12, 0.26, spec.awningDepth]}
            castShadow={shadows}
            receiveShadow={shadows}
          />
          <mesh
            geometry={assets.box}
            material={trimMat}
            position={[0, 0.11, spec.awningDepth * 0.5 + 0.02]}
            scale={[width + 0.16, 0.07, 0.05]}
          />
          <mesh
            geometry={assets.box}
            material={assets.ledStrip}
            position={[0, -0.14, 0]}
            scale={[width * 0.82, 0.025, 0.12]}
          />
        </group>
      ) : (
        <group position={[0, awningY, frameDepth + 0.02]}>
          {/* Sloped top sheet */}
          <mesh
            geometry={assets.box}
            material={awningMat}
            position={[0, -Math.sin(awningSlope) * spec.awningDepth * 0.5, Math.cos(awningSlope) * spec.awningDepth * 0.5]}
            rotation={[awningSlope, 0, 0]}
            scale={[width - 0.18, 0.06, spec.awningDepth]}
            castShadow={shadows}
            receiveShadow={shadows}
          />
          {/* Front vertical valance drop */}
          <mesh
            geometry={assets.box}
            material={spec.awningStyle === "striped" ? assets.solid("#1b4d31", 0.82, 0) : awningMat}
            position={[
              0,
              -Math.sin(awningSlope) * spec.awningDepth - 0.11,
              Math.cos(awningSlope) * spec.awningDepth,
            ]}
            scale={[width - 0.18, 0.22, 0.04]}
            castShadow={shadows}
          />
          {/* Slim contrasting valance trim stripe */}
          <mesh
            geometry={assets.box}
            material={trimMat}
            position={[
              0,
              -Math.sin(awningSlope) * spec.awningDepth - 0.19,
              Math.cos(awningSlope) * spec.awningDepth + 0.02,
            ]}
            scale={[width - 0.16, 0.045, 0.02]}
          />
        </group>
      )}

      {/* Outdoor tiered wooden sidewalk produce & flower stand (Alan's Marketplace) */}
      {spec.hasProduceStand && (
        <group position={[-width * 0.16, 0, glassZ + 0.66]}>
          {/* 3 slanted wooden produce crates */}
          {[-1.18, 0, 1.18].map((cx, ci) => (
            <group key={`crate-${ci}`} position={[cx, 0, 0]}>
              {/* Stand legs */}
              <mesh
                geometry={assets.box}
                material={assets.woodCrate}
                position={[-0.44, 0.26, 0]}
                scale={[0.07, 0.58, 0.48]}
                castShadow={shadows}
              />
              <mesh
                geometry={assets.box}
                material={assets.woodCrate}
                position={[0.44, 0.26, 0]}
                scale={[0.07, 0.58, 0.48]}
                castShadow={shadows}
              />
              {/* Lower slanted crate */}
              <group position={[0, 0.56, 0.08]} rotation={[0.32, 0, 0]}>
                <mesh
                  geometry={assets.box}
                  material={assets.woodCrate}
                  scale={[1.02, 0.16, 0.48]}
                  castShadow={shadows}
                />
                {[-0.32, -0.1, 0.12, 0.34].map((px, pi) => (
                  <mesh
                    key={pi}
                    geometry={assets.sphere}
                    material={assets.solid(produceColors[ci][pi % 3], 0.55, 0.02)}
                    position={[px, 0.11, (pi % 2 === 0 ? -0.08 : 0.09)]}
                    scale={[0.11, 0.09, 0.11]}
                  />
                ))}
              </group>
              {/* Upper slanted crate */}
              <group position={[0, 0.96, -0.12]} rotation={[0.36, 0, 0]}>
                <mesh
                  geometry={assets.box}
                  material={assets.woodCrate}
                  scale={[1.02, 0.15, 0.42]}
                  castShadow={shadows}
                />
                {[-0.3, -0.08, 0.14, 0.32].map((px, pi) => (
                  <mesh
                    key={pi}
                    geometry={assets.sphere}
                    material={pi % 3 === 0 ? produceYellow : assets.solid(produceColors[(ci + 1) % 3][pi % 3], 0.55, 0.02)}
                    position={[px, 0.1, (pi % 2 === 0 ? 0.07 : -0.07)]}
                    scale={[0.1, 0.085, 0.1]}
                  />
                ))}
              </group>
            </group>
          ))}

          {/* 2 dark-green flower buckets with colorful blossoms */}
          {[-2.02, 2.02].map((bx, bi) => (
            <group key={`fl-${bi}`} position={[bx, 0, 0.14]}>
              <mesh
                geometry={assets.cyl}
                material={assets.flowerBucket}
                position={[0, 0.22, 0]}
                scale={[0.18, 0.44, 0.18]}
                castShadow={shadows}
              />
              {/* Foliage */}
              <mesh
                geometry={assets.sphere}
                material={assets.solid("#15803d", 0.78, 0)}
                position={[0, 0.48, 0]}
                scale={[0.2, 0.14, 0.2]}
              />
              {/* Blossoms */}
              {[
                [-0.1, 0.62, 0.05],
                [0.09, 0.64, -0.04],
                [0, 0.68, 0.08],
                [-0.04, 0.6, -0.09],
                [0.08, 0.58, 0.09],
              ].map(([fx, fy, fz], fi) => (
                <mesh
                  key={fi}
                  geometry={assets.sphere}
                  material={assets.solid(flowerColors[(bi * 2 + fi) % flowerColors.length], 0.55, 0)}
                  position={[fx, fy, fz]}
                  scale={[0.065, 0.065, 0.065]}
                />
              ))}
            </group>
          ))}
        </group>
      )}
    </group>
  );
}

/* ---------------- Authentic NYC Halal Food Cart ---------------- */

type CartPlacement = {
  key: string;
  x: number;
  y: number;
  z: number;
  rotY: number;
  umbrella: "yr" | "yb" | "ow";
};

function HalalCart({
  cart,
  assets,
  shadows,
  steamOffset,
  registerSteam,
}: {
  cart: CartPlacement;
  assets: SharedAssets;
  shadows: boolean;
  steamOffset: number;
  registerSteam: (idx: number, mesh: THREE.Mesh | null) => void;
}) {
  return (
    <group position={[cart.x, cart.y, cart.z]} rotation={[0, cart.rotY, 0]}>
      {/* Dark-charcoal lower skirt trim */}
      <mesh
        geometry={assets.box}
        material={assets.darkSkirt}
        position={[0, 0.34, 0]}
        scale={[2.42, 0.18, 1.17]}
        castShadow={shadows}
      />

      {/* Lower gleaming stainless-steel body */}
      <mesh
        geometry={assets.box}
        material={assets.steel}
        position={[0, 0.68, 0]}
        scale={[2.4, 0.52, 1.15]}
        castShadow={shadows}
        receiveShadow={shadows}
      />

      {/* Upper rear & side stainless enclosure (leaving front +Z serving window open) */}
      <mesh
        geometry={assets.box}
        material={assets.steel}
        position={[0, 1.44, -0.49]}
        scale={[2.4, 1.04, 0.16]}
        castShadow={shadows}
        receiveShadow={shadows}
      />
      <mesh
        geometry={assets.box}
        material={assets.steel}
        position={[-1.12, 1.44, 0.04]}
        scale={[0.16, 1.04, 1.06]}
        castShadow={shadows}
        receiveShadow={shadows}
      />
      <mesh
        geometry={assets.box}
        material={assets.steel}
        position={[1.12, 1.44, 0.04]}
        scale={[0.16, 1.04, 1.06]}
        castShadow={shadows}
        receiveShadow={shadows}
      />

      {/* Stainless roof cap */}
      <mesh
        geometry={assets.box}
        material={assets.steel}
        position={[0, 1.98, 0]}
        scale={[2.46, 0.09, 1.2]}
        castShadow={shadows}
        receiveShadow={shadows}
      />

      {/* Warm glowing interior back panel & ceiling strip */}
      <mesh
        geometry={assets.box}
        material={assets.cartInteriorGlow}
        position={[0, 1.4, -0.39]}
        scale={[2.02, 0.88, 0.03]}
      />
      <mesh
        geometry={assets.box}
        material={assets.ledWarm}
        position={[0, 1.88, 0.12]}
        scale={[1.9, 0.04, 0.1]}
      />

      {/* Stainless serving counter shelf along +Z */}
      <mesh
        geometry={assets.box}
        material={assets.steel}
        position={[0, 0.94, 0.66]}
        scale={[2.08, 0.055, 0.24]}
        castShadow={shadows}
      />

      {/* Clear glass sneeze-guard */}
      <mesh
        geometry={assets.box}
        material={assets.sneezeGuard}
        position={[0, 1.18, 0.56]}
        scale={[2.02, 0.44, 0.025]}
      />

      {/* Steam-table trays with colorful food blocks (rice, lamb/chicken, lettuce, tomato) */}
      {[
        { x: -0.68, color: "#eab308" }, // yellow turmeric rice
        { x: -0.22, color: "#6b3e26" }, // grilled lamb/chicken
        { x: 0.24, color: "#22c55e" }, // crisp green lettuce
        { x: 0.68, color: "#dc2626" }, // red tomato
      ].map((tray, i) => (
        <group key={i} position={[tray.x, 0.97, 0.16]}>
          <mesh geometry={assets.box} material={assets.chrome} scale={[0.38, 0.06, 0.42]} />
          <mesh
            geometry={assets.box}
            material={assets.solid(tray.color, 0.72, 0)}
            position={[0, 0.04, 0]}
            scale={[0.32, 0.05, 0.36]}
          />
        </group>
      ))}

      {/* 3 iconic squeeze bottles on serving shelf: white sauce, red hot sauce, yellow mustard */}
      {[
        { x: -0.78, color: "#f8fafc" },
        { x: -0.66, color: "#dc2626" },
        { x: -0.54, color: "#facc15" },
      ].map((b, i) => (
        <group key={i} position={[b.x, 0.97, 0.68]}>
          <mesh geometry={assets.cyl} material={assets.solid(b.color, 0.42, 0.05)} position={[0, 0.08, 0]} scale={[0.032, 0.14, 0.032]} />
          <mesh geometry={assets.cone} material={assets.solid(b.color, 0.42, 0.05)} position={[0, 0.175, 0]} scale={[0.028, 0.055, 0.028]} />
        </group>
      ))}

      {/* Backlit geometric menu-board panel along upper front fascia (ZERO text/logos) */}
      <mesh
        geometry={assets.box}
        material={assets.menuMat}
        position={[0, 1.82, 0.585]}
        scale={[2.22, 0.3, 0.04]}
      />

      {/* 2 dark rubber wheels with silver rims */}
      {[-0.58, 0.58].map((wx, i) => (
        <group key={i} position={[wx, 0.24, 0]}>
          <mesh geometry={assets.wheelGeo} material={assets.rubber} position={[0, 0, 0.48]} castShadow={shadows} />
          <mesh geometry={assets.rimGeo} material={assets.chrome} position={[0, 0, 0.48]} />
          <mesh geometry={assets.wheelGeo} material={assets.rubber} position={[0, 0, -0.48]} castShadow={shadows} />
          <mesh geometry={assets.rimGeo} material={assets.chrome} position={[0, 0, -0.48]} />
        </group>
      ))}

      {/* Small front tow-hitch tongue */}
      <mesh
        geometry={assets.box}
        material={assets.darkSkirt}
        position={[-1.42, 0.28, 0]}
        scale={[0.48, 0.06, 0.08]}
      />

      {/* Compact red/dark-gray portable side generator box */}
      <group position={[1.42, 0, -0.18]}>
        <mesh
          geometry={assets.box}
          material={assets.solid("#b91c1c", 0.55, 0.18)}
          position={[0, 0.24, 0]}
          scale={[0.38, 0.44, 0.48]}
          castShadow={shadows}
        />
        <mesh
          geometry={assets.box}
          material={assets.darkSkirt}
          position={[0.18, 0.24, 0]}
          scale={[0.05, 0.32, 0.36]}
        />
      </group>

      {/* Iconic octagonal striped NYC umbrella (r = 1.48 m, tilted slightly 0.06 rad) */}
      <group position={[0.05, 1.98, 0.08]} rotation={[0.06, 0.2, 0]}>
        <mesh geometry={assets.cyl} material={assets.chrome} position={[0, 0.26, 0]} scale={[0.028, 0.54, 0.028]} />
        <mesh
          geometry={assets.umbrellaGeo}
          material={assets.umbMats[cart.umbrella]}
          position={[0, 0.46, 0]}
          castShadow={shadows}
          receiveShadow={shadows}
        />
        <mesh geometry={assets.sphere} material={assets.chrome} position={[0, 0.68, 0]} scale={[0.045, 0.045, 0.045]} />
      </group>

      {/* Subtle rising warm-white translucent steam puffs (animated in useFrame) */}
      <mesh
        ref={(el) => registerSteam(steamOffset, el)}
        geometry={assets.steamGeo}
        material={assets.steamMat}
        position={[-0.25, 1.25, 0.16]}
      />
      <mesh
        ref={(el) => registerSteam(steamOffset + 1, el)}
        geometry={assets.steamGeo}
        material={assets.steamMat}
        position={[0.2, 1.48, 0.14]}
      />
    </group>
  );
}

/* ---------------- Main Exported Component ---------------- */

export function ManhattanStorefronts({ campus, shadows = true }: { campus: Campus; shadows?: boolean }) {
  const isUrban = campus.theme === "urban";

  const assets = useMemo(() => (isUrban ? createSharedAssets() : null), [isUrban]);
  const glowRef = useRef<GlowEntry[]>([]);
  const steamRef = useRef<(THREE.Mesh | null)[]>([]);

  useEffect(() => {
    if (!assets) {
      glowRef.current = [];
      return;
    }
    glowRef.current = assets.glows;
    return () => {
      glowRef.current = [];
      for (const g of assets.geometries) g.dispose();
      for (const m of assets.materials) m.dispose();
      for (const t of assets.textures) t.dispose();
    };
  }, [assets]);

  // Compute exact 6 real-world neighborhood storefronts from campus footprints
  const storefronts = useMemo<StorefrontPlacement[]>(() => {
    if (!isUrban) return [];
    const list: StorefrontPlacement[] = [];

    const addEdgeStore = (
      edge: BuildingEdge | null,
      targetXZ: XZ | null,
      width: number,
      offset: number,
      margin: number,
      base: Omit<StorefrontPlacement, "position" | "rotY" | "width">,
    ) => {
      if (!edge || edge.len < 4) return;
      const w = Math.min(width, edge.len - margin * 1.2);
      if (w < 3) return;
      const s = targetXZ ? shiftToward(edge, targetXZ, w, margin) : 0;
      const y = groundY(campus, edge, s, w);
      list.push({
        ...base,
        width: w,
        position: onEdge(edge, s, y, offset),
        rotY: edge.rotY,
      });
    };

    // 1. Target — 1863 Broadway (Park Loggia / NYIT Auditorium, south Broadway + W 61st corner return)
    const targetB = findBuilding(campus, "osm-way-265354537", "nyit_auditorium", [8.4, -48.4], 30);
    if (targetB) {
      const edges = polygonEdges(targetB.pts);
      const east = edgeFacing(edges, 90, 40);
      const south = edgeFacing(edges, 180, 40);
      if (east) {
        // South-east corner at 61st & Broadway
        const cornerSE: XZ = east.a[1] > east.b[1] ? east.a : east.b;
        addEdgeStore(east, cornerSE, Math.min(east.len * 0.52, 26), 0.3, 0.55, {
          key: "target-east",
          height: 6.8,
          frameColor: "#26282b",
          kickplateColor: "#3a3d42",
          fasciaColor: "#c81014",
          trimColor: "#e8e6e1",
          awningStyle: "canopy",
          awningColor: "#c81014",
          awningDepth: 1.45,
          interiorStyle: "retail",
          doorCount: 2,
          hasMidTransom: true,
        });
        // North-east bay on the same Broadway frontage: NYIT Auditorium on Broadway (1871 Broadway)
        const cornerNE: XZ = east.a[1] < east.b[1] ? east.a : east.b;
        const northW = Math.min(east.len * 0.42, 18);
        if (northW >= 7) {
          addEdgeStore(east, cornerNE, northW, 0.28, 0.55, {
            key: "nyit-auditorium-east",
            height: 6.4,
            frameColor: "#25292e",
            kickplateColor: "#3e4146",
            fasciaColor: "#0b2b52",
            trimColor: "#d89a14",
            awningStyle: "canopy",
            awningColor: "#1d2229",
            awningDepth: 1.55,
            interiorStyle: "furniture",
            doorCount: 1,
            hasMidTransom: true,
          });
        }
        if (south) {
          addEdgeStore(south, cornerSE, 12, 0.3, 0.55, {
            key: "target-south",
            height: 6.8,
            frameColor: "#26282b",
            kickplateColor: "#3a3d42",
            fasciaColor: "#c81014",
            trimColor: "#e8e6e1",
            awningStyle: "canopy",
            awningColor: "#c81014",
            awningDepth: 1.25,
            interiorStyle: "retail",
            doorCount: 0,
            hasMidTransom: true,
          });
        }
      }
    }

    // 2. Alan's Marketplace — 27 Columbus Ave (SW corner of Columbus Ave & W 61st St)
    const alanB = findBuilding(campus, "osm-way-287515944", null, [-105, -25], 25);
    if (alanB) {
      const edges = polygonEdges(alanB.pts);
      const west = edgeFacing(edges, 270, 40);
      const north = edgeFacing(edges, 0, 40);
      if (west) {
        const cornerNW: XZ = west.a[1] < west.b[1] ? west.a : west.b;
        addEdgeStore(west, cornerNW, Math.min(west.len - 2, 16), 0.26, 0.65, {
          key: "alans-west",
          height: 4.2,
          frameColor: "#163b25",
          kickplateColor: "#2e3530",
          fasciaColor: "#1b4d31",
          trimColor: "#d4a942",
          awningStyle: "striped",
          awningColor: "#1b4d31",
          awningDepth: 1.35,
          interiorStyle: "deli",
          doorCount: 1,
          hasMidTransom: false,
          hasProduceStand: true,
        });
        if (north) {
          addEdgeStore(north, cornerNW, Math.min(north.len - 2, 8.5), 0.26, 0.65, {
            key: "alans-north",
            height: 4.2,
            frameColor: "#163b25",
            kickplateColor: "#2e3530",
            fasciaColor: "#1b4d31",
            trimColor: "#d4a942",
            awningStyle: "striped",
            awningColor: "#1b4d31",
            awningDepth: 1.2,
            interiorStyle: "deli",
            doorCount: 0,
            hasMidTransom: false,
          });
        }
      }
    }

    // 3. Capital One — 1843 Broadway (Anagram Columbus Circle, south of NYIT 1849)
    const capB = findBuilding(campus, "osm-way-265344255", null, [-0.8, 36], 25);
    if (capB) {
      const east = edgeFacing(polygonEdges(capB.pts), 90, 40);
      if (east) {
        addEdgeStore(east, [14.8, 34.0], Math.min(east.len - 3, 18), 0.26, 0.8, {
          key: "capitalone-east",
          height: 4.8,
          frameColor: "#20242a",
          kickplateColor: "#2d3238",
          fasciaColor: "#0b3252",
          trimColor: "#edf0f3",
          accentStripeColor: "#c41e24",
          awningStyle: "solid",
          awningColor: "#0b3252",
          awningDepth: 0.95,
          interiorStyle: "cafe",
          doorCount: 1,
          hasMidTransom: false,
        });
      }
    }

    // 4. Chase — 1860 Broadway (15 CPW, west face south half near z = -11)
    const cpwB = findBuilding(campus, "osm-way-265343860", "nyc_15cpw", [67.4, -35.4], 25);
    if (cpwB) {
      const west = edgeFacing(polygonEdges(cpwB.pts), 270, 40);
      if (west) {
        addEdgeStore(west, [59.5, -11.0], 15, 0.26, 0.6, {
          key: "chase-west",
          height: 4.6,
          frameColor: "#3b3026",
          kickplateColor: "#c9bfa8",
          fasciaColor: "#0e4b8a",
          trimColor: "#d6ccb8",
          awningStyle: "solid",
          awningColor: "#0e4b8a",
          awningDepth: 0.9,
          interiorStyle: "bank",
          doorCount: 1,
          hasMidTransom: false,
        });
      }
    }

    // 5. West Elm — 1870 Broadway (15 CPW, flush west bay near z = -45 across from Target)
    // Prefer the flush ground-level podium bay osm-way-293038991 so it isn't recessed inside 265343860's notch.
    const cpwBay = campus.buildings.find((b) => b.id === "osm-way-293038991") ?? cpwB;
    if (cpwBay) {
      const westEdges = edgesFacing(polygonEdges(cpwBay.pts), 270, 40);
      const bestWest =
        westEdges.reduce<BuildingEdge | null>((best, e) => {
          if (e.len < 8) return best;
          const d = Math.abs(e.mid[1] - -45);
          if (!best || d < Math.abs(best.mid[1] - -45)) return e;
          return best;
        }, null) ?? edgeFacing(polygonEdges(cpwBay.pts), 270, 40);
      if (bestWest) {
        addEdgeStore(bestWest, [59.0, -45.0], 16, 0.28, 0.45, {
          key: "westelm-west",
          height: 5.4,
          frameColor: "#2f2e2c",
          kickplateColor: "#46433e",
          fasciaColor: "#2f2e2c",
          trimColor: "#b88a58",
          awningStyle: "solid",
          awningColor: "#2f2e2c",
          awningDepth: 1.05,
          interiorStyle: "furniture",
          doorCount: 1,
          hasMidTransom: true,
        });
      }
    }

    // 6. TD Bank — 1873 Broadway (closest east face to [11.8, -100.6]: Park Loggia vs The Allegro)
    const allegroB = findBuilding(campus, "osm-way-265354535", null, [-0.1, -88.5], 25);
    const tdTarget: XZ = [11.8, -100.6];
    const tdCandidates: BuildingEdge[] = [];
    if (targetB) {
      const e = edgeFacing(polygonEdges(targetB.pts), 90, 40);
      if (e) tdCandidates.push(e);
    }
    if (allegroB) {
      const e = edgeFacing(polygonEdges(allegroB.pts), 90, 40);
      if (e) tdCandidates.push(e);
    }
    const tdEdge = tdCandidates.reduce<BuildingEdge | null>((best, e) => {
      const d = closestOnSeg(tdTarget[0], tdTarget[1], e.a[0], e.a[1], e.b[0], e.b[1]).dist;
      if (!best) return e;
      const bd = closestOnSeg(tdTarget[0], tdTarget[1], best.a[0], best.a[1], best.b[0], best.b[1]).dist;
      return d < bd ? e : best;
    }, null);
    if (tdEdge) {
      addEdgeStore(tdEdge, tdTarget, 13, 0.26, 0.7, {
        key: "tdbank-east",
        height: 4.4,
        frameColor: "#1f2b23",
        kickplateColor: "#d5dad6",
        fasciaColor: "#128533",
        trimColor: "#f0f2f0",
        awningStyle: "solid",
        awningColor: "#128533",
        awningDepth: 0.9,
        interiorStyle: "bankEmerald",
        doorCount: 1,
        hasMidTransom: false,
      });
    }

    return list;
  }, [campus, isUrban]);

  // Resolve 7 NYC halal food cart placements cleanly onto sidewalks
  const { carts, cartColliders } = useMemo(() => {
    if (!isUrban) return { carts: [] as CartPlacement[], cartColliders: [] as StaticShape[] };

    const specs: Array<{ key: string; x: number; z: number; rotY: number; umbrella: "yr" | "yb" | "ow" }> = [
      { key: "cart-nyit-1855", x: 21.0, z: -9.0, rotY: Math.PI / 2, umbrella: "yr" },
      { key: "cart-1860-cpw", x: 44.5, z: -14.0, rotY: -Math.PI / 2, umbrella: "yb" },
      { key: "cart-target-1863", x: 20.0, z: -40.0, rotY: Math.PI / 2, umbrella: "yr" },
      { key: "cart-nyit-1849", x: 20.8, z: 22.0, rotY: Math.PI / 2, umbrella: "ow" },
      { key: "cart-columbus-61", x: -83.0, z: -33.0, rotY: -Math.PI / 2, umbrella: "yr" },
      { key: "cart-cc-west", x: 22.0, z: 150.0, rotY: Math.PI / 2, umbrella: "yr" },
      { key: "cart-cc-ne", x: 72.0, z: 132.0, rotY: 0, umbrella: "yb" },
    ];

    const placed: CartPlacement[] = [];
    const shapes: StaticShape[] = [];
    for (const s of specs) {
      const [rx, rz] = resolveCartPosition(campus, s.x, s.z, s.rotY);
      const ry = campus.heightAt(rx, rz);
      placed.push({ key: s.key, x: rx, y: ry, z: rz, rotY: s.rotY, umbrella: s.umbrella });
      shapes.push({ type: "box", x: rx, y: ry + 1.0, z: rz, hx: 1.25, hy: 1.0, hz: 0.65, rotY: s.rotY });
    }
    return { carts: placed, cartColliders: shapes };
  }, [campus, isUrban]);

  const registerSteam = (idx: number, mesh: THREE.Mesh | null) => {
    steamRef.current[idx] = mesh;
  };

  // Dusk/night glow scaling & gentle rising halal cart steam puffs
  useFrame(({ clock }) => {
    const nf = live.nightFactor;
    const glows = glowRef.current;
    for (let i = 0; i < glows.length; i++) {
      const g = glows[i];
      g.mat.emissiveIntensity = g.day + (g.night - g.day) * nf;
    }

    const t = clock.getElapsedTime();
    const puffs = steamRef.current;
    for (let i = 0; i < puffs.length; i++) {
      const m = puffs[i];
      if (!m) continue;
      const phase = (t * 0.42 + i * 0.37) % 1;
      const baseX = i % 2 === 0 ? -0.25 : 0.2;
      m.position.set(baseX + Math.sin(t * 1.1 + i) * 0.05, 1.16 + phase * 0.62, 0.16);
      const sc = 0.55 + phase * 0.95;
      m.scale.set(sc, sc * 0.85, sc);
    }
  });

  if (!isUrban || !assets) return null;

  return (
    <group name="manhattan-storefronts">
      {storefronts.map((sf) => (
        <Storefront key={sf.key} spec={sf} assets={assets} shadows={shadows} />
      ))}
      {carts.map((cart, i) => (
        <HalalCart
          key={cart.key}
          cart={cart}
          assets={assets}
          shadows={shadows}
          steamOffset={i * 2}
          registerSteam={registerSteam}
        />
      ))}
      <StaticShapes shapes={cartColliders} />
    </group>
  );
}
