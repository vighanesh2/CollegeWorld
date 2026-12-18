import * as THREE from "three";
import type { FlatModel, ModelPart } from "./model-utils";

/**
 * Finds a vehicle model's wheels from its geometry and cuts them out as separate parts, so they
 * can spin (and the front ones steer). The source models name their wheels inconsistently or
 * merge them into the body, so this works from shape alone, on the flattened model (long axis
 * on Z, centred, wheels on y = 0):
 *
 *  1. The vertices touching the ground give the front and rear axle positions (z) and, for
 *     cars, the left/right track (x).
 *  2. The radius R (shared by both axles) and each axle's exact z are fitted: the tyre's outer
 *     edge is a circle that touches the ground, so its centre is at height R. A circle scores
 *     the vertices lying on it minus those in the arch gap just outside it (a too-large circle
 *     runs through bodywork; the rim's circle is smaller but not ground-tangent).
 *  3. Every triangle wholly inside that circle and within the tyre's width becomes wheel.
 * Models whose tyres are too low-poly to fit (few vertices on the circle) keep static wheels.
 */
export type Wheel = { x: number; y: number; z: number; r: number; front: boolean; parts: ModelPart[] };
export type WheeledModel = { body: ModelPart[]; wheels: Wheel[] };

const cache = new WeakMap<FlatModel, WheeledModel>();

export function splitWheels(model: FlatModel, bike: boolean): WheeledModel {
  const hit = cache.get(model);
  if (hit) return hit;
  const result = detect(model, bike) ?? { body: model.parts, wheels: [] };
  cache.set(model, result);
  return result;
}

type Axle = { x: number; z: number; r: number; front: boolean; halfWidth: number };

function detect(model: FlatModel, bike: boolean): WheeledModel | null {
  const pts: number[] = [];
  for (const p of model.parts) {
    const a = p.geometry.getAttribute("position");
    for (let i = 0; i < a.count; i++) pts.push(a.getX(i), a.getY(i), a.getZ(i));
  }
  const n = pts.length / 3;
  const GROUND = 0.04;
  const halfWidth = bike ? 0.07 : 0.17;
  // Per axle: contact centre (z) and track (x, from the outermost contact, minus half a tread).
  const prepared = [true, false].map((front) => {
    const cz: number[] = [];
    let maxX = 0;
    for (let i = 0; i < n; i++) {
      const y = pts[i * 3 + 1], z = pts[i * 3 + 2];
      if (y < GROUND && (front ? z > 0 : z < 0)) {
        cz.push(z);
        maxX = Math.max(maxX, Math.abs(pts[i * 3]));
      }
    }
    if (!cz.length) return null;
    const z0 = (Math.min(...cz) + Math.max(...cz)) / 2;
    const xs = bike ? 0 : maxX - 0.08;
    const sides = bike ? [0] : [xs, -xs];
    const near: number[] = [];
    for (let i = 0; i < n; i++) {
      const x = pts[i * 3], y = pts[i * 3 + 1], z = pts[i * 3 + 2];
      if (y > 1.2 || Math.abs(z - z0) > 0.7) continue;
      if (sides.some((sx) => Math.abs(x - sx) < halfWidth)) near.push(y, z);
    }
    return { front, z0, sides, near };
  });
  if (prepared.some((p) => !p)) return null;
  // Score a ground-tangent circle: vertices on it, minus vertices in the arch gap just outside
  // it (a real tyre has clear space around it; a too-large circle runs through bodywork).
  const fitAxle = (a: { z0: number; near: number[] }, r: number) => {
    let best = { score: -Infinity, z: a.z0, on: 0 };
    for (let dz = -0.1; dz <= 0.1001; dz += 0.01) {
      const zc = a.z0 + dz;
      let on = 0;
      let gap = 0;
      for (let k = 0; k < a.near.length; k += 2) {
        const d = Math.hypot(a.near[k] - r, a.near[k + 1] - zc);
        if (Math.abs(d - r) < 0.012) on++;
        else if (d > r * 1.03 && d < r * 1.15) gap++;
      }
      if (on - 2 * gap > best.score) best = { score: on - 2 * gap, z: zc, on };
    }
    return best;
  };
  // Front and rear tyres share one radius, which steadies the fit on sparse models.
  let best: { score: number; r: number; fits: { z: number; on: number }[] } = { score: -Infinity, r: 0, fits: [] };
  for (let r = 0.2; r <= 0.52; r += 0.005) {
    const fits = prepared.map((p) => fitAxle(p!, r));
    const score = fits.reduce((s, f) => s + f.score, 0);
    if (score > best.score) best = { score, r, fits };
  }
  // Too few vertices on the circle (very low-poly tyres): leave the wheels on the body.
  if (best.fits.some((f) => f.on < 30)) return null;
  const axles: Axle[] = [];
  prepared.forEach((p, i) => {
    for (const sx of p!.sides) axles.push({ x: sx, z: best.fits[i].z, r: best.r, front: p!.front, halfWidth });
  });

  const inWheel = (a: Axle) => (x: number, y: number, z: number) =>
    Math.abs(x - a.x) < a.halfWidth && Math.hypot(y - a.r, z - a.z) < a.r * 1.04;
  const { body, cut } = cutPieces(
    model.parts,
    axles.map((a) => ({ inside: inWheel(a), origin: [a.x, a.r, a.z] as const })),
  );
  const wheels: Wheel[] = axles.map((a, w) => ({ x: a.x, y: a.r, z: a.z, r: a.r, front: a.front, parts: cut[w] }));
  if (wheels.some((w) => !w.parts.length)) return null;
  return { body, wheels };
}

