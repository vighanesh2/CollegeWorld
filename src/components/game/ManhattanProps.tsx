"use client";

import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, type MutableRefObject } from "react";
import * as THREE from "three";
import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { pointInPolygon, type Campus, type RoadData, type XZ } from "@/lib/game/campus-data";
import { applyLookToMaterial } from "@/lib/game/look-uniforms";
import { flattenModel, tameMaterials, type FlatModel } from "@/lib/game/model-utils";
import { StaticShapes, type StaticShape } from "@/lib/game/static-colliders";
import { rideHeight } from "@/lib/game/surface-height";
import { isMobilePlay } from "@/lib/game/perf";
import { live } from "@/lib/store/game-store";
import { inMayfestStreet } from "./Mayfest";

const TAXI_URL = "/models/car-taxi.glb";
const TAXI_LENGTH = 5.38; // Ford Crown Victoria length (m)
const taxiModelCache = new WeakMap<THREE.Object3D, FlatModel>();

function useCrownVicTaxi(): FlatModel {
  const { scene } = useGLTF(TAXI_URL);
  return useMemo(() => {
    let f = taxiModelCache.get(scene);
    if (!f) {
      f = flattenModel(scene, { longAxis: "z", length: TAXI_LENGTH });
      tameMaterials(f.parts);
      // Taillights sit on +Z in the source GLTF, so rotate 180° around Y to point nose along +Z.
      for (const p of f.parts) p.geometry.rotateY(Math.PI);
      taxiModelCache.set(scene, f);
    }
    return f;
  }, [scene]);
}

