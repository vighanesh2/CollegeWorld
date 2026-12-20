"use client";

import { Suspense, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useGLTF } from "@react-three/drei";
import { pointInPolygon, type Campus, type ShuttleData } from "@/lib/game/campus-data";
import { flattenModel, tameMaterials, type FlatModel } from "@/lib/game/model-utils";
import { StaticShapes, type StaticShape } from "@/lib/game/static-colliders";
import { live } from "@/lib/store/game-store";
import { CampusTraffic, ParkedCars } from "./Cars";

/** User-supplied bench models (baked by scripts/prepare_props.mjs). */
const BENCH_STREET = "/models/bench-street.glb"; // black steel slats with backrest
const BENCH_CAMPUS = "/models/bench-campus.glb"; // wooden picnic table

/** Bench model re-pivoted with the long side along X and the seat facing +Z. */
function useBenchModels() {
  const [street, campus] = useGLTF([BENCH_STREET, BENCH_CAMPUS]);
  const models = useMemo(() => {
    const a = flattenModel(street.scene, { longAxis: "x" });
    const b = flattenModel(campus.scene, { longAxis: "x" });
    tameMaterials(a.parts);
    tameMaterials(b.parts);
    faceSeatForward(a);
    return { street: a, campus: b };
  }, [street.scene, campus.scene]);
  useEffect(
    () => () => {
      for (const p of models.street.parts) p.geometry.dispose();
      for (const p of models.campus.parts) p.geometry.dispose();
    },
    [models],
  );
  return models;
}

/** Turn a bench so its backrest is at -Z (seat faces +Z): the backrest is the tall side. */
function faceSeatForward(model: FlatModel) {
  let sum = 0;
  let n = 0;
  for (const p of model.parts) {
    const pos = p.geometry.getAttribute("position");
    for (let i = 0; i < pos.count; i++)
      if (pos.getY(i) > model.size.y * 0.8) {
        sum += pos.getZ(i);
        n++;
      }
  }
  if (n && sum / n > 0) for (const p of model.parts) p.geometry.rotateY(Math.PI);
}

function ModelInstances({ model, matrices, shadows }: { model: FlatModel; matrices: THREE.Matrix4[]; shadows: boolean }) {
  const refs = useRef<(THREE.InstancedMesh | null)[]>([]);
  useLayoutEffect(() => {
    for (const mesh of refs.current) fillInstances(mesh, matrices);
  }, [matrices, model]);
  if (matrices.length === 0) return null;
  return (
    <>
      {model.parts.map((p, i) => (
        <instancedMesh
          key={i}
          ref={(el) => {
            refs.current[i] = el;
          }}
          args={[p.geometry, p.material, matrices.length]}
          castShadow={shadows}
          receiveShadow
        />
      ))}
    </>
  );
}

/** Index of road segments on a coarse grid, for "is this footpath beside a street?" tests. */
function roadIndex(campus: Campus, cell = 20) {
  const grid = new Map<string, [number, number, number, number, number][]>();
  for (const r of campus.roads) {
    if (r.kind !== "road") continue;
    for (let i = 1; i < r.pts.length; i++) {
      const [ax, az] = r.pts[i - 1];
      const [bx, bz] = r.pts[i];
      const seg: [number, number, number, number, number] = [ax, az, bx, bz, r.w];
      const x0 = Math.floor(Math.min(ax, bx) / cell);
      const x1 = Math.floor(Math.max(ax, bx) / cell);
      const z0 = Math.floor(Math.min(az, bz) / cell);
      const z1 = Math.floor(Math.max(az, bz) / cell);
      for (let gx = x0; gx <= x1; gx++)
        for (let gz = z0; gz <= z1; gz++) {
          const k = `${gx},${gz}`;
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k)!.push(seg);
        }
    }
  }
  /** Distance from (x, z) to the nearest road edge (searches one cell around). */
  return (x: number, z: number) => {
    let best = Infinity;
    const gx = Math.floor(x / cell);
    const gz = Math.floor(z / cell);
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++)
        for (const [ax, az, bx, bz, w] of grid.get(`${gx + dx},${gz + dz}`) ?? []) {
          const vx = bx - ax;
          const vz = bz - az;
          const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz || 1)));
          const d = Math.hypot(x - ax - vx * t, z - az - vz * t) - w / 2;
          if (d < best) best = d;
        }
    return best;
  };
}

