"use client";

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { BuildingEdge } from "@/lib/game/building-geom";
import { extrudeFootprint, onEdge } from "@/lib/game/building-geom";
import type { XZ } from "@/lib/game/campus-data";

export type BoxItem = {
  pos: [number, number, number];
  size: [number, number, number];
  rot?: [number, number, number];
};

const unitBox = new THREE.BoxGeometry(1, 1, 1);

/** Renders any number of axis/Euler-oriented boxes sharing one material in a single draw call. */
export function BoxBatch({
  items,
  material,
  castShadow = true,
  receiveShadow = true,
}: {
  items: BoxItem[];
  material: THREE.Material;
  castShadow?: boolean;
  receiveShadow?: boolean;
}) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useEffect(() => {
    const mesh = ref.current;
    if (!mesh || items.length === 0) return;
    const d = new THREE.Object3D();
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      d.position.set(it.pos[0], it.pos[1], it.pos[2]);
      if (it.rot) d.rotation.set(it.rot[0], it.rot[1], it.rot[2]);
      else d.rotation.set(0, 0, 0);
      d.scale.set(it.size[0], it.size[1], it.size[2]);
      d.updateMatrix();
      mesh.setMatrixAt(i, d.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [items]);

  if (items.length === 0) return null;
  return (
    <instancedMesh
      ref={ref}
      args={[unitBox, material, items.length]}
      castShadow={castShadow}
      receiveShadow={receiveShadow}
      frustumCulled={false}
    />
  );
}

/** Extruded polygon mass matching a real OSM footprint (or sub-polygon). Group 0 = roof cap, 1 = walls. */
export function FootprintMass({
  pts,
  y0,
  y1,
  wall,
  roof,
}: {
  pts: XZ[];
  y0: number;
  y1: number;
  wall: THREE.Material;
  roof: THREE.Material;
}) {
  const geom = useMemo(() => extrudeFootprint(pts, y0, y1), [pts, y0, y1]);
  const mats = useMemo(() => [roof, wall], [roof, wall]);
  useEffect(() => () => geom.dispose(), [geom]);
  return <mesh geometry={geom} material={mats} castShadow receiveShadow />;
}

/** Helper to push a horizontal band along an edge (e.g. fascia, coping, water table, sill). */
export function pushEdgeBand(
  list: BoxItem[],
  e: BuildingEdge,
  yCenter: number,
  height: number,
  depth: number,
  out = 0,
  insetEnds = 0,
) {
  const w = e.len - insetEnds * 2;
  if (w <= 0.05) return;
  list.push({
    pos: onEdge(e, 0, yCenter, out),
    size: [w, height, depth],
    rot: [0, e.rotY, 0],
  });
}

/** Helper to push a box anchored on an edge at local (`s` along edge.right, `yCenter`, `out` along edge.n). */
export function pushOnEdge(
  list: BoxItem[],
  e: BuildingEdge,
  s: number,
  yCenter: number,
  out: number,
  w: number,
  h: number,
  d: number,
) {
  list.push({
    pos: onEdge(e, s, yCenter, out),
    size: [w, h, d],
    rot: [0, e.rotY, 0],
  });
}

/** Helper to push a continuous perimeter fascia/coping around every edge of a footprint. */
export function pushPerimeterBand(
  list: BoxItem[],
  edges: BuildingEdge[],
  yCenter: number,
  height: number,
  depth: number,
  out = 0,
) {
  for (const e of edges) {
    // Extend slightly past corners so mitered joints close cleanly with no gaps.
    pushEdgeBand(list, e, yCenter, height, depth, out, -depth * 0.45);
  }
}
