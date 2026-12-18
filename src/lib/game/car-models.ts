import { useMemo } from "react";
import type * as THREE from "three";
import { useGLTF } from "@react-three/drei";
import { flattenModel, tameMaterials, type FlatModel } from "./model-utils";

/**
 * Vehicle models baked by scripts/prepare_props.mjs (licences: docs/SOURCES.md).
 * After loading, every model is re-pivoted to: long axis on Z, nose toward +Z, wheels on y = 0.
 * `nose` says which way the model's front points after flattenModel (+1 = +Z, -1 = -Z); checked
 * in game by driving each model forward with the chase camera behind it.
 */
export type CarModel = { url: string; length: number; color: string; nose: 1 | -1 };

export const CAR_MODELS: CarModel[] = [
  { url: "/models/car-jetta.glb", length: 4.79, color: "#c3cdd6", nose: -1 },
  { url: "/models/car-generic.glb", length: 4.6, color: "#b3201f", nose: 1 },
  { url: "/models/car-ranger.glb", length: 5.37, color: "#2a4f8f", nose: 1 },
  { url: "/models/car-slk.glb", length: 4.13, color: "#ecebe8", nose: 1 },
  { url: "/models/car-crafter.glb", length: 5.99, color: "#eeeeec", nose: 1 },
  { url: "/models/car-cartoon.glb", length: 4.5, color: "#3f7a5a", nose: -1 },
];

export const BIKE_URL = "/models/bike.glb";

/**
 * Bicycle geometry the rider is fitted to (vehicle-local metres: +Z forward, y up), measured
 * from bike.glb after flattenModel: crank axle and arm length (cranks level at rest, right pedal
 * to the rear), pedal spacing, handlebar grips, saddle top, and the slice cut out as the
 * turning crankset (lib/game/wheels.ts).
 */
export const BIKE_RIG = {
  /** Where the rider's feet origin is placed (the avatar is then fitted to the bike from there). */
  seat: { y: -0.06, z: -0.32 },
  crank: { y: 0.29, z: -0.07, length: 0.174 },
  pedalX: 0.17,
  grip: { x: 0.29, y: 1.09, z: 0.2 },
  saddle: { y: 0.906, z: -0.39 },
  crankCut: { y: 0.29, z: -0.07, radius: 0.235, halfWidth: 0.26, innerX: 0.045 },
  /** Pedal turns per wheel turn (gear ratio). */
  gear: 2.2,
} as const;

const cache = new WeakMap<THREE.Object3D, FlatModel>();

function prepare(scene: THREE.Object3D, length: number | undefined, nose: 1 | -1) {
  let f = cache.get(scene);
  if (!f) {
    f = flattenModel(scene, { longAxis: "z", length });
    tameMaterials(f.parts);
    if (nose === -1) for (const p of f.parts) p.geometry.rotateY(Math.PI);
    cache.set(scene, f);
  }
  return f;
}

/** All car models, flattened once and shared by parked cars and driven cars. */
export function useCarModels(): FlatModel[] {
  const gltfs = useGLTF(CAR_MODELS.map((m) => m.url));
  return useMemo(() => gltfs.map((g, i) => prepare(g.scene, CAR_MODELS[i].length, CAR_MODELS[i].nose)), [gltfs]);
}

/** Low-detail versions of the car models (same pivot and orientation), for distant parked cars. */
export const lodUrl = (url: string) => url.replace(/\.glb$/, "-lod.glb");
export function useCarLodModels(): FlatModel[] {
  const gltfs = useGLTF(CAR_MODELS.map((m) => lodUrl(m.url)));
  return useMemo(() => gltfs.map((g, i) => prepare(g.scene, CAR_MODELS[i].length, CAR_MODELS[i].nose)), [gltfs]);
}

/** The bicycle (basket at the front). In the source file the front points along +X. */
export function useBikeModel(): FlatModel {
  const g = useGLTF(BIKE_URL);
  // flattenModel turns +X onto -Z, so the nose ends up at -Z.
  return useMemo(() => prepare(g.scene, undefined, -1), [g.scene]);
}

