"use client";

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import type { Campus } from "@/lib/game/campus-data";
import { CAR_MODELS, useCarLodModels, useCarModels } from "@/lib/game/car-models";
import { applyDistanceFade, fadeBand } from "@/lib/game/lod-fade";
import { StaticShapes, type StaticShape } from "@/lib/game/static-colliders";
import { live, useGame } from "@/lib/store/game-store";

/**
 * Parked cars in OSM parking lots (placement is generated, see docs/ACCURACY.md).
 * Near the camera: the user-supplied car models (baked by scripts/prepare_props.mjs).
 * Beyond: ~300-triangle versions of the same models, baked by the same script. The two
 * dissolve into each other across a band on the GPU (lib/game/lod-fade.ts): no visible swap.
 */
const NEAR_R = 70;
const BAND_W = 15;
const MAX_NEAR = 160; // full models drawn at once
const REFRESH_DIST = 4;
const CAR_BAND = fadeBand(NEAR_R - BAND_W, NEAR_R);

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _one = new THREE.Vector3(1, 1, 1);
const _v = new THREE.Vector3();
const _cand: number[] = [];
const _d2: number[] = [];
const _counts: number[] = [];

function applyCarCounts(meshes: THREE.InstancedMesh[][], counts: number[]) {
  for (let k = 0; k < meshes.length; k++) {
    const count = counts[k];
    for (const mesh of meshes[k]) {
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
}

const hash = (x: number, z: number) => {
  const v = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return v - Math.floor(v);
};

/**
 * Equal numbers of each model: order the cars by a position hash (a stable shuffle) and deal
 * models round-robin, so the mix looks random but every model gets the same share.
 */
function assignModels(cars: [number, number, ...number[]][]) {
  const order = cars.map((_, i) => i).sort((i, j) => hash(cars[i][0], cars[i][1]) - hash(cars[j][0], cars[j][1]));
  const out = new Array<number>(cars.length);
  order.forEach((carIdx, k) => (out[carIdx] = k % CAR_MODELS.length));
  return out;
}

export type ParkedCar = { x: number; y: number; z: number; ry: number; model: number };

/** Parked cars, published for the player's "press F to drive" lookup (read-only outside). */
export const parked: { cars: ParkedCar[] } = { cars: [] };

export function ParkedCars({ campus, shadows }: { campus: Campus; shadows: boolean }) {
  const flat = useCarModels();
  const takenList = useGame((s) => s.takenCars);
  const taken = useMemo(() => new Set(takenList), [takenList]);

  const cars = useMemo<ParkedCar[]>(() => {
    const models = assignModels(campus.cars);
    return campus.cars.map(([x, z, facing], i) => ({
        x,
        z,
        y: campus.heightAt(x, z),
        // local +Z (the model's long axis) along the stall direction (cos f, sin f);
        // in suburban lots flip half nose-in/nose-out, on urban streets keep curb direction.
        ry: Math.PI / 2 - facing + (campus.theme !== "urban" && hash(z, x) < 0.5 ? Math.PI : 0),
        model: models[i],
      }));
  }, [campus]);
  useEffect(() => {
    parked.cars = cars;
    return () => {
      if (parked.cars === cars) parked.cars = [];
    };
  }, [cars]);

  const shapes = useMemo<StaticShape[]>(
    () =>
      cars.flatMap((c, i) => {
        if (taken.has(i)) return [];
        const s = flat[c.model].size;
        return [{ type: "box" as const, x: c.x, y: c.y + s.y / 2, z: c.z, hx: s.x / 2, hy: s.y / 2, hz: s.z / 2, rotY: c.ry }];
      }),
    [cars, flat, taken],
  );

  /* ---------- far: low-detail versions of the same models, static ---------- */
  const lods = useCarLodModels();
  const farParts = useMemo(
    () =>
      lods.map((f) =>
        f.parts.map((p) => {
          const material = (p.material as THREE.Material).clone();
          applyDistanceFade(material, CAR_BAND, "far");
          return { geometry: p.geometry, material };
        }),
      ),
    [lods],
  );
  useEffect(
    () => () => {
      for (const parts of farParts) for (const p of parts) p.material.dispose();
    },
    [farParts],
  );
  const farMats = useMemo(() => {
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const one = new THREE.Vector3(1, 1, 1);
    const byModel: THREE.Matrix4[][] = CAR_MODELS.map(() => []);
    cars.forEach((c, i) => {
      if (taken.has(i)) return;
      byModel[c.model].push(new THREE.Matrix4().compose(new THREE.Vector3(c.x, c.y, c.z), q.setFromAxisAngle(up, c.ry), one));
    });
    return byModel;
  }, [cars, taken]);
  const farGroup = useRef<THREE.Group>(null);
  useLayoutEffect(() => {
    const g = farGroup.current;
    if (!g) return;
    for (const child of g.children) {
      const mesh = child as THREE.InstancedMesh;
      const mats = farMats[mesh.userData.model as number];
      mesh.count = mats.length;
      mats.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.instanceMatrix.needsUpdate = true;
    }
  }, [farMats, farParts]);

  /* ---------- near: full models (created in an effect, updated imperatively) ---------- */
  const nearGroup = useMemo(() => new THREE.Group(), []);
  const state = useRef({ lx: Infinity, lz: Infinity, dist: -1, maxNear: -1, meshes: [] as THREE.InstancedMesh[][] });

  useEffect(() => {
    const meshes = flat.map((f) =>
      f.parts.map((p) => {
        // Own copy: the driven car shares these models and must never dissolve.
        const material = (p.material as THREE.Material).clone();
        applyDistanceFade(material, CAR_BAND, "near");
        const m = new THREE.InstancedMesh(p.geometry, material, MAX_NEAR);
        m.count = 0;
        m.frustumCulled = false;
        m.castShadow = shadows;
        m.receiveShadow = true;
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        nearGroup.add(m);
        return m;
      }),
    );
    const st = state.current;
    st.meshes = meshes;
    st.lx = Infinity;
    return () => {
      for (const list of meshes)
        for (const m of list) {
          nearGroup.remove(m);
          (m.material as THREE.Material).dispose();
          m.dispose();
        }
      st.meshes = [];
    };
  }, [flat, nearGroup, shadows]);

  useEffect(() => {
    state.current.lx = Infinity; // a car was taken: redo the near set
  }, [taken]);

  useFrame(({ camera }) => {
    const st = state.current;
    if (st.meshes.length === 0) return;
    const nearR = Math.min(NEAR_R, live.carDetailDist);
    const maxNear = live.perfTier === 0 ? Math.min(MAX_NEAR, 60) : live.perfTier === 1 ? Math.min(MAX_NEAR, 110) : MAX_NEAR;
    const cx = camera.position.x;
    const cz = camera.position.z;
    if (nearR === st.dist && maxNear === st.maxNear && Math.hypot(cx - st.lx, cz - st.lz) < REFRESH_DIST) return;
    st.lx = cx;
    st.lz = cz;
    st.dist = nearR;
    st.maxNear = maxNear;

    // Every car that can be inside the handover band before the next refresh gets a full
    // model; the GPU decides per pixel whether the model or the low-detail version shows.
    const R = nearR + REFRESH_DIST + 2;
    const R2 = R * R;
    _cand.length = 0;
    for (let i = 0; i < cars.length; i++) {
      const dx = cars[i].x - cx;
      const dz = cars[i].z - cz;
      const d = dx * dx + dz * dz;
      if (d < R2 && !taken.has(i)) {
        _cand.push(i);
        _d2[i] = d;
      }
    }
    _cand.sort((a, b) => _d2[a] - _d2[b]);
    const chosenCount = Math.min(_cand.length, maxNear);
    // Dense lots: if the cap cut the set short, pull the band in so no car falls between the two.
    if (_cand.length > maxNear && chosenCount > 0) {
      const edge = Math.sqrt(_d2[_cand[chosenCount - 1]]) - REFRESH_DIST - 1;
      CAR_BAND.uFadeB.value = Math.max(12, Math.min(nearR, edge));
    } else CAR_BAND.uFadeB.value = nearR;
    CAR_BAND.uFadeA.value = Math.max(0, CAR_BAND.uFadeB.value - BAND_W);

    _counts.length = flat.length;
    _counts.fill(0);
    for (let idx = 0; idx < chosenCount; idx++) {
      const car = cars[_cand[idx]];
      _m.compose(_v.set(car.x, car.y, car.z), _q.setFromAxisAngle(_up, car.ry), _one);
      const k = _counts[car.model]++;
      for (const mesh of st.meshes[car.model]) mesh.setMatrixAt(k, _m);
    }
    applyCarCounts(st.meshes, _counts);
  });

  return (
    <group>
      <primitive object={nearGroup} />
      <group ref={farGroup}>
        {farParts.flatMap((parts, model) =>
          parts.map((p, j) => (
            <instancedMesh
              key={`${model}-${j}`}
              args={[p.geometry, p.material, Math.max(1, cars.length)]}
              userData={{ model }}
              frustumCulled={false}
              receiveShadow
            />
          )),
        )}
      </group>
      <StaticShapes shapes={shapes} />
    </group>
  );
}
