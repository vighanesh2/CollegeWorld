"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import {
  CapsuleCollider,
  RigidBody,
  useRapier,
  type RapierRigidBody,
} from "@react-three/rapier";
import { input } from "@/lib/game/input";
import type { Campus } from "@/lib/game/campus-data";
import { BIKE_RIG } from "@/lib/game/car-models";
import { vehicleRegistry, type VehicleHandle } from "@/lib/game/vehicles";
import { live, useGame } from "@/lib/store/game-store";
import { Avatar, type Motion } from "./Avatar";
import { parked } from "./Cars";

const HALF_HEIGHT = 0.5;
const RADIUS = 0.35;
const CENTER_TO_FEET = HALF_HEIGHT + RADIUS;
const WALK = 4.2;
const RUN = 8.5;
const JUMP = 5.8;
const MIN_ZOOM = 2.2;
const MAX_ZOOM = 14;

/** Rider placement on the bicycle (vehicle-local): over the saddle, feet origin just below the axle line. */
const BIKE_SEAT = BIKE_RIG.seat;
const ENTER_RANGE = { bike: 2.4, car: 1.6 }; // metres beyond the vehicle's half-length
/** Rapier interaction groups: member of / filter all groups (the default), or none at all. */
const ALL_GROUPS = 0xffffffff;
const NO_GROUPS = 0;

type Target = { kind: "vehicle"; id: string; label: string } | { kind: "parked"; index: number; label: string };

const camTarget = new THREE.Vector3();
const camWanted = new THREE.Vector3();
const dir = new THREE.Vector3();
const visVehicle = new THREE.Vector3();
const visPlayer = new THREE.Vector3();
const seatQ = new THREE.Quaternion();
const seatV = new THREE.Vector3();