function fillInstances(mesh: THREE.InstancedMesh | null, mats: THREE.Matrix4[], colors?: THREE.Color[]) {
  if (!mesh) return;
  mats.forEach((m, i) => {
    mesh.setMatrixAt(i, m);
    if (colors) mesh.setColorAt(i, colors[i]);
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
}

/** Rotation about +Y that points local +X along the scene direction (cos a, sin a). */
const alongX = (a: number) => -a;

/* ---------- Lamp posts and benches along real OSM footpaths (estimated placement) ---------- */

/** A footpath this close to a road edge is a sidewalk: street bench. Otherwise campus table. */
const STREET_DIST = 9;
/** Matches the curb half-width added beyond `r.w / 2` in Roads.tsx. */
const ROAD_CURB = 0.45;
const BLOCKED_AREAS = new Set(["parking", "water", "court", "track", "pitch"]);

function polygonBlockTest(campus: Campus) {
  const polys = [
    ...campus.areas.filter((a) => BLOCKED_AREAS.has(a.kind)).map((a) => a.pts),
    ...campus.buildings.map((b) => b.pts),
  ].map((pts) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of pts) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    return { pts, x0, x1, z0, z1 };
  });
  return (x: number, z: number) =>
    polys.some((p) => x >= p.x0 && x <= p.x1 && z >= p.z0 && z <= p.z1 && pointInPolygon(x, z, p.pts));
}

