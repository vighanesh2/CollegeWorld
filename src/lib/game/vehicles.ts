import type * as THREE from "three";
import type { RapierRigidBody } from "@react-three/rapier";
import type { VehicleSpec } from "@/lib/store/game-store";

/** Live handle for a vehicle in the physics world (registered by <Vehicle>). */
export type VehicleHandle = {
  spec: VehicleSpec;
  body: RapierRigidBody;
  /** The scene object the physics loop moves; interpolated between fixed physics steps. */
  object: THREE.Object3D;
  /** Half extents of the collider (m). */
  half: { x: number; y: number; z: number };
  /** Yaw of the body (rad), local +Z is the nose. */
  yaw: () => number;
  /** Current signed forward speed (m/s). */
  speed: number;
  /** The drawn model's frame (follows the slope and the bike's lean), child of `object`. */
  frame: THREE.Object3D;
  /** Bicycle crank angle (rad, about local +X; 0 = cranks level, right pedal to the rear). */
  crank: number;
};

export const vehicleRegistry = new Map<string, VehicleHandle>();

/** Tuning, chosen for arcade feel rather than realism. */
export const HANDLING = {
  bike: { maxSpeed: 7.5, boostSpeed: 10.5, reverse: 2, accel: 4.5, brake: 9, drag: 1.2, turn: 2.1 },
  car: { maxSpeed: 22, boostSpeed: 30, reverse: 7, accel: 9, brake: 18, drag: 2.5, turn: 1.5 },
} as const;
