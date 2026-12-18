"use client";

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { edgeFacing, polygonEdges, type BuildingEdge } from "@/lib/game/building-geom";
import type { BuildingData, Campus, XZ } from "@/lib/game/campus-data";
import { applyLookToMaterial } from "@/lib/game/look-uniforms";
import { StaticShapes, type StaticShape } from "@/lib/game/static-colliders";
import { live } from "@/lib/store/game-store";

/* ---------------- Deterministic PRNG (zero sin()) ---------------- */

function hash2(ix: number, iy: number, seed = 17): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/* ---------------- World-space UV footprint extrusion ---------------- */

function ensureCCW(pts: XZ[]): XZ[] {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    area += x1 * z2 - x2 * z1;
  }
  // In XZ plane with +Y up, negative signed shoelace area gives outward normals on right-hand edge rule.
  return area > 0 ? [...pts].reverse() : pts;
}

function buildWallAndRoof(
  pts: XZ[],
  y0: number,
  y1: number,
  uvScaleU: number,
  uvScaleV: number,
  expand = 0,
): { wall: THREE.BufferGeometry; roof: THREE.BufferGeometry } {
  const ring = ensureCCW(pts);
  const wPos: number[] = [];
  const wNrm: number[] = [];
  const wUv: number[] = [];
  const wIdx: number[] = [];

  let uCur = 0;
  const h = Math.max(0.2, y1 - y0);
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[(i + 1) % ring.length];
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 0.05) continue;
    // Outward normal for CCW ring (in XZ where area < 0)
    const nx = dz / len;
    const nz = -dx / len;
    const ox = nx * expand;
    const oz = nz * expand;
    const base = wPos.length / 3;
    wPos.push(
      ax + ox, y0, az + oz,
      bx + ox, y0, bz + oz,
      bx + ox, y1, bz + oz,
      ax + ox, y1, az + oz,
    );
    wNrm.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
    const u0 = uCur * uvScaleU;
    const u1 = (uCur + len) * uvScaleU;
    const v1 = h * uvScaleV;
    wUv.push(u0, 0, u1, 0, u1, v1, u0, v1);
    wIdx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    uCur += len;
  }

  const wall = new THREE.BufferGeometry();
  wall.setAttribute("position", new THREE.Float32BufferAttribute(wPos, 3));
  wall.setAttribute("normal", new THREE.Float32BufferAttribute(wNrm, 3));
  wall.setAttribute("uv", new THREE.Float32BufferAttribute(wUv, 2));
  wall.setIndex(wIdx);

  // Roof cap at y1 (+Y normal)
  const rPos: number[] = [];
  const rNrm: number[] = [];
  const rUv: number[] = [];
  const contour = ring.map(([x, z]) => new THREE.Vector2(x, z));
  const faces = THREE.ShapeUtils.triangulateShape(contour, []);
  for (const [i, j, k] of faces) {
    const a = ring[i];
    const b = ring[j];
    const c = ring[k];
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const ordered = cross < 0 ? [a, b, c] : [a, c, b];
    for (const [x, z] of ordered) {
      rPos.push(x, y1, z);
      rNrm.push(0, 1, 0);
      rUv.push(x * 0.1, z * 0.1);
    }
  }
  const roof = new THREE.BufferGeometry();
  roof.setAttribute("position", new THREE.Float32BufferAttribute(rPos, 3));
  roof.setAttribute("normal", new THREE.Float32BufferAttribute(rNrm, 3));
  roof.setAttribute("uv", new THREE.Float32BufferAttribute(rUv, 2));

  return { wall, roof };
}

/* ---------------- Procedural landmark facade textures ---------------- */

type FacadeTexSet = { map: THREE.CanvasTexture; emissive: THREE.CanvasTexture };

function makeFacadeTextures(
  seed: number,
  drawFn: (ctx: CanvasRenderingContext2D, ectx: CanvasRenderingContext2D, s: number) => void,
): FacadeTexSet {
  const s = 512;
  const c = document.createElement("canvas");
  const e = document.createElement("canvas");
  c.width = c.height = e.width = e.height = s;
  const ctx = c.getContext("2d")!;
  const ectx = e.getContext("2d")!;
  ectx.fillStyle = "#000000";
  ectx.fillRect(0, 0, s, s);
  drawFn(ctx, ectx, s);

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;

  const emissive = new THREE.CanvasTexture(e);
  emissive.colorSpace = THREE.SRGBColorSpace;
  emissive.wrapS = emissive.wrapT = THREE.RepeatWrapping;
  emissive.anisotropy = 4;
  void seed;
  return { map, emissive };
}

function glowColor(r: number): string {
  if (r < 0.35) return "#ffd58c";
  if (r < 0.7) return "#fff0cf";
  return "#ffbe68";
}

function makeGuilianoTex(): FacadeTexSet {
  // 1966 Horace Ginsbern modernist: crisp pale limestone piers + continuous dark-framed ribbon windows
  return makeFacadeTextures(1855, (ctx, ectx, s) => {
    ctx.fillStyle = "#dcd6ca";
    ctx.fillRect(0, 0, s, s);
    // Subtle stone panel texture
    for (let i = 0; i < 600; i++) {
      const x = hash2(i, 1, 1855) * s;
      const y = hash2(i, 2, 1855) * s;
      ctx.fillStyle = hash2(i, 3, 1855) > 0.5 ? "rgba(255,255,255,0.08)" : "rgba(60,55,48,0.06)";
      ctx.fillRect(x, y, 6 + hash2(i, 4, 1855) * 14, 3);
    }
    const rows = 4;
    const cols = 4;
    const rh = s / rows;
    const cw = s / cols;
    for (let r = 0; r < rows; r++) {
      const y0 = r * rh;
      // Spandrel stone band + recessed dark slate trim
      ctx.fillStyle = "#e2dcd0";
      ctx.fillRect(0, y0, s, rh * 0.34);
      ctx.fillStyle = "#b5afa3";
      ctx.fillRect(0, y0 + rh * 0.33, s, 3);
      ctx.fillStyle = "#2b3540";
      ctx.fillRect(0, y0 + rh * 0.35, s, rh * 0.59);
      // Ribbon glass panes
      const floorLit = hash2(r, 9, 1855) > 0.28;
      for (let c = 0; c < cols; c++) {
        const x0 = c * cw;
        // 3 sub-panes per structural bay
        for (let k = 0; k < 3; k++) {
          const px = x0 + 16 + k * ((cw - 32) / 3) + 2;
          const pw = (cw - 32) / 3 - 4;
          const py = y0 + rh * 0.38;
          const ph = rh * 0.53;
          const shade = hash2(c * 3 + k, r, 1855);
          ctx.fillStyle = shade > 0.5 ? "#384c60" : "#2f4152";
          ctx.fillRect(px, py, pw, ph);
          // Subtle blind/reflection band
          ctx.fillStyle = "rgba(180,210,235,0.12)";
          ctx.fillRect(px, py, pw, ph * (0.25 + shade * 0.25));
          if (floorLit && hash2(c * 5 + k, r + 3, 1855) > 0.34) {
            ectx.fillStyle = glowColor(shade);
            ectx.fillRect(px + 1, py + 2, pw - 2, ph - 4);
          }
        }
        // Crisp limestone structural vertical pier
        ctx.fillStyle = "#e4dfd4";
        ctx.fillRect(x0, y0, 15, rh);
        ctx.fillStyle = "#c0bab0";
        ctx.fillRect(x0 + 13, y0, 2, rh);
        ctx.fillStyle = "#f2efe8";
        ctx.fillRect(x0, y0, 2, rh);
      }
      // Subtle floor joint line
      ctx.fillStyle = "rgba(80,74,66,0.22)";
      ctx.fillRect(0, y0, s, 2);
    }
  });
}

