/**
 * Scene coordinate convention (see docs/BUILD.md):
 *   local east  -> Three.js +X
 *   local north -> Three.js -Z
 *   elevation   -> Three.js +Y
 * Units are meters. All positions are relative to SCENE_ORIGIN.
 */

export type Vec3 = [number, number, number];

/**
 * Scene origin: rounded centroid of the OSM campus boundary (way 595698508), EPSG:32618.
 * Written into public/world/campus.json by scripts/prepare_geodata.py; mirrored here for reference.
 */
export const SCENE_ORIGIN = {
  description: "Rounded centroid of the OSM campus boundary",
  utmZone: "18N",
  easting: 617486,
  northing: 4518519,
};

/** Convert local east/north/up meters into Three.js scene coordinates. */
export function enuToScene(east: number, north: number, up = 0): Vec3 {
  return [east, up, north === 0 ? 0 : -north];
}

/** Convert Three.js scene coordinates back to local east/north/up meters. */
export function sceneToEnu([x, y, z]: Vec3): { east: number; north: number; up: number } {
  return { east: x, north: z === 0 ? 0 : -z, up: y };
}

/** Convert projected UTM meters into scene coordinates relative to an origin. */
export function utmToScene(
  easting: number,
  northing: number,
  origin: { easting: number; northing: number },
  elevation = 0,
): Vec3 {
  return enuToScene(easting - origin.easting, northing - origin.northing, elevation);
}
