"use client";

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { useGLTF } from "@react-three/drei";
import { pointInPolygon, type Campus } from "@/lib/game/campus-data";
import { bakeImpostors, impostorGeometry, impostorMaterial } from "@/lib/game/impostors";
import { applyDistanceFade, fadeBand } from "@/lib/game/lod-fade";
import { StaticShapes, type StaticShape } from "@/lib/game/static-colliders";
import {
  extractSpecies,
  pickSpecies,
  rand01,
  SHRUBS,
  tinted,
  TREES_URL,
  type Species,
} from "@/lib/game/tree-species";
import { live } from "@/lib/store/game-store";

/**
 * Two-level trees with a seamless handover:
 *  - near the camera: real models from the Spring tree pack (instanced per species)
 *  - far: impostor cards, pictures of the same species baked at load (lib/game/impostors.ts),
 *    so ~11,000 trees stay affordable and keep their real shapes and colours
 *  - in between, model and card dissolve into each other per pixel on the GPU
 *    (lib/game/lod-fade.ts), so nothing visibly swaps or "loads in" as you move
 * Shrubs from the same pack line building foundations; they dissolve out with the tree models.
 */
export const NEAR_R = 120;
const BAND_W = 30;
const REFRESH_DIST = 8;
/** Real models up to NEAR_R - BAND_W m, impostor cards beyond NEAR_R, dissolving in between. */
const TREE_BAND = fadeBand(NEAR_R - BAND_W, NEAR_R);

const _counters = new Map<string, number>();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();

type Tree = {
  x: number;
  y: number;
  z: number;
  h: number;
  conifer: boolean;
  species: string;
  rotY: number;
};

function fillInstances(mesh: THREE.InstancedMesh | null, mats: THREE.Matrix4[], colors?: THREE.Color[]) {
  if (!mesh) return;
  mats.forEach((m, i) => {
    mesh.setMatrixAt(i, m);
    if (colors) mesh.setColorAt(i, colors[i]);
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
}

/** Shrub spots along building walls, 1.4 m out from the façade. */
function shrubSpots(campus: Campus) {
  const out: { x: number; y: number; z: number; species: string; rotY: number }[] = [];
  for (const b of campus.buildings) {
    const pts = b.pts;
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x1, z1] = pts[i];
      const [x2, z2] = pts[(i + 1) % pts.length];
      a += x1 * z2 - x2 * z1;
    }
    const sign = a > 0 ? 1 : -1;
    for (let i = 0; i < pts.length; i++) {
      const [x1, z1] = pts[i];
      const [x2, z2] = pts[(i + 1) % pts.length];
      const len = Math.hypot(x2 - x1, z2 - z1);
      if (len < 5) continue;
      const ux = (x2 - x1) / len;
      const uz = (z2 - z1) / len;
      const nx = uz * sign;
      const nz = -ux * sign;
      for (let t = 2.5; t < len - 2; t += 5.5) {
        const x = x1 + ux * t + nx * 1.6;
        const z = z1 + uz * t + nz * 1.6;
        if (rand01(x, z, 9) < 0.45) continue;
        const k = SHRUBS[Math.floor(rand01(x, z, 7) * SHRUBS.length)];
        out.push({ x, z, y: campus.heightAt(x, z) - 0.1, species: k, rotY: rand01(x, z, 5) * Math.PI * 2 });
      }
    }
  }
  return out;
}

