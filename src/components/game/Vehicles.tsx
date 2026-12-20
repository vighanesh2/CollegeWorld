"use client";

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { RigidBody, RoundCuboidCollider, useRapier, type RapierRigidBody } from "@react-three/rapier";
import type { Campus } from "@/lib/game/campus-data";
import { BIKE_RIG, useBikeModel, useCarModels } from "@/lib/game/car-models";
import { VEHICLE_GROUPS } from "@/lib/game/collision-groups";
import { input } from "@/lib/game/input";
import type { FlatModel } from "@/lib/game/model-utils";
import { rideHeight } from "@/lib/game/surface-height";
import { HANDLING, vehicleRegistry } from "@/lib/game/vehicles";
import { splitCrank, splitWheels } from "@/lib/game/wheels";
import { live, useGame, type VehicleSpec } from "@/lib/store/game-store";

/**
 * Drivable vehicles: the bicycle that starts next to the player, plus any parked car the player
 * has taken. Arcade handling on a real rigid body: speed and yaw rate are set from the controls,
 * the physics engine resolves collisions (buildings, trees, lamps, parked cars, the player), and
 * whatever the collision leaves of the speed is carried into the next frame.
 *
 * Ride height comes from the analytic terrain height (the same function the ground mesh is built
 * from) plus the lift of any road, path or parking surface drawn on it (lib/game/surface-height),
 * not from collider-on-terrain contact: a flat-bottomed box dragged across a triangle mesh
 * catches on internal edges. The collider is lifted CLEARANCE above the ground and is excluded from
 * terrain collisions (VEHICLE_GROUPS): it cannot pitch, so on steep grades its bumpers would
 * otherwise dig into the hill and jam. It only touches walls, trees, lamps, parked cars and the player.
 *
 * Idle vehicles become kinematic once they have stopped, so they act as solid obstacles.
 */
const CLEARANCE = 0.3;
export function Vehicles({ campus }: { campus: Campus }) {
  const vehicles = useGame((s) => s.vehicles);
  const addVehicle = useGame((s) => s.addVehicle);
  const cars = useCarModels();
  const bike = useBikeModel();

  // The bicycle waits 1.8 m to the player's right at the spawn point.
  useEffect(() => {
    const { x, z, facing } = campus.spawn;
    // Right of a body facing yaw y is (-cos y, 0, sin y).
    addVehicle({ id: "bike", kind: "bike", model: -1, x: x - Math.cos(facing) * 1.8, z: z + Math.sin(facing) * 1.8, ry: facing });
  }, [campus, addVehicle]);

  return (
    <group>
      {vehicles.map((v) => (
        <Vehicle key={v.id} spec={v} model={v.kind === "bike" ? bike : cars[v.model]} campus={campus} />
      ))}
    </group>
  );
}

const yawOf = (q: { y: number; w: number }) => 2 * Math.atan2(q.y, q.w);
const approach = (v: number, target: number, step: number) =>
  v < target ? Math.min(target, v + step) : Math.max(target, v - step);

