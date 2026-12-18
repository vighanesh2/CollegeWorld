"use client";

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useGLTF } from "@react-three/drei";
import { pointInPolygon, type Campus, type XZ } from "@/lib/game/campus-data";
import { paintGround } from "@/lib/game/ground-paint";
import { applyDistanceFade, fadeBand } from "@/lib/game/lod-fade";
import { mansionLayout, onMansionPaving } from "@/lib/game/mansion";
import { rand01 } from "@/lib/game/tree-species";
import { inStadium, stadiumLayout } from "@/lib/game/stadium";
import { live } from "@/lib/store/game-store";
import { NEAR_R } from "./Vegetation";

/**
 * Grass patches from the "Patch of Grass" model (assetfactory, Sketchfab Standard; baked by
 * scripts/prepare_props.mjs into a 400-blade near model and a 120-blade far model), instanced
 * on lawns out to the same distance as the real tree models.
 *
 * Where it grows: wherever the painted ground cover is green (lawns, meadows, woodland floor),
 * minus buildings, sports surfaces, parking, the stadium and the mansion's gravel. Candidates
 * are generated per tile, deterministically, and cached.
 *
 * Level of detail: the near model dissolves into the far one across NEAR_BAND (per pixel, on
 * the GPU, like the trees). Past THIN_FROM the patches thin out and grow to cover the gap, each
 * one scaling in smoothly as its density threshold is crossed, and the last FADE metres before
 * RADIUS shrink to nothing, so nothing pops in.
 */
export const PATCH_URL = "/models/patch-grass.glb";
export const PATCH_LOD_URL = "/models/patch-grass-lod.glb";
export const GRASS_RADIUS = NEAR_R;
const RADIUS = GRASS_RADIUS;
const FADE = 15;
const NEAR_BAND = fadeBand(12, 20);
const THIN_FROM = 45;
const MIN_DENSITY = 0.4;
/** Patch width in metres, and blade-height stretch (the model's blades are short for a lawn). */
const PATCH_W = 2.3;
const HEIGHT = 1.6;
const TILE = 10;
const SPACING = 1.7;
const MAX_NEAR = 2500;
const MAX_FAR = 14000;
const REFRESH = 3;
/** Covers the camera trailing the player and movement between refreshes. */
const SLACK = REFRESH + 6;
const MASK_PX = 2048;
const COLOR = "#7fab4b";

type Tile = Float32Array; // [x, y, z, rotY, scale, rand, tint] * n
const STRIDE = 7;

type Part = { geometry: THREE.BufferGeometry; material: THREE.Material };

const _m4 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _tint = new THREE.Color();

function applyGrassCount(list: (THREE.InstancedMesh | null)[], count: number) {
  for (const m of list) {
    if (!m) continue;
    m.count = count;
    if (count > 0) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }
}

/**
 * Quantized GLBs store positions as normalized int16 (the node transform rescales them);
 * baking a transform into those would clamp everything into [-1, 1], so go to floats first.
 */
function toFloat(g: THREE.BufferGeometry) {
  for (const name of ["position", "normal"]) {
    const a = g.getAttribute(name);
    if (!a || (a.array instanceof Float32Array && !(a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute)) continue;
    const out = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) {
      out[i * 3] = a.getX(i);
      out[i * 3 + 1] = a.getY(i);
      out[i * 3 + 2] = a.getZ(i);
    }
    g.setAttribute(name, new THREE.BufferAttribute(out, 3));
  }
  return g;
}

/** Both models, centred on x/z, sitting on y = 0, scaled so the near patch is 1 unit wide. */
function usePatchModels(): [Part[], Part[]] {
  const near = useGLTF(PATCH_URL);
  const far = useGLTF(PATCH_LOD_URL);
  const models = useMemo<[Part[], Part[]]>(() => {
    const extract = (scene: THREE.Object3D) => {
      const parts: Part[] = [];
      scene.updateMatrixWorld(true);
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const g = toFloat(m.geometry.clone());
        g.applyMatrix4(m.matrixWorld);
        const mat = (m.material as THREE.MeshStandardMaterial).clone();
        mat.color = new THREE.Color(COLOR);
        mat.roughness = 1;
        mat.metalness = 0;
        mat.side = THREE.DoubleSide;
        parts.push({ geometry: g, material: mat });
      });
      return parts;
    };
    const nearParts = extract(near.scene);
    const farParts = extract(far.scene);
    const box = new THREE.Box3();
    for (const p of nearParts) {
      p.geometry.computeBoundingBox();
      box.union(p.geometry.boundingBox!);
    }
    const c = box.getCenter(new THREE.Vector3());
    const k = 1 / Math.max(box.max.x - box.min.x, box.max.z - box.min.z);
    for (const p of [...nearParts, ...farParts]) {
      p.geometry.translate(-c.x, -box.min.y, -c.z);
      p.geometry.scale(k, k, k);
      p.geometry.computeBoundingSphere();
    }
    for (const p of nearParts) applyDistanceFade(p.material, NEAR_BAND, "near");
    for (const p of farParts) applyDistanceFade(p.material, NEAR_BAND, "far");
    return [nearParts, farParts];
  }, [near.scene, far.scene]);
  useEffect(
    () => () => {
      for (const list of models) {
        for (const p of list) {
          p.geometry.dispose();
          p.material.dispose();
        }
      }
    },
    [models],
  );
  return models;
}

