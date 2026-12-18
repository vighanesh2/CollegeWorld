"use client";

import { useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useGLTF } from "@react-three/drei";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { BIKE_RIG } from "@/lib/game/car-models";

/**
 * "Aesthetic boy." by leusPlay (CC-BY-4.0), packed into a single GLB (scripts/prepare_avatar.mjs).
 * The rig has no animation clips, so we drive procedural idle, walk, run, and jump cycles on its
 * bones (Ready Player Me / Wolf3D skeleton).
 *
 * Rotations are specified about BODY axes (model space: +X = character's left, +Y = up,
 * +Z = forward) and converted into each bone's local frame from its rest pose. Note that `pose()`
 * applies the list in right-to-left order in body space (`[R1, R2]` performs `R2` first, then `R1`).
 *
 * On the bicycle the limbs are fitted to the bike instead (two-bone IK): hips over the saddle,
 * hands on the grips, feet on the pedals as they turn (BIKE_RIG, and the crank angle from the
 * bike). Player.tsx seats the avatar in the bike's tilted frame, so these targets are fixed in
 * the avatar's own space.
 */
export const AVATAR_URL = "/models/avatar.glb";
const TARGET_HEIGHT = 1.78;
const TAU = Math.PI * 2;

export type Motion = {
  speed: number;
  sprinting: boolean;
  grounded: boolean;
  vy: number;
  riding: boolean;
  /** Bicycle crank angle (rad), while riding. */
  crank: number;
};

type Joint = { bone: THREE.Bone; rest: THREE.Quaternion; inv: THREE.Quaternion };
type LegPose = { hip: number; knee: number; ankle: number; toe: number };

const AX = new THREE.Vector3(1, 0, 0);
const AY = new THREE.Vector3(0, 1, 0);
const AZ = new THREE.Vector3(0, 0, 1);
const tmpQ = new THREE.Quaternion();
const tmpV = new THREE.Vector3();

const A = new THREE.Vector3();
const B = new THREE.Vector3();
const C = new THREE.Vector3();
const D = new THREE.Vector3();
const E = new THREE.Vector3();
const N = new THREE.Vector3();
const T = new THREE.Vector3();
const U = new THREE.Vector3();
const V = new THREE.Vector3();
const P = new THREE.Vector3();
const target = new THREE.Vector3();
const pole = new THREE.Vector3();
const qIK = new THREE.Quaternion();
const qParent = new THREE.Quaternion();
const qBone = new THREE.Quaternion();

const leftLegOut: LegPose = { hip: 0, knee: 0, ankle: 0, toe: 0 };
const rightLegOut: LegPose = { hip: 0, knee: 0, ankle: 0, toe: 0 };

/** Smooth periodic Gaussian bump centered at `center` (rad) on [0, 2π). */
function bump(angle: number, center: number, width: number): number {
  const d = ((((angle - center + Math.PI) % TAU) + TAU) % TAU) - Math.PI;
  return Math.exp(-(d * d) / (2 * width * width));
}

/**
 * Sample blended walk + run leg angles at stride phase `a`:
 *   0   = heel / midfoot strike (leg forward)
 *   π/2 = mid-stance (supporting body)
 *   π   = toe-off / push-off (leg extended behind)
 *   3π/2 = mid-swing (knee flexes to clear ground)
 */
function sampleLeg(a: number, walk: number, run: number, out: LegPose) {
  // Walk: near-straight heel strike, soft loading-response bend, tall mid-stance, crisp swing clearance.
  const wHip = -0.52 * Math.cos(a) + 0.04 * Math.sin(2 * a);
  const wKnee = 0.05 + 0.19 * bump(a, 0.55, 0.48) + 0.94 * bump(a, 4.35, 0.72);
  const wAnkle = -0.16 * bump(a, 0.05, 0.48) + 0.32 * bump(a, 3.05, 0.52) - 0.08 * bump(a, 4.65, 0.6);
  const wToe = -0.36 * bump(a, 2.95, 0.45);

  // Run: natural, grounded jog/run stride (moderate split, soft stance absorption, crisp heel lift).
  const rHip = -0.68 * Math.cos(a - 0.08) - 0.06;
  const rKnee = 0.12 + 0.32 * bump(a, 0.8, 0.5) + 1.22 * bump(a, 4.2, 0.72);
  const rAnkle = -0.08 * bump(a, 0.05, 0.4) - 0.16 * bump(a, 0.9, 0.45) + 0.38 * bump(a, 2.85, 0.5) - 0.08 * bump(a, 4.75, 0.55);
  const rToe = -0.42 * bump(a, 2.75, 0.45);

  out.hip = wHip * walk + rHip * run;
  out.knee = wKnee * walk + rKnee * run;
  out.ankle = wAnkle * walk + rAnkle * run;
  out.toe = wToe * walk + rToe * run;
}