function Vehicle({ spec, model, campus }: { spec: VehicleSpec; model: FlatModel; campus: Campus }) {
  const { rapier } = useRapier();
  const body = useRef<RapierRigidBody>(null);
  const tilt = useRef<THREE.Group>(null);
  const isBike = spec.kind === "bike";
  const size = model.size;
  const half = useMemo(
    () =>
      isBike
        ? { x: 0.28, y: 0.55, z: size.z / 2 - 0.05 }
        : { x: size.x / 2 - 0.05, y: Math.min(size.y, 1.9) / 2, z: size.z / 2 - 0.05 },
    [isBike, size],
  );
  const st = useRef({ cmd: 0, steer: 0, still: 0, kinematic: true, spin: 0 });
  // Wheels cut out of the model so they can roll (and, on cars, steer).
  const split = useMemo(() => {
    const w = splitWheels(model, isBike);
    // The bicycle's crankset turns too (the rider's feet follow the pedals).
    if (!isBike) return { ...w, crank: [] };
    const c = splitCrank(w, BIKE_RIG.crankCut);
    return { ...w, body: c.body, crank: c.crank };
  }, [model, isBike]);
  const wheelRefs = useRef<(THREE.Group | null)[]>([]);
  const crankRef = useRef<THREE.Group>(null);
  useEffect(() => {
    // Development-only handle for automated checks (detected wheel positions and radii).
    if (process.env.NODE_ENV !== "development") return;
    const w = window as unknown as Record<string, unknown>;
    w.__wheels = {
      ...(w.__wheels as object),
      [spec.id]: split.wheels.map(({ x, y, z, r, front, parts }) => ({ x, y, z, r, front, parts: parts.length })),
    };
  }, [spec.id, split]);

  // Register for the player controller (enter/exit, camera) and start kinematic (parked).
  useEffect(() => {
    const b = body.current;
    const frame = tilt.current;
    const object = frame?.parent;
    if (!b || !frame || !object) return;
    b.setBodyType(rapier.RigidBodyType.KinematicPositionBased, true);
    const handle = { spec, body: b, object, frame, half, yaw: () => yawOf(b.rotation()), speed: 0, crank: 0 };
    vehicleRegistry.set(spec.id, handle);
    return () => {
      vehicleRegistry.delete(spec.id);
    };
  }, [spec, half, rapier]);

  useFrame((_, rawDt) => {
    const b = body.current;
    const handle = vehicleRegistry.get(spec.id);
    if (!b || !handle) return;
    const dt = Math.min(rawDt, 0.05);
    const s = st.current;
    const g = useGame.getState();
    const driving = g.driving === spec.id;
    const active = driving && !g.paused && g.started;

    if (driving && s.kinematic) {
      b.setBodyType(rapier.RigidBodyType.Dynamic, true);
      b.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.setAngvel({ x: 0, y: 0, z: 0 }, true);
      s.kinematic = false;
      s.cmd = 0;
    }
    if (s.kinematic) {
      handle.speed = 0;
      return;
    }

    const yaw = yawOf(b.rotation());
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const lv = b.linvel();
    const actual = lv.x * fx + lv.z * fz;
    const H = HANDLING[spec.kind];

    // Collisions: if the body is moving much slower than commanded, adopt the real speed.
    let v = Math.abs(s.cmd - actual) > 1.2 ? actual : s.cmd;
    let steer = 0;
    if (active) {
      const analog = Math.hypot(input.moveX, input.moveY) > 0.08;
      const thr = analog ? -input.moveY : (input.forward ? 1 : 0) - (input.back ? 1 : 0);
      steer = analog ? -input.moveX : (input.left ? 1 : 0) - (input.right ? 1 : 0);
      const top = input.sprint ? H.boostSpeed : H.maxSpeed;
      if (thr > 0) v = v < 0 ? approach(v, 0, H.brake * dt) : approach(v, top, H.accel * dt);
      else if (thr < 0) v = v > 0 ? approach(v, 0, H.brake * dt) : approach(v, -H.reverse, H.accel * 0.6 * dt);
      else v = approach(v, 0, H.drag * dt);
      if (input.jump || (input.jumpAt > 0 && performance.now() - input.jumpAt < 180)) v = approach(v, 0, H.brake * 1.6 * dt); // handbrake
    } else {
      v = approach(v, 0, H.brake * dt);
    }
    s.cmd = v;
    s.steer += (steer - s.steer) * Math.min(1, dt * 8);

    // Turning needs speed; cars steer less sharply at high speed.
    const grip = Math.min(1, Math.abs(v) / 3) * Math.sign(v);
    const yawRate = s.steer * H.turn * grip * (isBike ? 1 : 1 / (1 + Math.abs(v) / 28));
    // Hover on the ground surface (terrain, or the road/path drawn on it).
    const p0 = b.translation();
    const vy = THREE.MathUtils.clamp((rideHeight(campus, p0.x, p0.z) - p0.y) * 14, -12, 12);
    b.setLinvel({ x: fx * v, y: vy, z: fz * v }, true);
    b.setAngvel({ x: 0, y: yawRate, z: 0 }, true);
    handle.speed = v;

    // Parked again once it has come to rest.
    if (!driving && Math.abs(v) < 0.15) {
      s.still += dt;
      if (s.still > 0.6) {
        b.setLinvel({ x: 0, y: 0, z: 0 }, true);
        b.setAngvel({ x: 0, y: 0, z: 0 }, true);
        b.setBodyType(rapier.RigidBodyType.KinematicPositionBased, true);
        s.kinematic = true;
        s.still = 0;
      }
    } else s.still = 0;

    // Visual only: follow the slope (pitch/roll from the ground) and lean the bike into turns.
    if (tilt.current) {
      const p = b.translation();
      const lx = Math.cos(yaw); // local +X (the vehicle's left side)
      const lz = -Math.sin(yaw);
      const L = half.z * 0.9;
      const W = Math.max(half.x, 0.6);
      const hF = rideHeight(campus, p.x + fx * L, p.z + fz * L);
      const hB = rideHeight(campus, p.x - fx * L, p.z - fz * L);
      const hL = rideHeight(campus, p.x + lx * W, p.z + lz * W);
      const hR = rideHeight(campus, p.x - lx * W, p.z - lz * W);
      const pitch = -Math.atan2(hF - hB, 2 * L);
      let roll = Math.atan2(hL - hR, 2 * W);
      if (isBike) roll -= s.steer * Math.min(1, Math.abs(v) / 6) * 0.35;
      const t = tilt.current;
      t.rotation.x += (pitch - t.rotation.x) * Math.min(1, dt * 10);
      t.rotation.z += (roll - t.rotation.z) * Math.min(1, dt * 8);
    }

    // Roll the wheels by the distance travelled; car front wheels turn with the steering.
    s.spin += v * dt; // distance rolled (m)
    split.wheels.forEach((w, i) => {
      const o = wheelRefs.current[i];
      if (!o) return;
      o.rotation.x = s.spin / w.r;
      o.rotation.y = !isBike && w.front ? s.steer * 0.45 : 0;
    });
    if (isBike && split.wheels.length) {
      // Pedals turn with the rear wheel through the gearing while pedalling; coasting, braking
      // or rolling back they stay still (freewheel).
      if (active && input.forward && v > 0) handle.crank += (v * dt) / (split.wheels[0].r * BIKE_RIG.gear);
      if (crankRef.current) crankRef.current.rotation.x = handle.crank;
    }
  });

  const y0 = rideHeight(campus, spec.x, spec.z);
  return (
    <RigidBody
      ref={body}
      colliders={false}
      position={[spec.x, y0, spec.z]}
      rotation={[0, spec.ry, 0]}
      enabledRotations={[false, true, false]}
      ccd
      canSleep={false}
      gravityScale={0}
    >
      <RoundCuboidCollider
        args={[half.x - 0.1, half.y - CLEARANCE / 2 - 0.1, half.z - 0.1, 0.1]}
        position={[0, half.y + CLEARANCE / 2, 0]}
        friction={0}
        restitution={0.15}
        density={isBike ? 60 : 180}
        collisionGroups={VEHICLE_GROUPS}
      />
      <group ref={tilt}>
        {split.body.map((p, i) => (
          <mesh key={i} geometry={p.geometry} material={p.material} castShadow receiveShadow />
        ))}
        {split.wheels.map((w, i) => (
          <group
            key={`w${i}`}
            position={[w.x, w.y, w.z]}
            rotation-order="YXZ"
            ref={(o) => {
              wheelRefs.current[i] = o;
            }}
          >
            {w.parts.map((p, k) => (
              <mesh key={k} geometry={p.geometry} material={p.material} castShadow receiveShadow />
            ))}
          </group>
        ))}
        {split.crank.length > 0 && (
          <group ref={crankRef} position={[0, BIKE_RIG.crankCut.y, BIKE_RIG.crankCut.z]}>
            {split.crank.map((p, k) => (
              <mesh key={k} geometry={p.geometry} material={p.material} castShadow receiveShadow />
            ))}
          </group>
        )}
        <VehicleLights id={spec.id} isBike={isBike} size={size} />
      </group>
    </RigidBody>
  );
}