function CrownVicTaxis({
  count,
  matricesRef,
  loadedRef,
  shadows,
}: {
  count: number;
  matricesRef: MutableRefObject<THREE.Matrix4[]>;
  loadedRef: MutableRefObject<boolean>;
  shadows: boolean;
}) {
  const model = useCrownVicTaxi();
  const partRefs = useRef<(THREE.InstancedMesh | null)[]>([]);

  useLayoutEffect(() => {
    loadedRef.current = true;
    for (const mesh of partRefs.current) {
      if (!mesh) continue;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < count; i++) {
        mesh.setMatrixAt(i, matricesRef.current[i] ?? _mZero);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
    return () => {
      loadedRef.current = false;
    };
  }, [count, loadedRef, matricesRef, model]);

  useFrame(() => {
    const mats = matricesRef.current;
    for (let p = 0; p < partRefs.current.length; p++) {
      const mesh = partRefs.current[p];
      if (!mesh) continue;
      for (let i = 0; i < count; i++) {
        mesh.setMatrixAt(i, mats[i] ?? _mZero);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  });

  if (count === 0) return null;
  return (
    <>
      {model.parts.map((part, idx) => (
        <instancedMesh
          key={idx}
          ref={(el) => {
            partRefs.current[idx] = el;
          }}
          args={[part.geometry, part.material, count]}
          castShadow={shadows && !part.material.transparent}
          receiveShadow
          frustumCulled={false}
        />
      ))}
    </>
  );
}

/* ---------- Constants ---------- */

const SIGNAL_CYCLE = 12; // seconds: 5s green, 1.5s amber, 5.5s red
const SIGNAL_GREEN_END = 5.0;
const SIGNAL_AMBER_END = 6.5;

const MAX_LAMPS = 280;
const LAMP_SPACING = 26;
const LAMP_MIN_GAP = 14;
const LAMP_MIN_ROAD_W = 5.4;
const LAMP_HEAD_X = 1.88;
const LAMP_HEAD_Y = 7.92;
const LAMP_POOL = 4;
const MAX_HYDRANTS = 120;
const MAX_BINS = 90;
const MONUMENT_CLEAR_R = 28;

const VEHICLE_COUNT = 38;
const VEHICLE_COUNT_MOBILE = 16;
const MIN_TRAFFIC_ROAD_W = 9.0;
const MIN_TRAFFIC_ROAD_LEN = 60;
const ICONIC_CORRIDORS = /broadway|central park|59th|58th|57th|55th|columbus|8th avenue|7th avenue|amsterdam/i;

const BLOCKED_AREA_KINDS = new Set(["water", "court", "track", "pitch"]);

/* ---------- Scratch objects (zero per-frame allocations) ---------- */

const _m = new THREE.Matrix4();
const _mZero = new THREE.Matrix4().makeScale(0, 0, 0);
const _q = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

/* ---------- Pure deterministic helpers ---------- */

function hash2(x: number, z: number): number {
  const v = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return v - Math.floor(v);
}

function hash1(n: number): number {
  const v = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return v - Math.floor(v);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Rotation about +Y that aligns local +X with scene direction (ux, uz). */
function rotXTo(ux: number, uz: number): number {
  return -Math.atan2(uz, ux);
}

/** Merge non-textured BufferGeometries (positions + normals) and dispose the inputs. */
function mergeGeoms(geoms: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  const expanded: THREE.BufferGeometry[] = [];
  for (const raw of geoms) {
    const g = raw.index ? raw.toNonIndexed() : raw;
    if (!g.getAttribute("normal")) g.computeVertexNormals();
    const pos = g.getAttribute("position");
    totalVerts += pos.count;
    expanded.push(g);
    if (g !== raw) raw.dispose();
  }
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  let offset = 0;
  for (const g of expanded) {
    const pos = g.getAttribute("position");
    const nor = g.getAttribute("normal");
    positions.set(pos.array as Float32Array, offset * 3);
    normals.set(nor.array as Float32Array, offset * 3);
    offset += pos.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  out.computeBoundingSphere();
  return out;
}

function boxAt(w: number, h: number, d: number, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  if (x || y || z) g.translate(x, y, z);
  return g;
}

function cylAt(
  rTop: number,
  rBot: number,
  h: number,
  seg: number,
  x = 0,
  y = 0,
  z = 0,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg);
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  if (x || y || z) g.translate(x, y, z);
  return g;
}

function fillInstances(mesh: THREE.InstancedMesh | null, mats: THREE.Matrix4[]) {
  if (!mesh || mats.length === 0) return;
  for (let i = 0; i < mats.length; i++) mesh.setMatrixAt(i, mats[i]);
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
}

/* ---------- Spatial query helpers ---------- */

type RoadSeg = { ax: number; az: number; bx: number; bz: number; ux: number; uz: number; len: number; w: number };

type NearestRoadHit = {
  distEdge: number;
  distCenter: number;
  ux: number;
  uz: number;
  /** Unit vector pointing from the road centerline toward the query point. */
  outX: number;
  outZ: number;
  w: number;
};

function buildRoadIndex(campus: Campus, cell = 24) {
  const grid = new Map<string, RoadSeg[]>();
  for (const r of campus.roads) {
    if (r.kind !== "road") continue;
    for (let i = 1; i < r.pts.length; i++) {
      const [ax, az] = r.pts[i - 1];
      const [bx, bz] = r.pts[i];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.05) continue;
      const seg: RoadSeg = { ax, az, bx, bz, ux: (bx - ax) / len, uz: (bz - az) / len, len, w: r.w };
      const x0 = Math.floor(Math.min(ax, bx) / cell);
      const x1 = Math.floor(Math.max(ax, bx) / cell);
      const z0 = Math.floor(Math.min(az, bz) / cell);
      const z1 = Math.floor(Math.max(az, bz) / cell);
      for (let gx = x0; gx <= x1; gx++) {
        for (let gz = z0; gz <= z1; gz++) {
          const k = `${gx},${gz}`;
          let bucket = grid.get(k);
          if (!bucket) {
            bucket = [];
            grid.set(k, bucket);
          }
          bucket.push(seg);
        }
      }
    }
  }

  return (x: number, z: number): NearestRoadHit | null => {
    let best: NearestRoadHit | null = null;
    const gx = Math.floor(x / cell);
    const gz = Math.floor(z / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = grid.get(`${gx + dx},${gz + dz}`);
        if (!bucket) continue;
        for (const s of bucket) {
          const t = Math.max(0, Math.min(s.len, (x - s.ax) * s.ux + (z - s.az) * s.uz));
          const px = s.ax + s.ux * t;
          const pz = s.az + s.uz * t;
          const rx = x - px;
          const rz = z - pz;
          const dc = Math.hypot(rx, rz);
          const de = dc - s.w * 0.5;
          if (!best || de < best.distEdge) {
            const outX = dc > 1e-4 ? rx / dc : -s.uz;
            const outZ = dc > 1e-4 ? rz / dc : s.ux;
            best = { distEdge: de, distCenter: dc, ux: s.ux, uz: s.uz, outX, outZ, w: s.w };
          }
        }
      }
    }
    return best;
  };
}

function buildBlockedTest(campus: Campus, cell = 32) {
  type Poly = { pts: XZ[]; x0: number; x1: number; z0: number; z1: number };
  const grid = new Map<string, Poly[]>();
  const addPoly = (pts: XZ[]) => {
    if (pts.length < 3) return;
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (const [x, z] of pts) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    const p: Poly = { pts, x0, x1, z0, z1 };
    const gx0 = Math.floor(x0 / cell);
    const gx1 = Math.floor(x1 / cell);
    const gz0 = Math.floor(z0 / cell);
    const gz1 = Math.floor(z1 / cell);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const k = `${gx},${gz}`;
        let bucket = grid.get(k);
        if (!bucket) {
          bucket = [];
          grid.set(k, bucket);
        }
        bucket.push(p);
      }
    }
  };

  for (const b of campus.buildings) {
    if (b.id === "osm-way-1113528027") continue;
    if (b.minHeight && b.minHeight > 3.5) continue;
    addPoly(b.pts);
  }
  for (const a of campus.areas) {
    if (BLOCKED_AREA_KINDS.has(a.kind)) addPoly(a.pts);
  }
  for (const f of campus.props?.fountains ?? []) {
    addPoly(f.pts);
  }

  return (x: number, z: number): boolean => {
    const bucket = grid.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`);
    if (!bucket) return false;
    for (const p of bucket) {
      if (x >= p.x0 && x <= p.x1 && z >= p.z0 && z <= p.z1 && pointInPolygon(x, z, p.pts)) return true;
    }
    return false;
  };
}

class PointGrid {
  private cell: number;
  private grid = new Map<string, [number, number][]>();
  constructor(cell: number) {
    this.cell = cell;
  }
  hasNear(x: number, z: number, dist: number): boolean {
    const r = Math.ceil(dist / this.cell);
    const d2 = dist * dist;
    const gx = Math.floor(x / this.cell);
    const gz = Math.floor(z / this.cell);
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        const bucket = this.grid.get(`${gx + dx},${gz + dz}`);
        if (!bucket) continue;
        for (const [px, pz] of bucket) {
          const ex = px - x;
          const ez = pz - z;
          if (ex * ex + ez * ez < d2) return true;
        }
      }
    }
    return false;
  }
  add(x: number, z: number) {
    const k = `${Math.floor(x / this.cell)},${Math.floor(z / this.cell)}`;
    let bucket = this.grid.get(k);
    if (!bucket) {
      bucket = [];
      this.grid.set(k, bucket);
    }
    bucket.push([x, z]);
  }
}

/* ---------- Procedural geometry builders ---------- */

function buildSubwayGeometries() {
  // 1. Light granite curb collar (3.92 x 2.12 x 0.14 m)
  const curb = mergeGeoms([boxAt(3.96, 0.14, 2.16, 0, 0.07, 0)]);

  // 2. Dark recessed stairwell opening cap (#181b1e)
  const recess = mergeGeoms([boxAt(3.46, 0.08, 1.66, 0, 0.115, 0)]);

  // 3. Subtle descending slate stair treads inside opening (no text/logo)
  const treadParts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 6; i++) {
    const tx = 1.48 - i * 0.28;
    const th = 0.055 - i * 0.004;
    treadParts.push(boxAt(0.24, Math.max(0.02, th), 1.54, tx, 0.135, 0));
  }
  const treads = mergeGeoms(treadParts);

  // 4. Classic dark-forest-green cast-iron enclosure (3.6 x 1.8 x 1.05 m) + 2 slender globe posts
  const ironParts: THREE.BufferGeometry[] = [];
  const halfL = 1.8;
  const halfW = 0.9;
  const railH = 1.05;

  // Kickplates (bottom skirt) on -Z, +Z, and -X back
  ironParts.push(boxAt(3.64, 0.14, 0.05, 0, 0.21, -halfW));
  ironParts.push(boxAt(3.64, 0.14, 0.05, 0, 0.21, halfW));
  ironParts.push(boxAt(0.05, 0.14, 1.84, -halfL, 0.21, 0));

  // Mid rails & top handrails
  for (const ry of [0.88, railH]) {
    const h = ry === railH ? 0.055 : 0.035;
    const t = ry === railH ? 0.065 : 0.04;
    ironParts.push(boxAt(3.66, h, t, 0, ry, -halfW));
    ironParts.push(boxAt(3.66, h, t, 0, ry, halfW));
    ironParts.push(boxAt(t, h, 1.86, -halfL, ry, 0));
  }

  // Vertical corner & mid posts
  for (const px of [-halfL, 0, halfL]) {
    for (const pz of [-halfW, halfW]) {
      ironParts.push(boxAt(0.075, railH - 0.1, 0.075, px, 0.1 + (railH - 0.1) / 2, pz));
    }
  }
  // Rear center post
  ironParts.push(boxAt(0.065, railH - 0.1, 0.065, -halfL, 0.1 + (railH - 0.1) / 2, 0));

  // Balusters along long sides (-Z and +Z)
  for (let bx = -1.5; bx <= 1.51; bx += 0.3) {
    if (Math.abs(bx) < 0.08) continue;
    ironParts.push(boxAt(0.026, 0.68, 0.026, bx, 0.56, -halfW));
    ironParts.push(boxAt(0.026, 0.68, 0.026, bx, 0.56, halfW));
  }
  // Balusters along back side (-X)
  for (let bz = -0.6; bz <= 0.61; bz += 0.3) {
    if (Math.abs(bz) < 0.08) continue;
    ironParts.push(boxAt(0.026, 0.68, 0.026, -halfL, 0.56, bz));
  }

  // Two slender globe lamp posts at the open +X entrance
  for (const pz of [-halfW, halfW]) {
    ironParts.push(cylAt(0.06, 0.085, 0.45, 8, halfL, 0.36, pz)); // flared pedestal
    ironParts.push(cylAt(0.036, 0.048, 2.15, 8, halfL, 1.62, pz)); // slender shaft
    ironParts.push(cylAt(0.095, 0.045, 0.1, 10, halfL, 2.71, pz)); // globe cup collar
  }
  // Plain architectural transom crossbar (no logo or lettering)
  ironParts.push(boxAt(0.06, 0.16, 1.84, halfL, 2.38, 0));

  const iron = mergeGeoms(ironParts);

  // 5. Two iconic emerald-green globe lamps
  const g1 = new THREE.SphereGeometry(0.21, 12, 10);
  g1.translate(halfL, 2.94, -halfW);
  const g2 = new THREE.SphereGeometry(0.21, 12, 10);
  g2.translate(halfL, 2.94, halfW);
  const globes = mergeGeoms([g1, g2]);

  return { curb, recess, treads, iron, globes };
}

function buildSignalGeometries() {
  // Pole (6.2 m tall) + 3.6 m horizontal mast arm along +X
  const poleParts: THREE.BufferGeometry[] = [
    cylAt(0.115, 0.17, 0.38, 8, 0, 0.19, 0), // flared base
    cylAt(0.075, 0.11, 5.85, 8, 0, 3.3, 0), // main vertical shaft
    cylAt(0.048, 0.078, 3.6, 8, 1.8, 5.95, 0, 0, 0, -Math.PI / 2), // horizontal mast arm
    boxAt(0.26, 0.24, 0.24, 0.08, 5.95, 0), // arm collar joint
    boxAt(0.07, 0.28, 0.07, 1.9, 5.76, 0), // inner hanger
    boxAt(0.07, 0.28, 0.07, 3.25, 5.76, 0), // outer hanger
    boxAt(0.22, 0.07, 0.07, -0.14, 4.25, 0), // side signal bracket
  ];
  const pole = mergeGeoms(poleParts);

  // NYC yellow signal housings (2 on mast arm + 1 on pole)
  const housingParts: THREE.BufferGeometry[] = [
    boxAt(0.32, 0.9, 0.28, 1.9, 5.26, 0),
    boxAt(0.32, 0.9, 0.28, 3.25, 5.26, 0),
    boxAt(0.28, 0.86, 0.28, -0.32, 4.25, 0),
  ];
  const housing = mergeGeoms(housingParts);

  // Build lens disc geometry for a given vertical offset inside each housing
  const makeLens = (dy: number) => {
    const parts: THREE.BufferGeometry[] = [];
    const mounts: [number, number][] = [
      [1.9, 5.26],
      [3.25, 5.26],
      [-0.32, 4.25],
    ];
    for (const [mx, my] of mounts) {
      // Front (+Z) and back (-Z) circular lenses so approaches from both directions read clearly
      parts.push(cylAt(0.095, 0.095, 0.035, 10, mx, my + dy, 0.145, Math.PI / 2, 0, 0));
      parts.push(cylAt(0.095, 0.095, 0.035, 10, mx, my + dy, -0.145, Math.PI / 2, 0, 0));
    }
    return mergeGeoms(parts);
  };

  return {
    pole,
    housing,
    lensRed: makeLens(0.26),
    lensAmber: makeLens(0.0),
    lensGreen: makeLens(-0.26),
  };
}

function buildCobraLampGeometries() {
  // 7.6 m tall slender lamppost + 1.8 m cantilevered curved cobra-head arm along +X
  const poleParts: THREE.BufferGeometry[] = [
    cylAt(0.105, 0.15, 0.45, 8, 0, 0.225, 0), // base pedestal
    cylAt(0.06, 0.095, 7.15, 8, 0, 4.02, 0), // tall shaft (up to 7.6 m)
    // Gentle curved mast arm (3 connected angled segments reaching ~1.8 m)
    cylAt(0.044, 0.052, 0.65, 6, 0.24, 7.76, 0, 0, 0, -0.92),
    cylAt(0.038, 0.044, 0.72, 6, 0.84, 8.05, 0, 0, 0, -1.28),
    cylAt(0.034, 0.038, 0.68, 6, 1.52, 8.15, 0, 0, 0, -1.52),
    // Cobra-head luminaire shell
    boxAt(0.58, 0.11, 0.26, 1.85, 8.14, 0),
    boxAt(0.32, 0.07, 0.22, 1.65, 8.17, 0),
  ];
  const pole = mergeGeoms(poleParts);

  // Underside LED lens
  const lens = mergeGeoms([boxAt(0.46, 0.035, 0.19, 1.88, 8.075, 0)]);

  return { pole, lens };
}

function buildStreetFurnitureGeometries() {
  // NYC Fire Hydrant (0.72 m tall): matte-black body + silver reflective top cap
  const hydrantBody = mergeGeoms([
    cylAt(0.16, 0.175, 0.08, 10, 0, 0.04, 0), // base flange
    cylAt(0.125, 0.135, 0.5, 10, 0, 0.33, 0), // main barrel
    cylAt(0.045, 0.045, 0.34, 8, 0, 0.44, 0, 0, 0, Math.PI / 2), // side nozzles
    cylAt(0.06, 0.06, 0.16, 8, 0, 0.39, 0.1, Math.PI / 2, 0, 0), // front steamer nozzle
    cylAt(0.15, 0.15, 0.04, 10, 0, 0.57, 0), // collar ring
  ]);
  const hydrantCap = mergeGeoms([
    cylAt(0.105, 0.14, 0.11, 10, 0, 0.64, 0), // reflective bonnet
    cylAt(0.032, 0.038, 0.055, 6, 0, 0.71, 0), // top operating nut
  ]);

  // NYC Cylindrical Mesh Trash Bin (0.88 m tall)
  const binBody = mergeGeoms([
    cylAt(0.245, 0.235, 0.06, 12, 0, 0.03, 0), // foot ring
    cylAt(0.295, 0.235, 0.8, 12, 0, 0.45, 0), // tapered mesh body
    cylAt(0.275, 0.27, 0.035, 12, 0, 0.48, 0), // mid reinforcing band
    cylAt(0.312, 0.305, 0.045, 12, 0, 0.858, 0), // rolled top rim
  ]);
  const binInner = mergeGeoms([cylAt(0.265, 0.265, 0.02, 12, 0, 0.872, 0)]);

  return { hydrantBody, hydrantCap, binBody, binInner };
}

function buildVehicleGeometries() {
  // Stylized low-poly sedan / NYC Yellow Cab facing +Z, ground at Y = 0
  const body = mergeGeoms([
    boxAt(1.84, 0.54, 4.26, 0, 0.56, 0), // lower body
    boxAt(1.88, 0.16, 0.14, 0, 0.36, 2.16), // front bumper
    boxAt(1.88, 0.16, 0.14, 0, 0.36, -2.16), // rear bumper
    boxAt(1.78, 0.1, 1.25, 0, 0.86, 1.38), // subtle hood rise
    boxAt(1.76, 0.1, 0.86, 0, 0.86, -1.58), // subtle trunk deck
    boxAt(1.56, 0.09, 1.88, 0, 1.38, -0.14), // painted roof cap
  ]);

  const cabin = mergeGeoms([
    boxAt(1.58, 0.52, 2.18, 0, 1.09, -0.14), // wrap-around dark glass cabin
    boxAt(1.06, 0.2, 0.05, 0, 0.54, 2.14), // front grille accent
  ]);

  const wheels = mergeGeoms([
    cylAt(0.32, 0.32, 0.22, 10, -0.88, 0.32, 1.32, 0, 0, Math.PI / 2),
    cylAt(0.32, 0.32, 0.22, 10, 0.88, 0.32, 1.32, 0, 0, Math.PI / 2),
    cylAt(0.32, 0.32, 0.22, 10, -0.88, 0.32, -1.32, 0, 0, Math.PI / 2),
    cylAt(0.32, 0.32, 0.22, 10, 0.88, 0.32, -1.32, 0, 0, Math.PI / 2),
  ]);

  const headlights = mergeGeoms([
    boxAt(0.34, 0.14, 0.06, -0.62, 0.62, 2.14),
    boxAt(0.34, 0.14, 0.06, 0.62, 0.62, 2.14),
  ]);

  const taillights = mergeGeoms([
    boxAt(0.36, 0.14, 0.06, -0.62, 0.64, -2.14),
    boxAt(0.36, 0.14, 0.06, 0.62, 0.64, -2.14),
  ]);

  const medallion = mergeGeoms([boxAt(0.46, 0.16, 0.18, 0, 1.5, 0.02)]);

  return { body, cabin, wheels, headlights, taillights, medallion };
}

/* ---------- Traffic route types & sampling ---------- */

type RouteSeg = { ax: number; az: number; ux: number; uz: number; len: number; startS: number };
type RouteSignal = { s: number; phase: number };

type TrafficRoute = {
  segs: RouteSeg[];
  totalLen: number;
  w: number;
  oneway: boolean;
  signals: RouteSignal[];
};

type TrafficVehicle = {
  routeIdx: number;
  s: number;
  dir: 1 | -1;
  laneOff: number;
  cruiseSpeed: number;
  speed: number;
  isCab: boolean;
  color: THREE.Color;
  // Last sampled world pose (used for vehicle-to-vehicle spacing)
  x: number;
  z: number;
  fx: number;
  fz: number;
};

function sampleRoute(route: TrafficRoute, s: number, out: { x: number; z: number; ux: number; uz: number }) {
  const clamped = Math.max(0, Math.min(route.totalLen, s));
  const segs = route.segs;
  let lo = 0;
  let hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid].startS <= clamped) lo = mid;
    else hi = mid - 1;
  }
  const seg = segs[lo];
  const t = Math.min(seg.len, clamped - seg.startS);
  out.x = seg.ax + seg.ux * t;
  out.z = seg.az + seg.uz * t;
  out.ux = seg.ux;
  out.uz = seg.uz;
}

function isSignalRed(phase: number, cycleT: number): boolean {
  const local = (cycleT + (phase % 2 === 1 ? SIGNAL_CYCLE * 0.5 : 0)) % SIGNAL_CYCLE;
  return local >= SIGNAL_AMBER_END;
}

function isSignalAmber(phase: number, cycleT: number): boolean {
  const local = (cycleT + (phase % 2 === 1 ? SIGNAL_CYCLE * 0.5 : 0)) % SIGNAL_CYCLE;
  return local >= SIGNAL_GREEN_END && local < SIGNAL_AMBER_END;
}

function buildTrafficRoutes(campus: Campus): { routes: TrafficRoute[]; vehicles: TrafficVehicle[] } {
  const signals = campus.props?.signals ?? [];
  const spawnX = campus.spawn.x;
  const spawnZ = campus.spawn.z;

  type Candidate = { road: RoadData; segs: RouteSeg[]; totalLen: number; score: number };
  const candidates: Candidate[] = [];

  for (const r of campus.roads) {
    if (r.kind !== "road" || r.w < MIN_TRAFFIC_ROAD_W || r.pts.length < 2) continue;
    const segs: RouteSeg[] = [];
    let totalLen = 0;
    let minDistSpawn = Infinity;
    let sharpTurns = 0;
    let prevUx = 0;
    let prevUz = 0;

    for (let i = 1; i < r.pts.length; i++) {
      const [ax, az] = r.pts[i - 1];
      const [bx, bz] = r.pts[i];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.2) continue;
      const ux = (bx - ax) / len;
      const uz = (bz - az) / len;
      if (segs.length > 0 && ux * prevUx + uz * prevUz < 0.25) sharpTurns++;
      segs.push({ ax, az, ux, uz, len, startS: totalLen });
      totalLen += len;
      prevUx = ux;
      prevUz = uz;
      const ds = Math.hypot((ax + bx) * 0.5 - spawnX, (az + bz) * 0.5 - spawnZ);
      if (ds < minDistSpawn) minDistSpawn = ds;
    }

    if (totalLen < MIN_TRAFFIC_ROAD_LEN || segs.length === 0 || sharpTurns > 2) continue;
    const iconicBonus = r.name && ICONIC_CORRIDORS.test(r.name) ? 140 : 0;
    const nearBonus = minDistSpawn < 360 ? 180 : minDistSpawn < 550 ? 60 : 0;
    candidates.push({ road: r, segs, totalLen, score: totalLen + iconicBonus + nearBonus });
  }

  candidates.sort((a, b) => b.score - a.score);
  const picked = candidates.slice(0, 18);

  const routes: TrafficRoute[] = picked.map((c) => {
    const linked: RouteSignal[] = [];
    for (const [sx, sz, phase] of signals) {
      let bestD = Infinity;
      let bestS = 0;
      for (const seg of c.segs) {
        const t = Math.max(0, Math.min(seg.len, (sx - seg.ax) * seg.ux + (sz - seg.az) * seg.uz));
        const d = Math.hypot(sx - (seg.ax + seg.ux * t), sz - (seg.az + seg.uz * t));
        if (d < bestD) {
          bestD = d;
          bestS = seg.startS + t;
        }
      }
      if (bestD <= Math.max(9.5, c.road.w * 0.7)) {
        linked.push({ s: bestS, phase });
      }
    }
    return { segs: c.segs, totalLen: c.totalLen, w: c.road.w, oneway: !!c.road.oneway, signals: linked };
  });

  if (routes.length === 0) return { routes: [], vehicles: [] };

  const cabYellow = new THREE.Color("#f5b800");
  const darkSedans = [new THREE.Color("#23272e"), new THREE.Color("#1c2026"), new THREE.Color("#2c313a")];
  const lightSedans = [new THREE.Color("#d6dade"), new THREE.Color("#e8ebee")];

  const vehicles: TrafficVehicle[] = [];
  const sample = { x: 0, z: 0, ux: 0, uz: 1 };
  const routeSlotCount = new Int32Array(routes.length);

  const vehicleCount = isMobilePlay() ? VEHICLE_COUNT_MOBILE : VEHICLE_COUNT;
  for (let i = 0; i < vehicleCount; i++) {
    const routeIdx = i % routes.length;
    const route = routes[routeIdx];
    const slot = routeSlotCount[routeIdx]++;

    const dir: 1 | -1 = route.oneway ? 1 : slot % 2 === 0 ? 1 : -1;
    const baseLane = Math.min(2.2, Math.max(1.3, route.w * 0.22));
    // Right-hand side of travel; on wide one-way streets alternate between two parallel lanes
    const laneOff = route.oneway ? (slot % 2 === 0 ? baseLane * 0.78 : -baseLane * 0.78) : baseLane;

    const rSeed = hash1(i * 17.3 + routeIdx * 3.1);
    const totalPerRoute = Math.ceil((vehicleCount - routeIdx) / routes.length);
    const s = ((slot + 0.18 + rSeed * 0.55) / totalPerRoute) * route.totalLen;

    // Deterministic ~60% yellow cab, ~25% dark sedan, ~15% silver/white
    const colorSlot = (i * 7 + 3) % vehicleCount;
    const cabCut = Math.round(vehicleCount * 0.6);
    const darkCut = cabCut + Math.round(vehicleCount * 0.25);
    let isCab = false;
    let color: THREE.Color;
    if (colorSlot < cabCut) {
      isCab = true;
      color = cabYellow;
    } else if (colorSlot < darkCut) {
      color = darkSedans[Math.floor(hash1(i * 11.1) * darkSedans.length)];
    } else {
      color = lightSedans[Math.floor(hash1(i * 29.4) * lightSedans.length)];
    }

    const cruiseSpeed = 6 + hash1(i * 61.9 + 1.7) * 5; // 6–11 m/s
    sampleRoute(route, s, sample);
    const fx = sample.ux * dir;
    const fz = sample.uz * dir;
    const rx = -fz;
    const rz = fx;

    vehicles.push({
      routeIdx,
      s,
      dir,
      laneOff,
      cruiseSpeed,
      speed: cruiseSpeed * 0.85,
      isCab,
      color,
      x: sample.x + rx * laneOff,
      z: sample.z + rz * laneOff,
      fx,
      fz,
    });
  }

  return { routes, vehicles };
}

/* ---------- Inner urban component ---------- */

function ManhattanPropsInner({ campus, shadows }: { campus: Campus; shadows: boolean }) {
  // 1. Geometries & materials (disposed cleanly on unmount)
  const assets = useMemo(() => {
    const subway = buildSubwayGeometries();
    const signal = buildSignalGeometries();
    const lamp = buildCobraLampGeometries();
    const lampPoolGeom = new THREE.CircleGeometry(9.2, 20);
    lampPoolGeom.rotateX(-Math.PI / 2);
    lampPoolGeom.translate(0, 0.07, 0);
    const furniture = buildStreetFurnitureGeometries();
    const vehicle = buildVehicleGeometries();

    const makeStd = (
      params: THREE.MeshStandardMaterialParameters,
      lookOpts?: Parameters<typeof applyLookToMaterial>[1],
    ) => {
      const m = new THREE.MeshStandardMaterial(params);
      if (lookOpts !== undefined) applyLookToMaterial(m, lookOpts);
      return m;
    };

    const mats = {
      granite: makeStd({ color: "#b8bcc0", roughness: 0.88, metalness: 0.05 }, { bounce: 0.12 }),
      recess: makeStd({ color: "#181b1e", roughness: 0.96, metalness: 0.04 }, { bounce: 0.04 }),
      treads: makeStd({ color: "#343940", roughness: 0.9, metalness: 0.05 }, { bounce: 0.08 }),
      subwayIron: makeStd({ color: "#1d3b2b", roughness: 0.48, metalness: 0.45 }, { bounce: 0.14 }),
      subwayGlobe: new THREE.MeshStandardMaterial({
        color: "#1b8a5a",
        emissive: "#34d399",
        emissiveIntensity: 0.25,
        roughness: 0.2,
        metalness: 0.05,
      }),

      signalPole: makeStd({ color: "#5c636b", roughness: 0.38, metalness: 0.68 }, { bounce: 0.14 }),
      signalHousing: makeStd({ color: "#eab308", roughness: 0.36, metalness: 0.15 }, { bounce: 0.16 }),

      lensP0Red: new THREE.MeshStandardMaterial({ color: "#2b1212", emissive: "#ef4444", emissiveIntensity: 0.05, roughness: 0.2 }),
      lensP0Amber: new THREE.MeshStandardMaterial({ color: "#2b2210", emissive: "#f59e0b", emissiveIntensity: 0.05, roughness: 0.2 }),
      lensP0Green: new THREE.MeshStandardMaterial({ color: "#0f291a", emissive: "#22c55e", emissiveIntensity: 1.4, roughness: 0.2 }),

      lensP1Red: new THREE.MeshStandardMaterial({ color: "#2b1212", emissive: "#ef4444", emissiveIntensity: 1.4, roughness: 0.2 }),
      lensP1Amber: new THREE.MeshStandardMaterial({ color: "#2b2210", emissive: "#f59e0b", emissiveIntensity: 0.05, roughness: 0.2 }),
      lensP1Green: new THREE.MeshStandardMaterial({ color: "#0f291a", emissive: "#22c55e", emissiveIntensity: 0.05, roughness: 0.2 }),

      lampPole: makeStd({ color: "#3d434a", roughness: 0.4, metalness: 0.62 }, { bounce: 0.12 }),
      lampLens: new THREE.MeshStandardMaterial({
        color: "#4a4842",
        emissive: "#ffe0a3",
        emissiveIntensity: 0,
        roughness: 0.28,
        metalness: 0.1,
      }),
      lampPool: new THREE.MeshBasicMaterial({
        color: "#ffd089",
        transparent: true,
        opacity: 0,
        depthWrite: false,
        toneMapped: false,
        blending: THREE.AdditiveBlending,
      }),

      hydrantBody: makeStd({ color: "#202327", roughness: 0.72, metalness: 0.35 }, { bounce: 0.1 }),
      hydrantCap: makeStd({ color: "#d4d8dc", roughness: 0.22, metalness: 0.85 }, { bounce: 0.15 }),
      binBody: makeStd({ color: "#26382e", roughness: 0.65, metalness: 0.42 }, { bounce: 0.1 }),
      binInner: makeStd({ color: "#141618", roughness: 0.95, metalness: 0.05 }, { bounce: 0.02 }),

      // Moving traffic (instanceColor applied on carBody)
      carBody: makeStd({ color: "#ffffff", roughness: 0.32, metalness: 0.38 }, { bounce: 0.2 }),
      carCabin: makeStd({ color: "#1e2630", roughness: 0.15, metalness: 0.68 }, { bounce: 0.12 }),
      carWheel: makeStd({ color: "#1a1c1f", roughness: 0.88, metalness: 0.1 }, { bounce: 0.05 }),
      headlight: new THREE.MeshStandardMaterial({
        color: "#e8e6dc",
        emissive: "#fff4d2",
        emissiveIntensity: 0.12,
        roughness: 0.18,
      }),
      taillight: new THREE.MeshStandardMaterial({
        color: "#6b1515",
        emissive: "#ff2a2a",
        emissiveIntensity: 0.18,
        roughness: 0.2,
      }),
      medallion: new THREE.MeshStandardMaterial({
        color: "#f5c542",
        emissive: "#ffbe3b",
        emissiveIntensity: 0.2,
        roughness: 0.22,
      }),
    };

    const allGeoms: THREE.BufferGeometry[] = [
      ...Object.values(subway),
      ...Object.values(signal),
      ...Object.values(lamp),
      lampPoolGeom,
      ...Object.values(furniture),
      ...Object.values(vehicle),
    ];
    const allMats: THREE.Material[] = Object.values(mats);

    return { subway, signal, lamp, lampPoolGeom, furniture, vehicle, mats, allGeoms, allMats };
  }, []);

  useEffect(() => {
    return () => {
      for (const g of assets.allGeoms) g.dispose();
      for (const m of assets.allMats) m.dispose();
    };
  }, [assets]);

  // 2. Static placements & colliders (deterministic per campus)
  const placed = useMemo(() => {
    const nearestRoad = buildRoadIndex(campus);
    const inBlocked = buildBlockedTest(campus);
    const monument = campus.props?.monument;
    const nearMonument = (x: number, z: number, r = MONUMENT_CLEAR_R) =>
      !!monument && Math.hypot(x - monument.x, z - monument.z) < r;
    const { xmin, xmax, zmin, zmax } = campus.bounds;
    const inBounds = (x: number, z: number) =>
      x >= xmin + 12 && x <= xmax - 12 && z >= zmin + 12 && z <= zmax - 12;

    const occupied = new PointGrid(10); // avoids stacking distinct props right on top of each other
    const q = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);

    // A. NYC Subway Entrances
    const subwayMats: THREE.Matrix4[] = [];
    const subwayShapes: StaticShape[] = [];
    for (const [sx, sz] of campus.props?.subways ?? []) {
      const road = nearestRoad(sx, sz);
      const ry = road ? rotXTo(road.ux, road.uz) : 0;
      const y = campus.heightAt(sx, sz);
      q.setFromAxisAngle(_up, ry);
      subwayMats.push(new THREE.Matrix4().compose(new THREE.Vector3(sx, y, sz), q, one));
      subwayShapes.push({ type: "box", x: sx, y: y + 0.65, z: sz, hx: 1.9, hy: 0.65, hz: 1.0, rotY: ry });
      occupied.add(sx, sz);
    }

    // B. NYC Traffic Signals (split by phase 0 / phase 1)
    // OSM signal nodes sit on the roadway, often at the intersection center. Park each pole
    // on the nearest curb that is clear of every nearby road and not inside a building.
    const signalAll: THREE.Matrix4[] = [];
    const signalP0: THREE.Matrix4[] = [];
    const signalP1: THREE.Matrix4[] = [];
    const curbClear = (x: number, z: number) => {
      const hit = nearestRoad(x, z);
      return !!hit && hit.distEdge >= 1.05 && !inBlocked(x, z);
    };
    for (const [rx, rz, phase] of campus.props?.signals ?? []) {
      let x = rx;
      let z = rz;
      if (!curbClear(x, z)) {
        let placed = false;
        let fallback: [number, number] | null = null;
        for (let r = 1.2; r <= 24 && !placed; r += 0.55) {
          let bestFree = Infinity;
          let bestAny = Infinity;
          let fx = x;
          let fz = z;
          let ax = x;
          let az = z;
          for (let i = 0; i < 32; i++) {
            const a = (i / 32) * Math.PI * 2;
            const cx = rx + Math.cos(a) * r;
            const cz = rz + Math.sin(a) * r;
            if (!curbClear(cx, cz)) continue;
            const d = Math.hypot(cx - rx, cz - rz);
            if (d < bestAny) {
              bestAny = d;
              ax = cx;
              az = cz;
            }
            if (occupied.hasNear(cx, cz, 2.6)) continue;
            if (d < bestFree) {
              bestFree = d;
              fx = cx;
              fz = cz;
            }
          }
          if (!fallback && bestAny < Infinity) fallback = [ax, az];
          if (bestFree < Infinity) {
            x = fx;
            z = fz;
            placed = true;
          }
        }
        if (!placed && fallback) {
          x = fallback[0];
          z = fallback[1];
        }
      }
      const road = nearestRoad(x, z);
      let armX = 1;
      let armZ = 0;
      if (road) {
        // Point mast arm back inward over the roadway
        armX = -road.outX;
        armZ = -road.outZ;
      }
      const y = campus.heightAt(x, z);
      const ry = rotXTo(armX, armZ);
      q.setFromAxisAngle(_up, ry);
      const mat = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, one);
      signalAll.push(mat);
      if (phase % 2 === 1) signalP1.push(mat);
      else signalP0.push(mat);
      occupied.add(x, z);
    }

    // C. NYC Cobra-Head Street Lamps along drivable streets, including narrower side streets
    const lampMats: THREE.Matrix4[] = [];
    const lampHeads: number[] = [];
    const lampGrid = new PointGrid(LAMP_MIN_GAP);
    // Prioritize wider avenues and roads nearer the campus center so the cap covers the streets people use
    const lampRoads = campus.roads
      .filter((r) => r.kind === "road" && r.w >= LAMP_MIN_ROAD_W && r.pts.length >= 2)
      .slice()
      .sort((a, b) => {
        const am = a.pts[a.pts.length >> 1];
        const bm = b.pts[b.pts.length >> 1];
        const da = Math.hypot(am[0] - campus.spawn.x, am[1] - campus.spawn.z) - a.w * 12;
        const db = Math.hypot(bm[0] - campus.spawn.x, bm[1] - campus.spawn.z) - b.w * 12;
        return da - db;
      });

    outerLamps: for (const r of lampRoads) {
      let t0 = 10;
      for (let i = 1; i < r.pts.length; i++) {
        const [ax, az] = r.pts[i - 1];
        const [bx, bz] = r.pts[i];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 0.1) continue;
        const ux = (bx - ax) / len;
        const uz = (bz - az) / len;
        let t = t0;
        while (t < len) {
          if (lampMats.length >= (isMobilePlay() ? 140 : MAX_LAMPS)) break outerLamps;
          const cx = ax + ux * t;
          const cz = az + uz * t;
          const pref = lampMats.length % 2 === 0 ? 1 : -1;
          const off = r.w * 0.5 + 1.1;
          for (const side of [pref, -pref]) {
            const outX = -uz * side;
            const outZ = ux * side;
            const x = cx + outX * off;
            const z = cz + outZ * off;
            if (!inBounds(x, z) || nearMonument(x, z) || inBlocked(x, z)) continue;
            const hit = nearestRoad(x, z);
            if (hit && hit.distEdge < 0.35) continue;
            if (lampGrid.hasNear(x, z, LAMP_MIN_GAP) || occupied.hasNear(x, z, 3.6)) continue;
            const y = campus.heightAt(x, z);
            // Cantilever arm points inward over the roadway
            const ry = rotXTo(-outX, -outZ);
            q.setFromAxisAngle(_up, ry);
            const mat = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, one);
            lampMats.push(mat);
            const e = mat.elements;
            lampHeads.push(
              e[12] + e[0] * LAMP_HEAD_X + e[4] * LAMP_HEAD_Y,
              e[13] + e[1] * LAMP_HEAD_X + e[5] * LAMP_HEAD_Y,
              e[14] + e[2] * LAMP_HEAD_X + e[6] * LAMP_HEAD_Y,
            );
            lampGrid.add(x, z);
            occupied.add(x, z);
            break;
          }
          t += LAMP_SPACING;
        }
        t0 = t - len;
      }
    }

    // D. NYC Fire Hydrants & Street Bins near crossings/corners (deterministically shuffled)
    const hydrantMats: THREE.Matrix4[] = [];
    const binMats: THREE.Matrix4[] = [];
    const hydrantGrid = new PointGrid(18);
    const binGrid = new PointGrid(20);

    const crossings = (campus.props?.crossings ?? [])
      .map((c) => ({ c, key: hash2(c[0], c[1]) }))
      .sort((a, b) => a.key - b.key)
      .map((e) => e.c);

    for (const [cx, cz, angle] of crossings) {
      if (hydrantMats.length >= MAX_HYDRANTS && binMats.length >= MAX_BINS) break;
      const road = nearestRoad(cx, cz);
      const ux = road ? road.ux : Math.cos(angle);
      const uz = road ? road.uz : Math.sin(angle);
      const nx = -uz;
      const nz = ux;
      const halfW = road ? road.w * 0.5 : 4.5;
      const side = hash2(cz, cx) < 0.5 ? 1 : -1;

      if (hydrantMats.length < MAX_HYDRANTS) {
        const hx = cx + nx * side * (halfW + 0.78) + ux * 1.4;
        const hz = cz + nz * side * (halfW + 0.78) + uz * 1.4;
        const hit = nearestRoad(hx, hz);
        if (
          inBounds(hx, hz) &&
          !nearMonument(hx, hz, MONUMENT_CLEAR_R - 2) &&
          !inBlocked(hx, hz) &&
          (!hit || hit.distEdge >= 0.3) &&
          !hydrantGrid.hasNear(hx, hz, 20) &&
          !occupied.hasNear(hx, hz, 2.2)
        ) {
          const hy = campus.heightAt(hx, hz);
          const ry = Math.atan2(-nx * side, -nz * side);
          q.setFromAxisAngle(_up, ry);
          hydrantMats.push(new THREE.Matrix4().compose(new THREE.Vector3(hx, hy, hz), q, one));
          hydrantGrid.add(hx, hz);
          occupied.add(hx, hz);
        }
      }

      if (binMats.length < MAX_BINS) {
        const bx = cx - nx * side * (halfW + 1.05) - ux * 1.6;
        const bz = cz - nz * side * (halfW + 1.05) - uz * 1.6;
        const hit = nearestRoad(bx, bz);
        if (
          inBounds(bx, bz) &&
          !nearMonument(bx, bz, MONUMENT_CLEAR_R - 2) &&
          !inBlocked(bx, bz) &&
          (!hit || hit.distEdge >= 0.35) &&
          !binGrid.hasNear(bx, bz, 22) &&
          !occupied.hasNear(bx, bz, 2.2)
        ) {
          const by = campus.heightAt(bx, bz);
          const ry = hash2(bx, bz) * Math.PI * 2;
          q.setFromAxisAngle(_up, ry);
          binMats.push(new THREE.Matrix4().compose(new THREE.Vector3(bx, by, bz), q, one));
          binGrid.add(bx, bz);
          occupied.add(bx, bz);
        }
      }
    }

    // E. Ambient moving traffic routes & vehicles
    const traffic = buildTrafficRoutes(campus);

    return {
      subwayMats,
      subwayShapes,
      signalAll,
      signalP0,
      signalP1,
      lampMats,
      lampHeads: new Float32Array(lampHeads),
      hydrantMats,
      binMats,
      traffic,
    };
  }, [campus]);

  // Refs for static instanced meshes
  const subCurbRef = useRef<THREE.InstancedMesh>(null);
  const subRecessRef = useRef<THREE.InstancedMesh>(null);
  const subTreadsRef = useRef<THREE.InstancedMesh>(null);
  const subIronRef = useRef<THREE.InstancedMesh>(null);
  const subGlobesRef = useRef<THREE.InstancedMesh>(null);

  const sigPoleRef = useRef<THREE.InstancedMesh>(null);
  const sigHousingRef = useRef<THREE.InstancedMesh>(null);
  const sigP0RedRef = useRef<THREE.InstancedMesh>(null);
  const sigP0AmberRef = useRef<THREE.InstancedMesh>(null);
  const sigP0GreenRef = useRef<THREE.InstancedMesh>(null);
  const sigP1RedRef = useRef<THREE.InstancedMesh>(null);
  const sigP1AmberRef = useRef<THREE.InstancedMesh>(null);
  const sigP1GreenRef = useRef<THREE.InstancedMesh>(null);

  const lampPoleRef = useRef<THREE.InstancedMesh>(null);
  const lampLensRef = useRef<THREE.InstancedMesh>(null);
  const lampPoolRef = useRef<THREE.InstancedMesh>(null);
  const lampLightRefs = useRef<(THREE.PointLight | null)[]>([]);
  const nearestLampIdx = useRef(new Int32Array(LAMP_POOL).fill(-1));
  const nearestLampDist = useRef(new Float32Array(LAMP_POOL).fill(Infinity));

  const hydBodyRef = useRef<THREE.InstancedMesh>(null);
  const hydCapRef = useRef<THREE.InstancedMesh>(null);
  const binBodyRef = useRef<THREE.InstancedMesh>(null);
  const binInnerRef = useRef<THREE.InstancedMesh>(null);

  // Refs for moving traffic instanced meshes
  const carBodyRef = useRef<THREE.InstancedMesh>(null);
  const carCabinRef = useRef<THREE.InstancedMesh>(null);
  const carWheelRef = useRef<THREE.InstancedMesh>(null);
  const carHeadRef = useRef<THREE.InstancedMesh>(null);
  const carTailRef = useRef<THREE.InstancedMesh>(null);
  const carMedRef = useRef<THREE.InstancedMesh>(null);

  // Mutable refs for per-frame updates (kept out of useMemo bindings for React Compiler)
  const matsRef = useRef<typeof assets.mats | null>(null);
  const vehiclesRef = useRef<TrafficVehicle[]>([]);
  const taxiMatricesRef = useRef<THREE.Matrix4[]>([]);
  const taxiLoadedRef = useRef(false);
  const sampleRef = useRef({ x: 0, z: 0, ux: 0, uz: 1 });

  useLayoutEffect(() => {
    matsRef.current = assets.mats;
    fillInstances(subCurbRef.current, placed.subwayMats);
    fillInstances(subRecessRef.current, placed.subwayMats);
    fillInstances(subTreadsRef.current, placed.subwayMats);
    fillInstances(subIronRef.current, placed.subwayMats);
    fillInstances(subGlobesRef.current, placed.subwayMats);

    fillInstances(sigPoleRef.current, placed.signalAll);
    fillInstances(sigHousingRef.current, placed.signalAll);
    fillInstances(sigP0RedRef.current, placed.signalP0);
    fillInstances(sigP0AmberRef.current, placed.signalP0);
    fillInstances(sigP0GreenRef.current, placed.signalP0);
    fillInstances(sigP1RedRef.current, placed.signalP1);
    fillInstances(sigP1AmberRef.current, placed.signalP1);
    fillInstances(sigP1GreenRef.current, placed.signalP1);

    fillInstances(lampPoleRef.current, placed.lampMats);
    fillInstances(lampLensRef.current, placed.lampMats);
    fillInstances(lampPoolRef.current, placed.lampMats);

    fillInstances(hydBodyRef.current, placed.hydrantMats);
    fillInstances(hydCapRef.current, placed.hydrantMats);
    fillInstances(binBodyRef.current, placed.binMats);
    fillInstances(binInnerRef.current, placed.binMats);

    // Initialize vehicle state and per-instance colors
    const clones = placed.traffic.vehicles.map((v) => ({ ...v }));
    vehiclesRef.current = clones;
    const cabTotal = clones.reduce((n, v) => n + (v.isCab ? 1 : 0), 0);
    taxiMatricesRef.current = Array.from({ length: cabTotal }, () => _mZero.clone());

    const bodyMesh = carBodyRef.current;
    if (bodyMesh && clones.length > 0) {
      for (let i = 0; i < clones.length; i++) {
        bodyMesh.setColorAt(i, clones[i].color);
      }
      if (bodyMesh.instanceColor) bodyMesh.instanceColor.needsUpdate = true;
    }
    for (const mesh of [
      carBodyRef.current,
      carCabinRef.current,
      carWheelRef.current,
      carHeadRef.current,
      carTailRef.current,
      carMedRef.current,
    ]) {
      if (mesh) mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    }
  }, [assets, placed]);

  // 3. Per-frame animation: traffic signals, dusk/night glows, and moving cabs
  useFrame(({ clock, camera }, rawDt) => {
    const mats = matsRef.current;
    if (!mats) return;
    const dt = Math.min(Math.max(rawDt, 0), 0.05);
    const nf = live.nightFactor;
    const cycleT = clock.elapsedTime % SIGNAL_CYCLE;

    // Dusk/night glow updates
    mats.subwayGlobe.emissiveIntensity = 0.25 + nf * 2.85;
    mats.lampLens.emissiveIntensity = nf * 4.4;
    mats.lampPool.opacity = nf * 0.7;

    const heads = placed.lampHeads;
    const activeLights = Math.max(0, Math.min(LAMP_POOL, 1 + live.lampLights));
    const nearestIdx = nearestLampIdx.current;
    const nearestDist = nearestLampDist.current;
    if (nf < 0.04 || activeLights === 0 || heads.length === 0) {
      for (let k = 0; k < LAMP_POOL; k++) {
        const light = lampLightRefs.current[k];
        if (light) light.intensity = 0;
      }
    } else {
      nearestIdx.fill(-1);
      nearestDist.fill(Infinity);
      const cx = camera.position.x;
      const cz = camera.position.z;
      const n = heads.length / 3;
      for (let i = 0; i < n; i++) {
        const dx = heads[i * 3] - cx;
        const dz = heads[i * 3 + 2] - cz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= nearestDist[LAMP_POOL - 1]) continue;
        let slot = LAMP_POOL - 1;
        while (slot > 0 && d2 < nearestDist[slot - 1]) {
          nearestDist[slot] = nearestDist[slot - 1];
          nearestIdx[slot] = nearestIdx[slot - 1];
          slot--;
        }
        nearestDist[slot] = d2;
        nearestIdx[slot] = i;
      }
      for (let k = 0; k < LAMP_POOL; k++) {
        const light = lampLightRefs.current[k];
        if (!light) continue;
        const idx = nearestIdx[k];
        if (k >= activeLights || idx < 0) {
          light.intensity = 0;
          continue;
        }
        light.position.set(heads[idx * 3], heads[idx * 3 + 1], heads[idx * 3 + 2]);
        const fade = Math.max(0, 1 - Math.sqrt(nearestDist[k]) / 78);
        light.intensity = nf * fade * 150;
      }
    }

    const lightsOn = nf > 0.1 ? smoothstep(0.1, 0.45, nf) : 0;
    mats.headlight.emissiveIntensity = 0.1 + lightsOn * 3.1;
    mats.taillight.emissiveIntensity = 0.16 + lightsOn * 2.65;
    mats.medallion.emissiveIntensity = 0.18 + lightsOn * 2.85;

    // Smooth traffic signal phase emissives (12s cycle: 5s green, 1.5s amber, 5.5s red)
    const sigBoost = 1.25 + nf * 2.2;
    const sigOff = 0.04;
    const updatePhase = (
      offset: number,
      mRed: THREE.MeshStandardMaterial,
      mAmber: THREE.MeshStandardMaterial,
      mGreen: THREE.MeshStandardMaterial,
    ) => {
      const t = (cycleT + offset) % SIGNAL_CYCLE;
      const g =
        t < SIGNAL_GREEN_END
          ? smoothstep(0, 0.12, t) * (1 - smoothstep(SIGNAL_GREEN_END - 0.12, SIGNAL_GREEN_END, t))
          : 0;
      const a =
        t >= SIGNAL_GREEN_END && t < SIGNAL_AMBER_END
          ? smoothstep(SIGNAL_GREEN_END, SIGNAL_GREEN_END + 0.12, t) *
            (1 - smoothstep(SIGNAL_AMBER_END - 0.12, SIGNAL_AMBER_END, t))
          : 0;
      const r =
        t >= SIGNAL_AMBER_END
          ? smoothstep(SIGNAL_AMBER_END, SIGNAL_AMBER_END + 0.12, t) *
            (1 - smoothstep(SIGNAL_CYCLE - 0.12, SIGNAL_CYCLE, t))
          : 0;
      mGreen.emissiveIntensity = sigOff + g * sigBoost;
      mAmber.emissiveIntensity = sigOff + a * sigBoost;
      mRed.emissiveIntensity = sigOff + r * sigBoost;
    };
    updatePhase(0, mats.lensP0Red, mats.lensP0Amber, mats.lensP0Green);
    updatePhase(SIGNAL_CYCLE * 0.5, mats.lensP1Red, mats.lensP1Amber, mats.lensP1Green);

    // Moving yellow cabs & city traffic
    const vehicles = vehiclesRef.current;
    const routes = placed.traffic.routes;
    const bodyMesh = carBodyRef.current;
    const cabinMesh = carCabinRef.current;
    const wheelMesh = carWheelRef.current;
    const headMesh = carHeadRef.current;
    const tailMesh = carTailRef.current;
    const medMesh = carMedRef.current;
    if (
      vehicles.length === 0 ||
      !bodyMesh ||
      !cabinMesh ||
      !wheelMesh ||
      !headMesh ||
      !tailMesh ||
      !medMesh
    ) {
      return;
    }

    const hasPlayer = live.hasPos;
    const px = live.x;
    const pz = live.z;
    const sample = sampleRef.current;

    const taxiMats = taxiMatricesRef.current;
    const useCrownVic = taxiLoadedRef.current;
    let cabIdx = 0;

    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      const route = routes[v.routeIdx];
      let targetSpeed = v.cruiseSpeed;

      // 1. Pause gently near active red (or far amber) traffic signals ahead
      for (let k = 0; k < route.signals.length; k++) {
        const sig = route.signals[k];
        const ahead = (sig.s - v.s) * v.dir;
        if (ahead < 1.8 || ahead > 11.5) continue;
        if (isSignalRed(sig.phase, cycleT) || (isSignalAmber(sig.phase, cycleT) && ahead > 4.5)) {
          if (ahead < 6.0) {
            targetSpeed = 0;
          } else {
            targetSpeed = Math.min(targetSpeed, v.cruiseSpeed * ((ahead - 6.0) / 5.5) * 0.5);
          }
          break;
        }
      }

      // 2. Keep well clear of the player (slow/stop if < 6 m ahead)
      if (hasPlayer && targetSpeed > 0) {
        const dx = px - v.x;
        const dz = pz - v.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 11.0) {
          const fwd = dx * v.fx + dz * v.fz;
          const lat = Math.abs(dx * -v.fz + dz * v.fx);
          if (dist < 3.6 || (fwd > -0.4 && fwd < 6.0 && lat < 2.8)) {
            targetSpeed = 0;
          } else if (fwd >= 6.0 && fwd < 11.0 && lat < 3.0) {
            targetSpeed = Math.min(targetSpeed, v.cruiseSpeed * ((fwd - 6.0) / 5.0));
          }
        }
      }

      // 3. Avoid overlapping the vehicle directly ahead in the same lane
      if (targetSpeed > 0) {
        for (let j = 0; j < vehicles.length; j++) {
          if (i === j) continue;
          const o = vehicles[j];
          if (o.routeIdx !== v.routeIdx || o.dir !== v.dir || Math.abs(o.laneOff - v.laneOff) > 1.0) continue;
          let ahead = (o.s - v.s) * v.dir;
          if (ahead < 0) ahead += route.totalLen;
          if (ahead < 7.0) {
            targetSpeed = 0;
            break;
          } else if (ahead < 12.5) {
            targetSpeed = Math.min(targetSpeed, o.speed);
          }
        }
      }

      const accelRate = targetSpeed < v.speed ? 10.5 : 4.2;
      v.speed += (targetSpeed - v.speed) * (1 - Math.exp(-accelRate * dt));
      v.s += v.speed * v.dir * dt;
      if (v.s > route.totalLen) v.s -= route.totalLen;
      else if (v.s < 0) v.s += route.totalLen;

      sampleRoute(route, v.s, sample);
      const fx = sample.ux * v.dir;
      const fz = sample.uz * v.dir;
      const vx = sample.x + -fz * v.laneOff;
      const vz = sample.z + fx * v.laneOff;
      v.x = vx;
      v.z = vz;
      v.fx = fx;
      v.fz = fz;

      const vy = Math.max(campus.heightAt(vx, vz) + 0.08, rideHeight(campus, vx, vz));
      const ry = Math.atan2(fx, fz);
      // Soft scale-in/out over the first/last 2.2 m so polyline wraps feel seamless
      const edgeDist = Math.min(v.s, route.totalLen - v.s);
      const scale = inMayfestStreet(vx, vz) ? 0.001 : edgeDist < 2.2 ? Math.max(0.001, edgeDist / 2.2) : 1;

      _q.setFromAxisAngle(_up, ry);
      _m.compose(_pos.set(vx, vy, vz), _q, _scl.set(scale, scale, scale));

      if (v.isCab) {
        if (cabIdx < taxiMats.length) taxiMats[cabIdx].copy(_m);
        cabIdx++;
      }
      const boxM = v.isCab && useCrownVic ? _mZero : _m;
      bodyMesh.setMatrixAt(i, boxM);
      cabinMesh.setMatrixAt(i, boxM);
      wheelMesh.setMatrixAt(i, boxM);
      headMesh.setMatrixAt(i, boxM);
      tailMesh.setMatrixAt(i, boxM);
      medMesh.setMatrixAt(i, v.isCab && !useCrownVic ? _m : _mZero);
    }

    bodyMesh.instanceMatrix.needsUpdate = true;
    cabinMesh.instanceMatrix.needsUpdate = true;
    wheelMesh.instanceMatrix.needsUpdate = true;
    headMesh.instanceMatrix.needsUpdate = true;
    tailMesh.instanceMatrix.needsUpdate = true;
    medMesh.instanceMatrix.needsUpdate = true;
  });

  const subN = placed.subwayMats.length;
  const sigN = placed.signalAll.length;
  const sigP0N = placed.signalP0.length;
  const sigP1N = placed.signalP1.length;
  const lampN = placed.lampMats.length;
  const hydN = placed.hydrantMats.length;
  const binN = placed.binMats.length;
  const carN = placed.traffic.vehicles.length;
  const cabN = placed.traffic.vehicles.reduce((n, v) => n + (v.isCab ? 1 : 0), 0);

  return (
    <group>
      {/* Subway entrance colliders only (keep player out of open stairwells) */}
      <StaticShapes shapes={placed.subwayShapes} />

      {/* NYC Subway Entrances */}
      {subN > 0 && (
        <>
          <instancedMesh ref={subCurbRef} args={[assets.subway.curb, assets.mats.granite, subN]} receiveShadow />
          <instancedMesh ref={subRecessRef} args={[assets.subway.recess, assets.mats.recess, subN]} />
          <instancedMesh ref={subTreadsRef} args={[assets.subway.treads, assets.mats.treads, subN]} receiveShadow />
          <instancedMesh ref={subIronRef} args={[assets.subway.iron, assets.mats.subwayIron, subN]} castShadow={shadows} />
          <instancedMesh ref={subGlobesRef} args={[assets.subway.globes, assets.mats.subwayGlobe, subN]} />
        </>
      )}

      {/* NYC Traffic Signals */}
      {sigN > 0 && (
        <>
          <instancedMesh ref={sigPoleRef} args={[assets.signal.pole, assets.mats.signalPole, sigN]} castShadow={shadows} />
          <instancedMesh ref={sigHousingRef} args={[assets.signal.housing, assets.mats.signalHousing, sigN]} castShadow={shadows} />
        </>
      )}
      {sigP0N > 0 && (
        <>
          <instancedMesh ref={sigP0RedRef} args={[assets.signal.lensRed, assets.mats.lensP0Red, sigP0N]} />
          <instancedMesh ref={sigP0AmberRef} args={[assets.signal.lensAmber, assets.mats.lensP0Amber, sigP0N]} />
          <instancedMesh ref={sigP0GreenRef} args={[assets.signal.lensGreen, assets.mats.lensP0Green, sigP0N]} />
        </>
      )}
      {sigP1N > 0 && (
        <>
          <instancedMesh ref={sigP1RedRef} args={[assets.signal.lensRed, assets.mats.lensP1Red, sigP1N]} />
          <instancedMesh ref={sigP1AmberRef} args={[assets.signal.lensAmber, assets.mats.lensP1Amber, sigP1N]} />
          <instancedMesh ref={sigP1GreenRef} args={[assets.signal.lensGreen, assets.mats.lensP1Green, sigP1N]} />
        </>
      )}

      {/* NYC Cobra-Head Street Lamps */}
      {lampN > 0 && (
        <>
          <instancedMesh ref={lampPoleRef} args={[assets.lamp.pole, assets.mats.lampPole, lampN]} castShadow={shadows} />
          <instancedMesh ref={lampLensRef} args={[assets.lamp.lens, assets.mats.lampLens, lampN]} />
          <instancedMesh
            ref={lampPoolRef}
            args={[assets.lampPoolGeom, assets.mats.lampPool, lampN]}
            frustumCulled={false}
            renderOrder={2}
          />
          {Array.from({ length: LAMP_POOL }, (_, k) => (
            <pointLight
              key={k}
              ref={(el) => {
                lampLightRefs.current[k] = el;
              }}
              color="#ffd7a0"
              intensity={0}
              distance={48}
              decay={2}
            />
          ))}
        </>
      )}

      {/* NYC Fire Hydrants */}
      {hydN > 0 && (
        <>
          <instancedMesh ref={hydBodyRef} args={[assets.furniture.hydrantBody, assets.mats.hydrantBody, hydN]} castShadow={shadows} />
          <instancedMesh ref={hydCapRef} args={[assets.furniture.hydrantCap, assets.mats.hydrantCap, hydN]} />
        </>
      )}

      {/* NYC Cylindrical Street Trash Bins */}
      {binN > 0 && (
        <>
          <instancedMesh ref={binBodyRef} args={[assets.furniture.binBody, assets.mats.binBody, binN]} castShadow={shadows} />
          <instancedMesh ref={binInnerRef} args={[assets.furniture.binInner, assets.mats.binInner, binN]} />
        </>
      )}

      {/* Ambient NYC Yellow Cabs & City Traffic */}
      {carN > 0 && (
        <>
          <instancedMesh
            ref={carBodyRef}
            args={[assets.vehicle.body, assets.mats.carBody, carN]}
            castShadow={shadows}
            receiveShadow
            frustumCulled={false}
          />
          <instancedMesh ref={carCabinRef} args={[assets.vehicle.cabin, assets.mats.carCabin, carN]} frustumCulled={false} />
          <instancedMesh ref={carWheelRef} args={[assets.vehicle.wheels, assets.mats.carWheel, carN]} frustumCulled={false} />
          <instancedMesh ref={carHeadRef} args={[assets.vehicle.headlights, assets.mats.headlight, carN]} frustumCulled={false} />
          <instancedMesh ref={carTailRef} args={[assets.vehicle.taillights, assets.mats.taillight, carN]} frustumCulled={false} />
          <instancedMesh ref={carMedRef} args={[assets.vehicle.medallion, assets.mats.medallion, carN]} frustumCulled={false} />
          {cabN > 0 && (
            <Suspense fallback={null}>
              <CrownVicTaxis
                count={cabN}
                matricesRef={taxiMatricesRef}
                loadedRef={taxiLoadedRef}
                shadows={shadows}
              />
            </Suspense>
          )}
        </>
      )}
    </group>
  );
}

/** Street-level Manhattan atmosphere: subway entrances, traffic signals, cobra lamps, hydrants, bins, and moving yellow cabs. */
export function ManhattanProps({ campus, shadows = true }: { campus: Campus; shadows?: boolean }) {
  if (campus.theme !== "urban") return null;
  return <ManhattanPropsInner campus={campus} shadows={shadows} />;
}