function PathFurniture({ campus, shadows }: { campus: Campus; shadows: boolean }) {
  const benches = useBenchModels();
  const poles = useRef<THREE.InstancedMesh>(null);
  const heads = useRef<THREE.InstancedMesh>(null);

  const data = useMemo(() => {
    const up = new THREE.Vector3(0, 1, 0);
    const one = new THREE.Vector3(1, 1, 1);
    const q = new THREE.Quaternion();
    const pole: THREE.Matrix4[] = [];
    const head: THREE.Matrix4[] = [];
    const street: THREE.Matrix4[] = [];
    const tables: THREE.Matrix4[] = [];
    const shapes: StaticShape[] = [];
    const distToRoad = roadIndex(campus);
    const inBlocked = polygonBlockTest(campus);
    const isClear = (x: number, z: number, roadPad: number) =>
      pointInPolygon(x, z, campus.campus) && distToRoad(x, z) >= ROAD_CURB + roadPad && !inBlocked(x, z);

    for (const r of campus.roads) {
      if (r.kind !== "foot" || r.hw === "bridleway" || r.hw === "path") continue;
      let t0 = 12;
      for (let i = 1; i < r.pts.length; i++) {
        const [ax, az] = r.pts[i - 1];
        const [bx, bz] = r.pts[i];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 0.01) continue;
        const ux = (bx - ax) / len;
        const uz = (bz - az) / len;
        let t = t0;
        while (t < len) {
          const cx = ax + ux * t;
          const cz = az + uz * t;
          // Roads.tsx clips footways where they cross roads/curbs or parking lots; skip placing lamps there too.
          if (isClear(cx, cz, 0)) {
            const pref = pole.length % 2 ? 1 : -1;
            const off = r.w / 2 + 0.9;
            // Alternate sides when both are clear, otherwise flip away from the road/obstacle.
            let placed: { x: number; z: number; awx: number; awz: number } | null = null;
            for (const side of [pref, -pref]) {
              const awx = -uz * side;
              const awz = ux * side;
              const x = cx + awx * off;
              const z = cz + awz * off;
              if (isClear(x, z, 0.45)) {
                placed = { x, z, awx, awz };
                break;
              }
            }
            if (placed) {
              const { x, z, awx, awz } = placed;
              const y = campus.heightAt(x, z);
              pole.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y + 2.6, z), q.identity(), one));
              head.push(new THREE.Matrix4().compose(new THREE.Vector3(x - awx * 0.45, y + 5.15, z - awz * 0.45), q.identity(), one));
              shapes.push({ type: "cylinder", x, y: y + 2.6, z, halfHeight: 2.6, radius: 0.12 });
              if (pole.length % 3 === 0) {
                const isStreet = distToRoad(x, z) < STREET_DIST;
                if (isStreet) {
                  // Steel bench at the path edge, back to the verge, seat facing the sidewalk.
                  const sx = x + ux * 3 + awx * 0.3;
                  const sz = z + uz * 3 + awz * 0.3;
                  if (isClear(sx, sz, 0.55)) {
                    const ry = Math.atan2(-awx, -awz);
                    street.push(new THREE.Matrix4().compose(new THREE.Vector3(sx, campus.heightAt(sx, sz), sz), q.setFromAxisAngle(up, ry), one));
                    shapes.push({ type: "box", x: sx, y: campus.heightAt(sx, sz) + 0.45, z: sz, hx: 1.15, hy: 0.45, hz: 0.35, rotY: ry });
                  }
                } else {
                  // Picnic table set back on the lawn, long side parallel to the path.
                  const sx = x + ux * 4 + awx * 1.6;
                  const sz = z + uz * 4 + awz * 1.6;
                  if (isClear(sx, sz, 0.9)) {
                    const ry = alongX(Math.atan2(uz, ux));
                    tables.push(new THREE.Matrix4().compose(new THREE.Vector3(sx, campus.heightAt(sx, sz), sz), q.setFromAxisAngle(up, ry), one));
                    shapes.push({ type: "box", x: sx, y: campus.heightAt(sx, sz) + 0.4, z: sz, hx: 1, hy: 0.4, hz: 0.95, rotY: ry });
                  }
                }
              }
            }
          }
          t += 32;
        }
        t0 = t - len;
      }
    }
    return { pole, head, street, tables, shapes };
  }, [campus]);

  const lampPositions = useMemo(() => {
    const out = new Float32Array(data.head.length * 3);
    const v = new THREE.Vector3();
    for (let i = 0; i < data.head.length; i++) {
      v.setFromMatrixPosition(data.head[i]);
      out[i * 3] = v.x;
      out[i * 3 + 1] = v.y - 0.15;
      out[i * 3 + 2] = v.z;
    }
    return out;
  }, [data.head]);

  const headMat = useRef<THREE.MeshStandardMaterial>(null);
  const poolRefs = useRef<(THREE.PointLight | null)[]>([]);
  const nearestIdxRef = useRef(new Int32Array(3).fill(-1));
  const nearestDistRef = useRef(new Float32Array(3).fill(Infinity));

  useFrame(({ camera }) => {
    const nf = live.nightFactor;
    if (headMat.current) {
      headMat.current.emissiveIntensity = nf * 2.6;
    }
    const activeLights = Math.max(0, Math.min(3, live.lampLights));
    if (nf < 0.03 || activeLights === 0) {
      for (let k = 0; k < 3; k++) {
        const l = poolRefs.current[k];
        if (l) l.intensity = 0;
      }
      return;
    }
    // Place up to live.lampLights (1..3) pooled warm point lights on the closest lamp heads.
    const nearestIdx = nearestIdxRef.current;
    const nearestDist = nearestDistRef.current;
    nearestIdx.fill(-1);
    nearestDist.fill(Infinity);
    const cx = camera.position.x;
    const cz = camera.position.z;
    const n = lampPositions.length / 3;
    for (let i = 0; i < n; i++) {
      const dx = lampPositions[i * 3] - cx;
      const dz = lampPositions[i * 3 + 2] - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= nearestDist[2]) continue;
      let slot = 2;
      if (d2 < nearestDist[1]) {
        nearestDist[2] = nearestDist[1];
        nearestIdx[2] = nearestIdx[1];
        slot = 1;
        if (d2 < nearestDist[0]) {
          nearestDist[1] = nearestDist[0];
          nearestIdx[1] = nearestIdx[0];
          slot = 0;
        }
      }
      nearestDist[slot] = d2;
      nearestIdx[slot] = i;
    }
    for (let k = 0; k < 3; k++) {
      const l = poolRefs.current[k];
      if (!l) continue;
      const idx = nearestIdx[k];
      if (k >= activeLights || idx < 0) {
        l.intensity = 0;
        continue;
      }
      l.position.set(lampPositions[idx * 3], lampPositions[idx * 3 + 1], lampPositions[idx * 3 + 2]);
      const fade = Math.max(0, 1 - Math.sqrt(nearestDist[k]) / 65);
      l.intensity = nf * fade * 28;
    }
  });

  useLayoutEffect(() => {
    fillInstances(poles.current, data.pole);
    fillInstances(heads.current, data.head);
  }, [data]);

  return (
    <group>
      <instancedMesh ref={poles} args={[undefined, undefined, data.pole.length]} castShadow={shadows}>
        <boxGeometry args={[0.14, 5.2, 0.14]} />
        <meshStandardMaterial color="#4a4f55" metalness={0.6} roughness={0.4} />
      </instancedMesh>
      <instancedMesh ref={heads} args={[undefined, undefined, data.head.length]}>
        <boxGeometry args={[0.6, 0.14, 0.6]} />
        <meshStandardMaterial
          ref={headMat}
          color="#3a3f44"
          emissive="#ffcf7a"
          emissiveIntensity={0}
          metalness={0.5}
          roughness={0.35}
        />
      </instancedMesh>
      {[0, 1, 2].map((k) => (
        <pointLight
          key={k}
          ref={(el) => {
            poolRefs.current[k] = el;
          }}
          color="#ffca7a"
          intensity={0}
          distance={24}
          decay={2}
        />
      ))}
      <ModelInstances model={benches.street} matrices={data.street} shadows={shadows} />
      <ModelInstances model={benches.campus} matrices={data.tables} shadows={shadows} />
      <StaticShapes shapes={data.shapes} />
    </group>
  );
}