const lawnTests = new WeakMap<Campus, (x: number, z: number) => boolean>();

/** Lawn test (cached per campus): painted ground is green there, and nothing hard or built covers it. */
export function lawnTest(campus: Campus) {
  let t = lawnTests.get(campus);
  if (!t) lawnTests.set(campus, (t = makeLawnTest(campus)));
  return t;
}

function makeLawnTest(campus: Campus) {
  const src = paintGround(campus, { lines: true });
  const c = document.createElement("canvas");
  c.width = c.height = MASK_PX;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0, MASK_PX, MASK_PX);
  const px = ctx.getImageData(0, 0, MASK_PX, MASK_PX).data;
  const green = new Uint8Array(MASK_PX * MASK_PX);
  for (let i = 0; i < green.length; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    green[i] = g > r + 14 && g > b + 20 ? 1 : 0;
  }
  // Erode by one pixel (about a metre): patches are ~2.3 m wide, so a patch centred right at a
  // lawn's edge would hang its blades over the path or road next to it.
  const lawnPx = new Uint8Array(green.length);
  for (let j = 1; j < MASK_PX - 1; j++)
    for (let i = 1; i < MASK_PX - 1; i++) {
      const k = j * MASK_PX + i;
      lawnPx[k] = green[k] & green[k - 1] & green[k + 1] & green[k - MASK_PX] & green[k + MASK_PX];
    }
  const { xmin, xmax, zmin, zmax } = campus.bounds;
  const blockers: { pts: XZ[]; x0: number; x1: number; z0: number; z1: number }[] = [];
  const add = (pts: XZ[], pad: number) => {
    if (!pts.length) return;
    const xs = pts.map((p) => p[0]);
    const zs = pts.map((p) => p[1]);
    blockers.push({ pts, x0: Math.min(...xs) - pad, x1: Math.max(...xs) + pad, z0: Math.min(...zs) - pad, z1: Math.max(...zs) + pad });
  };
  for (const b of campus.buildings) add(b.pts, 0);
  for (const a of campus.areas) if (a.kind !== "grass" && a.kind !== "wood") add(a.pts, 0);
  const mansion = campus.theme === "suburban" ? mansionLayout(campus.buildings, campus.landmarks) : null;
  const stadium = campus.theme === "suburban" ? stadiumLayout(campus.areas, campus.roads, campus.buildings) : null;
  return (x: number, z: number) => {
    const i = Math.floor(((x - xmin) / (xmax - xmin)) * MASK_PX);
    const j = Math.floor(((z - zmin) / (zmax - zmin)) * MASK_PX);
    if (i < 0 || j < 0 || i >= MASK_PX || j >= MASK_PX || !lawnPx[j * MASK_PX + i]) return false;
    if (stadium && inStadium(stadium, x, z, 1)) return false;
    if (mansion && onMansionPaving(mansion, x, z)) return false;
    for (const b of blockers) if (x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1 && pointInPolygon(x, z, b.pts)) return false;
    return true;
  };
}