type Piece = { inside: (x: number, y: number, z: number) => boolean; origin: readonly [number, number, number] };

/**
 * Split parts into the triangles wholly inside each piece (re-indexed copies moved so the
 * piece's origin is at 0, ready to rotate about it) and the rest (sharing the source buffers).
 */
function cutPieces(parts: ModelPart[], pieces: Piece[]) {
  const body: ModelPart[] = [];
  const cut: ModelPart[][] = pieces.map(() => []);
  for (const part of parts) {
    const g = part.geometry;
    const pos = g.getAttribute("position");
    const index = g.index ? Array.from(g.index.array as ArrayLike<number>) : [...Array(pos.count).keys()];
    const keep: number[] = [];
    const taken: number[][] = pieces.map(() => []);
    for (let t = 0; t < index.length; t += 3) {
      const tri = [index[t], index[t + 1], index[t + 2]];
      const w = pieces.findIndex((pc) => tri.every((v) => pc.inside(pos.getX(v), pos.getY(v), pos.getZ(v))));
      if (w < 0) keep.push(...tri);
      else taken[w].push(...tri);
    }
    if (keep.length) {
      const b = new THREE.BufferGeometry();
      for (const [name, attr] of Object.entries(g.attributes)) b.setAttribute(name, attr);
      b.setIndex(keep);
      b.computeBoundingSphere();
      body.push({ geometry: b, material: part.material });
    }
    taken.forEach((tris, w) => {
      if (!tris.length) return;
      const remap = new Map<number, number>();
      const idx = tris.map((v) => {
        if (!remap.has(v)) remap.set(v, remap.size);
        return remap.get(v)!;
      });
      const out = new THREE.BufferGeometry();
      for (const [name, attr] of Object.entries(g.attributes)) {
        const arr = new Float32Array(remap.size * attr.itemSize);
        for (const [from, to] of remap)
          for (let c = 0; c < attr.itemSize; c++) arr[to * attr.itemSize + c] = attr.getComponent(from, c);
        out.setAttribute(name, new THREE.BufferAttribute(arr, attr.itemSize));
      }
      out.setIndex(idx);
      const [ox, oy, oz] = pieces[w].origin;
      out.translate(-ox, -oy, -oz);
      out.computeBoundingSphere();
      cut[w].push({ geometry: out, material: part.material });
    });
  }
  return { body, cut };
}

/** Bicycle crankset (chainring, crank arms, pedals) to cut out so it can turn. Model-specific. */
export type CrankSpec = { y: number; z: number; radius: number; halfWidth: number; innerX: number };

/** Cut the crankset out of an already wheel-split bicycle; parts are centred on the crank axle. */
export function splitCrank(w: WheeledModel, c: CrankSpec): { body: ModelPart[]; crank: ModelPart[] } {
  const { body, cut } = cutPieces(w.body, [
    {
      // Frame tubes meet at the bottom bracket on the centre line: leave a slot for them.
      inside: (x, y, z) => Math.abs(x) < c.halfWidth && Math.abs(x) > c.innerX && Math.hypot(y - c.y, z - c.z) < c.radius,
      origin: [0, c.y, c.z],
    },
  ]);
  return { body, crank: cut[0] };
}
