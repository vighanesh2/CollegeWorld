import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { toFloat } from "./model-utils";

/**
 * Species from the "Gravel Rally tree pack" Spring set (CC-BY-4.0, deni_spa), extracted into
 * public/models/trees-spring.glb by scripts/prepare_trees.mjs.
 */
export const TREES_URL = "/models/trees-spring.glb";

export type SpeciesPart = { geometry: THREE.BufferGeometry; material: THREE.Material };
export type Species = { name: string; parts: SpeciesPart[]; height: number };

const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

/**
 * Pull each "<Species> (spring)" node out of the pack: bake transforms, merge parts that share
 * a material, and move the pivot to the trunk base at the origin.
 */
export function extractSpecies(scene: THREE.Object3D): Map<string, Species> {
  scene.updateMatrixWorld(true);
  const out = new Map<string, Species>();
  scene.traverse((obj) => {
    const n = norm(obj.name);
    if (!n.includes("spring") || n === "spring" || out.has(n.replace(/spring\d*$/, ""))) return;
    const key = n.replace(/spring\d*$/, "");
    if (!key) return;
    const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
    obj.traverse((m) => {
      const mesh = m as THREE.Mesh;
      if (!mesh.isMesh) return;
      const g = toFloat(mesh.geometry);
      g.applyMatrix4(mesh.matrixWorld);
      const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      if (!byMat.has(mat)) byMat.set(mat, []);
      byMat.get(mat)!.push(g);
    });
    if (byMat.size === 0) return;
    const box = new THREE.Box3();
    const parts: SpeciesPart[] = [];
    for (const [material, geoms] of byMat) {
      const merged = geoms.length === 1 ? geoms[0] : mergeGeometries(geoms, false);
      if (!merged) continue;
      merged.computeBoundingBox();
      box.union(merged.boundingBox!);
      parts.push({ geometry: merged, material });
    }
    const cx = (box.min.x + box.max.x) / 2;
    const cz = (box.min.z + box.max.z) / 2;
    for (const p of parts) {
      p.geometry.translate(-cx, -box.min.y, -cz);
      p.geometry.computeBoundingSphere();
      const m = p.material as THREE.MeshStandardMaterial;
      if (m.alphaTest > 0 || m.transparent) {
        m.transparent = false;
        m.alphaTest = Math.max(m.alphaTest, 0.4);
        m.side = THREE.DoubleSide;
      }
    }
    out.set(key, { name: obj.name, parts, height: box.max.y - box.min.y });
  });
  return out;
}

/** Copy of a species with its leaf materials tinted (spring blossom). */
export function tinted(s: Species, color: string): Species {
  const tint = new THREE.Color(color);
  return {
    ...s,
    parts: s.parts.map((p) => {
      const m = p.material as THREE.MeshStandardMaterial;
      if (!(m.alphaTest > 0)) return p;
      const c = m.clone();
      c.color = tint.clone();
      c.vertexColors = false; // show the blossom colour, not the green species tint
      return { geometry: p.geometry, material: c };
    }),
  };
}

const h = (x: number, z: number, salt: number) => {
  const v = Math.sin(x * 12.9898 + z * 78.233 + salt * 37.719) * 43758.5453;
  return v - Math.floor(v);
};

const BROADLEAF = ["oak", "oak", "beech", "plane", "locust", "walnut", "hornbeam", "birch", "poplar", "oak"];
const BARE = ["bareoak", "barelocust"];
const CONIFERS = ["blackpine", "pine", "plantationpine", "tallblackpine"];
export const SHRUBS = ["bush", "hedgecypress", "juniper", "hazel", "thicket"];

/** Deterministic species choice for a campus tree. */
export function pickSpecies(x: number, z: number, conifer: boolean, colorIndex: number, blossom: string | null) {
  if (blossom) return blossom === "pink" ? "fruittree:pink" : "fruittree:white";
  if (conifer) return CONIFERS[Math.floor(h(x, z, 1) * CONIFERS.length)];
  if (colorIndex === 5) return BARE[Math.floor(h(x, z, 2) * BARE.length)];
  return BROADLEAF[Math.floor(h(x, z, 3) * BROADLEAF.length)];
}

export const rand01 = h;