export function Grass({ campus }: { campus: Campus }) {
  const [nearParts, farParts] = usePatchModels();
  const lawn = useMemo(() => lawnTest(campus), [campus]);
  const tiles = useRef(new Map<string, Tile>());
  const nearMeshes = useRef<(THREE.InstancedMesh | null)[]>([]);
  const farMeshes = useRef<(THREE.InstancedMesh | null)[]>([]);
  const last = useRef({ x: Infinity, z: Infinity });
  const lastRatio = useRef(-1);

  const tile = (ti: number, tj: number): Tile => {
    const key = `${ti},${tj}`;
    const hit = tiles.current.get(key);
    if (hit) return hit;
    const out: number[] = [];
    const n = Math.round(TILE / SPACING);
    const step = TILE / n;
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n; b++) {
        const gx = ti * TILE + (a + 0.5) * step;
        const gz = tj * TILE + (b + 0.5) * step;
        const x = gx + (rand01(gx, gz, 11) - 0.5) * step;
        const z = gz + (rand01(gx, gz, 12) - 0.5) * step;
        if (!lawn(x, z)) continue;
        out.push(
          x,
          campus.heightAt(x, z) - 0.03,
          z,
          rand01(gx, gz, 13) * Math.PI * 2,
          0.85 + rand01(gx, gz, 14) * 0.35,
          rand01(gx, gz, 15),
          0.9 + rand01(gx, gz, 16) * 0.18,
        );
      }
    }
    const t = new Float32Array(out);
    tiles.current.set(key, t);
    return t;
  };

  useEffect(() => {
    tiles.current.clear();
    last.current.x = Infinity;
    last.current.z = Infinity;
  }, [campus, lawn]);

  useEffect(() => {
    // Development-only handle for automated checks (toggle visibility, read counts).
    if (process.env.NODE_ENV !== "development") return;
    const win = window as unknown as Record<string, unknown>;
    win.__grass = { near: nearMeshes.current, far: farMeshes.current };
    return () => {
      delete win.__grass;
    };
  }, []);

  // Stable ref callbacks: an inline one would re-run on every render and blank the instances.
  const setNear = useMemo(
    () =>
      nearParts.map((_, i) => (m: THREE.InstancedMesh | null) => {
        if (m && nearMeshes.current[i] !== m) {
          m.count = 0;
          last.current.x = Infinity;
          last.current.z = Infinity; // refill on the next frame
        }
        nearMeshes.current[i] = m;
      }),
    [nearParts],
  );
  const setFar = useMemo(
    () =>
      farParts.map((_, i) => (m: THREE.InstancedMesh | null) => {
        if (m && farMeshes.current[i] !== m) {
          m.count = 0;
          last.current.x = Infinity;
          last.current.z = Infinity;
        }
        farMeshes.current[i] = m;
      }),
    [farParts],
  );

  useFrame(({ camera }) => {
    const px = live.hasPos ? live.x : camera.position.x;
    const pz = live.hasPos ? live.z : camera.position.z;
    const ratio = Math.max(0, Math.min(1, live.grassRatio));
    const ratioChanged = ratio !== lastRatio.current;
    if (!ratioChanged && Math.hypot(px - last.current.x, pz - last.current.z) < REFRESH) return;
    last.current.x = px;
    last.current.z = pz;
    lastRatio.current = ratio;
    const maxNear = Math.round(MAX_NEAR * ratio);
    const maxFar = Math.round(MAX_FAR * ratio);
    if (maxNear <= 0 && maxFar <= 0) {
      applyGrassCount(nearMeshes.current, 0);
      applyGrassCount(farMeshes.current, 0);
      return;
    }
    // The GPU picks near or far per pixel from the camera distance; these sets only need to
    // be supersets of where each can be visible until the next refresh.
    const nearMax = NEAR_BAND.uFadeB.value + SLACK;
    const farMin = Math.max(0, NEAR_BAND.uFadeA.value - SLACK);
    let nn = 0;
    let nf = 0;
    const t0 = Math.floor((px - RADIUS) / TILE), t1 = Math.floor((px + RADIUS) / TILE);
    const s0 = Math.floor((pz - RADIUS) / TILE), s1 = Math.floor((pz + RADIUS) / TILE);
    for (let ti = t0; ti <= t1; ti++) {
      for (let tj = s0; tj <= s1; tj++) {
        const t = tile(ti, tj);
        for (let k = 0; k < t.length; k += STRIDE) {
          const d = Math.hypot(t[k] - px, t[k + 2] - pz);
          if (d > RADIUS) continue;
          // Thin out with distance; survivors grow so the lawn stays covered.
          // Scale by live.grassRatio without inflating patch size to keep low-tier overdraw down.
          const baseDensity = d < THIN_FROM ? 1 : 1 - (1 - MIN_DENSITY) * Math.min(1, (d - THIN_FROM) / (RADIUS - FADE - THIN_FROM));
          const density = baseDensity * ratio;
          const keep = Math.min(1, (density - t[k + 5]) / 0.08);
          if (keep <= 0) continue;
          const edge = Math.min(1, (RADIUS - d) / FADE);
          const s = PATCH_W * t[k + 4] * keep * edge / Math.sqrt(baseDensity);
          _q.setFromAxisAngle(_up, t[k + 3]);
          _m4.compose(_pos.set(t[k], t[k + 1], t[k + 2]), _q, _scl.set(s, s * HEIGHT, s));
          _tint.setScalar(t[k + 6]);
          if (d < nearMax && nn < maxNear) {
            for (const m of nearMeshes.current) {
              m?.setMatrixAt(nn, _m4);
              m?.setColorAt(nn, _tint);
            }
            nn++;
          }
          if (d > farMin && nf < maxFar) {
            for (const m of farMeshes.current) {
              m?.setMatrixAt(nf, _m4);
              m?.setColorAt(nf, _tint);
            }
            nf++;
          }
        }
      }
    }
    applyGrassCount(nearMeshes.current, nn);
    applyGrassCount(farMeshes.current, nf);
    // Drop far tiles so the cache stays small on long rides.
    if (tiles.current.size > 1500) {
      for (const key of tiles.current.keys()) {
        const [ti, tj] = key.split(",").map(Number);
        if (Math.abs((ti + 0.5) * TILE - px) > RADIUS * 1.6 || Math.abs((tj + 0.5) * TILE - pz) > RADIUS * 1.6) tiles.current.delete(key);
      }
    }
  });

  return (
    <group>
      {nearParts.map((p, i) => (
        <instancedMesh key={`n${i}`} ref={setNear[i]} args={[p.geometry, p.material, MAX_NEAR]} frustumCulled={false} receiveShadow />
      ))}
      {farParts.map((p, i) => (
        <instancedMesh key={`f${i}`} ref={setFar[i]} args={[p.geometry, p.material, MAX_FAR]} frustumCulled={false} receiveShadow />
      ))}
    </group>
  );
}