function makePrewarBrickTex(baseHex: string, seed: number): FacadeTexSet {
  // 1924 commercial brick & limestone (16 W 61st, 33 W 60th, Beaumont, Auditorium)
  return makeFacadeTextures(seed, (ctx, ectx, s) => {
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, s, s);
    // Brick variation
    for (let y = 0; y < s; y += 8) {
      for (let x = 0; x < s; x += 24) {
        const h = hash2(x, y, seed);
        if (h > 0.65) ctx.fillStyle = "rgba(255,248,235,0.08)";
        else if (h < 0.35) ctx.fillStyle = "rgba(55,40,28,0.08)";
        else continue;
        ctx.fillRect(x + ((y / 8) % 2) * 12, y, 22, 6);
      }
    }
    const rows = 4;
    const cols = 4;
    const rh = s / rows;
    const cw = s / cols;
    for (let r = 0; r < rows; r++) {
      const y0 = r * rh;
      for (let c = 0; c < cols; c++) {
        const x0 = c * cw;
        const wx = x0 + 22;
        const wy = y0 + 24;
        const ww = cw - 44;
        const wh = rh - 44;
        // Limestone lintel & sill
        ctx.fillStyle = "#e5decb";
        ctx.fillRect(wx - 4, wy - 7, ww + 8, 7);
        ctx.fillRect(wx - 5, wy + wh, ww + 10, 6);
        // Dark steel window frame
        ctx.fillStyle = "#262b30";
        ctx.fillRect(wx, wy, ww, wh);
        // Paired glass panes
        const pw = (ww - 9) / 2;
        for (let p = 0; p < 2; p++) {
          const px = wx + 3 + p * (pw + 3);
          const v = hash2(c * 2 + p, r, seed);
          ctx.fillStyle = v > 0.5 ? "#334352" : "#293642";
          ctx.fillRect(px, wy + 3, pw, wh - 6);
          if (hash2(c * 3 + p, r + 7, seed) > 0.52) {
            ectx.fillStyle = glowColor(v);
            ectx.fillRect(px + 2, wy + 5, pw - 4, wh - 10);
          }
        }
        // Center horizontal sash bar
        ctx.fillStyle = "#262b30";
        ctx.fillRect(wx, wy + wh * 0.48, ww, 3);
        ectx.fillStyle = "#000000";
        ectx.fillRect(wx, wy + wh * 0.48, ww, 3);
      }
    }
  });
}

function makeMadTex(): FacadeTexSet {
  // Brad Cloepfil Museum of Arts and Design: stippled white terracotta panels + carved horizontal/vertical light-slit grooves
  return makeFacadeTextures(2002, (ctx, ectx, s) => {
    ctx.fillStyle = "#f1eee7";
    ctx.fillRect(0, 0, s, s);
    // Stippled iridescent terracotta tile grid
    for (let y = 0; y < s; y += 32) {
      for (let x = 0; x < s; x += 64) {
        const h = hash2(x, y, 2002);
        const shade = 232 + Math.floor(h * 18);
        ctx.fillStyle = `rgb(${shade},${shade - 2},${shade - 6})`;
        ctx.fillRect(x + 1, y + 1, 62, 30);
      }
    }
    // Deep signature diagonal/stepped light-slit grooves across the facade
    const slits = [
      [0, 56, 260, 12],
      [252, 56, 12, 118],
      [252, 162, 260, 12],
      [0, 290, 140, 12],
      [132, 290, 12, 120],
      [132, 398, 380, 12],
      [390, 210, 12, 198],
      [390, 210, 122, 12],
    ];
    for (const [x, y, w, h] of slits) {
      ctx.fillStyle = "#2b323a";
      ctx.fillRect(x, y, w, h);
      ectx.fillStyle = "#ffe5b0";
      ectx.fillRect(x + 2, y + 2, Math.max(2, w - 4), Math.max(2, h - 4));
    }
  });
}

function makeOneCpwTex(): FacadeTexSet {
  // 1 Central Park West: gleaming dark bronze-black glass & brushed-steel vertical/horizontal mullions
  return makeFacadeTextures(1001, (ctx, ectx, s) => {
    ctx.fillStyle = "#1c2229";
    ctx.fillRect(0, 0, s, s);
    const rows = 4;
    const cols = 6;
    const rh = s / rows;
    const cw = s / cols;
    for (let r = 0; r < rows; r++) {
      const y0 = r * rh;
      // Dark bronze-steel spandrel
      ctx.fillStyle = "#262b31";
      ctx.fillRect(0, y0, s, rh * 0.28);
      // Brushed-steel horizontal trim strip
      ctx.fillStyle = "#8a929a";
      ctx.fillRect(0, y0 + rh * 0.27, s, 4);
      ctx.fillRect(0, y0 + rh - 3, s, 3);
      for (let c = 0; c < cols; c++) {
        const x0 = c * cw;
        const v = hash2(c, r, 1001);
        ctx.fillStyle = v > 0.5 ? "#212b36" : "#18212b";
        ctx.fillRect(x0 + 4, y0 + rh * 0.31, cw - 8, rh * 0.65);
        if (hash2(c + 11, r * 2, 1001) > 0.58) {
          ectx.fillStyle = glowColor(v);
          ectx.fillRect(x0 + 6, y0 + rh * 0.34, cw - 12, rh * 0.58);
        }
        // Gleaming vertical steel mullion
        ctx.fillStyle = c % 2 === 0 ? "#9ca3ab" : "#606870";
        ctx.fillRect(x0, y0, c % 2 === 0 ? 5 : 3, rh);
      }
    }
  });
}

