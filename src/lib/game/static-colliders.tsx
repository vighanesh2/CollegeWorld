"use client";

import { useMemo } from "react";
import { RigidBody, TrimeshCollider } from "@react-three/rapier";

export type StaticShape =
  | { type: "cylinder"; x: number; y: number; z: number; halfHeight: number; radius: number }
  | { type: "box"; x: number; y: number; z: number; hx: number; hy: number; hz: number; rotY: number }
  | { type: "prism"; pts: readonly (readonly [number, number])[]; y0: number; y1: number };

/**
 * Bakes thousands of simple static shapes (tree trunks, cars, lamp posts) into ONE trimesh
 * collider. Far cheaper than mounting a collider component per object, and avoids creating
 * Rapier objects imperatively while the world is stepping.
 */
function bake(shapes: StaticShape[]) {
  const verts: number[] = [];
  const idx: number[] = [];
  const quad = (a: number, b: number, c: number, d: number) => idx.push(a, b, c, a, c, d);
  for (const s of shapes) {
    const base = verts.length / 3;
    if (s.type === "cylinder") {
      const n = 6;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const x = s.x + Math.cos(a) * s.radius;
        const z = s.z + Math.sin(a) * s.radius;
        verts.push(x, s.y - s.halfHeight, z, x, s.y + s.halfHeight, z);
      }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        quad(base + i * 2, base + j * 2, base + j * 2 + 1, base + i * 2 + 1);
      }
      for (let i = 1; i < n - 1; i++) idx.push(base + 1, base + i * 2 + 1, base + (i + 1) * 2 + 1);
    } else if (s.type === "prism") {
      const pts = s.pts;
      const n = pts.length;
      if (n < 3) continue;
      for (let i = 0; i < n; i++) {
        const [x, z] = pts[i];
        verts.push(x, s.y0, z, x, s.y1, z);
      }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const [x0, z0] = pts[i];
        const [x1, z1] = pts[j];
        const dx = x1 - x0;
        const dz = z1 - z0;
        if (dx * dx + dz * dz < 1e-6) continue;
        quad(base + i * 2, base + j * 2, base + j * 2 + 1, base + i * 2 + 1);
      }
    } else {
      const c = Math.cos(s.rotY);
      const sn = Math.sin(s.rotY);
      // local x maps to (cos r, -sin r), local z to (sin r, cos r): Three.js rotation about +Y
      for (const dy of [-s.hy, s.hy]) {
        for (const [dx, dz] of [[-s.hx, -s.hz], [s.hx, -s.hz], [s.hx, s.hz], [-s.hx, s.hz]]) {
          verts.push(s.x + dx * c + dz * sn, s.y + dy, s.z - dx * sn + dz * c);
        }
      }
      quad(base, base + 1, base + 2, base + 3); // bottom
      quad(base + 4, base + 7, base + 6, base + 5); // top
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        quad(base + i, base + 4 + i, base + 4 + j, base + j);
      }
    }
  }
  return { vertices: new Float32Array(verts), indices: new Uint32Array(idx) };
}

export function StaticShapes({ shapes }: { shapes: StaticShape[] }) {
  const mesh = useMemo(() => bake(shapes), [shapes]);
  if (mesh.indices.length === 0) return null;
  return (
    <RigidBody type="fixed" colliders={false}>
      <TrimeshCollider args={[mesh.vertices, mesh.indices]} />
    </RigidBody>
  );
}