/** Shared soft-cone beam geometry pointing along local +Z from its apex at the origin. */
const BEAM_CAR = new THREE.ConeGeometry(2.8, 12, 18, 1, true);
BEAM_CAR.translate(0, -6, 0);
BEAM_CAR.rotateX(-Math.PI / 2);

const BEAM_BIKE = new THREE.ConeGeometry(1.35, 7, 16, 1, true);
BEAM_BIKE.translate(0, -3.5, 0);
BEAM_BIKE.rotateX(-Math.PI / 2);

/**
 * Automatic dusk/night headlights, soft beam cones, and red taillights for a car or bicycle.
 * Mounted inside the vehicle's `tilt` group so beams follow slope pitch and bike lean.
 */
function VehicleLights({ id, isBike, size }: { id: string; isBike: boolean; size: THREE.Vector3 }) {
  const groupRef = useRef<THREE.Group>(null);
  const spotRef = useRef<THREE.SpotLight>(null);
  const targetRef = useRef<THREE.Object3D>(null);
  const lensMats = useRef<(THREE.MeshBasicMaterial | null)[]>([]);
  const tailMats = useRef<(THREE.MeshBasicMaterial | null)[]>([]);
  const beamMats = useRef<(THREE.MeshBasicMaterial | null)[]>([]);

  useLayoutEffect(() => {
    const spot = spotRef.current;
    const target = targetRef.current;
    if (spot && target) spot.target = target;
  }, []);

  useFrame(() => {
    const nf = live.nightFactor;
    const driving = useGame.getState().driving === id;
    const on = nf > 0.04;
    if (groupRef.current) groupRef.current.visible = on;
    if (!on) return;

    const power = driving ? nf : nf * (isBike ? 0.55 : 0.45);
    const lensOp = Math.min(1, 0.35 + power * 0.65);
    const tailOp = Math.min(1, 0.3 + power * 0.7);
    const beamOp = power * (isBike ? 0.09 : 0.11);
    for (const m of lensMats.current) if (m) m.opacity = lensOp;
    for (const m of tailMats.current) if (m) m.opacity = tailOp;
    for (const m of beamMats.current) if (m) m.opacity = beamOp;
    if (spotRef.current) {
      spotRef.current.intensity = live.perfTier === 0 && !driving ? 0 : power * (isBike ? 42 : 115);
    }
  });

  if (isBike) {
    const frontY = 0.92;
    const frontZ = size.z * 0.34;
    const rearY = 0.78;
    const rearZ = -size.z * 0.38;
    return (
      <group ref={groupRef} visible={false}>
        <object3D ref={targetRef} position={[0, 0.0, frontZ + 12]} />
        <spotLight
          ref={spotRef}
          position={[0, frontY, frontZ + 0.06]}
          color="#fff7e2"
          intensity={0}
          distance={24}
          angle={0.48}
          penumbra={0.65}
          decay={1.7}
        />
        {/* Handlebar/basket headlamp housing + glowing lens */}
        <mesh position={[0, frontY, frontZ]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.045, 0.04, 0.08, 12]} />
          <meshStandardMaterial color="#1f2328" roughness={0.5} metalness={0.5} />
        </mesh>
        <mesh position={[0, frontY, frontZ + 0.042]}>
          <sphereGeometry args={[0.038, 10, 10]} />
          <meshBasicMaterial ref={(m) => { lensMats.current[0] = m; }} color="#fffbe8" transparent fog={false} />
        </mesh>
        <mesh geometry={BEAM_BIKE} position={[0, frontY, frontZ + 0.05]} rotation={[0.08, 0, 0]}>
          <meshBasicMaterial
            ref={(m) => { beamMats.current[0] = m; }}
            color="#fff3cc"
            transparent
            opacity={0}
            blending={THREE.AdditiveBlending}
            depthWrite={false}
            side={THREE.DoubleSide}
          />
        </mesh>
        {/* Red rear taillight */}
        <mesh position={[0, rearY, rearZ]}>
          <sphereGeometry args={[0.026, 8, 8]} />
          <meshBasicMaterial ref={(m) => { tailMats.current[0] = m; }} color="#ff2e2e" transparent fog={false} />
        </mesh>
      </group>
    );
  }

  const headX = size.x * 0.34;
  const headY = Math.min(size.y * 0.42, 0.78);
  const headZ = size.z * 0.48;
  const tailX = size.x * 0.36;
  const tailY = Math.min(size.y * 0.44, 0.84);
  const tailZ = -size.z * 0.48;

  return (
    <group ref={groupRef} visible={false}>
      <object3D ref={targetRef} position={[0, -0.4, headZ + 22]} />
      <spotLight
        ref={spotRef}
        position={[0, headY + 0.05, headZ + 0.1]}
        color="#fff5dc"
        intensity={0}
        distance={52}
        angle={0.62}
        penumbra={0.68}
        decay={1.5}
      />
      {[-headX, headX].map((x, i) => (
        <group key={`h${i}`} position={[x, headY, headZ]}>
          <mesh>
            <boxGeometry args={[0.28, 0.12, 0.08]} />
            <meshBasicMaterial ref={(m) => { lensMats.current[i] = m; }} color="#fffbe8" transparent opacity={0} fog={false} />
          </mesh>
          <mesh geometry={BEAM_CAR} position={[0, 0, 0.06]} rotation={[0.05, 0, 0]}>
            <meshBasicMaterial
              ref={(m) => { beamMats.current[i] = m; }}
              color="#fff2c8"
              transparent
              opacity={0}
              blending={THREE.AdditiveBlending}
              depthWrite={false}
              side={THREE.DoubleSide}
            />
          </mesh>
        </group>
      ))}
      {[-tailX, tailX].map((x, i) => (
        <mesh key={`t${i}`} position={[x, tailY, tailZ]}>
          <boxGeometry args={[0.26, 0.11, 0.07]} />
          <meshBasicMaterial ref={(m) => { tailMats.current[i] = m; }} color="#ff2a2a" transparent opacity={0} fog={false} />
        </mesh>
      ))}
    </group>
  );
}