function makeLobbyTex(): FacadeTexSet {
  // Street-level university & café glass storefront with mullions, transom, doors, and warm interior ceiling lights
  return makeFacadeTextures(4040, (ctx, ectx, s) => {
    const grad = ctx.createLinearGradient(0, 0, 0, s);
    grad.addColorStop(0, "#47657f");
    grad.addColorStop(0.55, "#334b61");
    grad.addColorStop(1, "#263645");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, s, s);
    // Warm softly lit interior band hints
    ctx.fillStyle = "rgba(255,220,165,0.18)";
    ctx.fillRect(0, s * 0.14, s, s * 0.08);
    ctx.fillRect(0, s * 0.62, s, s * 0.16);
    ectx.fillStyle = "#ffdfa4";
    ectx.fillRect(10, s * 0.12, s - 20, s * 0.78);
    // Diagonal subtle daylight glass sheen
    ctx.fillStyle = "rgba(210,232,250,0.14)";
    ctx.beginPath();
    ctx.moveTo(s * 0.12, 0);
    ctx.lineTo(s * 0.34, 0);
    ctx.lineTo(0, s * 0.55);
    ctx.lineTo(0, s * 0.30);
    ctx.closePath();
    ctx.fill();
    // Vertical aluminum mullions & horizontal transom
    ctx.fillStyle = "#3b434d";
    ectx.fillStyle = "#000000";
    for (let i = 0; i <= 4; i++) {
      const x = Math.min(s - 8, Math.round((i * s) / 4));
      ctx.fillRect(x, 0, 8, s);
      ectx.fillRect(x, 0, 10, s);
    }
    ctx.fillRect(0, s * 0.32, s, 10);
    ectx.fillRect(0, s * 0.32, s, 12);
    ctx.fillRect(0, s - 12, s, 12);
    ectx.fillRect(0, s - 12, s, 12);
  });
}

function makeTravertineTex(): FacadeTexSet {
  return makeFacadeTextures(3030, (ctx, _ectx, s) => {
    ctx.fillStyle = "#eee9de";
    ctx.fillRect(0, 0, s, s);
    for (let y = 0; y < s; y += 32) {
      for (let x = 0; x < s; x += 96) {
        const h = hash2(x, y, 3030);
        ctx.fillStyle = h > 0.5 ? "rgba(255,255,255,0.18)" : "rgba(130,120,104,0.08)";
        ctx.fillRect(x + 1, y + 1, 94, 30);
      }
      ctx.fillStyle = "rgba(140,130,115,0.18)";
      ctx.fillRect(0, y, s, 1);
    }
  });
}

/* ---------------- Helper: edge-aligned box position ---------------- */

function edgePose(edge: BuildingEdge, along: number, out: number, y: number): [number, number, number] {
  return [
    edge.mid[0] + edge.right[0] * along + edge.n[0] * out,
    y,
    edge.mid[1] + edge.right[1] * along + edge.n[1] * out,
  ];
}

/* ---------------- Extruded arched facade panel for Met Opera ---------------- */

function createMetOperaArchPanel(width: number, height: number, arches = 5): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-width / 2, 0);
  s.lineTo(width / 2, 0);
  s.lineTo(width / 2, height);
  s.lineTo(-width / 2, height);
  s.closePath();

  const pad = 1.6;
  const bayW = (width - pad * (arches + 1)) / arches;
  const radius = bayW * 0.48;
  const springY = height - radius - 2.6;

  for (let i = 0; i < arches; i++) {
    const cx = -width / 2 + pad + bayW / 2 + i * (bayW + pad);
    const hole = new THREE.Path();
    hole.moveTo(cx - radius, 0);
    hole.lineTo(cx - radius, springY);
    hole.absarc(cx, springY, radius, Math.PI, 0, true);
    hole.lineTo(cx + radius, 0);
    hole.closePath();
    s.holes.push(hole);
  }
  const g = new THREE.ExtrudeGeometry(s, { depth: 2.2, bevelEnabled: false, curveSegments: 20 });
  g.translate(0, 0, -1.1);
  return g;
}

/* ---------------- Main Landmark Component ---------------- */