export function Player({ campus }: { campus: Campus }) {
  const body = useRef<RapierRigidBody>(null);
  const avatar = useRef<THREE.Group>(null);
  const { rapier, world } = useRapier();
  const camera = useThree((s) => s.camera);
  const cam = useRef({
    yaw: campus.spawn.facing + Math.PI,
    pitch: campus.theme === "urban" ? -0.02 : 0.22,
    zoom: 4.8,
    dist: 4.8,
  });

  // Development-only hook for automated testing: teleport and read player/camera state.
  useEffect(() => {
    if (process.env.NODE_ENV !== "development") return;
    const w = window as unknown as Record<string, unknown>;
    w.__campus = {
      live,
      cam: () => ({ ...cam.current }),
      setYaw: (yaw: number, pitch = 0.28) => {
        cam.current.yaw = yaw;
        cam.current.pitch = pitch;
      },
      teleport: (x: number, z: number) => body.current?.setTranslation({ x, y: campus.heightAt(x, z) + 1.5, z }, true),
      campus,
      vehicles: vehicleRegistry,
      parked,
      state: () => useGame.getState(),
      player: () => body.current,
      world: () => world,
    };
    return () => {
      delete w.__campus;
    };
  }, [campus, world]);

  const motion = useRef<Motion>({ speed: 0, sprinting: false, grounded: true, vy: 0, riding: false, crank: 0 });
  const frame = useRef(0);
  const jumpLatch = useRef(false);
  const interactLatch = useRef(false);
  const target = useRef<Target | null>(null);
  const mouseIdle = useRef(0);
  const mode = useRef<"walk" | "ride">("walk");

  /** Leave the vehicle: stand beside it on its left. */
  const dismount = (b: RapierRigidBody, v: VehicleHandle | undefined) => {
    const g = useGame.getState();
    g.setDriving(null);
    mode.current = "walk";
    b.setBodyType(rapier.RigidBodyType.Dynamic, true);
    for (let i = 0; i < b.numColliders(); i++) {
      const col = b.collider(i);
      col.setCollisionGroups(ALL_GROUPS);
      col.setSolverGroups(ALL_GROUPS);
      col.setEnabled(true);
    }
    b.enableCcd(true);
    if (v) {
      const p = v.body.translation();
      const yaw = v.yaw();
      const off = v.half.x + 0.75;
      const x = p.x + Math.cos(yaw) * off;
      const z = p.z - Math.sin(yaw) * off;
      b.setTranslation({ x, y: campus.heightAt(x, z) + CENTER_TO_FEET + 0.15, z }, true);
    }
    b.setLinvel({ x: 0, y: 0, z: 0 }, true);
    motion.current.riding = false;
    if (avatar.current) {
      avatar.current.visible = true;
      avatar.current.position.set(0, 0, 0);
      // Drop the bike's slope/lean, keep the heading.
      avatar.current.rotation.set(0, avatar.current.rotation.y, 0);
    }
  };

  /** Become a passenger: kinematic, collider disabled, carried by the vehicle. */
  const mount = (b: RapierRigidBody) => {
    mode.current = "ride";
    // Take the capsule out of the physics world entirely (not just a sensor: a sensor on a CCD
    // body still produced contacts with the vehicle and launched it), and drop any momentum.
    // setEnabled(false) alone is not enough either: the capsule, now sitting inside the bike's
    // collider, kept its contact pair and shoved the bike away. Empty collision/solver groups
    // are checked by the narrow phase every step, so the pair cannot produce contacts or forces.
    for (let i = 0; i < b.numColliders(); i++) {
      const col = b.collider(i);
      col.setCollisionGroups(NO_GROUPS);
      col.setSolverGroups(NO_GROUPS);
      col.setEnabled(false);
    }
    b.enableCcd(false);
    b.setLinvel({ x: 0, y: 0, z: 0 }, false);
    b.setAngvel({ x: 0, y: 0, z: 0 }, false);
    b.setBodyType(rapier.RigidBodyType.KinematicPositionBased, true);
  };

  /** Third-person camera around a target, pulled in when something is in the way. */
  const followCamera = (
    tx: number,
    ty: number,
    tz: number,
    zoom: number,
    dt: number,
    self: RapierRigidBody,
    vehicle: RapierRigidBody | null,
  ) => {
    const c = cam.current;
    camTarget.set(tx, ty, tz);
    dir.set(Math.sin(c.yaw) * Math.cos(c.pitch), Math.sin(c.pitch), Math.cos(c.yaw) * Math.cos(c.pitch));
    let wanted = zoom;
    const camRay = new rapier.Ray({ x: tx, y: ty, z: tz }, { x: dir.x, y: dir.y, z: dir.z });
    const block = world.castRay(camRay, zoom, true, undefined, undefined, undefined, self, (col) => col.parent()?.handle !== vehicle?.handle);
    if (block) wanted = Math.max(0.8, block.timeOfImpact - 0.3);
    // Pull in quickly when blocked, ease out slowly when clear.
    const k = wanted < c.dist ? 1 : Math.min(1, dt * 4);
    c.dist += (wanted - c.dist) * k;
    camWanted.copy(camTarget).addScaledVector(dir, c.dist);
    const floor = campus.heightAt(camWanted.x, camWanted.z) + 0.4;
    if (camWanted.y < floor) camWanted.y = floor;
    camera.position.lerp(camWanted, Math.min(1, dt * 14));
    const curFloor = campus.heightAt(camera.position.x, camera.position.z) + 0.35;
    if (camera.position.y < curFloor) camera.position.setY(curFloor);
    camera.lookAt(camTarget);
    live.camYaw = c.yaw;
  };

  /**
   * A few times per second: landmark discovery, and the nearest vehicle the player could use
   * (or, while driving, the exit prompt).
   */
  const checkLandmarks = (x: number, z: number, drivingPrompt: string | null) => {
    frame.current = (frame.current + 1) % 8;
    if (frame.current !== 0) return;
    let near: string | null = null;
    for (const l of campus.landmarks) {
      if (Math.hypot(l.at[0] - x, l.at[1] - z) < l.r) {
        near = l.id;
        break;
      }
    }
    const g = useGame.getState();
    g.setNear(near);
    if (near) g.discover(near);

    if (drivingPrompt) {
      target.current = null;
      g.setPrompt(drivingPrompt);
      return;
    }
    let best: Target | null = null;
    let bestD = Infinity;
    for (const v of vehicleRegistry.values()) {
      const p = v.body.translation();
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < v.half.z + ENTER_RANGE[v.spec.kind] && d < bestD) {
        bestD = d;
        best = { kind: "vehicle", id: v.spec.id, label: v.spec.kind === "bike" ? "Ride bicycle" : "Drive car" };
      }
    }
    const taken = g.takenCars;
    for (let i = 0; i < parked.cars.length; i++) {
      const pc = parked.cars[i];
      const d = Math.hypot(pc.x - x, pc.z - z);
      if (d < 3 + ENTER_RANGE.car && d < bestD && !taken.includes(i)) {
        bestD = d;
        best = { kind: "parked", index: i, label: "Drive car" };
      }
    }
    target.current = best;
    g.setPrompt(best ? best.label : null);
  };

  useFrame((_, rawDt) => {
    const b = body.current;
    if (!b) return;
    const dt = Math.min(rawDt, 0.05);
    const { paused, sensitivity, started } = useGame.getState();
    const c = cam.current;

    // ----- camera input -----
    if (input.dx !== 0 || input.dy !== 0) mouseIdle.current = 0;
    else mouseIdle.current += dt;
    if (!paused && started) {
      c.yaw -= input.dx * 0.0025 * sensitivity;
      // Negative pitch lowers the orbiting camera beneath the player to look upward at tall facades.
      c.pitch = THREE.MathUtils.clamp(c.pitch + input.dy * 0.0022 * sensitivity, -0.72, 1.2);
      c.zoom = THREE.MathUtils.clamp(c.zoom + input.wheel * 0.01, MIN_ZOOM, MAX_ZOOM);
    }
    input.dx = input.dy = input.wheel = 0;

    const g0 = useGame.getState();
    const interactHeld = input.interact || (input.interactAt > 0 && performance.now() - input.interactAt < 180);
    const pressed = interactHeld && !interactLatch.current && !paused && started;
    interactLatch.current = interactHeld;

    // ----- in a vehicle -----
    if (g0.driving) {
      const v = vehicleRegistry.get(g0.driving);
      if (!v) return; // spawning this frame
      if (mode.current !== "ride") mount(b);
      if (pressed) {
        dismount(b, v);
        return;
      }
      const p = v.body.translation();
      const yaw = v.yaw();
      const isBike = v.spec.kind === "bike";
      const seatZ = isBike ? BIKE_SEAT.z : 0;
      const seatY = CENTER_TO_FEET + (isBike ? BIKE_SEAT.y : 0.3);
      // The (collider-less) body follows the physics pose, so it is never far from the vehicle...
      b.setNextKinematicTranslation({ x: p.x + Math.sin(yaw) * seatZ, y: p.y + seatY, z: p.z + Math.cos(yaw) * seatZ });
      // ...but what is drawn, and what the camera follows, is the vehicle's interpolated pose for
      // this frame. Rapier steps at a fixed 60 Hz while the screen may run at 120 Hz or hitch, so
      // raw body positions advance in uneven jumps; the rider would also trail the vehicle by a
      // physics step. Offset the avatar inside the player body so it sits exactly on the seat.
      v.object.getWorldPosition(visVehicle);
      if (avatar.current) {
        avatar.current.parent?.getWorldPosition(visPlayer);
        // Seated in the vehicle's drawn frame, so the rider pitches with the slope and leans
        // with the bike (the avatar's limbs are then fitted to the bike in that frame).
        seatQ.copy(v.object.quaternion).multiply(v.frame.quaternion);
        seatV.set(0, seatY, seatZ).applyQuaternion(seatQ);
        avatar.current.position.set(
          visVehicle.x + seatV.x - visPlayer.x,
          visVehicle.y + seatV.y - visPlayer.y,
          visVehicle.z + seatV.z - visPlayer.z,
        );
        avatar.current.quaternion.copy(seatQ);
        avatar.current.visible = isBike; // inside a car the driver is hidden
      }
      motion.current.crank = v.crank;
      motion.current.riding = isBike;
      motion.current.speed = Math.abs(v.speed);
      motion.current.sprinting = false;
      motion.current.grounded = true;

      // Camera: further back for cars; swings in behind when the mouse is left alone.
      if (Math.abs(v.speed) > 2 && mouseIdle.current > 0.8) {
        const want = yaw + Math.PI;
        const diff = Math.atan2(Math.sin(want - c.yaw), Math.cos(want - c.yaw));
        c.yaw += diff * Math.min(1, dt * 2.5);
      }
      followCamera(visVehicle.x, visVehicle.y + (isBike ? 1.5 : 1.4), visVehicle.z, c.zoom + (isBike ? 1.5 : 4), dt, b, v.body);
      live.hasPos = true;
      live.x = p.x;
      live.z = p.z;
      live.heading = yaw;
      live.speed = Math.abs(v.speed);
      checkLandmarks(p.x, p.z, isBike ? "Get off bicycle" : "Exit car");
      return;
    }
    if (mode.current === "ride") dismount(b, undefined);

    // ----- on foot: enter a vehicle -----
    if (pressed && target.current) {
      const t = target.current;
      // Mount now (same frame), before the vehicle wakes up as a dynamic body next frame.
      mount(b);
      if (t.kind === "vehicle") useGame.getState().setDriving(t.id);
      else {
        const pc = parked.cars[t.index];
        const id = `car-${t.index}`;
        const g = useGame.getState();
        g.takeCar(t.index, { id, kind: "car", model: pc.model, parked: t.index, x: pc.x, z: pc.z, ry: pc.ry });
        g.setDriving(id);
      }
      target.current = null;
      return;
    }

    // ----- movement -----
    const pos = b.translation();
    const lv = b.linvel();
    const active = !paused && started;
    let mx = 0;
    let mz = 0;
    const analog = Math.hypot(input.moveX, input.moveY) > 0.08;
    if (active) {
      if (analog) {
        mx = input.moveX;
        mz = input.moveY;
      } else {
        if (input.forward) mz -= 1;
        if (input.back) mz += 1;
        if (input.left) mx -= 1;
        if (input.right) mx += 1;
      }
    }
    const len = Math.hypot(mx, mz);
    let vx = 0;
    let vz = 0;
    if (len > 0) {
      const mag = analog ? Math.min(1, len) : 1;
      const speed = (input.sprint ? RUN : WALK) * mag;
      const sin = Math.sin(c.yaw);
      const cos = Math.cos(c.yaw);
      const lx = mx / len;
      const lz = mz / len;
      vx = (lx * cos + lz * sin) * speed;
      vz = (-lx * sin + lz * cos) * speed;
    }

    const ray = new rapier.Ray({ x: pos.x, y: pos.y, z: pos.z }, { x: 0, y: -1, z: 0 });
    const hit = world.castRay(ray, CENTER_TO_FEET + 0.25, true, undefined, undefined, undefined, b);
    const grounded = !!hit && hit.timeOfImpact <= CENTER_TO_FEET + 0.12;

    let vy = lv.y;
    const jumpHeld = input.jump || (input.jumpAt > 0 && performance.now() - input.jumpAt < 180);
    if (active && jumpHeld && grounded && !jumpLatch.current) {
      vy = JUMP;
      jumpLatch.current = true;
    }
    if (!jumpHeld) jumpLatch.current = false;

    b.setLinvel({ x: vx, y: vy, z: vz }, true);
    motion.current.speed = Math.hypot(vx, vz);
    motion.current.sprinting = active && len > 0 && input.sprint;
    motion.current.grounded = grounded;
    motion.current.vy = vy;

    // Safe respawn if the player falls through the world or leaves the terrain.
    const { xmin, xmax, zmin, zmax } = campus.bounds;
    if (pos.y < campus.heightAt(pos.x, pos.z) - 15 || pos.x < xmin + 5 || pos.x > xmax - 5 || pos.z < zmin + 5 || pos.z > zmax - 5) {
      b.setTranslation({ x: campus.spawn.x, y: campus.spawn.y + 2, z: campus.spawn.z }, true);
      b.setLinvel({ x: 0, y: 0, z: 0 }, true);
    }

    // Face movement direction.
    if (avatar.current && len > 0) {
      const target = Math.atan2(vx, vz);
      const cur = avatar.current.rotation.y;
      const diff = Math.atan2(Math.sin(target - cur), Math.cos(target - cur));
      avatar.current.rotation.y = cur + diff * Math.min(1, dt * 12);
    }

    // Follow the interpolated (drawn) position, not the raw fixed-step physics position.
    const vis = avatar.current?.parent ? avatar.current.parent.getWorldPosition(visPlayer) : pos;
    followCamera(vis.x, vis.y + 0.75, vis.z, c.zoom, dt, b, null);

    live.hasPos = true;
    live.x = pos.x;
    live.z = pos.z;
    live.heading = avatar.current?.rotation.y ?? 0;
    live.speed = Math.hypot(vx, vz);
    checkLandmarks(pos.x, pos.z, null);
  });

  return (
    <RigidBody
      ref={body}
      colliders={false}
      position={live.hasPos ? [live.x, campus.heightAt(live.x, live.z) + 1.5, live.z] : [campus.spawn.x, campus.spawn.y, campus.spawn.z]}
      enabledRotations={[false, false, false]}
      linearDamping={0}
      ccd
      canSleep={false}
    >
      <CapsuleCollider args={[HALF_HEIGHT, RADIUS]} friction={0} />
      {/* YXZ: rotation.y stays the pure heading even while the rider leans with the bike. */}
      <group ref={avatar} rotation={[0, campus.spawn.facing, 0]} rotation-order="YXZ">
        <group position={[0, -CENTER_TO_FEET, 0]}>
          <Avatar motion={motion} />
        </group>
      </group>
    </RigidBody>
  );
}
