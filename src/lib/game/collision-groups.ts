import { interactionGroups } from "@react-three/rapier";

/**
 * Rapier collision groups. Colliders without explicit groups belong to (and collide with) every
 * group, so only the exceptions are listed here.
 *
 * Vehicles do not collide with the terrain: their ride height comes from the analytic terrain
 * height, and their collider is a flat box that cannot pitch. On grades steeper than about
 * clearance / half-length (~15% for a 4 m car) the box's bumper corners would dig into the
 * ground mesh and jam the car.
 */
const WORLD = 0;
const TERRAIN = 1;
const VEHICLE = 2;
const ALL = Array.from({ length: 16 }, (_, i) => i);

export const TERRAIN_GROUPS = interactionGroups([TERRAIN], ALL);
export const VEHICLE_GROUPS = interactionGroups([WORLD, VEHICLE], ALL.filter((g) => g !== TERRAIN));