export function Vegetation({ campus, shadows }: { campus: Campus; shadows: boolean }) {
  const gltf = useGLTF(TREES_URL);
  const { library, disposeLibrary } = useMemo(() => {
    const lib = extractSpecies(gltf.scene);
    const clonedMats: THREE.Material[] = [];
    const fruit = lib.get("fruittree");
    if (fruit) {
      const baseMats = new Set(fruit.parts.map((p) => p.material));
      const pink = tinted(fruit, "#f6c9d8");
      const white = tinted(fruit, "#fbf6ee");
      lib.set("fruittree:pink", pink);
      lib.set("fruittree:white", white);
      for (const p of [...pink.parts, ...white.parts]) {
        if (!baseMats.has(p.material)) clonedMats.push(p.material);
      }
    }
    const dispose = () => {
      const geoms = new Set<THREE.BufferGeometry>();
      for (const sp of lib.values()) for (const p of sp.parts) geoms.add(p.geometry);
      for (const g of geoms) g.dispose();
      for (const m of clonedMats) m.dispose();
    };
    return { library: lib, disposeLibrary: dispose };
  }, [gltf.scene]);
  useEffect(() => disposeLibrary, [disposeLibrary]);

  const trees = useMemo<Tree[]>(() => {
    return campus.trees.map(([x, z, h, , k, ci]) => {
      const conifer = k === 1;
      const flowering =
        !conifer &&
        ((x * 7.13 + z * 3.71) % 1 + 1) % 1 < (campus.theme === "urban" ? 0.025 : 0.045) &&
        (campus.theme === "urban" || pointInPolygon(x, z, campus.campus));
      const blossom = flowering ? ((x * 1.7) % 2 > 1 ? "pink" : "white") : null;
      return {
        x,
        z,
        y: campus.heightAt(x, z) - 0.15,
        h,
        conifer,
        species: pickSpecies(x, z, conifer, ci, blossom),
        rotY: rand01(x, z, 4) * Math.PI * 2,
      };
    });
  }, [campus]);
  const shrubs = useMemo(() => (campus.theme === "urban" ? [] : shrubSpots(campus)), [campus]);

  const colliders = useMemo<StaticShape[]>(
    () =>
      trees.map((t) => ({
        type: "cylinder",
        x: t.x,
        y: t.y + 2,
        z: t.z,
        halfHeight: 2,
        radius: t.conifer ? 0.5 : 0.4,
      })),
    [trees],
  );

  /* ---------------- far LOD: impostor cards baked from the real species ---------------- */
  const gl = useThree((st) => st.gl);
  const atlas = useMemo(() => {
    const keys = [...new Set(trees.map((t) => t.species))];
    return bakeImpostors(gl, library, keys);
  }, [gl, library, trees]);
  useEffect(() => () => atlas.dispose(), [atlas]);

  const scaleOf = (t: Tree) => {
    const sp = library.get(t.species);
    return sp ? THREE.MathUtils.clamp(t.h / sp.height, 0.7, 1.5) : 1;
  };

  const far = useMemo(() => {
    const list = trees.filter((t) => atlas.cells.has(t.species));
    const geometry = impostorGeometry(list.length);
    const cell = geometry.getAttribute("aCell") as THREE.InstancedBufferAttribute;
    const mats: THREE.Matrix4[] = [];
    const q = new THREE.Quaternion();
    list.forEach((t, i) => {
      const c = atlas.cells.get(t.species)!;
      const s = c.size * scaleOf(t);
      mats.push(new THREE.Matrix4().compose(new THREE.Vector3(t.x, t.y, t.z), q, new THREE.Vector3(s, s, s)));
      cell.setXYZW(i, c.u0, c.v0, c.du, c.dv);
    });
    return { geometry, mats, material: impostorMaterial(atlas, TREE_BAND) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trees, atlas]);
  const cards = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => fillInstances(cards.current, far.mats), [far]);
  useEffect(
    () => () => {
      far.geometry.dispose();
      far.material.dispose();
    },
    [far],
  );

  /* ---------------- near LOD: real models, dissolving into the cards ---------------- */
  type Entry = { species: Species; meshes: THREE.InstancedMesh[]; cap: number };
  const nearGroup = useMemo(() => new THREE.Group(), []);
  // Mutable per-frame state lives in a ref; instanced meshes are created in an effect and
  // updated imperatively each refresh.
  const state = useRef({ lx: Infinity, lz: Infinity, dist: -1, entries: new Map<string, Entry>() });

  useEffect(() => {
    const counts = new Map<string, number>();
    for (const t of trees) counts.set(t.species, (counts.get(t.species) ?? 0) + 1);
    for (const s of shrubs) counts.set(s.species, (counts.get(s.species) ?? 0) + 1);
    const entries = new Map<string, Entry>();
    for (const [key, n] of counts) {
      const species = library.get(key);
      if (!species) continue;
      for (const p of species.parts) applyDistanceFade(p.material, TREE_BAND, "near");
      const cap = Math.min(n, 900);
      const list = species.parts.map((p) => {
        const m = new THREE.InstancedMesh(p.geometry, p.material, cap);
        m.count = 0;
        m.frustumCulled = false;
        m.castShadow = shadows;
        m.receiveShadow = true;
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        nearGroup.add(m);
        return m;
      });
      entries.set(key, { species, meshes: list, cap });
    }
    const st = state.current;
    st.entries = entries;
    st.lx = Infinity; // force a refresh with the new meshes
    return () => {
      for (const { meshes } of entries.values())
        for (const m of meshes) {
          nearGroup.remove(m);
          m.dispose();
        }
      st.entries = new Map();
    };
  }, [library, trees, shrubs, nearGroup, shadows]);

  useFrame(({ camera }) => {
    const st = state.current;
    const lod = st.entries;
    if (lod.size === 0) return;
    const nearR = Math.min(NEAR_R, live.treeDetailDist);
    const cx = camera.position.x;
    const cz = camera.position.z;
    if (nearR === st.dist && Math.hypot(cx - st.lx, cz - st.lz) < REFRESH_DIST) return;
    st.lx = cx;
    st.lz = cz;
    st.dist = nearR;
    TREE_BAND.uFadeB.value = nearR;
    TREE_BAND.uFadeA.value = Math.max(10, nearR - BAND_W);

    _counters.clear();
    const place = (key: string, x: number, y: number, z: number, rot: number, scale: number) => {
      const entry = lod.get(key);
      if (!entry) return;
      const i = _counters.get(key) ?? 0;
      if (i >= entry.cap) return;
      _counters.set(key, i + 1);
      _m.compose(_v.set(x, y, z), _q.setFromAxisAngle(_up, rot), _s.setScalar(scale));
      for (const mesh of entry.meshes) mesh.setMatrixAt(i, _m);
    };

    // Everything that can be inside the fade band before the next refresh: the GPU decides
    // per pixel which of model / card is drawn, so this set only has to be a superset.
    const R = TREE_BAND.uFadeB.value + REFRESH_DIST + 2;
    const R2 = R * R;
    for (const t of trees) {
      const dx = t.x - cx;
      const dz = t.z - cz;
      if (dx * dx + dz * dz < R2) place(t.species, t.x, t.y, t.z, t.rotY, scaleOf(t));
    }
    for (const sh of shrubs) {
      const dx = sh.x - cx;
      const dz = sh.z - cz;
      if (dx * dx + dz * dz < R2) place(sh.species, sh.x, sh.y, sh.z, sh.rotY, 0.9 + rand01(sh.x, sh.z, 3) * 0.3);
    }

    for (const [key, entry] of lod) {
      const n = _counters.get(key) ?? 0;
      for (const mesh of entry.meshes) {
        // Imperative three.js object owned by the ref (created in the effect above), not React state.
        // eslint-disable-next-line react-hooks/immutability
        mesh.count = n;
        mesh.instanceMatrix.needsUpdate = true;
      }
    }
  });

  return (
    <group>
      <primitive object={nearGroup} />
      <instancedMesh ref={cards} args={[far.geometry, far.material, far.mats.length]} frustumCulled={false} />
      <StaticShapes shapes={colliders} />
    </group>
  );
}

