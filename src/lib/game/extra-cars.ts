import { pointInPolygon, type Campus, type XZ } from "@/lib/game/campus-data";
import { isMobilePlay } from "@/lib/game/perf";

type CarTuple = [number, number, number, number];

function hash(x: number, z: number) {
  const v = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return v - Math.floor(v);
}

function inBuilding(campus: Campus, x: number, z: number) {
  for (const b of campus.buildings) {
    const dx = x - b.obb.x;
    const dz = z - b.obb.z;
    const reach = Math.hypot(b.obb.length, b.obb.width) * 0.5 + 1.2;
    if (dx * dx + dz * dz > reach * reach) continue;
    if (b.pts.length >= 3 && pointInPolygon(x, z, b.pts)) return true;
  }
  return false;
}

function nearAny(pts: XZ[], x: number, z: number, r: number) {
  const r2 = r * r;
  for (const [px, pz] of pts) {
    const dx = px - x;
    const dz = pz - z;
    if (dx * dx + dz * dz < r2) return true;
  }
  return false;
}

/**
 * Extra curb parking for Manhattan, generated at runtime so the compiled world file stays unchanged.
 * Cars sit in the parking lane, clear of the travel lane, crossings, and the Columbus Circle island.
 */
export function extraParkedCars(campus: Campus): CarTuple[] {
  if (campus.theme !== "urban") return [];
  const out: CarTuple[] = [];
  const placed: XZ[] = campus.cars.map(([x, z]) => [x, z]);
  const monument = campus.props?.monument;
  const crossings = campus.props?.crossings ?? [];
  const { xmin, xmax, zmin, zmax } = campus.bounds;

  for (const road of campus.roads) {
    if (road.kind !== "road" || road.w < 8 || road.pts.length < 2) continue;
    for (let i = 1; i < road.pts.length; i++) {
      const [ax, az] = road.pts[i - 1];
      const [bx, bz] = road.pts[i];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 22) continue;
      const ux = (bx - ax) / len;
      const uz = (bz - az) / len;
      const nx = -uz;
      const nz = ux;
      const ang = Math.atan2(uz, ux);
      for (const side of [-1, 1] as const) {
        let d = 10 + hash(ax + side, az) * 5;
        while (d < len - 10) {
          const x = ax + ux * d + nx * side * (road.w * 0.5 - 1.35);
          const z = az + uz * d + nz * side * (road.w * 0.5 - 1.35);
          d += 8.5 + hash(x, z) * 6;
          if (x < xmin + 24 || x > xmax - 24 || z < zmin + 24 || z > zmax - 24) continue;
          if (monument && Math.hypot(x - monument.x, z - monument.z) < 46) continue;
          if (inBuilding(campus, x, z)) continue;
          if (nearAny(placed, x, z, 6.4)) continue;
          if (crossings.some(([cx, cz]) => Math.hypot(x - cx, z - cz) < 7.5)) continue;
          if (hash(x * 1.7, z * 0.9) < 0.42) continue;
          const facing = side > 0 ? ang : ang + Math.PI;
          out.push([Math.round(x * 100) / 100, Math.round(z * 100) / 100, Math.round(facing * 1000) / 1000, Math.floor(hash(x, z) * 11)]);
          placed.push([x, z]);
          if (out.length >= (isMobilePlay() ? 28 : 70)) return out;
        }
      }
    }
  }
  return out;
}
