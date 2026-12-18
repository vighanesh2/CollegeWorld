"use client";

import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { disposeAudio, updateAudio, type DrivingKind } from "@/lib/game/audio";
import { pointInPolygon, type Campus, type XZ } from "@/lib/game/campus-data";
import { input } from "@/lib/game/input";
import { vehicleRegistry } from "@/lib/game/vehicles";
import { live, useGame } from "@/lib/store/game-store";
import { lawnTest } from "./Grass";

const TREE_RADIUS_SQ = 28 * 28;
const TREE_SATURATION = 10;
const TREE_INTERVAL = 0.35;
const LAWN_INTERVAL = 0.2;
const URBAN_SOFT_AREAS = new Set(["grass", "wood", "pitch"]);

function makeUrbanGrassTest(campus: Campus): (x: number, z: number) => boolean {
  const polys: { pts: XZ[]; x0: number; x1: number; z0: number; z1: number }[] = [];
  for (const a of campus.areas) {
    if (!URBAN_SOFT_AREAS.has(a.kind) || a.pts.length < 3) continue;
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (const [x, z] of a.pts) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    polys.push({ pts: a.pts, x0, x1, z0, z1 });
  }
  return (x: number, z: number) =>
    polys.some((p) => x >= p.x0 && x <= p.x1 && z >= p.z0 && z <= p.z1 && pointInPolygon(x, z, p.pts));
}

type SampleState = {
  treeTimer: number;
  treeDensity: number;
  lawnTimer: number;
  onGrass: boolean;
  lawnFn: ((x: number, z: number) => boolean) | null;
};

export function AudioSystem({ campus }: { campus: Campus }) {
  const treeXZ = useMemo(() => {
    const out = new Float32Array(campus.trees.length * 2);
    for (let i = 0; i < campus.trees.length; i++) {
      out[i * 2] = campus.trees[i][0];
      out[i * 2 + 1] = campus.trees[i][1];
    }
    return out;
  }, [campus.trees]);

  const sampleRef = useRef<SampleState>({
    treeTimer: 0,
    treeDensity: 0,
    lawnTimer: 0,
    onGrass: false,
    lawnFn: null,
  });

  useEffect(() => {
    const st = sampleRef.current;
    st.lawnFn = null;
    st.lawnTimer = 0;
    st.treeTimer = 0;
    st.onGrass = false;
  }, [campus]);

  useEffect(() => () => disposeAudio(), []);

  useFrame((_, rawDt) => {
    const dt = Math.min(Math.max(rawDt, 0), 0.1);
    const g = useGame.getState();
    const st = sampleRef.current;

    let drivingKind: DrivingKind = "none";
    let signedSpeed = live.speed;
    if (g.driving) {
      const handle = vehicleRegistry.get(g.driving);
      if (handle) {
        drivingKind = handle.spec.kind;
        signedSpeed = handle.speed;
      } else {
        const spec = g.vehicles.find((v) => v.id === g.driving);
        if (spec) drivingKind = spec.kind;
      }
    }

    const px = live.hasPos ? live.x : campus.spawn.x;
    const pz = live.hasPos ? live.z : campus.spawn.z;

    if (g.started && !g.paused) {
      st.treeTimer -= dt;
      if (st.treeTimer <= 0) {
        st.treeTimer = TREE_INTERVAL;
        let count = 0;
        for (let i = 0; i < treeXZ.length; i += 2) {
          const dx = treeXZ[i] - px;
          const dz = treeXZ[i + 1] - pz;
          if (dx * dx + dz * dz <= TREE_RADIUS_SQ) {
            count++;
            if (count >= TREE_SATURATION) break;
          }
        }
        st.treeDensity = count / TREE_SATURATION;
      }

      if (drivingKind === "none" && live.speed > 0.2) {
        st.lawnTimer -= dt;
        if (st.lawnTimer <= 0) {
          st.lawnTimer = LAWN_INTERVAL;
          if (!st.lawnFn) {
            st.lawnFn = campus.theme === "urban" ? makeUrbanGrassTest(campus) : lawnTest(campus);
          }
          st.onGrass = st.lawnFn(px, pz);
        }
      }
    }

    let throttle = false;
    let braking = false;
    if (drivingKind === "bike") {
      throttle = input.forward && !input.jump && signedSpeed >= -0.1;
      braking = input.jump || (input.back && signedSpeed > 0.5) || (input.forward && signedSpeed < -0.5);
    } else if (drivingKind === "car") {
      throttle = !input.jump && ((input.forward && signedSpeed >= -0.5) || (input.back && signedSpeed <= 0.5));
      braking = input.jump || (input.back && signedSpeed > 0.5) || (input.forward && signedSpeed < -0.5);
    }

    updateAudio({
      dt,
      active: g.started,
      paused: g.paused,
      muted: g.muted,
      volume: g.volume,
      speed: Math.abs(signedSpeed),
      sprinting: input.sprint && drivingKind === "none",
      drivingKind,
      throttle,
      braking,
      treeDensity: st.treeDensity,
      nightFactor: live.nightFactor,
      onGrass: st.onGrass,
      urban: campus.theme === "urban" ? 1 : 0,
    });
  });

  return null;
}