/* ---------- Shuttle stop (ref-01) on the road nearest the SAC ---------- */

function ShuttleStop({ campus }: { campus: Campus }) {
  if (!campus.shuttle) return null;
  return <ShuttleStopInner campus={campus} s={campus.shuttle} />;
}

function ShuttleStopInner({ campus, s }: { campus: Campus; s: ShuttleData }) {
  const benches = useBenchModels();
  const [rx, rz] = s.road;
  const [sx, sz] = s.stop;
  const [nx, nz] = s.normal;
  // Bus: local +z points along the road. Shelter: local +z faces the road.
  const busRot = Math.PI / 2 - s.angle;
  const busX = rx + nx * 1.8;
  const busZ = rz + nz * 1.8;
  const busY = campus.heightAt(busX, busZ);
  const stopRot = Math.atan2(-nx, -nz);
  const stopY = campus.heightAt(sx, sz);

  const shapes = useMemo<StaticShape[]>(
    () => [
      { type: "box", x: busX, y: busY + 1.5, z: busZ, hx: 1.25, hy: 1.5, hz: 4.2, rotY: busRot },
      { type: "box", x: sx + nx * 1.2, y: stopY + 1.4, z: sz + nz * 1.2, hx: 2.5, hy: 1.4, hz: 0.1, rotY: stopRot },
    ],
    [busX, busY, busZ, busRot, sx, sz, nx, nz, stopY, stopRot],
  );

  return (
    <group>
      <StaticShapes shapes={shapes} />
      <group position={[busX, busY, busZ]} rotation={[0, busRot, 0]}>
        <mesh position={[0, 1.75, -0.6]} castShadow>
          <boxGeometry args={[2.4, 2.5, 6.4]} />
          <meshStandardMaterial color="#f4f4f2" roughness={0.4} />
        </mesh>
        <mesh position={[0, 1.15, 3.4]} castShadow>
          <boxGeometry args={[2.2, 1.4, 1.8]} />
          <meshStandardMaterial color="#f4f4f2" roughness={0.4} />
        </mesh>
        <mesh position={[0, 2.05, 3.05]} rotation={[-0.5, 0, 0]}>
          <planeGeometry args={[2, 1]} />
          <meshStandardMaterial color="#2a3640" roughness={0.1} metalness={0.6} side={THREE.DoubleSide} />
        </mesh>
        {[-1.21, 1.21].map((wx) =>
          [-2.6, -1.2, 0.2, 1.6].map((wz) => (
            <mesh key={`${wx}${wz}`} position={[wx, 2.1, wz]} rotation={[0, wx > 0 ? Math.PI / 2 : -Math.PI / 2, 0]}>
              <planeGeometry args={[1.1, 1]} />
              <meshStandardMaterial color="#1e262d" roughness={0.1} metalness={0.5} />
            </mesh>
          )),
        )}
        {[[-1.1, 2.8], [1.1, 2.8], [-1.1, -2.6], [1.1, -2.6]].map(([wx, wz]) => (
          <mesh key={`${wx}${wz}`} position={[wx, 0.45, wz]} rotation={[0, 0, Math.PI / 2]} castShadow>
            <cylinderGeometry args={[0.45, 0.45, 0.35, 16]} />
            <meshStandardMaterial color="#1a1a1a" />
          </mesh>
        ))}
      </group>

      <group position={[sx, stopY, sz]} rotation={[0, stopRot, 0]}>
        {[[-2.5, -1.2], [2.5, -1.2], [-2.5, 1.2], [2.5, 1.2]].map(([x, z]) => (
          <mesh key={`${x}${z}`} position={[x, 1.4, z]} castShadow>
            <boxGeometry args={[0.12, 2.8, 0.12]} />
            <meshStandardMaterial color="#2b2f33" />
          </mesh>
        ))}
        <mesh position={[0, 1.4, -1.2]}>
          <boxGeometry args={[5, 2.4, 0.05]} />
          <meshStandardMaterial color="#9fb6c4" transparent opacity={0.35} />
        </mesh>
        <mesh position={[0, 2.85, 0]} scale={[2.8, 0.5, 1.5]} castShadow>
          <sphereGeometry args={[1, 24, 8, 0, Math.PI * 2, 0, Math.PI / 2]} />
          <meshStandardMaterial color="#5c6268" />
        </mesh>
        {benches.street.parts.map((p, i) => (
          <mesh key={i} geometry={p.geometry} material={p.material} position={[0, 0, -0.75]} castShadow />
        ))}
        <mesh position={[3.4, 3.2, 0.6]} castShadow>
          <boxGeometry args={[0.16, 6.4, 0.16]} />
          <meshStandardMaterial color="#4a4f55" metalness={0.6} roughness={0.4} />
        </mesh>
      </group>
    </group>
  );
}

