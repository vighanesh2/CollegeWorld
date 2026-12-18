import * as THREE from "three";
import type { StadiumLayout } from "./stadium";

/**
 * Paints the stadium infield (everything inside lane 1) as one canvas, after the reference
 * photo: striped artificial turf with football markings in white, soccer in yellow and women's
 * lacrosse in blue. No team logo at centre (the game shows no brand emblems).
 *
 * The canvas spans the infield's bounding box: X from -(straight/2 + ri) to +(straight/2 + ri)
 * along the canvas width, Y from +ri (top row) to -ri (bottom row).
 */
const PX_PER_M = 18;
const YD = 0.9144;
export const FOOTBALL = { length: 120 * YD, width: (160 / 3) * YD };
export const SOCCER = { length: 104, width: 62 };
/** Women's lacrosse goal centres, measured from the photo: ~14.7 m in from each end line. */
export const LACROSSE_GOAL_X = FOOTBALL.length / 2 - 14.7;

export function infieldExtent(S: StadiumLayout) {
  return { halfX: S.straight / 2 + S.ri, halfY: S.ri };
}

/** Texture coordinates of a local infield point. */
export function infieldUV(S: StadiumLayout, X: number, Y: number): [number, number] {
  const { halfX, halfY } = infieldExtent(S);
  return [(X + halfX) / (2 * halfX), (Y + halfY) / (2 * halfY)];
}

