"use client";

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import type { Campus } from "@/lib/game/campus-data";
import { rand01 } from "@/lib/game/tree-species";
import { live } from "@/lib/store/game-store";
import { GRASS_RADIUS, lawnTest } from "./Grass";

/**
 * Far lawn: carries the grass past the instanced patches (Grass.tsx) to the edge of the campus,
 * the way impostor cards carry the trees.
 *
 * Each tuft is one small camera-facing card with a picture of grass blades (painted at load).
 * Tufts are stored per CHUNK x CHUNK m tile as instanced quads (4 floats per tuft), built a few
 * tiles per frame nearest-first so loading never stalls, and frustum-culled per tile.
 *
 * Handover with the patches: inside FAR_A the vertex shader collapses each card to nothing (no
 * fragments are shaded there); across [FAR_A, FAR_B] the cards dissolve in per pixel while the
 * patches shrink away over the same distance.
 */
const FAR_A = GRASS_RADIUS - 20;
const FAR_B = GRASS_RADIUS - 2;
const CHUNK = 120;
const SPACING = 3.2;
/** Card size in metres (each tuft is randomly 0.8-1.2x as wide, 0.7-1.3x as tall). */
const W = 2.4;
const H = 0.55;
/** Milliseconds of tile building per frame. */
const BUDGET = 4;
const BLADES = ["#7fab4b", "#79a548", "#86b04e", "#739f45", "#8cb556", "#7aa346"];