/* ---------- SAC lawn seating (ref-04), estimated placement ---------- */

function AdirondackChair({ position, ry = 0 }: { position: [number, number, number]; ry?: number }) {
  const mat = <meshStandardMaterial color="#3fc0d6" roughness={0.6} />;
  return (
    <group position={position} rotation={[0, ry, 0]}>
      <mesh position={[0, 0.38, 0.1]} rotation={[0.12, 0, 0]} castShadow>
        <boxGeometry args={[0.7, 0.06, 0.8]} />
        {mat}
      </mesh>
      <mesh position={[0, 0.8, -0.38]} rotation={[-0.35, 0, 0]} castShadow>
        <boxGeometry args={[0.72, 0.95, 0.05]} />
        {mat}
      </mesh>
      {[-0.42, 0.42].map((x) => (
        <mesh key={x} position={[x, 0.62, 0.05]} castShadow>
          <boxGeometry args={[0.14, 0.04, 0.95]} />
          {mat}
        </mesh>
      ))}
    </group>
  );
}

/** Lawn between Ferentinos and Campus Drive (seen from Campus Drive; placement estimated). */
function LawnSeating({ campus }: { campus: Campus }) {
  const f = campus.buildings.find((b) => b.kind === "ferentinos");
  const sac = campus.landmarks.find((l) => l.id === "sac");
  if (!f || !sac) return null;
  // Step from the building toward Campus Drive / the SAC and set the chairs on that lawn.
  const dx = sac.at[0] - f.obb.x;
  const dz = sac.at[1] - f.obb.z;
  const L = Math.hypot(dx, dz) || 1;
  const ux = dx / L;
  const uz = dz / L;
  const cx = f.obb.x + ux * (Math.max(f.obb.length, f.obb.width) / 2 + 16);
  const cz = f.obb.z + uz * (Math.max(f.obb.length, f.obb.width) / 2 + 16);
  const face = Math.atan2(ux, uz); // chairs look out toward the drive
  const chairs: [number, number][] = [[-3, 0], [-1.5, 0.4], [0, 0.6], [1.5, 0.4], [3, 0]];
  return (
    <group>
      {chairs.map(([a, b], i) => {
        const x = cx + -uz * a + ux * b;
        const z = cz + ux * a + uz * b;
        return <AdirondackChair key={i} position={[x, campus.heightAt(x, z), z]} ry={face + (a * 0.08)} />;
      })}
    </group>
  );
}