export function ManhattanLandmarks({ campus }: { campus: Campus }) {
  const nightGlowMats = useRef<THREE.MeshStandardMaterial[]>([]);
  const warmAccentMats = useRef<THREE.MeshStandardMaterial[]>([]);
  const jetRefs = useRef<(THREE.Mesh | null)[]>([]);

  const byKind = useMemo(() => {
    const m = new Map<string, BuildingData[]>();
    for (const b of campus.buildings) {
      const list = m.get(b.kind);
      if (list) list.push(b);
      else m.set(b.kind, [b]);
    }
    return m;
  }, [campus.buildings]);

  const guiliano = byKind.get("nyit_guiliano")?.[0];
  const sab = byKind.get("nyit_sab")?.[0];
  const tech = byKind.get("nyit_tech")?.[0];
  const w33 = byKind.get("nyit_33w60")?.[0];
  const beaumont = byKind.get("nyit_beaumont")?.[0];
  const auditorium = byKind.get("nyit_auditorium")?.[0];
  const mad = byKind.get("nyc_mad")?.[0];
  const oneCpw = byKind.get("nyc_1cpw")?.[0];
  const metOpera = byKind.get("nyc_met_opera")?.[0];
  const geffen = byKind.get("nyc_geffen")?.[0];
  const koch = byKind.get("nyc_koch")?.[0];
  const deutscheParts = useMemo(
    () => (byKind.get("nyc_deutsche_bank") ?? []).filter((b) => b.top - b.base > 180),
    [byKind],
  );

  // Build all textures, materials, and extruded geometries in one memo for clean unmount disposal.
  const assets = useMemo(() => {
    const geoms: THREE.BufferGeometry[] = [];
    const mats: THREE.MeshStandardMaterial[] = [];
    const texs: THREE.Texture[] = [];
    const glowList: THREE.MeshStandardMaterial[] = [];
    const accentList: THREE.MeshStandardMaterial[] = [];

    const regG = <T extends THREE.BufferGeometry>(g: T): T => {
      geoms.push(g);
      return g;
    };
    const regM = (m: THREE.MeshStandardMaterial, opts?: Parameters<typeof applyLookToMaterial>[1]) => {
      applyLookToMaterial(m, opts ?? { bounce: 0.75 });
      mats.push(m);
      return m;
    };
    const regT = (t: FacadeTexSet) => {
      texs.push(t.map, t.emissive);
      return t;
    };

    const gTex = regT(makeGuilianoTex());
    const buffTex = regT(makePrewarBrickTex("#cbb696", 1661));
    const beigeTex = regT(makePrewarBrickTex("#d8ccb8", 3360));
    const creamTex = regT(makePrewarBrickTex("#dfd6c5", 1871));
    const madTex = regT(makeMadTex());
    const cpwTex = regT(makeOneCpwTex());
    const travTex = regT(makeTravertineTex());
    const lobbyTex = regT(makeLobbyTex());

    const makeFacadeMat = (t: FacadeTexSet, roughness: number, metalness: number, isGlass = false) => {
      const m = regM(
        new THREE.MeshStandardMaterial({
          map: t.map,
          emissive: new THREE.Color("#ffffff"),
          emissiveMap: t.emissive,
          emissiveIntensity: 0,
          roughness,
          metalness,
        }),
        { isGlass, glassGlow: false, bounce: isGlass ? 0.35 : 0.85 },
      );
      glowList.push(m);
      return m;
    };

    const guilianoMat = makeFacadeMat(gTex, 0.58, 0.22);
    const buffMat = makeFacadeMat(buffTex, 0.82, 0.06);
    const beigeMat = makeFacadeMat(beigeTex, 0.84, 0.05);
    const creamMat = makeFacadeMat(creamTex, 0.78, 0.06);
    const madMat = makeFacadeMat(madTex, 0.62, 0.08);
    const cpwMat = makeFacadeMat(cpwTex, 0.28, 0.24, true);
    const travMat = regM(new THREE.MeshStandardMaterial({ map: travTex.map, roughness: 0.72, metalness: 0.04 }), { bounce: 0.65 });

    const limestoneMat = regM(new THREE.MeshStandardMaterial({ color: "#dfd8ca", roughness: 0.78 }));
    const darkSteelMat = regM(new THREE.MeshStandardMaterial({ color: "#4f5864", roughness: 0.52, metalness: 0.3 }), { bounce: 0.45 });
    const brushedSteelMat = regM(new THREE.MeshStandardMaterial({ color: "#c8cfd6", roughness: 0.24, metalness: 0.82 }), { bounce: 0.25 });
    const graniteDarkMat = regM(new THREE.MeshStandardMaterial({ color: "#5f6670", roughness: 0.72, metalness: 0.08 }), { bounce: 0.4 });
    const graniteWarmMat = regM(new THREE.MeshStandardMaterial({ color: "#9c968c", roughness: 0.74 }), { bounce: 0.4 });
    const marbleMat = regM(new THREE.MeshStandardMaterial({ color: "#f4f2ec", roughness: 0.52 }), { bounce: 0.45 });
    const bronzeMat = regM(new THREE.MeshStandardMaterial({ color: "#5e4c36", roughness: 0.42, metalness: 0.72 }), { bounce: 0.2 });
    const roofMat = regM(new THREE.MeshStandardMaterial({ color: "#686a6e", roughness: 0.92 }), { bounce: 0.15 });
    const navyMat = regM(new THREE.MeshStandardMaterial({ color: "#002855", roughness: 0.55 }), { bounce: 0.2 });
    const goldMat = regM(new THREE.MeshStandardMaterial({ color: "#e5a000", roughness: 0.36, metalness: 0.45 }), { bounce: 0.25 });

    const lobbyGlassMat = regM(
      new THREE.MeshStandardMaterial({
        map: lobbyTex.map,
        emissive: new THREE.Color("#ffffff"),
        emissiveMap: lobbyTex.emissive,
        emissiveIntensity: 0.18,
        roughness: 0.18,
        metalness: 0.22,
      }),
      { isGlass: true, glassGlow: false, bounce: 0.35 },
    );
    accentList.push(lobbyGlassMat);

    const metGlassMat = regM(
      new THREE.MeshStandardMaterial({
        color: "#3b2c32",
        emissive: new THREE.Color("#ff9d47"),
        emissiveIntensity: 0.18,
        roughness: 0.16,
        metalness: 0.45,
      }),
      { isGlass: true, glassGlow: false, bounce: 0.25 },
    );
    accentList.push(metGlassMat);

    const lanternMat = regM(
      new THREE.MeshStandardMaterial({
        color: "#a8c4dc",
        emissive: new THREE.Color("#d9ecff"),
        emissiveIntensity: 0.2,
        roughness: 0.2,
        metalness: 0.3,
        transparent: true,
        opacity: 0.88,
      }),
      { isGlass: true, glassGlow: false, bounce: 0.1 },
    );
    accentList.push(lanternMat);

    const waterMat = regM(
      new THREE.MeshStandardMaterial({
        color: "#2e7a9c",
        emissive: new THREE.Color("#3da9cc"),
        emissiveIntensity: 0.05,
        roughness: 0.12,
        metalness: 0.28,
        transparent: true,
        opacity: 0.86,
      }),
      { isGlass: false, bounce: 0.1 },
    );
    accentList.push(waterMat);

    const jetMat = new THREE.MeshBasicMaterial({
      color: "#e6f6ff",
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
    });

    const extrudeOf = (b: BuildingData | undefined, y0: number, y1: number, uS: number, vS: number, expand = 0) => {
      if (!b || y1 <= y0 + 0.1) return null;
      const res = buildWallAndRoof(b.pts, y0, y1, uS, vS, expand);
      regG(res.wall);
      regG(res.roof);
      return res;
    };

    const gGround = guiliano ? campus.heightAt(guiliano.obb.x, guiliano.obb.z) : 0;
    const tGround = tech ? campus.heightAt(tech.obb.x, tech.obb.z) : 0;

    // 1855 Broadway: podium + upper shaft + cornice
    const guilianoPodium = extrudeOf(guiliano, (guiliano?.base ?? 0) - 0.5, gGround + 8.4, 0.12, 0.12, 0.12);
    const guilianoShaft = extrudeOf(guiliano, gGround + 8.4, guiliano?.top ?? 40, 1 / 12, 1 / 14);
    const guilianoCap = extrudeOf(guiliano, (guiliano?.top ?? 40) - 1.1, (guiliano?.top ?? 40) + 0.8, 0.1, 0.1, 0.25);

    // 1849 Broadway: 2-story Student Activities Building
    const sabBody = extrudeOf(sab, (sab?.base ?? 0) - 0.5, sab?.top ?? 8, 1 / 9, 1 / 7.5);
    const sabCap = extrudeOf(sab, (sab?.top ?? 8) - 0.5, (sab?.top ?? 8) + 0.5, 0.1, 0.1, 0.22);

    // 16 W 61st St: rusticated limestone 2-story base + prewar brick shaft + cornice
    const techBase = extrudeOf(tech, (tech?.base ?? 0) - 0.5, tGround + 8.0, 0.1, 0.1, 0.14);
    const techShaft = extrudeOf(tech, tGround + 8.0, tech?.top ?? 46, 1 / 12, 1 / 14);
    const techCap = extrudeOf(tech, (tech?.top ?? 46) - 1.2, (tech?.top ?? 46) + 0.9, 0.1, 0.1, 0.35);

    // 33 W 60th, Beaumont, Auditorium
    const w33Body = extrudeOf(w33, (w33?.base ?? 0) - 0.5, w33?.top ?? 44, 1 / 12, 1 / 14);
    const beaumontBody = extrudeOf(beaumont, (beaumont?.base ?? 0) - 0.5, beaumont?.top ?? 90, 1 / 12, 1 / 14);
    const audBody = extrudeOf(auditorium, (auditorium?.base ?? 0) - 0.5, auditorium?.top ?? 52, 1 / 12, 1 / 14);

    // MAD (2 Columbus Circle)
    const madGround = mad ? campus.heightAt(mad.obb.x, mad.obb.z) : 0;
    const madBase = extrudeOf(mad, (mad?.base ?? 0) - 0.5, madGround + 4.8, 0.1, 0.1);
    const madShaft = extrudeOf(mad, madGround + 4.8, (mad?.top ?? 48) - 4.2, 1 / 16, 1 / 16, 0.15);
    const madCrown = extrudeOf(mad, (mad?.top ?? 48) - 4.2, mad?.top ?? 48, 0.1, 0.1);

    // 1 Central Park West
    const cpwGround = oneCpw ? campus.heightAt(oneCpw.obb.x, oneCpw.obb.z) : 0;
    const cpwBase = extrudeOf(oneCpw, (oneCpw?.base ?? 0) - 0.5, cpwGround + 14.5, 0.1, 0.1, 0.12);
    const cpwShaft = extrudeOf(oneCpw, cpwGround + 14.5, (oneCpw?.top ?? 178) - 4.0, 1 / 14, 1 / 14);
    const cpwCrown = extrudeOf(oneCpw, (oneCpw?.top ?? 178) - 4.0, oneCpw?.top ?? 178, 0.1, 0.1, 0.35);

    // Lincoln Center: Met Opera, Geffen, Koch
    const metBody = extrudeOf(metOpera, (metOpera?.base ?? 0) - 0.5, metOpera?.top ?? 37, 1 / 12, 1 / 12);
    const metEastEdge = metOpera ? edgeFacing(polygonEdges(metOpera.pts), 90) : null;
    const metArchGeom = metEastEdge && metOpera
      ? regG(createMetOperaArchPanel(Math.min(metEastEdge.len - 2, 58), Math.min(metOpera.height - 6, 28), 5))
      : null;

    const geffenBody = extrudeOf(geffen, (geffen?.base ?? 0) - 0.5, geffen?.top ?? 27, 1 / 12, 1 / 12);
    const kochBody = extrudeOf(koch, (koch?.base ?? 0) - 0.5, koch?.top ?? 31, 1 / 12, 1 / 12);

    // Deutsche Bank twin tower crown lanterns
    const dbLanterns = deutscheParts.map((b) => extrudeOf(b, b.top - 0.5, b.top + 14.0, 0.1, 0.1, 0.1));

    return {
      geoms,
      mats,
      texs,
      jetMat,
      glowList,
      accentList,
      guilianoMat,
      buffMat,
      beigeMat,
      creamMat,
      madMat,
      cpwMat,
      travMat,
      limestoneMat,
      darkSteelMat,
      brushedSteelMat,
      graniteDarkMat,
      graniteWarmMat,
      marbleMat,
      bronzeMat,
      roofMat,
      navyMat,
      goldMat,
      lobbyGlassMat,
      metGlassMat,
      lanternMat,
      waterMat,
      gGround,
      tGround,
      madGround,
      cpwGround,
      guilianoPodium,
      guilianoShaft,
      guilianoCap,
      sabBody,
      sabCap,
      techBase,
      techShaft,
      techCap,
      w33Body,
      beaumontBody,
      audBody,
      madBase,
      madShaft,
      madCrown,
      cpwBase,
      cpwShaft,
      cpwCrown,
      metBody,
      metEastEdge,
      metArchGeom,
      geffenBody,
      kochBody,
      dbLanterns,
    };
  }, [campus, guiliano, sab, tech, w33, beaumont, auditorium, mad, oneCpw, metOpera, geffen, koch, deutscheParts]);

  useEffect(() => {
    nightGlowMats.current = assets.glowList;
    warmAccentMats.current = assets.accentList;
    return () => {
      for (const g of assets.geoms) g.dispose();
      for (const m of assets.mats) m.dispose();
      for (const t of assets.texs) t.dispose();
      assets.jetMat.dispose();
    };
  }, [assets]);

  // Precompute front facade edges for NYIT entrances & Lincoln Center colonnades
  const gFront = useMemo(() => (guiliano ? edgeFacing(polygonEdges(guiliano.pts), 90) : null), [guiliano]);
  const sabFront = useMemo(() => (sab ? edgeFacing(polygonEdges(sab.pts), 90) : null), [sab]);
  const techFront = useMemo(() => (tech ? edgeFacing(polygonEdges(tech.pts), 0) : null), [tech]);
  const w33Front = useMemo(() => (w33 ? edgeFacing(polygonEdges(w33.pts), 180) : null), [w33]);
  const audFront = useMemo(() => (auditorium ? edgeFacing(polygonEdges(auditorium.pts), 90) : null), [auditorium]);

  const monument = campus.props?.monument;
  const monY = monument ? campus.heightAt(monument.x, monument.z) : 0;

  // Fountains (filter out tiny or overlapping with Columbus Monument)
  const fountains = useMemo(() => {
    const out: { x: number; z: number; y: number; r: number; key: string }[] = [];
    for (const [i, f] of (campus.props?.fountains ?? []).entries()) {
      if (f.pts.length < 3) continue;
      const cx = f.pts.reduce((s, p) => s + p[0], 0) / f.pts.length;
      const cz = f.pts.reduce((s, p) => s + p[1], 0) / f.pts.length;
      if (monument && Math.hypot(cx - monument.x, cz - monument.z) < 22) continue;
      const r = Math.min(11, Math.max(2.6, Math.hypot(f.pts[0][0] - cx, f.pts[0][1] - cz)));
      out.push({ x: cx, z: cz, y: campus.heightAt(cx, cz), r, key: f.name ?? `f-${i}` });
    }
    return out;
  }, [campus, monument]);

  // Monument pedestal collider
  const monumentColliders = useMemo<StaticShape[]>(() => {
    if (!monument) return [];
    return [
      { type: "cylinder", x: monument.x, y: monY + 1.5, z: monument.z, halfHeight: 1.5, radius: 5.2 },
    ];
  }, [monument, monY]);

  useFrame(({ clock }) => {
    const nf = live.nightFactor;
    const glowIntensity = nf * 1.1;
    const glows = nightGlowMats.current;
    for (let i = 0; i < glows.length; i++) {
      glows[i].emissiveIntensity = glowIntensity;
    }
    const accent = warmAccentMats.current;
    if (accent.length >= 4) {
      accent[0].emissiveIntensity = 0.08 + nf * 0.95; // lobby glass
      accent[1].emissiveIntensity = 0.14 + nf * 1.35; // Met Opera arches
      accent[2].emissiveIntensity = 0.12 + nf * 1.25; // Deutsche Bank crown lanterns
      accent[3].emissiveIntensity = 0.04 + nf * 0.45; // fountain water uplight
    }
    const t = clock.getElapsedTime();
    jetRefs.current.forEach((mesh, i) => {
      if (!mesh) return;
      const pulse = 0.84 + 0.18 * Math.sin(t * 3.1 + i * 1.4);
      mesh.scale.set(1, pulse, 1);
    });
  });

  // 1 CPW stainless-steel open-lattice globe position (south plaza facing Columbus Circle)
  const globePos = useMemo<[number, number, number] | null>(() => {
    if (!oneCpw || !monument) return null;
    const dx = monument.x - oneCpw.obb.x;
    const dz = monument.z - oneCpw.obb.z;
    const L = Math.hypot(dx, dz) || 1;
    const gx = oneCpw.obb.x + (dx / L) * 32;
    const gz = oneCpw.obb.z + (dz / L) * 32;
    return [gx, campus.heightAt(gx, gz), gz];
  }, [oneCpw, monument, campus]);

  return (
    <group>
      {/* 1. Edward Guiliano Global Center — 1855 Broadway */}
      {guiliano && assets.guilianoPodium && assets.guilianoShaft && assets.guilianoCap && (
        <group>
          <mesh geometry={assets.guilianoPodium.wall} material={assets.darkSteelMat} castShadow receiveShadow />
          <mesh geometry={assets.guilianoShaft.wall} material={assets.guilianoMat} castShadow receiveShadow />
          <mesh geometry={assets.guilianoShaft.roof} material={assets.roofMat} receiveShadow />
          <mesh geometry={assets.guilianoCap.wall} material={assets.limestoneMat} castShadow receiveShadow />
          <mesh geometry={assets.guilianoCap.roof} material={assets.roofMat} receiveShadow />
          {/* Rooftop mechanical penthouse */}
          <mesh
            position={[guiliano.obb.x, guiliano.top + 2.6, guiliano.obb.z]}
            rotation={[0, -guiliano.obb.angle, 0]}
            material={assets.graniteDarkMat}
            castShadow
            receiveShadow
          >
            <boxGeometry args={[Math.min(14, guiliano.obb.length * 0.42), 4.6, Math.min(10, guiliano.obb.width * 0.42)]} />
          </mesh>
          {/* Broadway grand lobby glass + cantilevered canopy + abstract navy/gold/white flags */}
          {gFront && (
            <group position={edgePose(gFront, 0, 0.22, assets.gGround)} rotation={[0, gFront.rotY, 0]}>
              <mesh position={[0, 3.8, 0.08]} material={assets.lobbyGlassMat}>
                <boxGeometry args={[Math.min(gFront.len - 2.4, 20), 6.8, 0.16]} />
              </mesh>
              {/* Dark-steel lobby vertical mullions */}
              {[-6, -2, 2, 6].map((mx) =>
                Math.abs(mx) < gFront.len * 0.42 ? (
                  <mesh key={mx} position={[mx, 3.8, 0.18]} material={assets.darkSteelMat}>
                    <boxGeometry args={[0.22, 7.0, 0.22]} />
                  </mesh>
                ) : null,
              )}
              {/* Cantilevered entrance canopy */}
              <mesh position={[0, 4.4, 1.35]} material={assets.darkSteelMat} castShadow>
                <boxGeometry args={[Math.min(gFront.len - 3, 12.5), 0.36, 2.5]} />
              </mesh>
              {/* Subtle abstract navy & gold accent fascia band (no text/logo) */}
              <mesh position={[0, 4.48, 2.62]} material={assets.navyMat}>
                <boxGeometry args={[Math.min(gFront.len - 3, 12.5), 0.24, 0.05]} />
              </mesh>
              <mesh position={[0, 4.30, 2.62]} material={assets.goldMat}>
                <boxGeometry args={[Math.min(gFront.len - 3, 12.5), 0.1, 0.05]} />
              </mesh>
              {/* 3 angled chrome flagpoles with abstract color-field banners */}
              {([-2.8, 0, 2.8] as const).map((fx, i) => (
                <group key={fx} position={[fx, 6.2, 0.2]} rotation={[0.55, 0, 0]}>
                  <mesh position={[0, 2.1, 0]} material={assets.brushedSteelMat}>
                    <cylinderGeometry args={[0.04, 0.05, 4.2, 8]} />
                  </mesh>
                  <mesh
                    position={[0, 3.2, 0.55]}
                    material={i === 0 ? assets.navyMat : i === 1 ? assets.goldMat : assets.marbleMat}
                  >
                    <boxGeometry args={[0.04, 1.5, 1.05]} />
                  </mesh>
                </group>
              ))}
            </group>
          )}
        </group>
      )}

      {/* 2. Student Activities Building — 1849 Broadway */}
      {sab && assets.sabBody && assets.sabCap && (
        <group>
          <mesh geometry={assets.sabBody.wall} material={assets.creamMat} castShadow receiveShadow />
          <mesh geometry={assets.sabBody.roof} material={assets.roofMat} receiveShadow />
          <mesh geometry={assets.sabCap.wall} material={assets.limestoneMat} castShadow receiveShadow />
          <mesh geometry={assets.sabCap.roof} material={assets.roofMat} receiveShadow />
          {sabFront && (
            <group position={edgePose(sabFront, 0, 0.16, campus.heightAt(sab.obb.x, sab.obb.z))} rotation={[0, sabFront.rotY, 0]}>
              <mesh position={[0, 2.1, 0.08]} material={assets.lobbyGlassMat}>
                <boxGeometry args={[Math.min(sabFront.len - 1.0, 7.2), 3.6, 0.14]} />
              </mesh>
              <mesh position={[0, 4.05, 1.0]} rotation={[0.25, 0, 0]} material={assets.navyMat} castShadow>
                <boxGeometry args={[Math.min(sabFront.len - 0.8, 7.6), 0.18, 2.0]} />
              </mesh>
            </group>
          )}
        </group>
      )}

      {/* 3. New Technology Building — 16 West 61st Street */}
      {tech && assets.techBase && assets.techShaft && assets.techCap && (
        <group>
          <mesh geometry={assets.techBase.wall} material={assets.limestoneMat} castShadow receiveShadow />
          <mesh geometry={assets.techShaft.wall} material={assets.buffMat} castShadow receiveShadow />
          <mesh geometry={assets.techShaft.roof} material={assets.roofMat} receiveShadow />
          <mesh geometry={assets.techCap.wall} material={assets.limestoneMat} castShadow receiveShadow />
          <mesh geometry={assets.techCap.roof} material={assets.roofMat} receiveShadow />
          <mesh
            position={[tech.obb.x, tech.top + 2.5, tech.obb.z]}
            rotation={[0, -tech.obb.angle, 0]}
            material={assets.graniteDarkMat}
            castShadow
          >
            <boxGeometry args={[Math.min(16, tech.obb.length * 0.35), 4.2, Math.min(12, tech.obb.width * 0.42)]} />
          </mesh>
          {techFront && (
            <group position={edgePose(techFront, 0, 0.24, assets.tGround)} rotation={[0, techFront.rotY, 0]}>
              <mesh position={[0, 3.0, 0.08]} material={assets.lobbyGlassMat}>
                <boxGeometry args={[Math.min(techFront.len - 6, 16), 5.2, 0.16]} />
              </mesh>
              <mesh position={[0, 4.2, 1.2]} material={assets.darkSteelMat} castShadow>
                <boxGeometry args={[9.5, 0.32, 2.2]} />
              </mesh>
              <mesh position={[0, 4.28, 2.32]} material={assets.navyMat}>
                <boxGeometry args={[9.5, 0.2, 0.04]} />
              </mesh>
            </group>
          )}
        </group>
      )}

      {/* 4. 33 West 60th Street */}
      {w33 && assets.w33Body && (
        <group>
          <mesh geometry={assets.w33Body.wall} material={assets.beigeMat} castShadow receiveShadow />
          <mesh geometry={assets.w33Body.roof} material={assets.roofMat} receiveShadow />
          {w33Front && (
            <group position={edgePose(w33Front, 0, 0.14, campus.heightAt(w33.obb.x, w33.obb.z))} rotation={[0, w33Front.rotY, 0]}>
              <mesh position={[0, 2.4, 0.08]} material={assets.lobbyGlassMat}>
                <boxGeometry args={[Math.min(w33Front.len - 4, 10), 4.0, 0.14]} />
              </mesh>
              <mesh position={[0, 3.8, 0.95]} material={assets.darkSteelMat} castShadow>
                <boxGeometry args={[6.4, 0.26, 1.8]} />
              </mesh>
            </group>
          )}
        </group>
      )}

      {/* 5. 26–30 W 61st St (The Beaumont) & 1871 Broadway (NYIT Auditorium) */}
      {beaumont && assets.beaumontBody && (
        <group>
          <mesh geometry={assets.beaumontBody.wall} material={assets.buffMat} castShadow receiveShadow />
          <mesh geometry={assets.beaumontBody.roof} material={assets.roofMat} receiveShadow />
        </group>
      )}
      {auditorium && assets.audBody && (
        <group>
          <mesh geometry={assets.audBody.wall} material={assets.creamMat} castShadow receiveShadow />
          <mesh geometry={assets.audBody.roof} material={assets.roofMat} receiveShadow />
          {audFront && (
            <group position={edgePose(audFront, 0, 0.18, campus.heightAt(auditorium.obb.x, auditorium.obb.z))} rotation={[0, audFront.rotY, 0]}>
              <mesh position={[0, 3.0, 0.08]} material={assets.lobbyGlassMat}>
                <boxGeometry args={[Math.min(audFront.len - 4, 18), 5.2, 0.16]} />
              </mesh>
              <mesh position={[0, 4.6, 1.4]} material={assets.darkSteelMat} castShadow>
                <boxGeometry args={[11.5, 0.55, 2.6]} />
              </mesh>
            </group>
          )}
        </group>
      )}

      {/* 6. Museum of Arts and Design — 2 Columbus Circle */}
      {mad && assets.madBase && assets.madShaft && assets.madCrown && (
        <group>
          <mesh geometry={assets.madBase.wall} material={assets.lobbyGlassMat} receiveShadow />
          <mesh geometry={assets.madShaft.wall} material={assets.madMat} castShadow receiveShadow />
          <mesh geometry={assets.madCrown.wall} material={assets.lobbyGlassMat} />
          <mesh geometry={assets.madCrown.roof} material={assets.roofMat} receiveShadow />
        </group>
      )}

      {/* 7. 1 Central Park West + stainless-steel open-lattice globe sculpture */}
      {oneCpw && assets.cpwBase && assets.cpwShaft && assets.cpwCrown && (
        <group>
          <mesh geometry={assets.cpwBase.wall} material={assets.graniteDarkMat} castShadow receiveShadow />
          <mesh geometry={assets.cpwShaft.wall} material={assets.cpwMat} castShadow receiveShadow />
          <mesh geometry={assets.cpwCrown.wall} material={assets.brushedSteelMat} />
          <mesh geometry={assets.cpwCrown.roof} material={assets.roofMat} receiveShadow />
          {globePos && (
            <group position={globePos}>
              <mesh position={[0, 0.7, 0]} material={assets.graniteDarkMat} castShadow receiveShadow>
                <cylinderGeometry args={[1.6, 1.9, 1.4, 24]} />
              </mesh>
              <group position={[0, 4.1, 0]}>
                {[0, Math.PI / 3, (Math.PI * 2) / 3].map((ry) => (
                  <mesh key={ry} rotation={[0, ry, 0]} material={assets.brushedSteelMat}>
                    <torusGeometry args={[2.5, 0.08, 10, 36]} />
                  </mesh>
                ))}
                <mesh rotation={[Math.PI / 2, 0, 0]} material={assets.brushedSteelMat}>
                  <torusGeometry args={[2.5, 0.08, 10, 36]} />
                </mesh>
                <mesh position={[0, 1.25, 0]} rotation={[Math.PI / 2, 0, 0]} material={assets.brushedSteelMat}>
                  <torusGeometry args={[2.15, 0.06, 8, 32]} />
                </mesh>
                <mesh position={[0, -1.25, 0]} rotation={[Math.PI / 2, 0, 0]} material={assets.brushedSteelMat}>
                  <torusGeometry args={[2.15, 0.06, 8, 32]} />
                </mesh>
              </group>
            </group>
          )}
        </group>
      )}

      {/* 8. Lincoln Center — Metropolitan Opera House (5 soaring travertine arches + warm glass) */}
      {metOpera && assets.metBody && (
        <group>
          <mesh geometry={assets.metBody.wall} material={assets.travMat} castShadow receiveShadow />
          <mesh geometry={assets.metBody.roof} material={assets.roofMat} receiveShadow />
          {assets.metEastEdge && assets.metArchGeom && (
            <group
              position={edgePose(assets.metEastEdge, 0, 1.4, campus.heightAt(metOpera.obb.x, metOpera.obb.z))}
              rotation={[0, assets.metEastEdge.rotY, 0]}
            >
              <mesh position={[0, 14, -1.0]} material={assets.metGlassMat}>
                <boxGeometry args={[Math.min(assets.metEastEdge.len - 2.5, 57), Math.min(metOpera.height - 6.5, 27), 0.35]} />
              </mesh>
              <mesh geometry={assets.metArchGeom} material={assets.travMat} castShadow receiveShadow />
            </group>
          )}
        </group>
      )}

      {/* 9. David Geffen Hall & David H. Koch Theater */}
      {geffen && assets.geffenBody && (
        <group>
          <mesh geometry={assets.geffenBody.wall} material={assets.travMat} castShadow receiveShadow />
          <mesh geometry={assets.geffenBody.roof} material={assets.roofMat} receiveShadow />
          <LincolnColonnade b={geffen} campus={campus} facing={180} travMat={assets.travMat} glassMat={assets.lobbyGlassMat} />
        </group>
      )}
      {koch && assets.kochBody && (
        <group>
          <mesh geometry={assets.kochBody.wall} material={assets.travMat} castShadow receiveShadow />
          <mesh geometry={assets.kochBody.roof} material={assets.roofMat} receiveShadow />
          <LincolnColonnade b={koch} campus={campus} facing={0} travMat={assets.travMat} glassMat={assets.lobbyGlassMat} />
        </group>
      )}

      {/* 10. Deutsche Bank Center Twin Tower Illuminated Crown Lanterns */}
      {assets.dbLanterns.map((l, i) =>
        l ? <mesh key={`db-lantern-${i}`} geometry={l.wall} material={assets.lanternMat} /> : null,
      )}

      {/* 11. Columbus Monument & Douglas Leigh Fountains (76 ft / 23 m) */}
      {monument && (
        <group position={[monument.x, monY + 0.35, monument.z]}>
          {/* Stepped circular dark-granite plaza plinth (deep skirt so it never floats on slope) */}
          <mesh position={[0, -0.58, 0]} material={assets.graniteDarkMat} receiveShadow>
            <cylinderGeometry args={[15.5, 16.4, 2.0, 48]} />
          </mesh>
          <mesh position={[0, 0.56, 0]} material={assets.graniteWarmMat} receiveShadow>
            <cylinderGeometry args={[12.4, 12.8, 0.36, 48]} />
          </mesh>
          {/* Tiered circular fountain basin water disc (castShadow=false!) */}
          <mesh position={[0, 0.78, 0]} rotation={[-Math.PI / 2, 0, 0]} material={assets.waterMat}>
            <circleGeometry args={[11.6, 48]} />
          </mesh>
          {/* Animated pulsing fountain jet ring */}
          {Array.from({ length: 12 }, (_, i) => {
            const a = (i / 12) * Math.PI * 2;
            return (
              <mesh
                key={`cc-jet-${i}`}
                ref={(el) => {
                  jetRefs.current[i] = el;
                }}
                position={[Math.cos(a) * 8.6, 2.3, Math.sin(a) * 8.6]}
                material={assets.jetMat}
              >
                <coneGeometry args={[0.28, 3.2, 8, 1, true]} />
              </mesh>
            );
          })}
          {/* 4-stepped granite pedestal (8.5 m total) */}
          <mesh position={[0, 1.5, 0]} material={assets.graniteWarmMat} castShadow receiveShadow>
            <boxGeometry args={[7.4, 1.6, 7.4]} />
          </mesh>
          <mesh position={[0, 3.2, 0]} material={assets.graniteWarmMat} castShadow receiveShadow>
            <boxGeometry args={[5.4, 2.0, 5.4]} />
          </mesh>
          <mesh position={[0, 6.2, 0]} material={assets.graniteWarmMat} castShadow receiveShadow>
            <boxGeometry args={[3.6, 4.2, 3.6]} />
          </mesh>
          <mesh position={[0, 8.6, 0]} material={assets.graniteDarkMat} castShadow receiveShadow>
            <boxGeometry args={[4.1, 0.7, 4.1]} />
          </mesh>
          {/* Bronze bas-relief plaque panels on 4 sides */}
          {[0, Math.PI / 2, Math.PI, -Math.PI / 2].map((ry) => (
            <mesh key={ry} position={[Math.sin(ry) * 1.84, 6.0, Math.cos(ry) * 1.84]} rotation={[0, ry, 0]} material={assets.bronzeMat}>
              <boxGeometry args={[2.1, 1.3, 0.08]} />
            </mesh>
          ))}
          {/* 8.4 m tapered granite rostral column */}
          <mesh position={[0, 13.1, 0]} material={assets.graniteWarmMat} castShadow receiveShadow>
            <cylinderGeometry args={[0.78, 1.02, 8.4, 24]} />
          </mesh>
          {/* 3 pairs of protruding bronze ship-prow rostra */}
          {[10.8, 12.8, 14.8].map((ry) => (
            <group key={ry} position={[0, ry, 0]}>
              <mesh position={[1.3, 0, 0]} rotation={[0, 0, -0.35]} material={assets.bronzeMat}>
                <boxGeometry args={[1.6, 0.34, 0.42]} />
              </mesh>
              <mesh position={[-1.3, 0, 0]} rotation={[0, 0, 0.35]} material={assets.bronzeMat}>
                <boxGeometry args={[1.6, 0.34, 0.42]} />
              </mesh>
            </group>
          ))}
          {/* Capital */}
          <mesh position={[0, 17.6, 0]} material={assets.graniteWarmMat} castShadow>
            <cylinderGeometry args={[1.28, 0.86, 0.8, 24]} />
          </mesh>
          {/* 4.3 m Carrara white marble standing figure silhouette */}
          <mesh position={[0, 18.4, 0]} material={assets.marbleMat} castShadow>
            <cylinderGeometry args={[0.85, 0.95, 0.8, 16]} />
          </mesh>
          <mesh position={[0, 20.4, 0]} material={assets.marbleMat} castShadow>
            <cylinderGeometry args={[0.42, 0.62, 3.2, 16]} />
          </mesh>
          <mesh position={[0, 22.35, 0]} material={assets.marbleMat} castShadow>
            <sphereGeometry args={[0.36, 14, 14]} />
          </mesh>
        </group>
      )}
      <StaticShapes shapes={monumentColliders} />

      {/* 12. Lincoln Center Revson Fountain & decorative park fountains */}
      {fountains.map((f, idx) => (
        <group key={f.key} position={[f.x, f.y, f.z]}>
          <mesh position={[0, 0.28, 0]} material={assets.graniteDarkMat} receiveShadow>
            <cylinderGeometry args={[f.r + 0.55, f.r + 0.7, 0.56, 36]} />
          </mesh>
          <mesh position={[0, 0.58, 0]} rotation={[-Math.PI / 2, 0, 0]} material={assets.waterMat}>
            <circleGeometry args={[f.r, 36]} />
          </mesh>
          <mesh
            ref={(el) => {
              jetRefs.current[12 + idx] = el;
            }}
            position={[0, 2.8, 0]}
            material={assets.jetMat}
          >
            <coneGeometry args={[0.6, 4.6, 12, 1, true]} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

function LincolnColonnade({
  b,
  campus,
  facing,
  travMat,
  glassMat,
}: {
  b: BuildingData;
  campus: Campus;
  facing: number;
  travMat: THREE.MeshStandardMaterial;
  glassMat: THREE.MeshStandardMaterial;
}) {
  const edge = useMemo(() => edgeFacing(polygonEdges(b.pts), facing), [b.pts, facing]);
  if (!edge) return null;
  const gY = campus.heightAt(b.obb.x, b.obb.z);
  const w = Math.min(edge.len - 2, 56);
  const h = Math.min(b.height - 2, 24);
  const piers = Math.max(6, Math.min(12, Math.floor(w / 5.2)));
  return (
    <group position={edgePose(edge, 0, 1.1, gY)} rotation={[0, edge.rotY, 0]}>
      <mesh position={[0, h / 2, -0.7]} material={glassMat}>
        <boxGeometry args={[w - 1, h - 2.4, 0.28]} />
      </mesh>
      <mesh position={[0, h - 0.9, 0.2]} material={travMat} castShadow>
        <boxGeometry args={[w + 1.2, 2.2, 2.6]} />
      </mesh>
      {Array.from({ length: piers }, (_, i) => {
        const px = -w / 2 + (i / (piers - 1)) * w;
        return (
          <mesh key={i} position={[px, h / 2 - 0.5, 0.8]} material={travMat} castShadow receiveShadow>
            <boxGeometry args={[1.05, h - 1.5, 1.35]} />
          </mesh>
        );
      })}
    </group>
  );
}
