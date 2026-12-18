import * as THREE from "three";
import type { Campus, XZ } from "./campus-data";

/**
 * A parametric patch (u, v in 0..1 mapped to world x/z) draped on the terrain `lift` metres up,
 * every triangle wound to face +Y. `uvOf` optionally adds texture coordinates per vertex.
 */
export function drapePatch(
  campus: Campus,
  nu: number,
  nv: number,
  map: (u: number, v: number) => XZ,
  lift: number,
  uvOf?: (x: number, z: number) => [number, number],
) {
  const pos: number[] = [];
  const uv: number[] = [];
  const P = (i: number, j: number) => map(i / nu, j / nv);
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const a = P(i, j), b = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1);
      for (const [p, q, r] of [[a, b, c], [a, c, d]] as [XZ, XZ, XZ][]) {
        const cross = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
        if (Math.abs(cross) < 1e-9) continue; // degenerate (e.g. collapsed centre of a disc)
        for (const [x, z] of cross < 0 ? [p, q, r] : [p, r, q]) {
          pos.push(x, campus.heightAt(x, z) + lift, z);
          if (uvOf) uv.push(...uvOf(x, z));
        }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  if (uvOf) g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

/** Polygon offset settings that pull a draped surface in front of the terrain (more negative = nearer). */
export const offset = (f: number) => ({ polygonOffset: true, polygonOffsetFactor: f, polygonOffsetUnits: f });
