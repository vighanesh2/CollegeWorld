"use client";

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { edgeFacing, polygonEdges, type BuildingEdge } from "@/lib/game/building-geom";
import type { BuildingData, Campus, XZ } from "@/lib/game/campus-data";
import { applyLookToMaterial } from "@/lib/game/look-uniforms";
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
  skipFace?: (mx: number, mz: number, nx: number, nz: number) => boolean,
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
    if (skipFace?.((ax + bx) * 0.5, (az + bz) * 0.5, nx, nz)) continue;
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
  // 1966 Horace Ginsbern modernist: warm light-gray masonry/glazed brick piers + continuous dark-framed ribbon windows
  return makeFacadeTextures(1855, (ctx, ectx, s) => {
    ctx.fillStyle = "#c5bfb4";
    ctx.fillRect(0, 0, s, s);
    // Subtle stone panel texture
    for (let i = 0; i < 600; i++) {
      const x = hash2(i, 1, 1855) * s;
      const y = hash2(i, 2, 1855) * s;
      ctx.fillStyle = hash2(i, 3, 1855) > 0.5 ? "rgba(255,255,255,0.06)" : "rgba(60,55,48,0.06)";
      ctx.fillRect(x, y, 6 + hash2(i, 4, 1855) * 14, 3);
    }
    const rows = 4;
    const cols = 4;
    const rh = s / rows;
    const cw = s / cols;
    for (let r = 0; r < rows; r++) {
      const y0 = r * rh;
      // Spandrel stone band + recessed dark slate trim
      ctx.fillStyle = "#c5bfb4";
      ctx.fillRect(0, y0, s, rh * 0.34);
      ctx.fillStyle = "#a59f94";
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
        // Crisp warm light-gray masonry structural vertical pier
        ctx.fillStyle = "#c8c2b7";
        ctx.fillRect(x0, y0, 15, rh);
        ctx.fillStyle = "#a59f94";
        ctx.fillRect(x0 + 13, y0, 2, rh);
        ctx.fillStyle = "#d8d3c9";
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
  // Brad Cloepfil Museum of Arts and Design: toned warm-gray terracotta panels + carved horizontal/vertical light-slit grooves
  return makeFacadeTextures(2002, (ctx, ectx, s) => {
    ctx.fillStyle = "#d2cec4";
    ctx.fillRect(0, 0, s, s);
    // Stippled iridescent terracotta tile grid
    for (let y = 0; y < s; y += 32) {
      for (let x = 0; x < s; x += 64) {
        const h = hash2(x, y, 2002);
        const shade = 202 + Math.floor(h * 18);
        ctx.fillStyle = `rgb(${shade},${shade - 2},${shade - 7})`;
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

function make1CpwTex(): FacadeTexSet {
  // 1 Central Park West: dark bronze-black reflective curtain wall glass + crisp brushed-stainless/chrome horizontal spandrel bands
  return makeFacadeTextures(1001, (ctx, ectx, s) => {
    ctx.fillStyle = "#252326";
    ctx.fillRect(0, 0, s, s);
    const rows = 4;
    const cols = 6;
    const rh = s / rows;
    const cw = s / cols;
    for (let r = 0; r < rows; r++) {
      const y0 = r * rh;
      // Crisp bright brushed-stainless/chrome horizontal spandrel band
      const bandH = rh * 0.24;
      ctx.fillStyle = "#b8bcc0";
      ctx.fillRect(0, y0, s, bandH);
      ctx.fillStyle = "#d4d8dc";
      ctx.fillRect(0, y0 + 2, s, 4);
      ctx.fillStyle = "#8a9096";
      ctx.fillRect(0, y0 + bandH - 4, s, 4);
      ctx.fillStyle = "#181619";
      ctx.fillRect(0, y0 + bandH, s, 3);
      for (let c = 0; c < cols; c++) {
        const x0 = c * cw;
        const v = hash2(c, r, 1001);
        const gy = y0 + bandH + 3;
        const gh = rh - bandH - 6;
        // Dark bronze-black reflective glass pane
        ctx.fillStyle = v > 0.62 ? "#2b282c" : v > 0.3 ? "#252326" : "#1e1c1f";
        ctx.fillRect(x0 + 3, gy, cw - 6, gh);
        // Subtle reflective highlight band
        ctx.fillStyle = "rgba(195,205,215,0.1)";
        ctx.fillRect(x0 + 3, gy, cw - 6, gh * (0.2 + v * 0.22));
        if (hash2(c + 11, r * 2, 1001) > 0.56) {
          ectx.fillStyle = glowColor(v);
          ectx.fillRect(x0 + 5, gy + 4, cw - 10, gh - 8);
        }
        // Sleek stainless/dark-bronze vertical mullion
        ctx.fillStyle = c % 2 === 0 ? "#a4a9ae" : "#3a373c";
        ctx.fillRect(x0, y0, c % 2 === 0 ? 4 : 3, rh);
      }
      ctx.fillStyle = "#7a8086";
      ctx.fillRect(0, y0 + rh - 3, s, 3);
    }
  });
}

function makeParkLoggiaTex(): FacadeTexSet {
  // SOM Park Loggia (1865 Broadway): sculptural warm pale-terracotta/cream gridded concrete + deep recessed huge single-pane dark windows
  return makeFacadeTextures(1865, (ctx, ectx, s) => {
    ctx.fillStyle = "#c2b39c";
    ctx.fillRect(0, 0, s, s);
    // Subtle fluted terracotta/concrete grain
    for (let i = 0; i < 450; i++) {
      const x = hash2(i, 1, 1865) * s;
      const y = hash2(i, 2, 1865) * s;
      ctx.fillStyle = hash2(i, 3, 1865) > 0.5 ? "rgba(255,248,236,0.06)" : "rgba(80,66,50,0.06)";
      ctx.fillRect(x, y, 8 + hash2(i, 4, 1865) * 16, 4);
    }
    const rows = 3;
    const cols = 3;
    const rh = s / rows;
    const cw = s / cols;
    const pier = 26;
    const spandrel = 28;
    for (let r = 0; r < rows; r++) {
      const y0 = r * rh;
      for (let c = 0; c < cols; c++) {
        const x0 = c * cw;
        const wx = x0 + pier;
        const wy = y0 + spandrel;
        const ww = cw - pier * 2;
        const wh = rh - spandrel * 2;
        // Deep sculpted recess shadow & sunlit inner sill
        ctx.fillStyle = "#6c6050";
        ctx.fillRect(wx - 7, wy - 7, ww + 14, wh + 14);
        ctx.fillStyle = "#4b4236";
        ctx.fillRect(wx - 4, wy - 4, ww + 8, wh + 8);
        ctx.fillStyle = "#d5c8b4";
        ctx.fillRect(wx - 6, wy + wh + 3, ww + 12, 4);
        // Oversized crisp dark-slate single-pane glass
        const v = hash2(c, r, 1865);
        ctx.fillStyle = v > 0.5 ? "#202b36" : "#18212b";
        ctx.fillRect(wx, wy, ww, wh);
        // Subtle daylight sheen
        ctx.fillStyle = "rgba(180,208,232,0.11)";
        ctx.fillRect(wx, wy, ww, wh * (0.24 + v * 0.2));
        // Subtle warm night interior glow
        if (hash2(c * 7 + 2, r * 3 + 1, 1865) > 0.44) {
          ectx.fillStyle = glowColor(v);
          ectx.fillRect(wx + 3, wy + 4, ww - 6, wh - 8);
        }
        // Crisp beveled outer terracotta pier & spandrel highlights
        ctx.fillStyle = "#d2c4ae";
        ctx.fillRect(x0, y0, 3, rh);
        ctx.fillRect(x0, y0, cw, 3);
        ctx.fillStyle = "#9e8f7a";
        ctx.fillRect(x0 + cw - 2, y0, 2, rh);
        ctx.fillRect(x0, y0 + rh - 2, cw, 2);
      }
    }
  });
}

function makeSabUpperTex(): FacadeTexSet {
  // 1849 Broadway 2nd-story warm limestone/gray commercial facade with dark-bronze framed ribbon windows
  return makeFacadeTextures(1849, (ctx, ectx, s) => {
    ctx.fillStyle = "#b8b1a4";
    ctx.fillRect(0, 0, s, s);
    for (let y = 0; y < s; y += 32) {
      for (let x = 0; x < s; x += 64) {
        const h = hash2(x, y, 1849);
        ctx.fillStyle = h > 0.5 ? "rgba(255,252,245,0.06)" : "rgba(65,58,48,0.06)";
        ctx.fillRect(x + 1, y + 1, 62, 30);
      }
    }
    // Dark-bronze framed 2nd-floor continuous ribbon window band
    const wy = Math.round(s * 0.24);
    const wh = Math.round(s * 0.54);
    ctx.fillStyle = "#2b241d";
    ctx.fillRect(0, wy - 10, s, wh + 20);
    ctx.fillStyle = "#948d81";
    ctx.fillRect(0, wy + wh + 10, s, 8);
    const cols = 4;
    const cw = s / cols;
    for (let c = 0; c < cols; c++) {
      const x0 = c * cw;
      const px = x0 + 10;
      const pw = cw - 20;
      const v = hash2(c, 1, 1849);
      ctx.fillStyle = v > 0.5 ? "#2e3d4c" : "#253240";
      ctx.fillRect(px, wy, pw, wh);
      ctx.fillStyle = "rgba(185,212,235,0.12)";
      ctx.fillRect(px, wy, pw, wh * 0.34);
      if (v > 0.28) {
        ectx.fillStyle = glowColor(v);
        ectx.fillRect(px + 2, wy + 3, pw - 4, wh - 6);
      }
      // Dark-bronze intermediate mullion
      ctx.fillStyle = "#2b241d";
      ctx.fillRect(x0 + cw * 0.5 - 3, wy, 6, wh);
      ectx.fillStyle = "#000000";
      ectx.fillRect(x0 + cw * 0.5 - 4, wy, 8, wh);
    }
  });
}

function makeGraniteBaseTex(): FacadeTexSet {
  // 6-story dark-granite & glass commercial base (The Beaumont, 1982)
  return makeFacadeTextures(2660, (ctx, ectx, s) => {
    ctx.fillStyle = "#3f444c";
    ctx.fillRect(0, 0, s, s);
    const rows = 3;
    const cols = 4;
    const rh = s / rows;
    const cw = s / cols;
    for (let r = 0; r < rows; r++) {
      const y0 = r * rh;
      ctx.fillStyle = "#343940";
      ctx.fillRect(0, y0, s, rh * 0.3);
      ctx.fillStyle = "#525862";
      ctx.fillRect(0, y0 + rh * 0.3, s, 3);
      for (let c = 0; c < cols; c++) {
        const x0 = c * cw;
        const px = x0 + 14;
        const pw = cw - 28;
        const py = y0 + rh * 0.34;
        const ph = rh * 0.58;
        const v = hash2(c, r, 2660);
        ctx.fillStyle = v > 0.5 ? "#24303c" : "#1c2630";
        ctx.fillRect(px, py, pw, ph);
        ctx.fillStyle = "rgba(175,205,230,0.1)";
        ctx.fillRect(px, py, pw, ph * 0.3);
        if (hash2(c * 3, r + 5, 2660) > 0.45) {
          ectx.fillStyle = glowColor(v);
          ectx.fillRect(px + 2, py + 3, pw - 4, ph - 6);
        }
        ctx.fillStyle = "#484e57";
        ctx.fillRect(x0, y0, 14, rh);
        ctx.fillRect(x0 + cw - 14, y0, 14, rh);
      }
    }
  });
}

function makeRusticatedLimestoneTex(): FacadeTexSet {
  // Warm rusticated Indiana limestone ashlar courses (1914 Locomobile / 16 W 61st St base)
  return makeFacadeTextures(1914, (ctx, _ectx, s) => {
    ctx.fillStyle = "#c4baa4";
    ctx.fillRect(0, 0, s, s);
    for (let y = 0; y < s; y += 32) {
      const offset = ((y / 32) % 2) * 48;
      for (let x = -48; x < s + 48; x += 96) {
        const h = hash2(x, y, 1914);
        ctx.fillStyle = h > 0.55 ? "rgba(255,250,238,0.1)" : h < 0.35 ? "rgba(75,65,50,0.08)" : "rgba(0,0,0,0)";
        ctx.fillRect(x + offset + 2, y + 2, 92, 28);
        ctx.fillStyle = "rgba(78,68,52,0.28)";
        ctx.fillRect(x + offset, y, 2, 32);
      }
      ctx.fillStyle = "rgba(72,62,48,0.34)";
      ctx.fillRect(0, y, s, 4);
      ctx.fillStyle = "rgba(250,244,230,0.22)";
      ctx.fillRect(0, y + 4, s, 2);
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
    const sabUpperTex = regT(makeSabUpperTex());
    const techBrickTex = regT(makePrewarBrickTex("#7a543c", 1661));
    const rusticatedTex = regT(makeRusticatedLimestoneTex());
    const beaumontBrickTex = regT(makePrewarBrickTex("#8b5a44", 2661));
    const graniteBaseTex = regT(makeGraniteBaseTex());
    const w33BrickTex = regT(makePrewarBrickTex("#a88e6d", 3360));
    const parkLoggiaTex = regT(makeParkLoggiaTex());
    const madTex = regT(makeMadTex());
    const cpwTex = regT(make1CpwTex());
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
    const sabUpperMat = makeFacadeMat(sabUpperTex, 0.72, 0.08);
    const techBrickMat = makeFacadeMat(techBrickTex, 0.84, 0.05);
    const indianaLimestoneMat = regM(
      new THREE.MeshStandardMaterial({ map: rusticatedTex.map, roughness: 0.78, metalness: 0.04 }),
      { bounce: 0.65 },
    );
    const beaumontBrickMat = makeFacadeMat(beaumontBrickTex, 0.8, 0.06);
    const graniteBaseMat = makeFacadeMat(graniteBaseTex, 0.56, 0.16);
    const w33BrickMat = makeFacadeMat(w33BrickTex, 0.84, 0.05);
    const parkLoggiaMat = makeFacadeMat(parkLoggiaTex, 0.64, 0.1);
    const madMat = makeFacadeMat(madTex, 0.62, 0.08);
    const cpwMat = makeFacadeMat(cpwTex, 0.24, 0.32, true);
    const travMat = regM(new THREE.MeshStandardMaterial({ map: travTex.map, roughness: 0.72, metalness: 0.04 }), { bounce: 0.65 });

    const limestoneMat = regM(new THREE.MeshStandardMaterial({ color: "#cbc3b4", roughness: 0.78 }));
    const sabWallMat = regM(new THREE.MeshStandardMaterial({ color: "#b8b1a4", roughness: 0.76 }));
    const charcoalMat = regM(new THREE.MeshStandardMaterial({ color: "#2d3138", roughness: 0.72, metalness: 0.12 }), { bounce: 0.3 });
    const darkBronzeMat = regM(new THREE.MeshStandardMaterial({ color: "#2e261f", roughness: 0.42, metalness: 0.62 }), { bounce: 0.22 });
    const darkSteelMat = regM(new THREE.MeshStandardMaterial({ color: "#4f5864", roughness: 0.52, metalness: 0.3 }), { bounce: 0.45 });
    const brushedSteelMat = regM(new THREE.MeshStandardMaterial({ color: "#c8cfd6", roughness: 0.24, metalness: 0.82 }), { bounce: 0.25 });
    const graniteDarkMat = regM(new THREE.MeshStandardMaterial({ color: "#5f6670", roughness: 0.72, metalness: 0.08 }), { bounce: 0.4 });
    const graniteWarmMat = regM(new THREE.MeshStandardMaterial({ color: "#9c968c", roughness: 0.74 }), { bounce: 0.4 });
    const marbleMat = regM(new THREE.MeshStandardMaterial({ color: "#f4f2ec", roughness: 0.52 }), { bounce: 0.45 });
    const roofMat = regM(new THREE.MeshStandardMaterial({ color: "#686a6e", roughness: 0.92 }), { bounce: 0.15 });
    const navyMat = regM(new THREE.MeshStandardMaterial({ color: "#002855", roughness: 0.55 }), { bounce: 0.2 });
    const goldMat = regM(new THREE.MeshStandardMaterial({ color: "#e5a000", roughness: 0.36, metalness: 0.45 }), { bounce: 0.25 });
    const awningNavyMat = regM(new THREE.MeshStandardMaterial({ color: "#0b2b52", roughness: 0.78 }), { bounce: 0.18 });
    const awningGoldMat = regM(new THREE.MeshStandardMaterial({ color: "#d89a14", roughness: 0.45, metalness: 0.25 }), { bounce: 0.22 });
    const sofaMat = regM(new THREE.MeshStandardMaterial({ color: "#1d2d44", roughness: 0.88 }), { bounce: 0.18 });
    const slateBoardMat = regM(new THREE.MeshStandardMaterial({ color: "#1b2026", roughness: 0.78 }), { bounce: 0.12 });
    const walnutMat = regM(
      new THREE.MeshStandardMaterial({
        color: "#6b472c",
        emissive: new THREE.Color("#5a3a22"),
        emissiveIntensity: 0.18,
        roughness: 0.62,
      }),
      { bounce: 0.18 },
    );
    const cafeFloorMat = regM(
      new THREE.MeshStandardMaterial({
        color: "#6e5844",
        emissive: new THREE.Color("#5c4632"),
        emissiveIntensity: 0.18,
        roughness: 0.64,
      }),
      { bounce: 0.2 },
    );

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

    const clearGlassMat = regM(
      new THREE.MeshStandardMaterial({
        color: "#b8d6ea",
        roughness: 0.05,
        metalness: 0.22,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
      }),
      { isGlass: true, glassGlow: false, bounce: 0.12 },
    );
    const galleryWallMat = regM(
      new THREE.MeshStandardMaterial({
        color: "#e4dacb",
        emissive: new THREE.Color("#f0d6b2"),
        emissiveIntensity: 0.38,
        roughness: 0.84,
      }),
      { bounce: 0.35 },
    );
    const pendantMat = regM(
      new THREE.MeshStandardMaterial({
        color: "#ffe4b5",
        emissive: new THREE.Color("#ffcc77"),
        emissiveIntensity: 0.9,
        roughness: 0.22,
      }),
      { isGlass: false, bounce: 0.0 },
    );
    const awningGlowMat = regM(
      new THREE.MeshStandardMaterial({
        color: "#ffe4ba",
        emissive: new THREE.Color("#ffd088"),
        emissiveIntensity: 0.32,
        roughness: 0.65,
      }),
      { isGlass: false, bounce: 0.0 },
    );
    const galleryFloorMat = regM(
      new THREE.MeshStandardMaterial({
        color: "#d4ccc0",
        emissive: new THREE.Color("#e8d3b5"),
        emissiveIntensity: 0.22,
        roughness: 0.55,
      }),
      { bounce: 0.25 },
    );
    const oakMat = regM(
      new THREE.MeshStandardMaterial({
        color: "#b08254",
        emissive: new THREE.Color("#c98f54"),
        emissiveIntensity: 0.24,
        roughness: 0.58,
      }),
      { bounce: 0.2 },
    );
    const ledStripMat = regM(
      new THREE.MeshStandardMaterial({
        color: "#fff8eb",
        emissive: new THREE.Color("#ffebc2"),
        emissiveIntensity: 0.85,
        roughness: 0.2,
      }),
      { isGlass: false, bounce: 0.0 },
    );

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
    accentList.push(ledStripMat);
    accentList.push(galleryWallMat);
    accentList.push(pendantMat);
    accentList.push(awningGlowMat);

    const jetMat = new THREE.MeshBasicMaterial({
      color: "#e6f6ff",
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
    });

    const extrudeOf = (
      b: BuildingData | undefined,
      y0: number,
      y1: number,
      uS: number,
      vS: number,
      expand = 0,
      skipFace?: (mx: number, mz: number, nx: number, nz: number) => boolean,
    ) => {
      if (!b || y1 <= y0 + 0.1) return null;
      const res = buildWallAndRoof(b.pts, y0, y1, uS, vS, expand, skipFace);
      regG(res.wall);
      regG(res.roof);
      return res;
    };

    const gGround = guiliano ? campus.heightAt(guiliano.obb.x, guiliano.obb.z) : 0;
    const sabGround = sab ? campus.heightAt(sab.obb.x, sab.obb.z) : 0;
    const tGround = tech ? campus.heightAt(tech.obb.x, tech.obb.z) : 0;
    const bGround = beaumont ? campus.heightAt(beaumont.obb.x, beaumont.obb.z) : 0;
    const audGround = auditorium ? campus.heightAt(auditorium.obb.x, auditorium.obb.z) : 0;

    // 1855 Broadway: open-front ground podium (east Broadway & north W 61st faces recessed as 3D glass storefronts) + limestone belt + upper shaft + cornice
    const gCx = guiliano?.obb.x ?? 0;
    const gCz = guiliano?.obb.z ?? 0;
    const guilianoPodium = extrudeOf(
      guiliano,
      (guiliano?.base ?? 0) - 0.5,
      gGround + 7.1,
      0.12,
      0.12,
      0.04,
      (mx, mz, nx, nz) => (Math.abs(nx) > 0.65 && mx > gCx + 4) || (Math.abs(nz) > 0.65 && mz < gCz - 4),
    );
    const guilianoBelt = extrudeOf(guiliano, gGround + 7.0, gGround + 8.55, 0.1, 0.1, 0.14);
    const guilianoShaft = extrudeOf(guiliano, gGround + 8.4, guiliano?.top ?? 40, 1 / 12, 1 / 14);
    const guilianoCap = extrudeOf(guiliano, (guiliano?.top ?? 40) - 1.1, (guiliano?.top ?? 40) + 0.8, 0.1, 0.1, 0.25);

    // 1849 Broadway: 2-story Student Activities Building (split lower open-east Metro Café + upper 2nd-story ribbon facade)
    const sabCx = sab?.obb.x ?? 0;
    const sabSplitY = sabGround + 4.0;
    const sabLower = extrudeOf(
      sab,
      (sab?.base ?? 0) - 0.5,
      sabSplitY,
      0.12,
      0.12,
      0,
      (mx, _mz, nx) => Math.abs(nx) > 0.65 && mx > sabCx + 4,
    );
    const sabUpperH = Math.max(2.6, (sab?.top ?? 30) - sabSplitY);
    const sabUpper = extrudeOf(sab, sabSplitY, sab?.top ?? 30, 1 / 9, 1 / sabUpperH);
    const sabCap = extrudeOf(sab, (sab?.top ?? 30) - 0.45, (sab?.top ?? 30) + 0.45, 0.1, 0.1, 0.22);

    // Skew-matched recessed floor/ceiling slab for Metro Café interior (stays strictly inside Broadway-skewed footprint)
    const sabEastEdge = sab ? edgeFacing(polygonEdges(sab.pts), 90) : null;
    const sabHalfW = sabEastEdge ? sabEastEdge.len / 2 - 0.05 : 4.4;
    const sabDepth = 2.4;
    const sabSlabShape = new THREE.Shape([
      new THREE.Vector2(-sabHalfW, 0.02),
      new THREE.Vector2(sabHalfW, 0.02),
      new THREE.Vector2(sabHalfW + 0.9, sabDepth + 0.02),
      new THREE.Vector2(-sabHalfW + 1.42, sabDepth + 0.02),
    ]);
    const sabRoomSlabGeom = regG(new THREE.ExtrudeGeometry(sabSlabShape, { depth: 0.18, bevelEnabled: false }));
    sabRoomSlabGeom.rotateX(-Math.PI / 2);

    // 16 W 61st St: rusticated Indiana limestone 2-story base + warm brown brick shaft + cornice
    const techBase = extrudeOf(tech, (tech?.base ?? 0) - 0.5, tGround + 8.0, 1 / 8, 1 / 8, 0.14);
    const techShaft = extrudeOf(tech, tGround + 8.0, tech?.top ?? 46, 1 / 12, 1 / 14);
    const techCap = extrudeOf(tech, (tech?.top ?? 46) - 1.2, (tech?.top ?? 46) + 0.9, 0.1, 0.1, 0.35);

    // 33 W 60th St: warm buff/tan commercial brick + limestone cornice
    const w33Body = extrudeOf(w33, (w33?.base ?? 0) - 0.5, w33?.top ?? 44, 1 / 12, 1 / 14);
    const w33Cap = extrudeOf(w33, (w33?.top ?? 44) - 1.0, (w33?.top ?? 44) + 0.7, 0.1, 0.1, 0.3);

    // 26–30 W 61st St (The Beaumont, 1982): 6-story dark-granite & glass commercial base + reddish-brown brick shaft
    const beaumontBase = extrudeOf(beaumont, (beaumont?.base ?? 0) - 0.5, bGround + 21.0, 1 / 10, 1 / 10.5, 0.14);
    const beaumontBelt = extrudeOf(beaumont, bGround + 20.8, bGround + 21.7, 0.1, 0.1, 0.22);
    const beaumontShaft = extrudeOf(beaumont, bGround + 21.0, beaumont?.top ?? 90, 1 / 12, 1 / 14);

    // 1871 / 1865 Broadway (Park Loggia / Target block): clean dark-granite/charcoal base + gridded terracotta-and-concrete shaft
    const audBase = extrudeOf(auditorium, (auditorium?.base ?? 0) - 0.5, audGround + 7.2, 0.1, 0.1, 0.08);
    const audShaft = extrudeOf(auditorium, audGround + 7.2, auditorium?.top ?? 52, 1 / 14, 1 / 12);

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
      sabUpperMat,
      techBrickMat,
      indianaLimestoneMat,
      beaumontBrickMat,
      graniteBaseMat,
      w33BrickMat,
      parkLoggiaMat,
      madMat,
      cpwMat,
      travMat,
      limestoneMat,
      sabWallMat,
      charcoalMat,
      darkBronzeMat,
      darkSteelMat,
      brushedSteelMat,
      graniteDarkMat,
      graniteWarmMat,
      marbleMat,
      roofMat,
      navyMat,
      goldMat,
      awningNavyMat,
      awningGoldMat,
      awningGlowMat,
      sofaMat,
      slateBoardMat,
      walnutMat,
      cafeFloorMat,
      pendantMat,
      lobbyGlassMat,
      clearGlassMat,
      galleryWallMat,
      galleryFloorMat,
      oakMat,
      ledStripMat,
      metGlassMat,
      lanternMat,
      waterMat,
      gGround,
      sabGround,
      tGround,
      madGround,
      cpwGround,
      guilianoPodium,
      guilianoBelt,
      guilianoShaft,
      guilianoCap,
      sabLower,
      sabUpper,
      sabCap,
      sabRoomSlabGeom,
      sabHalfW,
      techBase,
      techShaft,
      techCap,
      w33Body,
      w33Cap,
      beaumontBase,
      beaumontBelt,
      beaumontShaft,
      audBase,
      audShaft,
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
  const gNorth = useMemo(() => (guiliano ? edgeFacing(polygonEdges(guiliano.pts), 0) : null), [guiliano]);
  const sabFront = useMemo(() => (sab ? edgeFacing(polygonEdges(sab.pts), 90) : null), [sab]);
  const techFront = useMemo(() => (tech ? edgeFacing(polygonEdges(tech.pts), 0) : null), [tech]);
  const w33Front = useMemo(() => (w33 ? edgeFacing(polygonEdges(w33.pts), 180) : null), [w33]);

  // Fountains (skip within 26 m of Columbus Circle monument so dedicated ColumbusCircle.tsx renders cleanly)
  const fountains = useMemo(() => {
    const mon = campus.props?.monument;
    const out: { x: number; z: number; y: number; r: number; key: string }[] = [];
    for (const [i, f] of (campus.props?.fountains ?? []).entries()) {
      if (f.pts.length < 3) continue;
      const cx = f.pts.reduce((s, p) => s + p[0], 0) / f.pts.length;
      const cz = f.pts.reduce((s, p) => s + p[1], 0) / f.pts.length;
      if (mon && Math.hypot(cx - mon.x, cz - mon.z) < 26) continue;
      const r = Math.min(11, Math.max(2.6, Math.hypot(f.pts[0][0] - cx, f.pts[0][1] - cz)));
      out.push({ x: cx, z: cz, y: campus.heightAt(cx, cz), r, key: f.name ?? `f-${i}` });
    }
    return out;
  }, [campus]);

  useFrame(({ clock }) => {
    const nf = live.nightFactor;
    const glowIntensity = nf * 1.1;
    const glows = nightGlowMats.current;
    for (let i = 0; i < glows.length; i++) {
      glows[i].emissiveIntensity = glowIntensity;
    }
    const accent = warmAccentMats.current;
    if (accent.length >= 8) {
      accent[0].emissiveIntensity = 0.08 + nf * 0.95; // lobby glass
      accent[1].emissiveIntensity = 0.14 + nf * 1.35; // Met Opera arches
      accent[2].emissiveIntensity = 0.12 + nf * 1.25; // Deutsche Bank crown lanterns
      accent[3].emissiveIntensity = 0.04 + nf * 0.45; // fountain water uplight
      accent[4].emissiveIntensity = 0.72 + nf * 1.45; // NYIT lobby recessed LED strips
      accent[5].emissiveIntensity = 0.38 + nf * 0.45; // gallery wall warm interior illumination
      accent[6].emissiveIntensity = 0.9 + nf * 1.45; // Metro Café hanging amber pendant lamps
      accent[7].emissiveIntensity = 0.32 + nf * 0.65; // Metro Café awning subtle underside glow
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
    const mon = campus.props?.monument;
    if (!oneCpw || !mon) return null;
    const dx = mon.x - oneCpw.obb.x;
    const dz = mon.z - oneCpw.obb.z;
    const L = Math.hypot(dx, dz) || 1;
    const gx = oneCpw.obb.x + (dx / L) * 32;
    const gz = oneCpw.obb.z + (dz / L) * 32;
    return [gx, campus.heightAt(gx, gz), gz];
  }, [oneCpw, campus]);

  return (
    <group>
      {/* 1. Edward Guiliano Global Center — 1855 Broadway */}
      {guiliano && assets.guilianoPodium && assets.guilianoBelt && assets.guilianoShaft && assets.guilianoCap && (
        <group>
          <mesh geometry={assets.guilianoPodium.wall} material={assets.graniteDarkMat} castShadow receiveShadow />
          <mesh geometry={assets.guilianoBelt.wall} material={assets.limestoneMat} castShadow receiveShadow />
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
          {/* Broadway & W 61st St recessed 3D double-height glass lobby & art gallery storefronts */}
          {[
            { edge: gFront, isMain: true },
            { edge: gNorth, isMain: false },
          ].map(({ edge, isMain }, faceIdx) => {
            if (!edge) return null;
            const fullW = edge.len;
            const pierW = isMain ? 1.5 : 1.3;
            const spanW = Math.max(8, fullW - pierW * 2);
            const h = 7.05;
            const depth = 2.6;
            const bayCount = Math.max(4, Math.round(spanW / 2.2));
            const bayW = spanW / bayCount;
            const mullionXs: number[] = [];
            for (let i = 0; i <= bayCount; i++) {
              mullionXs.push(-spanW / 2 + i * bayW);
            }
            const doorW = isMain ? 2.8 : 0;
            const kickSideW = Math.max(1, (spanW - doorW) / 2);
            const colXs = [-spanW * 0.34, -spanW * 0.12, spanW * 0.12, spanW * 0.34];
            const artXs = [-spanW * 0.36, -spanW * 0.2, spanW * 0.2, spanW * 0.36];
            return (
              <group key={faceIdx} position={edgePose(edge, 0, 0.0, assets.gGround)} rotation={[0, edge.rotY, 0]}>
                {/* Recessed 3D interior room: warm limestone gallery wall, oak accent, terrazzo floor, lit ceiling */}
                <mesh position={[0, h / 2, -depth]} material={assets.galleryWallMat} receiveShadow>
                  <boxGeometry args={[fullW + 0.2, h + 0.4, 0.24]} />
                </mesh>
                <mesh position={[0, 0.08, -depth / 2]} material={assets.galleryFloorMat} receiveShadow>
                  <boxGeometry args={[fullW + 0.2, 0.22, depth + 0.2]} />
                </mesh>
                <mesh position={[0, h - 0.08, -depth / 2]} material={assets.galleryWallMat}>
                  <boxGeometry args={[fullW + 0.2, 0.22, depth + 0.2]} />
                </mesh>
                {/* Solid limestone/granite side return walls & outer structural piers */}
                {([-1, 1] as const).map((side) => (
                  <group key={side}>
                    <mesh
                      position={[side * (fullW / 2 - pierW / 2), h / 2, -depth / 2 + 0.08]}
                      material={assets.limestoneMat}
                      castShadow
                      receiveShadow
                    >
                      <boxGeometry args={[pierW, h + 0.2, depth + 0.32]} />
                    </mesh>
                    {/* Dark granite base plinth wrapping each pier */}
                    <mesh
                      position={[side * (fullW / 2 - pierW / 2), 0.34, 0.06]}
                      material={assets.graniteDarkMat}
                    >
                      <boxGeometry args={[pierW + 0.08, 0.72, 0.42]} />
                    </mesh>
                  </group>
                ))}
                {/* Recessed warm oak feature panel & modern reception desk on main Broadway entrance */}
                {isMain && (
                  <>
                    <mesh position={[0, 2.3, -depth + 0.16]} material={assets.oakMat}>
                      <boxGeometry args={[5.2, 3.8, 0.08]} />
                    </mesh>
                    {/* 5 thin vertical oak acoustic slats across the feature wall */}
                    {([-2.0, -1.0, 0, 1.0, 2.0] as const).map((sx) => (
                      <mesh key={sx} position={[sx, 2.3, -depth + 0.22]} material={assets.walnutMat}>
                        <boxGeometry args={[0.09, 3.68, 0.06]} />
                      </mesh>
                    ))}
                    <mesh position={[0, 0.56, -depth + 1.05]} material={assets.oakMat} castShadow>
                      <boxGeometry args={[3.4, 1.05, 0.78]} />
                    </mesh>
                    <mesh position={[0, 1.11, -depth + 1.05]} material={assets.marbleMat}>
                      <boxGeometry args={[3.52, 0.08, 0.88]} />
                    </mesh>
                    {/* 2 sleek modern lounge seating sofas flanking the reception area */}
                    {([-4.2, 4.2] as const).map((lx) => (
                      <group key={lx} position={[lx, 0.19, -1.65]}>
                        <mesh position={[0, 0.3, 0]} material={assets.sofaMat} castShadow>
                          <boxGeometry args={[1.75, 0.22, 0.72]} />
                        </mesh>
                        <mesh position={[0, 0.56, -0.27]} material={assets.sofaMat} castShadow>
                          <boxGeometry args={[1.75, 0.34, 0.16]} />
                        </mesh>
                        {([-0.74, 0.74] as const).map((fx) =>
                          ([-0.24, 0.24] as const).map((fz) => (
                            <mesh key={`${fx}-${fz}`} position={[fx, 0.1, fz]} material={assets.brushedSteelMat}>
                              <boxGeometry args={[0.045, 0.2, 0.045]} />
                            </mesh>
                          )),
                        )}
                      </group>
                    ))}
                  </>
                )}
                {/* Framed abstract gallery panels (echoing street-level exhibition gallery, no text/copyrighted art) */}
                {artXs.map((ax, ai) => (
                  <group key={ai} position={[ax, 2.35, -depth + 0.16]}>
                    <mesh material={assets.darkSteelMat}>
                      <boxGeometry args={[1.45, 1.85, 0.05]} />
                    </mesh>
                    <mesh
                      position={[0, 0, 0.035]}
                      material={
                        ai % 3 === 0 ? assets.navyMat : ai % 3 === 1 ? assets.goldMat : assets.graniteWarmMat
                      }
                    >
                      <boxGeometry args={[1.25, 1.65, 0.02]} />
                    </mesh>
                  </group>
                ))}
                {/* Interior structural limestone lobby columns */}
                {colXs.map((cx, ci) => (
                  <mesh key={ci} position={[cx, h / 2, -1.05]} material={assets.limestoneMat} castShadow>
                    <boxGeometry args={[0.56, h - 0.1, 0.56]} />
                  </mesh>
                ))}
                {/* Glowing linear recessed ceiling LED light strips */}
                {[-spanW * 0.3, 0, spanW * 0.3].map((lx, li) => (
                  <mesh key={li} position={[lx, h - 0.22, -depth * 0.52]} material={assets.ledStripMat}>
                    <boxGeometry args={[spanW * 0.22, 0.06, 0.22]} />
                  </mesh>
                ))}
                {/* Translucent sky-reflective low-iron architectural curtain-wall glass */}
                <mesh position={[0, h / 2, 0.02]} material={assets.clearGlassMat}>
                  <planeGeometry args={[spanW, h - 0.1]} />
                </mesh>
                {/* Dark granite base knee-wall kickplate (split cleanly around the main double doors) */}
                {isMain ? (
                  ([-1, 1] as const).map((side) => (
                    <mesh
                      key={side}
                      position={[side * (doorW / 2 + kickSideW / 2), 0.24, 0.08]}
                      material={assets.graniteDarkMat}
                    >
                      <boxGeometry args={[kickSideW, 0.48, 0.22]} />
                    </mesh>
                  ))
                ) : (
                  <mesh position={[0, 0.24, 0.08]} material={assets.graniteDarkMat}>
                    <boxGeometry args={[spanW, 0.48, 0.22]} />
                  </mesh>
                )}
                {/* Slender 3D anodized-aluminum vertical curtain-wall mullions */}
                {mullionXs.map((mx, mi) => (
                  <mesh key={mi} position={[mx, h / 2, 0.09]} material={assets.darkSteelMat}>
                    <boxGeometry args={[0.11, h, 0.24]} />
                  </mesh>
                ))}
                {/* Primary door-head transom (3.05 m), upper transom (5.1 m), and header beam */}
                <mesh position={[0, 3.05, 0.1]} material={assets.darkSteelMat}>
                  <boxGeometry args={[spanW + 0.1, 0.22, 0.28]} />
                </mesh>
                <mesh position={[0, 5.1, 0.08]} material={assets.darkSteelMat}>
                  <boxGeometry args={[spanW + 0.1, 0.12, 0.22]} />
                </mesh>
                <mesh position={[0, h - 0.08, 0.1]} material={assets.darkSteelMat}>
                  <boxGeometry args={[spanW + 0.2, 0.24, 0.32]} />
                </mesh>
                {/* Main Broadway double-door glass vestibule frames, stainless pull bars & slim canopy with tension rods */}
                {isMain && (
                  <>
                    {([-doorW / 2, 0, doorW / 2] as const).map((dx, di) => (
                      <mesh key={di} position={[dx, 1.52, 0.12]} material={assets.brushedSteelMat}>
                        <boxGeometry args={[di === 1 ? 0.06 : 0.1, 3.04, 0.14]} />
                      </mesh>
                    ))}
                    <mesh position={[0, 2.98, 0.12]} material={assets.brushedSteelMat}>
                      <boxGeometry args={[doorW + 0.1, 0.1, 0.14]} />
                    </mesh>
                    {/* Brushed-steel vertical door pull handles */}
                    {([-0.22, 0.22] as const).map((hx, hi) => (
                      <mesh key={hi} position={[hx, 1.18, 0.24]} material={assets.brushedSteelMat}>
                        <cylinderGeometry args={[0.025, 0.025, 1.05, 8]} />
                      </mesh>
                    ))}
                    {/* Slim architectural steel-and-glass entrance canopy */}
                    <mesh position={[0, 3.38, 1.12]} material={assets.darkSteelMat} castShadow>
                      <boxGeometry args={[Math.min(spanW - 1.5, 9.2), 0.16, 2.15]} />
                    </mesh>
                    <mesh position={[0, 3.43, 2.21]} material={assets.navyMat}>
                      <boxGeometry args={[Math.min(spanW - 1.5, 9.2), 0.11, 0.04]} />
                    </mesh>
                    <mesh position={[0, 3.33, 2.21]} material={assets.goldMat}>
                      <boxGeometry args={[Math.min(spanW - 1.5, 9.2), 0.06, 0.04]} />
                    </mesh>
                    {/* 2 diagonal stainless-steel tension tie rods supporting the canopy */}
                    {([-3.2, 3.2] as const).map((rx, ri) => (
                      <mesh
                        key={ri}
                        position={[rx, 4.25, 1.02]}
                        rotation={[0.72, 0, 0]}
                        material={assets.brushedSteelMat}
                      >
                        <cylinderGeometry args={[0.022, 0.022, 2.55, 6]} />
                      </mesh>
                    ))}
                    {/* 3 angled chrome flagpoles with abstract color-field banners */}
                    {([-2.8, 0, 2.8] as const).map((fx, i) => (
                      <group key={fx} position={[fx, 7.6, 0.16]} rotation={[0.55, 0, 0]}>
                        <mesh position={[0, 2.0, 0]} material={assets.brushedSteelMat}>
                          <cylinderGeometry args={[0.04, 0.05, 4.0, 8]} />
                        </mesh>
                        <mesh
                          position={[0, 3.05, 0.52]}
                          material={i === 0 ? assets.navyMat : i === 1 ? assets.goldMat : assets.marbleMat}
                        >
                          <boxGeometry args={[0.04, 1.45, 1.0]} />
                        </mesh>
                      </group>
                    ))}
                  </>
                )}
              </group>
            );
          })}
        </group>
      )}

      {/* 2. Student Activities Building — 1849 Broadway (NYIT Metro Café) */}
      {sab && assets.sabLower && assets.sabUpper && assets.sabCap && (
        <group>
          <mesh geometry={assets.sabLower.wall} material={assets.sabWallMat} castShadow receiveShadow />
          <mesh geometry={assets.sabUpper.wall} material={assets.sabUpperMat} castShadow receiveShadow />
          <mesh geometry={assets.sabUpper.roof} material={assets.roofMat} receiveShadow />
          <mesh geometry={assets.sabCap.wall} material={assets.charcoalMat} castShadow receiveShadow />
          <mesh geometry={assets.sabCap.roof} material={assets.roofMat} receiveShadow />
          {sabFront && (() => {
            const fullW = sabFront.len;
            const halfW = assets.sabHalfW;
            const pierW = 0.72;
            const spanW = Math.max(4.5, fullW - pierW * 2);
            const h = 4.0;
            const depth = 2.4;
            const leftBack = -halfW + 1.42;
            const rightBack = halfW + 0.9;
            const backW = rightBack - leftBack;
            const backCx = (leftBack + rightBack) * 0.5;
            const lDx = leftBack - (-halfW + 0.08);
            const lDz = -depth + 0.04;
            const lLen = Math.hypot(lDx, lDz);
            const lRy = Math.atan2(-lDx, -lDz);
            const rDx = rightBack - (halfW - 0.08);
            const rDz = -depth + 0.04;
            const rLen = Math.hypot(rDx, rDz);
            const rRy = Math.atan2(-rDx, -rDz);
            const doorX = 0.25;
            const doorW = 1.85;
            const leftKickW = Math.max(0.4, doorX - doorW / 2 + spanW / 2);
            const rightKickW = Math.max(0.4, spanW / 2 - (doorX + doorW / 2));
            const awningW = spanW + 0.36;
            const mullionXs = [-spanW / 2, -2.25, doorX - doorW / 2, doorX + doorW / 2, 2.45, spanW / 2];
            return (
              <group position={edgePose(sabFront, 0, 0.0, assets.sabGround)} rotation={[0, sabFront.rotY, 0]}>
                {/* Recessed 3D café interior shell: warm wood floor, cream plaster walls & ceiling */}
                <mesh geometry={assets.sabRoomSlabGeom} position={[0, 0.0, 0]} material={assets.cafeFloorMat} receiveShadow />
                <mesh geometry={assets.sabRoomSlabGeom} position={[0, h - 0.18, 0]} material={assets.galleryWallMat} />
                <mesh position={[backCx, h / 2, -depth]} material={assets.galleryWallMat} receiveShadow>
                  <boxGeometry args={[backW + 0.16, h + 0.1, 0.2]} />
                </mesh>
                <mesh
                  position={[(-halfW + 0.08 + leftBack) * 0.5, h / 2, (-0.04 - depth) * 0.5]}
                  rotation={[0, lRy, 0]}
                  material={assets.galleryWallMat}
                >
                  <boxGeometry args={[0.14, h + 0.08, lLen + 0.12]} />
                </mesh>
                <mesh
                  position={[(halfW - 0.08 + rightBack) * 0.5, h / 2, (-0.04 - depth) * 0.5]}
                  rotation={[0, rRy, 0]}
                  material={assets.galleryWallMat}
                >
                  <boxGeometry args={[0.14, h + 0.08, rLen + 0.12]} />
                </mesh>
                {/* Outer limestone/gray framing piers with granite plinths */}
                {([-1, 1] as const).map((side) => (
                  <group key={side}>
                    <mesh
                      position={[side * (fullW / 2 - pierW / 2), h / 2, -0.06]}
                      material={assets.sabWallMat}
                      castShadow
                      receiveShadow
                    >
                      <boxGeometry args={[pierW, h + 0.08, 0.38]} />
                    </mesh>
                    <mesh
                      position={[side * (fullW / 2 - pierW / 2), 0.24, 0.04]}
                      material={assets.graniteDarkMat}
                    >
                      <boxGeometry args={[pierW + 0.06, 0.48, 0.24]} />
                    </mesh>
                  </group>
                ))}
                {/* Espresso/order counter (back-left): walnut front + white marble top + espresso machine */}
                <mesh position={[-1.1, 0.64, -1.72]} material={assets.walnutMat} castShadow receiveShadow>
                  <boxGeometry args={[2.45, 0.94, 0.66]} />
                </mesh>
                <mesh position={[-1.1, 1.14, -1.72]} material={assets.marbleMat} castShadow>
                  <boxGeometry args={[2.56, 0.08, 0.76]} />
                </mesh>
                <group position={[-1.65, 1.18, -1.74]}>
                  <mesh position={[0, 0.2, 0]} material={assets.brushedSteelMat}>
                    <boxGeometry args={[0.68, 0.4, 0.4]} />
                  </mesh>
                  <mesh position={[0, 0.24, 0.22]} material={assets.charcoalMat}>
                    <boxGeometry args={[0.54, 0.14, 0.12]} />
                  </mesh>
                  <mesh position={[0, 0.02, 0.22]} material={assets.brushedSteelMat}>
                    <boxGeometry args={[0.62, 0.04, 0.14]} />
                  </mesh>
                </group>
                {/* Dark slate backlit menu-board panel (abstract horizontal light-bar rows, zero text) */}
                <group position={[-1.05, 2.48, -depth + 0.14]}>
                  <mesh material={assets.darkBronzeMat}>
                    <boxGeometry args={[2.38, 1.12, 0.04]} />
                  </mesh>
                  <mesh position={[0, 0, 0.025]} material={assets.slateBoardMat}>
                    <boxGeometry args={[2.26, 1.0, 0.03]} />
                  </mesh>
                  {([-0.7, 0, 0.7] as const).map((bx) => (
                    <group key={bx} position={[bx, 0, 0.046]}>
                      <mesh position={[0, 0.34, 0]} material={assets.awningGoldMat}>
                        <boxGeometry args={[0.52, 0.055, 0.01]} />
                      </mesh>
                      {([0.16, 0.0, -0.16, -0.32] as const).map((by, bi) => (
                        <mesh key={by} position={[bi % 2 === 0 ? -0.02 : -0.06, by, 0]} material={assets.ledStripMat}>
                          <boxGeometry args={[bi % 2 === 0 ? 0.5 : 0.42, 0.035, 0.01]} />
                        </mesh>
                      ))}
                    </group>
                  ))}
                </group>
                {/* 2 small round bistro café tables with chair silhouettes near the glass */}
                {([
                  [1.65, -0.88],
                  [2.82, -1.06],
                ] as const).map(([tx, tz], ti) => (
                  <group key={ti} position={[tx, 0.18, tz]}>
                    <mesh position={[0, 0.02, 0]} material={assets.darkBronzeMat}>
                      <cylinderGeometry args={[0.2, 0.22, 0.04, 14]} />
                    </mesh>
                    <mesh position={[0, 0.36, 0]} material={assets.darkBronzeMat}>
                      <cylinderGeometry args={[0.035, 0.035, 0.68, 8]} />
                    </mesh>
                    <mesh position={[0, 0.72, 0]} material={assets.marbleMat} castShadow>
                      <cylinderGeometry args={[0.36, 0.36, 0.04, 18]} />
                    </mesh>
                    {([-1, 1] as const).map((cs) => (
                      <group key={cs} position={[cs * 0.48, 0, 0]}>
                        <mesh position={[0, 0.44, 0]} material={assets.darkBronzeMat}>
                          <boxGeometry args={[0.3, 0.04, 0.3]} />
                        </mesh>
                        <mesh position={[cs * 0.13, 0.64, 0]} material={assets.darkBronzeMat}>
                          <boxGeometry args={[0.04, 0.38, 0.28]} />
                        </mesh>
                        <mesh position={[0, 0.22, 0]} material={assets.darkBronzeMat}>
                          <cylinderGeometry args={[0.025, 0.03, 0.44, 6]} />
                        </mesh>
                      </group>
                    ))}
                  </group>
                ))}
                {/* 3 glowing amber hanging pendant lamps */}
                {([-1.55, 0.35, 2.25] as const).map((px) => (
                  <group key={px} position={[px, 0, -1.25]}>
                    <mesh position={[0, 3.4, 0]} material={assets.darkBronzeMat}>
                      <cylinderGeometry args={[0.012, 0.012, 0.84, 6]} />
                    </mesh>
                    <mesh position={[0, 2.94, 0]} material={assets.darkBronzeMat}>
                      <coneGeometry args={[0.18, 0.14, 14, 1, true]} />
                    </mesh>
                    <mesh position={[0, 2.84, 0]} material={assets.pendantMat}>
                      <sphereGeometry args={[0.09, 12, 10]} />
                    </mesh>
                  </group>
                ))}
                {/* Translucent reflective glass pane */}
                <mesh position={[0, h / 2, 0.02]} material={assets.clearGlassMat}>
                  <planeGeometry args={[spanW, h - 0.1]} />
                </mesh>
                {/* Split granite kickplate around double doors */}
                <mesh position={[-spanW / 2 + leftKickW / 2, 0.22, 0.06]} material={assets.graniteDarkMat}>
                  <boxGeometry args={[leftKickW, 0.44, 0.18]} />
                </mesh>
                <mesh position={[spanW / 2 - rightKickW / 2, 0.22, 0.06]} material={assets.graniteDarkMat}>
                  <boxGeometry args={[rightKickW, 0.44, 0.18]} />
                </mesh>
                {/* Dark-bronze vertical aluminum mullions, transom & header */}
                {mullionXs.map((mx, mi) => (
                  <mesh key={mi} position={[mx, h / 2, 0.08]} material={assets.darkBronzeMat}>
                    <boxGeometry args={[0.1, h, 0.22]} />
                  </mesh>
                ))}
                <mesh position={[0, 2.92, 0.08]} material={assets.darkBronzeMat}>
                  <boxGeometry args={[spanW + 0.1, 0.16, 0.22]} />
                </mesh>
                <mesh position={[0, h - 0.08, 0.09]} material={assets.darkBronzeMat}>
                  <boxGeometry args={[spanW + 0.2, 0.2, 0.26]} />
                </mesh>
                {/* Brushed-steel double-door frame with vertical pull bars */}
                <group position={[doorX, 0, 0]}>
                  {([-doorW / 2, 0, doorW / 2] as const).map((dx, di) => (
                    <mesh key={di} position={[dx, 1.44, 0.12]} material={assets.brushedSteelMat}>
                      <boxGeometry args={[di === 1 ? 0.05 : 0.09, 2.88, 0.12]} />
                    </mesh>
                  ))}
                  <mesh position={[0, 2.84, 0.12]} material={assets.brushedSteelMat}>
                    <boxGeometry args={[doorW + 0.08, 0.09, 0.12]} />
                  </mesh>
                  {([-0.18, 0.18] as const).map((hx, hi) => (
                    <mesh key={hi} position={[hx, 1.15, 0.22]} material={assets.brushedSteelMat}>
                      <cylinderGeometry args={[0.022, 0.022, 0.9, 8]} />
                    </mesh>
                  ))}
                </group>
                {/* Crisp sloped deep-navy canvas café awning with gold trim stripe & warm underside glow */}
                <mesh position={[0, 3.66, 0.86]} rotation={[0.32, 0, 0]} material={assets.awningNavyMat} castShadow>
                  <boxGeometry args={[awningW, 0.08, 1.82]} />
                </mesh>
                <mesh position={[0, 3.6, 0.86]} rotation={[0.32, 0, 0]} material={assets.awningGlowMat}>
                  <boxGeometry args={[awningW - 0.36, 0.02, 1.15]} />
                </mesh>
                <mesh position={[0, 3.29, 1.72]} material={assets.awningNavyMat} castShadow>
                  <boxGeometry args={[awningW, 0.24, 0.05]} />
                </mesh>
                <mesh position={[0, 3.19, 1.755]} material={assets.awningGoldMat}>
                  <boxGeometry args={[awningW, 0.055, 0.02]} />
                </mesh>
              </group>
            );
          })()}
        </group>
      )}

      {/* 3. New Technology Building — 16 West 61st Street (1914 Locomobile Co. Building) */}
      {tech && assets.techBase && assets.techShaft && assets.techCap && (
        <group>
          <mesh geometry={assets.techBase.wall} material={assets.indianaLimestoneMat} castShadow receiveShadow />
          <mesh geometry={assets.techShaft.wall} material={assets.techBrickMat} castShadow receiveShadow />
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
          {techFront && (() => {
            const winSpan = Math.min(techFront.len - 4.0, 24.0);
            const bays = 6;
            const bayW = winSpan / bays;
            const frameH = 5.4;
            return (
              <group position={edgePose(techFront, 0, 0.18, assets.tGround)} rotation={[0, techFront.rotY, 0]}>
                {/* Tall dark-bronze framed showroom ground-floor display windows */}
                {Array.from({ length: bays }, (_, bi) => {
                  const bx = -winSpan / 2 + bayW * (bi + 0.5);
                  const bw = bayW - 0.55;
                  return (
                    <group key={bi} position={[bx, 0.45 + frameH / 2, 0.04]}>
                      <mesh material={assets.darkBronzeMat}>
                        <boxGeometry args={[bw + 0.24, frameH + 0.24, 0.18]} />
                      </mesh>
                      <mesh position={[0, 0, 0.07]} material={assets.lobbyGlassMat}>
                        <boxGeometry args={[bw, frameH, 0.08]} />
                      </mesh>
                      {/* Center vertical bronze mullion & upper transom */}
                      <mesh position={[0, 0, 0.12]} material={assets.darkBronzeMat}>
                        <boxGeometry args={[0.09, frameH, 0.08]} />
                      </mesh>
                      <mesh position={[0, frameH * 0.22, 0.12]} material={assets.darkBronzeMat}>
                        <boxGeometry args={[bw, 0.14, 0.09]} />
                      </mesh>
                    </group>
                  );
                })}
                {/* Continuous granite base sill */}
                <mesh position={[0, 0.24, 0.08]} material={assets.graniteDarkMat}>
                  <boxGeometry args={[winSpan + 0.5, 0.48, 0.24]} />
                </mesh>
                {/* Crisp dark-bronze entrance canopy with slim navy accent trim */}
                <mesh position={[0, 4.35, 1.18]} material={assets.darkBronzeMat} castShadow>
                  <boxGeometry args={[10.2, 0.28, 2.2]} />
                </mesh>
                <mesh position={[0, 4.38, 2.3]} material={assets.navyMat}>
                  <boxGeometry args={[10.2, 0.12, 0.04]} />
                </mesh>
                <mesh position={[0, 4.24, 2.3]} material={assets.darkBronzeMat}>
                  <boxGeometry args={[10.2, 0.06, 0.05]} />
                </mesh>
              </group>
            );
          })()}
        </group>
      )}

      {/* 4. 33 West 60th Street (1923 Rouse & Goldstone) */}
      {w33 && assets.w33Body && assets.w33Cap && (
        <group>
          <mesh geometry={assets.w33Body.wall} material={assets.w33BrickMat} castShadow receiveShadow />
          <mesh geometry={assets.w33Body.roof} material={assets.roofMat} receiveShadow />
          <mesh geometry={assets.w33Cap.wall} material={assets.limestoneMat} castShadow receiveShadow />
          <mesh geometry={assets.w33Cap.roof} material={assets.roofMat} receiveShadow />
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

      {/* 5. 26–30 W 61st St (The Beaumont, 1982) & 1871 / 1865 Broadway (Park Loggia / Target block) */}
      {beaumont && assets.beaumontBase && assets.beaumontBelt && assets.beaumontShaft && (
        <group>
          <mesh geometry={assets.beaumontBase.wall} material={assets.graniteBaseMat} castShadow receiveShadow />
          <mesh geometry={assets.beaumontBelt.wall} material={assets.charcoalMat} castShadow receiveShadow />
          <mesh geometry={assets.beaumontShaft.wall} material={assets.beaumontBrickMat} castShadow receiveShadow />
          <mesh geometry={assets.beaumontShaft.roof} material={assets.roofMat} receiveShadow />
        </group>
      )}
      {auditorium && assets.audBase && assets.audShaft && (
        <group>
          <mesh geometry={assets.audBase.wall} material={assets.charcoalMat} castShadow receiveShadow />
          <mesh geometry={assets.audShaft.wall} material={assets.parkLoggiaMat} castShadow receiveShadow />
          <mesh geometry={assets.audShaft.roof} material={assets.roofMat} receiveShadow />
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

      {/* 11. Lincoln Center Revson Fountain & decorative park fountains */}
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
              jetRefs.current[idx] = el;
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
