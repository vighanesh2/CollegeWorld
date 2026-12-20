import * as THREE from "three";
import { mulberry32 } from "./rng";

/** Procedural canvas textures (no external image assets). Client-only. */

const cache = new Map<string, THREE.CanvasTexture>();

function make(key: string, size: number, draw: (ctx: CanvasRenderingContext2D, s: number) => void) {
  const hit = cache.get(key);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d")!;
  draw(ctx, size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  cache.set(key, tex);
  return tex;
}

/** Return a clone sharing the image but with its own repeat. */
export function repeated(tex: THREE.Texture, rx: number, ry: number) {
  const t = tex.clone();
  t.repeat.set(rx, ry);
  t.needsUpdate = true;
  return t;
}

/** Running-bond brick; one tile covers ~2 m x 2 m. */
export function brickTexture() {
  return make("brick", 256, (ctx, s) => {
    const rand = mulberry32(7);
    ctx.fillStyle = "#cbbfae";
    ctx.fillRect(0, 0, s, s);
    const rows = 26;
    const bh = s / rows;
    const bw = s / 8;
    for (let r = 0; r < rows; r++) {
      const off = r % 2 ? bw / 2 : 0;
      for (let c = -1; c < 9; c++) {
        const shade = 0.82 + rand() * 0.3;
        const red = Math.min(255, 158 * shade);
        const grn = Math.min(255, 78 * shade);
        const blu = Math.min(255, 56 * shade);
        ctx.fillStyle = `rgb(${red | 0},${grn | 0},${blu | 0})`;
        ctx.fillRect(c * bw + off + 1, r * bh + 1, bw - 2, bh - 2);
      }
    }
  });
}

/**
 * Neutral grayscale running-bond brick (high luminance ~0.88–1.0 in sRGB) so Three.js
 * `material.color` reproduces the target sRGB brick albedo faithfully in both sun and shade,
 * with soft natural mortar contrast and brick-to-brick tone variation readable at 10–40 m.
 */
export function brickGrayTexture() {
  return make("brick-gray", 256, (ctx, s) => {
    const rand = mulberry32(7);
    // Slightly recessed warm-neutral mortar (~0.88 sRGB)
    ctx.fillStyle = "#e1e0db";
    ctx.fillRect(0, 0, s, s);
    const rows = 26;
    const bh = s / rows;
    const bw = s / 8;
    for (let r = 0; r < rows; r++) {
      const off = r % 2 ? bw / 2 : 0;
      const rowShift = (rand() - 0.5) * 4;
      for (let c = -1; c < 9; c++) {
        // Gentle per-brick tonal spread in [231, 255] (~0.91–1.0 sRGB) with occasional subtle accent brick
        const accent = rand() < 0.1 ? -7 : 0;
        const base = Math.max(226, Math.min(255, Math.round(234 + rand() * 21 + rowShift + accent)));
        const warm = Math.round((rand() - 0.45) * 3);
        const rr = Math.max(224, Math.min(255, base + warm));
        const gg = base;
        const bb = Math.max(224, Math.min(255, base - warm));
        const x = c * bw + off + 1;
        const y = r * bh + 1;
        const w = bw - 2;
        const h = bh - 2;
        ctx.fillStyle = `rgb(${rr},${gg},${bb})`;
        ctx.fillRect(x, y, w, h);
        // Subtle soft top-edge highlight so courses read cleanly at distance without harsh lines
        ctx.fillStyle = "rgba(255,255,255,0.16)";
        ctx.fillRect(x, y, w, 1);
      }
    }
  });
}

/** Grayscale horizontal clapboard / lap siding for tinting via `material.color`. */
export function sidingTexture() {
  return make("siding-gray", 256, (ctx, s) => {
    const rand = mulberry32(19);
    const planks = 16;
    const ph = s / planks;
    for (let i = 0; i < planks; i++) {
      const v = Math.round(212 + rand() * 24);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(0, i * ph, s, ph);
      ctx.fillStyle = "rgba(0,0,0,0.22)";
      ctx.fillRect(0, (i + 1) * ph - 2, s, 2);
    }
  });
}

/** Grayscale vertical board-and-batten siding for tinting via `material.color`. */
export function boardBattenTexture() {
  return make("batten-gray", 256, (ctx, s) => {
    const rand = mulberry32(23);
    const boards = 12;
    const bw = s / boards;
    for (let i = 0; i < boards; i++) {
      const v = Math.round(216 + rand() * 20);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(i * bw, 0, bw, s);
      ctx.fillStyle = "rgba(0,0,0,0.18)";
      ctx.fillRect(i * bw, 0, 2, s);
      ctx.fillStyle = "rgba(255,255,255,0.28)";
      ctx.fillRect(i * bw + 2, 0, 3, s);
    }
  });
}

/** Grayscale rough-cast stucco / pebble-dash for tinting via `material.color`. */
export function stuccoTexture() {
  return make("stucco-gray", 256, (ctx, s) => {
    const rand = mulberry32(29);
    ctx.fillStyle = "#f2f2f0";
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 4500; i++) {
      const v = Math.round(220 + rand() * 35);
      ctx.fillStyle = `rgba(${v},${v},${v},0.4)`;
      ctx.fillRect(rand() * s, rand() * s, 2, 2);
    }
  });
}