/** Turn a bone by a world-space rotation and refresh its (and its children's) world matrices. */
function rotateWorld(bone: THREE.Object3D, q: THREE.Quaternion) {
  bone.parent!.getWorldQuaternion(qParent);
  bone.getWorldQuaternion(qBone);
  bone.quaternion.copy(qParent.invert().multiply(qBone.premultiply(q)));
  bone.updateMatrixWorld(true);
}

/**
 * Two-bone IK in world space: bend upper/lower so `end` reaches `target` (or points at it, if
 * out of reach), with the middle joint bending toward `pole`.
 */
function reach(upper: Joint | undefined, lower: Joint | undefined, end: Joint | undefined, target: THREE.Vector3, pole: THREE.Vector3) {
  if (!upper || !lower || !end) return;
  upper.bone.getWorldPosition(A);
  lower.bone.getWorldPosition(B);
  end.bone.getWorldPosition(C);
  const l1 = A.distanceTo(B);
  const l2 = B.distanceTo(C);
  D.subVectors(target, A);
  const d = THREE.MathUtils.clamp(D.length(), Math.abs(l1 - l2) + 1e-4, (l1 + l2) * 0.999);
  D.normalize();
  N.subVectors(pole, A);
  N.addScaledVector(D, -N.dot(D)).normalize();
  const cosA = THREE.MathUtils.clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  E.copy(A).addScaledVector(D, cosA * l1).addScaledVector(N, Math.sqrt(1 - cosA * cosA) * l1);
  rotateWorld(upper.bone, qIK.setFromUnitVectors(U.subVectors(B, A).normalize(), V.subVectors(E, A).normalize()));
  lower.bone.getWorldPosition(B);
  end.bone.getWorldPosition(C);
  T.copy(A).addScaledVector(D, d);
  rotateWorld(lower.bone, qIK.setFromUnitVectors(U.subVectors(C, B).normalize(), V.subVectors(T, B).normalize()));
}

/** Apply rotations about body axes on top of a joint's rest pose (right-to-left in body space). */
function pose(j: Joint | undefined, rots: [THREE.Vector3, number][]) {
  if (!j) return;
  j.bone.quaternion.copy(j.rest);
  for (const [axis, angle] of rots) {
    if (angle === 0) continue;
    tmpV.copy(axis).applyQuaternion(j.inv);
    j.bone.quaternion.multiply(tmpQ.setFromAxisAngle(tmpV, angle));
  }
}