export function paintField(S: StadiumLayout) {
  const { halfX, halfY } = infieldExtent(S);
  const W = Math.round(2 * halfX * PX_PER_M);
  const H = Math.round(2 * halfY * PX_PER_M);
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const k = PX_PER_M;
  const px = (X: number) => (X + halfX) * k;
  const py = (Y: number) => (halfY - Y) * k;

  // Turf, mown in 5-yard bands measured from midfield.
  ctx.fillStyle = "#3f8b3b";
  ctx.fillRect(0, 0, W, H);
  const band = 5 * YD;
  for (let i = -Math.ceil(halfX / band); i <= Math.ceil(halfX / band); i++) {
    if (i % 2 === 0) continue;
    ctx.fillStyle = "#4a9a45";
    ctx.fillRect(px(i * band), 0, band * k, H);
  }
  // Fine turf grain.
  for (let i = 0; i < 9000; i++) {
    const x = (i * 7919) % W;
    const y = (i * 104729) % H;
    ctx.fillStyle = i % 2 ? "rgba(255,255,255,0.035)" : "rgba(0,0,0,0.05)";
    ctx.fillRect(x, y, 3, 3);
  }

  const line = (X1: number, Y1: number, X2: number, Y2: number, color: string, w = 0.12, dash?: number[]) => {
    ctx.beginPath();
    ctx.moveTo(px(X1), py(Y1));
    ctx.lineTo(px(X2), py(Y2));
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, w * k);
    ctx.setLineDash(dash ? dash.map((d) => d * k) : []);
    ctx.stroke();
    ctx.setLineDash([]);
  };
  const rect = (X1: number, Y1: number, X2: number, Y2: number, color: string, w = 0.12) => {
    line(X1, Y1, X2, Y1, color, w);
    line(X2, Y1, X2, Y2, color, w);
    line(X2, Y2, X1, Y2, color, w);
    line(X1, Y2, X1, Y1, color, w);
  };
  const arc = (X: number, Y: number, r: number, a0: number, a1: number, color: string, w = 0.12) => {
    ctx.beginPath();
    // Canvas y runs downward, so angles are mirrored.
    ctx.arc(px(X), py(Y), r * k, -a1, -a0);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, w * k);
    ctx.stroke();
  };

  const WHITE = "#f4f6f2";
  const YELLOW = "#f0c63e";
  const BLUE = "#3f74d1";

  /* ---- soccer (yellow), drawn first so the football lines sit on top ---- */
  const sl = SOCCER.length / 2;
  const sw = SOCCER.width / 2;
  rect(-sl, -sw, sl, sw, YELLOW);
  for (const e of [-1, 1]) {
    const gx = e * sl;
    rect(gx, -20.16, gx - e * 16.5, 20.16, YELLOW);
    rect(gx, -9.16, gx - e * 5.5, 9.16, YELLOW);
    const spot = gx - e * 11;
    ctx.fillStyle = YELLOW;
    ctx.beginPath();
    ctx.arc(px(spot), py(0), 0.2 * k, 0, Math.PI * 2);
    ctx.fill();
    // Penalty arc: the part of the 9.15 m circle outside the box.
    const half = Math.acos(5.5 / 9.15);
    if (e > 0) arc(spot, 0, 9.15, Math.PI - half, Math.PI + half, YELLOW);
    else arc(spot, 0, 9.15, -half, half, YELLOW);
  }

  /* ---- women's lacrosse (blue arcs, yellow crease) ---- */
  for (const e of [-1, 1]) {
    const gx = e * LACROSSE_GOAL_X;
    // 8 m arc and 12 m fan open toward midfield.
    const toward = e > 0 ? Math.PI : 0;
    arc(gx, 0, 8, toward - 1.4, toward + 1.4, BLUE);
    arc(gx, 0, 12, toward - 1.2, toward + 1.2, BLUE);
    for (const s of [-1, 1]) {
      const a = toward + s * 1.4;
      line(gx + Math.cos(a) * 8, Math.sin(a) * 8, gx + Math.cos(a) * 8 + e * 3, Math.sin(a) * 8, BLUE);
    }
    arc(gx, 0, 2.6, 0, Math.PI * 2, YELLOW);
    // Restraining line across the field.
    line(gx - e * 27.4 * YD, -FOOTBALL.width / 2, gx - e * 27.4 * YD, FOOTBALL.width / 2, BLUE, 0.1);
  }

  /* ---- football (white) ---- */
  const fl = FOOTBALL.length / 2;
  const fw = FOOTBALL.width / 2;
  const goal = 50 * YD;
  rect(-fl, -fw, fl, fw, WHITE, 0.15);
  for (let y = 0; y <= 100; y += 5) {
    const X = -goal + y * YD;
    line(X, -fw, X, fw, WHITE, y === 0 || y === 100 ? 0.2 : 0.11);
  }
  // One-yard ticks along both sidelines and the hash marks (college: 60 ft in from each sideline).
  const hash = fw - 60 * 0.3048;
  for (let y = 1; y < 100; y++) {
    if (y % 5 === 0) continue;
    const X = -goal + y * YD;
    for (const s of [-1, 1]) {
      line(X, s * fw, X, s * (fw - 0.6), WHITE, 0.1);
      line(X, s * (hash - 0.3), X, s * (hash + 0.3), WHITE, 0.1);
    }
  }
  // Coaching-box dashes outside both sidelines between the 25s.
  for (const s of [-1, 1]) line(-25 * YD, s * (fw + 2 * YD), 25 * YD, s * (fw + 2 * YD), WHITE, 0.1, [0.5, 0.5]);
  // Yard numbers, bottoms toward their sideline.
  ctx.fillStyle = WHITE;
  ctx.font = `bold ${Math.round(1.83 * k)}px Helvetica, Arial, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let y = 10; y <= 90; y += 10) {
    const label = String(y <= 50 ? y : 100 - y);
    const X = -goal + y * YD;
    for (const s of [-1, 1]) {
      const Y = s * (fw - 12 * YD + 0.9);
      ctx.save();
      ctx.translate(px(X), py(Y));
      if (s > 0) ctx.rotate(Math.PI);
      ctx.fillText(label, 0, 0);
      ctx.restore();
    }
  }
  // Centre circle (soccer), in white as in the photo.
  arc(0, 0, 9.15, 0, Math.PI * 2, WHITE, 0.12);


  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 16;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}