/** Grayscale rustic fieldstone ashlar for tinting via `material.color`. */
export function fieldstoneTexture() {
  return make("fieldstone-gray", 256, (ctx, s) => {
    const rand = mulberry32(31);
    ctx.fillStyle = "#9c9c9a";
    ctx.fillRect(0, 0, s, s);
    const rows = 10;
    const rh = s / rows;
    for (let r = 0; r < rows; r++) {
      let x = -(rand() * 18);
      while (x < s) {
        const w = 22 + rand() * 34;
        const v = Math.round(150 + rand() * 82);
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(x + 2, r * rh + 2, w - 3, rh - 3);
        x += w;
      }
    }
  });
}

/** Warm grey-brown variegated square architectural concrete pavers for the quad (~3 m tile). */
export function paverTexture() {
  return make("paver", 256, (ctx, s) => {
    const rand = mulberry32(11);
    ctx.fillStyle = "#524a44";
    ctx.fillRect(0, 0, s, s);
    const n = 8;
    const u = s / n;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const shade = 0.84 + rand() * 0.28;
        const warm = rand() * 10 - 4;
        const r = Math.min(255, Math.max(0, (124 + warm) * shade));
        const g = Math.min(255, Math.max(0, 114 * shade));
        const b = Math.min(255, Math.max(0, (105 - warm * 0.4) * shade));
        ctx.fillStyle = `rgb(${r | 0},${g | 0},${b | 0})`;
        ctx.fillRect(x * u + 2, y * u + 2, u - 4, u - 4);
      }
    }
  });
}

/** Mottled grass. */
export function grassTexture() {
  return make("grass", 256, (ctx, s) => {
    const rand = mulberry32(3);
    ctx.fillStyle = "#6e9a3e";
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 4000; i++) {
      const g = 120 + rand() * 60;
      ctx.fillStyle = `rgba(${(g * 0.55) | 0},${g | 0},${(g * 0.3) | 0},0.35)`;
      ctx.fillRect(rand() * s, rand() * s, 2, 3);
    }
  });
}

/** Concrete slabs with expansion joints (matches the walkway in ref-03). */
export function concreteTexture() {
  return make("concrete", 256, (ctx, s) => {
    const rand = mulberry32(5);
    ctx.fillStyle = "#c9c2b4";
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 2500; i++) {
      const v = 170 + rand() * 50;
      ctx.fillStyle = `rgba(${v | 0},${(v * 0.97) | 0},${(v * 0.9) | 0},0.4)`;
      ctx.fillRect(rand() * s, rand() * s, 2, 2);
    }
    ctx.strokeStyle = "rgba(90,85,75,0.55)";
    ctx.lineWidth = 2;
    ctx.strokeRect(0, 0, s, s);
  });
}

/** Weathered mid-dark gray NYC concrete sidewalk slabs (kept separate from Old Westbury's `concreteTexture`). */
export function urbanConcreteTexture() {
  return make("urbanConcrete", 256, (ctx, s) => {
    const rand = mulberry32(37);
    ctx.fillStyle = "#5e615f";
    ctx.fillRect(0, 0, s, s);
    // Subtle 2x2 slab tone variation
    const step = s / 2;
    for (let gy = 0; gy < s; gy += step) {
      for (let gx = 0; gx < s; gx += step) {
        const delta = Math.round((rand() - 0.5) * 14);
        ctx.fillStyle = `rgb(${94 + delta},${97 + delta},${95 + delta})`;
        ctx.fillRect(gx, gy, step, step);
      }
    }
    // Faint tileable weathering mottling
    for (let i = 0; i < 42; i++) {
      const cx = rand() * s;
      const cy = rand() * s;
      const r = 12 + rand() * 24;
      const dark = rand() < 0.6;
      ctx.fillStyle = dark
        ? `rgba(44,46,45,${(0.04 + rand() * 0.045).toFixed(3)})`
        : `rgba(116,118,115,${(0.03 + rand() * 0.035).toFixed(3)})`;
      for (const ox of [-s, 0, s]) {
        for (const oy of [-s, 0, s]) {
          if (cx + ox + r < 0 || cx + ox - r > s || cy + oy + r < 0 || cy + oy - r > s) continue;
          ctx.beginPath();
          ctx.arc(cx + ox, cy + oy, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    // Crisp aggregate grain
    for (let i = 0; i < 3600; i++) {
      const v = 44 + Math.floor(rand() * 75);
      ctx.fillStyle = `rgba(${v},${v + 1},${v},0.34)`;
      const sz = 1 + rand() * 1.4;
      ctx.fillRect(rand() * s, rand() * s, sz, sz);
    }
    // Dark expansion joints with subtle light inner bevel
    for (let p = 0; p < s; p += step) {
      ctx.strokeStyle = "rgba(28,30,30,0.6)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(p + 0.5, 0);
      ctx.lineTo(p + 0.5, s);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p + 0.5);
      ctx.lineTo(s, p + 0.5);
      ctx.stroke();
      ctx.strokeStyle = "rgba(132,135,132,0.22)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(p + 2, 0);
      ctx.lineTo(p + 2, s);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p + 2);
      ctx.lineTo(s, p + 2);
      ctx.stroke();
    }
  });
}

/** Asphalt with fine aggregate. */
export function asphaltTexture() {
  return make("asphalt", 256, (ctx, s) => {
    const rand = mulberry32(9);
    ctx.fillStyle = "#3d3f42";
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 5000; i++) {
      const v = 50 + rand() * 50;
      ctx.fillStyle = `rgba(${v | 0},${v | 0},${(v + 4) | 0},0.5)`;
      ctx.fillRect(rand() * s, rand() * s, 1.5, 1.5);
    }
  });
}
