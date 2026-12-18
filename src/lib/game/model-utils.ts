import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export type ModelPart = { geometry: THREE.BufferGeometry; material: THREE.Material };
export type FlatModel = { parts: ModelPart[]; size: THREE.Vector3 };

/**
 * Dequantize position/normal/uv (and RGB vertex colour) to Float32 so world transforms can be
 * baked in and geometries from different sources merged.
 */
export function toFloat(g: THREE.BufferGeometry) {
  const out = new THREE.BufferGeometry();
  for (const name of ["position", "normal", "uv", "color"]) {
    const a = g.getAttribute(name);
    if (!a) continue;
    // Vertex colours: keep RGB only (some packs store alpha 0, which would hide alpha-tested leaves).
    const size = name === "color" ? 3 : a.itemSize;
    const arr = new Float32Array(a.count * size);
    for (let i = 0; i < a.count; i++) {
      arr[i * size] = a.getX(i);
      if (size > 1) arr[i * size + 1] = a.getY(i);
      if (size > 2) arr[i * size + 2] = a.getZ(i);
    }
    out.setAttribute(name, new THREE.BufferAttribute(arr, size));
  }
  if (g.index) out.setIndex(Array.from(g.index.array as ArrayLike<number>));
  else out.setIndex([...Array(g.getAttribute("position").count).keys()]);
  return out;
}

/** Keep only attributes every geometry in the list has, so mergeGeometries accepts them. */
function harmonize(list: THREE.BufferGeometry[]) {
  const common = Object.keys(list[0].attributes).filter((k) => list.every((g) => g.getAttribute(k)));
  for (const g of list) for (const k of Object.keys(g.attributes)) if (!common.includes(k)) g.deleteAttribute(k);
  return list;
}

/**
 * Bake an object's mesh transforms, merge parts that share a material, and re-pivot so the
 * model sits on y = 0 centred on the origin. Options rotate the longest horizontal axis onto
 * X or Z and scale it to a real-world length.
 */
export function flattenModel(
  root: THREE.Object3D,
  opts: { longAxis?: "x" | "z"; length?: number } = {},
): FlatModel {
  root.updateMatrixWorld(true);
  const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const g = toFloat(mesh.geometry);
    const xf = new THREE.Matrix4().multiplyMatrices(rootInv, mesh.matrixWorld);
    g.applyMatrix4(xf);
    // Mirrored nodes (negative scale) invert triangle winding once baked: flip it back, or the
    // outer faces get back-face culled and the model shows its inside.
    if (xf.determinant() < 0 && g.index) {
      const idx = g.index.array as Uint32Array | Uint16Array | number[];
      for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]];
      g.index.needsUpdate = true;
    }
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    if (!byMat.has(mat)) byMat.set(mat, []);
    byMat.get(mat)!.push(g);
  });

  const parts: ModelPart[] = [];
  for (const [material, geoms] of byMat) {
    const merged = geoms.length === 1 ? geoms[0] : mergeGeometries(harmonize(geoms), false);
    if (merged) parts.push({ geometry: merged, material });
  }

  const box = new THREE.Box3();
  for (const p of parts) {
    p.geometry.computeBoundingBox();
    box.union(p.geometry.boundingBox!);
  }
  const size = box.getSize(new THREE.Vector3());
  const xf = new THREE.Matrix4().makeTranslation(
    -(box.min.x + box.max.x) / 2,
    -box.min.y,
    -(box.min.z + box.max.z) / 2,
  );
  if (opts.longAxis) {
    const longIsX = size.x >= size.z;
    if ((opts.longAxis === "z" && longIsX) || (opts.longAxis === "x" && !longIsX)) {
      xf.premultiply(new THREE.Matrix4().makeRotationY(Math.PI / 2));
      [size.x, size.z] = [size.z, size.x];
    }
  }
  if (opts.length) {
    const k = opts.length / Math.max(size.x, size.z);
    xf.premultiply(new THREE.Matrix4().makeScale(k, k, k));
    size.multiplyScalar(k);
  }
  for (const p of parts) {
    p.geometry.applyMatrix4(xf);
    p.geometry.computeBoundingBox();
    p.geometry.computeBoundingSphere();
    if (!p.geometry.getAttribute("normal")) p.geometry.computeVertexNormals();
  }
  return { parts, size };
}

/** Make materials cheap and sensible for many instances without an environment map. */
export function tameMaterials(parts: ModelPart[]) {
  for (const p of parts) {
    const m = p.material as THREE.MeshStandardMaterial & { transmission?: number };
    if (m.transmission) m.transmission = 0;
    if ("envMapIntensity" in m && m.metalness > 0.5) m.metalness = 0.5; // pure metal renders black without an env map
  }
}