/** Dark green windscreen fencing around tennis/basketball court clusters (Street View, by eye). */
function CourtFences({ campus }: { campus: Campus }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const data = useMemo(() => {
    const courts = campus.areas.filter((a) => a.kind === "court").map((a) => a.pts);
    const mats: THREE.Matrix4[] = [];
    const shapes: StaticShape[] = [];
    const up = new THREE.Vector3(0, 1, 0);
    const q = new THREE.Quaternion();
    courts.forEach((poly, ci) => {
      for (let i = 0; i < poly.length; i++) {
        const [ax, az] = poly[i];
        const [bx, bz] = poly[(i + 1) % poly.length];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 1) continue;
        const mx = (ax + bx) / 2;
        const mz = (az + bz) / 2;
        const nx = -(bz - az) / len;
        const nz = (bx - ax) / len;
        // Skip edges shared with a neighbouring court so the fence wraps the whole cluster.
        const shared = courts.some(
          (other, oi) =>
            oi !== ci &&
            (pointInPolygon(mx + nx * 1.5, mz + nz * 1.5, other) || pointInPolygon(mx - nx * 1.5, mz - nz * 1.5, other)),
        );
        if (shared) continue;
        const y = Math.min(campus.heightAt(ax, az), campus.heightAt(bx, bz));
        const ry = alongX(Math.atan2(bz - az, bx - ax));
        q.setFromAxisAngle(up, ry);
        mats.push(new THREE.Matrix4().compose(new THREE.Vector3(mx, y + 1.6, mz), q, new THREE.Vector3(len, 3.2, 1)));
        shapes.push({ type: "box", x: mx, y: y + 1.6, z: mz, hx: len / 2, hy: 1.6, hz: 0.08, rotY: ry });
      }
    });
    return { mats, shapes };
  }, [campus]);
  useLayoutEffect(() => fillInstances(ref.current, data.mats), [data]);
  return (
    <group>
      <instancedMesh ref={ref} args={[undefined, undefined, data.mats.length]} castShadow>
        <boxGeometry args={[1, 1, 0.06]} />
        <meshStandardMaterial color="#1f4a35" roughness={1} />
      </instancedMesh>
      <StaticShapes shapes={data.shapes} />
    </group>
  );
}

export function Props({ campus, shadows }: { campus: Campus; shadows: boolean }) {
  return (
    <group>
      <Suspense fallback={null}>
        <ParkedCars campus={campus} shadows={shadows} />
      </Suspense>
      {campus.theme !== "urban" && <CampusTraffic campus={campus} />}
      {campus.theme !== "urban" && (
        <Suspense fallback={null}>
          <PathFurniture campus={campus} shadows={shadows} />
        </Suspense>
      )}
      <ShuttleStop campus={campus} />
      <Suspense fallback={null}>
        <LawnSeating campus={campus} />
      </Suspense>
      <CourtFences campus={campus} />
    </group>
  );
}