/** Grass blades on a transparent strip: solid along the bottom, ragged tips along the top. */
function bladeTexture() {
  const w = 256;
  const h = 64;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  const base = ctx.createLinearGradient(0, h, 0, h * 0.55);
  base.addColorStop(0, "#72a044");
  base.addColorStop(1, "#7aa648");
  ctx.fillStyle = base;
  ctx.fillRect(0, h * 0.75, w, h * 0.25);
  for (let i = 0; i < 260; i++) {
    const x = rand01(i, 1, 21) * (w + 20) - 10;
    const top = h * (0.05 + rand01(i, 2, 21) * 0.55);
    const lean = (rand01(i, 3, 21) - 0.5) * 14;
    const bw = 2 + rand01(i, 4, 21) * 4;
    ctx.fillStyle = BLADES[Math.floor(rand01(i, 5, 21) * BLADES.length)];
    // Draw each blade twice, one texture-width apart, so the strip tiles seamlessly.
    for (const o of [0, -w, w]) {
      ctx.beginPath();
      ctx.moveTo(x + o - bw / 2, h);
      ctx.quadraticCurveTo(x + o + lean * 0.3, h * 0.6, x + o + lean, top);
      ctx.quadraticCurveTo(x + o + lean * 0.3 + bw * 0.3, h * 0.6, x + o + bw / 2, h);
      ctx.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

function farLawnMaterial() {
  const mat = new THREE.MeshStandardMaterial({
    map: bladeTexture(),
    alphaTest: 0.4,
    roughness: 1,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uFarA = { value: FAR_A };
    shader.uniforms.uFarB = { value: FAR_B };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 aTuft;\nuniform float uFarA;\nvarying float vFarDist;\nvarying vec2 vCard;")
      // Lit like the ground it stands on, from every side.
      .replace("#include <beginnormal_vertex>", "vec3 objectNormal = vec3(0.0, 1.0, 0.0);")
      .replace(
        "#include <begin_vertex>",
        `vCard = position.xy;
        vec3 tuftC = aTuft.xyz;
        float tuftSeed = aTuft.w;
        vFarDist = distance(tuftC.xz, cameraPosition.xz);
        vec2 toCam = tuftC.xz - cameraPosition.xz;
        toCam /= max(length(toCam), 1e-3);
        vec2 side = vec2(-toCam.y, toCam.x);
        float tuftW = ${W.toFixed(2)} * (0.8 + 0.4 * fract(tuftSeed * 7.13));
        float tuftH = ${H.toFixed(2)} * (0.7 + 0.6 * fract(tuftSeed * 13.7));
        vec3 transformed = tuftC + vec3(side.x * position.x * tuftW, position.y * tuftH, side.y * position.x * tuftW);
        // Inside the patch grass: collapse to a point, so nothing is rasterised.
        if (vFarDist < uFarA) transformed = vec3(0.0, -10000.0, 0.0);
        #ifdef USE_MAP
          vMapUv.x = vMapUv.x * 0.5 + fract(tuftSeed * 3.31);
        #endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uFarA;\nuniform float uFarB;\nvarying float vFarDist;\nvarying vec2 vCard;")
      .replace(
        "void main() {",
        `void main() {
        {
          float lodS = smoothstep(uFarA, uFarB, vFarDist);
          float lodN = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          if (lodN >= lodS) discard;
          // A rounded tuft, not a rectangle: tallest in the middle, down to the ground at the ends.
          float dome = 1.0 - vCard.x * vCard.x * 4.0;
          if (vCard.y > dome) discard;
        }`,
      );
  };
  mat.customProgramCacheKey = () => "far-lawn";
  return mat;
}

/** Unit card: x in [-0.5, 0.5], y in [0, 1]; the shader turns and sizes it per tuft. */
function cardGeometry() {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

export function FarLawn({ campus }: { campus: Campus }) {
  if (campus.theme === "urban") return null;
  return <FarLawnInner campus={campus} />;
}

function FarLawnInner({ campus }: { campus: Campus }) {
  const group = useRef<THREE.Group>(null);
  const material = useMemo(() => farLawnMaterial(), []);
  const card = useMemo(() => cardGeometry(), []);
  const pending = useRef<[number, number][] | null>(null);

  useEffect(() => {
    const { xmin, xmax, zmin, zmax } = campus.bounds;
    const list: [number, number][] = [];
    for (let i = Math.floor(xmin / CHUNK); i * CHUNK < xmax; i++)
      for (let j = Math.floor(zmin / CHUNK); j * CHUNK < zmax; j++) list.push([i, j]);
    pending.current = list;
    const g = group.current;
    return () => {
      pending.current = null;
      if (!g) return;
      for (const m of [...g.children] as THREE.Mesh[]) {
        g.remove(m);
        m.geometry.dispose();
      }
    };
  }, [campus]);

  useEffect(
    () => () => {
      material.map?.dispose();
      material.dispose();
      card.dispose();
    },
    [material, card],
  );

  useFrame(({ camera }) => {
    const list = pending.current;
    const g = group.current;
    if (!list || !list.length || !g) return;
    if (process.env.NODE_ENV === "development") (window as unknown as Record<string, unknown>).__farLawn = g;
    const px = live.hasPos ? live.x : camera.position.x;
    const pz = live.hasPos ? live.z : camera.position.z;
    // Nearest tiles first.
    list.sort((a, b) => Math.hypot((b[0] + 0.5) * CHUNK - px, (b[1] + 0.5) * CHUNK - pz) - Math.hypot((a[0] + 0.5) * CHUNK - px, (a[1] + 0.5) * CHUNK - pz));
    const lawn = lawnTest(campus);
    const { xmin, xmax, zmin, zmax } = campus.bounds;
    const t0 = performance.now();
    while (list.length && performance.now() - t0 < BUDGET) {
      const [ci, cj] = list.pop()!;
      const out: number[] = [];
      let ymin = Infinity;
      let ymax = -Infinity;
      const n = Math.round(CHUNK / SPACING);
      const step = CHUNK / n;
      for (let a = 0; a < n; a++) {
        for (let b = 0; b < n; b++) {
          const gx = ci * CHUNK + (a + 0.5) * step;
          const gz = cj * CHUNK + (b + 0.5) * step;
          const x = gx + (rand01(gx, gz, 31) - 0.5) * step;
          const z = gz + (rand01(gx, gz, 32) - 0.5) * step;
          if (x < xmin || x > xmax || z < zmin || z > zmax || !lawn(x, z)) continue;
          const y = campus.heightAt(x, z) - 0.08;
          ymin = Math.min(ymin, y);
          ymax = Math.max(ymax, y);
          out.push(x, y, z, rand01(gx, gz, 33));
        }
      }
      if (!out.length) continue;
      const geo = new THREE.InstancedBufferGeometry();
      geo.setAttribute("position", card.getAttribute("position"));
      geo.setAttribute("uv", card.getAttribute("uv"));
      geo.setIndex(card.getIndex());
      geo.setAttribute("aTuft", new THREE.InstancedBufferAttribute(new Float32Array(out), 4));
      geo.instanceCount = out.length / 4;
      // Positions live in the instance attribute, so culling bounds are set by hand.
      geo.boundingSphere = new THREE.Sphere(
        new THREE.Vector3((ci + 0.5) * CHUNK, (ymin + ymax) / 2, (cj + 0.5) * CHUNK),
        Math.hypot(CHUNK / 2 + W, CHUNK / 2 + W, (ymax - ymin) / 2 + H * 1.3),
      );
      geo.boundingBox = new THREE.Box3(
        new THREE.Vector3(ci * CHUNK - W, ymin, cj * CHUNK - W),
        new THREE.Vector3((ci + 1) * CHUNK + W, ymax + H * 1.3, (cj + 1) * CHUNK + W),
      );
      const mesh = new THREE.Mesh(geo, material);
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      g.add(mesh);
    }
  });

  return <group ref={group} />;
}