export function Avatar({ motion }: { motion: React.RefObject<Motion> }) {
  const gltf = useGLTF(AVATAR_URL);

  const rig = useMemo(() => {
    const model = cloneSkinned(gltf.scene);
    model.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(model);
    const scale = TARGET_HEIGHT / (box.max.y - box.min.y);

    const joints: Record<string, Joint> = {};
    const want = [
      "Hips", "Spine", "Spine1", "Spine2", "Neck", "Head",
      "LeftShoulder", "RightShoulder",
      "LeftUpLeg", "LeftLeg", "LeftFoot", "RightUpLeg", "RightLeg", "RightFoot",
      "LeftArm", "LeftForeArm", "RightArm", "RightForeArm",
      "LeftHand", "RightHand", "LeftToeBase", "RightToeBase",
    ];
    const rootInv = new THREE.Quaternion();
    model.getWorldQuaternion(rootInv).invert();
    model.traverse((o) => {
      const obj = o as THREE.Mesh;
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        obj.frustumCulled = false; // skinned bounds don't follow the animated pose
      }
      if (!(o as THREE.Bone).isBone) return;
      const base = o.name.replace(/_\d+$/, "");
      if (!want.includes(base) || joints[base]) return;
      const world = new THREE.Quaternion();
      o.getWorldQuaternion(world);
      const modelSpace = rootInv.clone().multiply(world);
      joints[base] = { bone: o as THREE.Bone, rest: o.quaternion.clone(), inv: modelSpace.invert() };
    });
    // Rest positions in the avatar's own (scaled, feet-at-origin) space, for fitting it to the bike.
    const local = (j: Joint | undefined) =>
      j ? j.bone.getWorldPosition(new THREE.Vector3()).sub(new THREE.Vector3(0, box.min.y, 0)).multiplyScalar(scale) : new THREE.Vector3();
    const hips = local(joints.Hips);
    const footLen = local(joints.LeftFoot).distanceTo(local(joints.LeftToeBase));
    return { model, scale, footY: box.min.y, joints, hips, footLen };
  }, [gltf.scene]);

  const phase = useRef(0);
  const blend = useRef({ walk: 0, run: 0, air: 0, rise: 0 });
  const holder = useRef<THREE.Group>(null);

  useFrame((state, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    const m = motion.current;
    const speed = m?.speed ?? 0;
    const sprinting = m?.sprinting ?? false;
    const grounded = m?.grounded ?? true;
    const vy = m?.vy ?? 0;
    const J = rig.joints;

    if (m?.riding && holder.current) {
      const h = holder.current;
      // Torso leaned over the bars, head up to look ahead; limbs start from a seated pose so
      // the IK below bends them the natural way.
      pose(J.Hips, []);
      pose(J.Spine, [[AX, 0.42]]);
      pose(J.Spine1, []);
      pose(J.Spine2, [[AX, 0.08]]);
      pose(J.Neck, []);
      pose(J.Head, [[AX, -0.5]]);
      pose(J.LeftShoulder, []);
      pose(J.RightShoulder, []);
      pose(J.LeftUpLeg, [[AX, -1.1]]);
      pose(J.RightUpLeg, [[AX, -1.1]]);
      pose(J.LeftLeg, [[AX, 1.3]]);
      pose(J.RightLeg, [[AX, 1.3]]);
      pose(J.LeftArm, [[AZ, -0.9], [AX, -0.9]]);
      pose(J.RightArm, [[AZ, 0.9], [AX, -0.9]]);
      pose(J.LeftForeArm, [[AX, -0.3]]);
      pose(J.RightForeArm, [[AX, -0.3]]);
      pose(J.LeftFoot, []);
      pose(J.RightFoot, []);
      pose(J.LeftToeBase, []);
      pose(J.RightToeBase, []);

      // Bike-local points -> this avatar's space (its feet origin sits at BIKE_RIG.seat).
      const R = BIKE_RIG;
      const toLocal = (out: THREE.Vector3, x: number, y: number, z: number) => out.set(x, y - R.seat.y, z - R.seat.z);
      // Hip joint just above the saddle top, a little ahead of its centre.
      toLocal(P, 0, R.saddle.y + 0.09, R.saddle.z + 0.04);
      h.position.set(0, P.y - rig.hips.y, P.z - rig.hips.z);
      h.updateWorldMatrix(true, true);

      // Hands: wrists just behind and above the grips; elbows out and down.
      for (const side of [1, -1]) {
        const [arm, fore, hand] = side > 0 ? [J.LeftArm, J.LeftForeArm, J.LeftHand] : [J.RightArm, J.RightForeArm, J.RightHand];
        h.localToWorld(toLocal(target, side * (R.grip.x - 0.02), R.grip.y + 0.03, R.grip.z - 0.05));
        h.localToWorld(toLocal(pole, side * (R.grip.x + 0.5), R.grip.y - 0.4, R.grip.z - 0.6));
        reach(arm, fore, hand, target, pole);
      }
      // Feet: ball of the foot on the pedal, ankle behind and above it; knees forward.
      // Pedals: the +X one is at the rear when the crank angle is 0; they turn about +X.
      const a = m.crank;
      const L = R.crank.length;
      for (const side of [1, -1]) {
        const [up, leg, foot] = side > 0 ? [J.LeftUpLeg, J.LeftLeg, J.LeftFoot] : [J.RightUpLeg, J.RightLeg, J.RightFoot];
        const py = R.crank.y + side * L * Math.sin(a);
        const pz = R.crank.z - side * L * Math.cos(a);
        h.localToWorld(toLocal(target, side * R.pedalX, py + 0.06, pz - rig.footLen * 0.85));
        h.localToWorld(toLocal(pole, side * 0.15, R.saddle.y + 0.3, R.saddle.z + 1.5));
        reach(up, leg, foot, target, pole);
      }
      return;
    }

    // Smooth idle / walk / run / air weights.
    const moveTarget = speed > 0.15 ? THREE.MathUtils.clamp(speed / 3.4, 0, 1) : 0;
    const runTarget =
      moveTarget > 0.1 && (sprinting || speed > 5.4)
        ? THREE.MathUtils.clamp((speed - 4.4) / 3.0, 0, 1)
        : 0;
    const walkTarget = moveTarget * (1 - runTarget);
    const b = blend.current;
    const kMove = 1 - Math.exp(-dt * 11);
    const kAir = 1 - Math.exp(-dt * 12);
    b.walk += (walkTarget - b.walk) * kMove;
    b.run += (runTarget - b.run) * kMove;
    b.air += ((grounded ? 0 : 1) - b.air) * kAir;
    b.rise += ((vy > 0.4 ? 1 : 0) - b.rise) * (1 - Math.exp(-dt * 10));

    const walk = b.walk;
    const run = b.run;
    const move = walk + run;
    const air = b.air;
    const ground = 1 - air;
    const rise = b.rise;
    const t = state.clock.elapsedTime;

    // Cadence matched to WALK (4.2 m/s, ~1.45 cycles/s) and RUN (8.5 m/s, ~1.88 cycles/s).
    if (move > 0.01 && grounded) {
      const omega = THREE.MathUtils.lerp(9.1, 11.8, run / Math.max(0.01, move));
      phase.current = (phase.current + dt * omega * Math.max(0.35, move)) % TAU;
    }

    const p = phase.current;
    const cp = Math.cos(p);
    const sp = Math.sin(p);

    // ----- Legs -----
    sampleLeg(p, walk, run, leftLegOut);
    sampleLeg(p + Math.PI, walk, run, rightLegOut);

    // Jump pose: rising tucks the lead knee; falling drops both legs to brace for landing.
    const airLHip = THREE.MathUtils.lerp(-0.28, -0.78, rise);
    const airRHip = THREE.MathUtils.lerp(-0.12, 0.28, rise);
    const airLKnee = THREE.MathUtils.lerp(0.45, 1.35, rise);
    const airRKnee = THREE.MathUtils.lerp(0.32, 0.65, rise);
    const airAnkle = THREE.MathUtils.lerp(0.22, 0.35, rise);

    pose(J.LeftUpLeg, [[AX, leftLegOut.hip * ground + airLHip * air]]);
    pose(J.RightUpLeg, [[AX, rightLegOut.hip * ground + airRHip * air]]);
    pose(J.LeftLeg, [[AX, leftLegOut.knee * ground + airLKnee * air]]);
    pose(J.RightLeg, [[AX, rightLegOut.knee * ground + airRKnee * air]]);
    pose(J.LeftFoot, [[AX, leftLegOut.ankle * ground + airAnkle * air]]);
    pose(J.RightFoot, [[AX, rightLegOut.ankle * ground + airAnkle * air]]);
    pose(J.LeftToeBase, [[AX, leftLegOut.toe * ground]]);
    pose(J.RightToeBase, [[AX, rightLegOut.toe * ground]]);

    // ----- Arms -----
    // Arms swing opposite the legs: at p = 0 left leg is forward (-cos), left arm is back (+cos).
    const idleWeight = Math.max(0, 1 - move) * ground;
    const breathe = Math.sin(t * 1.7) * 0.018 * (0.4 + 0.6 * idleWeight);
    const idleSway = Math.sin(t * 0.85) * 0.015 * idleWeight;

    const armAmp = 0.44 * walk + 0.72 * run;
    const armBias = -0.06 * run;
    const lSwing = (cp * armAmp + armBias) * ground + (-0.45 * rise - 0.15 * (1 - rise)) * air;
    const rSwing = (-cp * armAmp + armBias) * ground + (-0.15 * rise - 0.25 * (1 - rise)) * air;

    // Drop arms straight down from the A-pose first (right-to-left in pose()), then swing in ±Z.
    const armDrop = THREE.MathUtils.lerp(0.46, 0.56, run) - breathe - (0.38 * rise + 0.52 * (1 - rise)) * air;
    const lArmIn = (0.12 * run * Math.max(0, -cp) + 0.04 * walk * Math.max(0, -cp)) * ground;
    const rArmIn = (0.12 * run * Math.max(0, cp) + 0.04 * walk * Math.max(0, cp)) * ground;

    pose(J.LeftArm, [[AY, -lArmIn], [AX, lSwing + idleSway], [AZ, -armDrop]]);
    pose(J.RightArm, [[AY, rArmIn], [AX, rSwing - idleSway], [AZ, armDrop]]);

    // Elbows bend gently on forward swing when walking, and naturally (~45-65 deg) when running.
    const lElbowWalk = 0.16 + 0.36 * Math.max(0, -cp);
    const rElbowWalk = 0.16 + 0.36 * Math.max(0, cp);
    const lElbowRun = 0.78 + 0.34 * Math.max(0, -cp);
    const rElbowRun = 0.78 + 0.34 * Math.max(0, cp);
    const elbowIdle = 0.14;
    const elbowAir = THREE.MathUtils.lerp(0.45, 0.85, rise);
    const lElbow = (elbowIdle * (1 - move) + lElbowWalk * walk + lElbowRun * run) * ground + elbowAir * air;
    const rElbow = (elbowIdle * (1 - move) + rElbowWalk * walk + rElbowRun * run) * ground + elbowAir * air;

    pose(J.LeftForeArm, [[AX, -lElbow]]);
    pose(J.RightForeArm, [[AX, -rElbow]]);

    // Subtle shoulder lift/counter-roll during run and breathing.
    pose(J.LeftShoulder, [[AZ, breathe * 0.6 + 0.025 * run * (-cp) * ground]]);
    pose(J.RightShoulder, [[AZ, -breathe * 0.6 - 0.025 * run * cp * ground]]);

    // ----- Hips, Spine & Head -----
    const hipYaw = -(0.08 * walk + 0.12 * run) * cp * ground;
    const hipRoll = (0.028 * walk + 0.042 * run) * sp * ground + idleSway * 0.4;
    pose(J.Hips, [[AY, hipYaw], [AZ, hipRoll]]);

    // Distribute forward lean and counter-twist smoothly across Spine, Spine1, Spine2.
    const lean = (0.05 * walk + 0.17 * run) * ground + THREE.MathUtils.lerp(0.06, 0.16, rise) * air;
    const twist = (0.09 * walk + 0.16 * run) * cp * ground;
    pose(J.Spine, [[AY, twist * 0.45], [AX, lean * 0.45]]);
    pose(J.Spine1, [[AY, twist * 0.3], [AX, lean * 0.3]]);
    pose(J.Spine2, [[AY, twist * 0.25], [AX, lean * 0.25 + breathe]]);

    // Keep head level and looking forward against the spine lean and twist.
    pose(J.Neck, [[AX, -lean * 0.32], [AY, -twist * 0.25]]);
    pose(J.Head, [[AX, -lean * 0.48], [AY, -twist * 0.35 - idleSway * 0.5]]);

    // Vertical hip bob:
    //   Walk = inverted pendulum (highest at mid-stance p = π/2, 3π/2; lowest at heel strike 0, π).
    //   Run  = grounded spring-mass bounce (dips on mid-stance compression, stays near ground at peak).
    if (holder.current) {
      const bobWalk = -0.02 + 0.032 * (0.5 - 0.5 * Math.cos(2 * p));
      const bobRun = -0.048 + 0.052 * (0.5 - 0.5 * Math.cos(2 * (p - 0.8)));
      const bob = (bobWalk * walk + bobRun * run) * ground;
      holder.current.position.set(0, bob, 0);
    }
  });

  return (
    <group ref={holder}>
      <group scale={rig.scale} position={[0, -rig.footY * rig.scale, 0]}>
        <primitive object={rig.model} />
      </group>
    </group>
  );
}

useGLTF.preload(AVATAR_URL);
