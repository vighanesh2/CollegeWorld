"use client";

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { RigidBody, TrimeshCollider } from "@react-three/rapier";
import type { BuildingData, BuildingKind, Campus } from "@/lib/game/campus-data";
import { brickTexture } from "@/lib/game/textures";
import { applyLookToMaterial } from "@/lib/game/look-uniforms";
import { AcademicQuadProps, AnnaRubin, Salten, Schure, Theobald } from "./buildings/AcademicQuad";
import { Ferentinos, RecreationHall, Sac } from "./buildings/CoreEast";
import {
  EducationHall,
  FoleyHall,
  GerryHouse,
  SculptureStudio,
  StablesCottage,
  StyledEstateHouse,
  isStyledEstate,
} from "./buildings/EstatesAndSouth";
import { Briic, Riland, Rockefeller, Serota } from "./buildings/MedicalQuad";
import { ColumbusCircle } from "./buildings/ColumbusCircle";
import { ManhattanCity } from "./buildings/ManhattanCity";
import { ManhattanLandmarks } from "./buildings/ManhattanLandmarks";
import { ManhattanStorefronts } from "./buildings/ManhattanStorefronts";

const DARK_WINDOW = "#1f2a33";
const WALL_TINTS = ["#ffffff", "#f3e4dc", "#e9ded6", "#fff3ea"];
const HOUSE_WALLS = ["#eee8dc", "#e6dccb", "#f3f1ea", "#d9cdb8"];
const ROOFS = ["#4a4d52", "#5b4f48", "#3f4a55"];

/** Footprint extruded from its lowest ground point to `top`. Groups: 0 = roof cap, 1 = walls. */
function extrude(b: BuildingData) {
  const shape = new THREE.Shape(b.pts.map(([x, z]) => new THREE.Vector2(x, -z)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: Math.max(0.1, b.top - b.base), bevelEnabled: false });
  g.rotateX(-Math.PI / 2);
  g.translate(0, b.base, 0);
  return g;
}

function trimesh(g: THREE.BufferGeometry) {
  const pos = g.getAttribute("position").array as Float32Array;
  const idx = new Uint32Array(pos.length / 3);
  for (let i = 0; i < idx.length; i++) idx[i] = i;
  return { vertices: new Float32Array(pos), indices: idx };
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

/** Only generic unstyled buildings receive procedural fallback window instances. */
function isGenericKind(kind: BuildingKind) {
  return kind === "default" || kind === "house";
}

function windowMatrices(campus: Campus, buildings: BuildingData[]) {
  const out: THREE.Matrix4[] = [];
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const one = new THREE.Vector3(1, 1, 1);
  for (const b of buildings) {
    if (!isGenericKind(b.kind)) continue;
    const pts = b.pts;
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x1, z1] = pts[i];
      const [x2, z2] = pts[(i + 1) % pts.length];
      a += x1 * z2 - x2 * z1;
    }
    const sign = a > 0 ? 1 : -1;
    const floorH = 3.8;
    const spacing = b.kind === "house" ? 3.2 : 3.4;
    for (let i = 0; i < pts.length; i++) {
      const [x1, z1] = pts[i];
      const [x2, z2] = pts[(i + 1) % pts.length];
      const len = Math.hypot(x2 - x1, z2 - z1);
      if (len < 4) continue;
      const ux = (x2 - x1) / len;
      const uz = (z2 - z1) / len;
      const nx = uz * sign;
      const nz = -ux * sign;
      q.setFromAxisAngle(up, Math.atan2(nx, nz));
      const n = Math.floor((len - 1.5) / spacing);
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) * (len / n);
        const px = x1 + ux * t + nx * 0.06;
        const pz = z1 + uz * t + nz * 0.06;
        const ground = campus.heightAt(px, pz);
        for (let y = ground + 1.7; y < b.top - 1.6; y += floorH) {
          out.push(new THREE.Matrix4().compose(new THREE.Vector3(px, y, pz), q, one));
        }
      }
    }
  }
  return out;
}

function WindowInstances({ campus, buildings }: { campus: Campus; buildings: BuildingData[] }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const mats = useMemo(() => windowMatrices(campus, buildings), [campus, buildings]);
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m || mats.length === 0) return;
    mats.forEach((mat, i) => m.setMatrixAt(i, mat));
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
  }, [mats]);
  if (mats.length === 0) return null;
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, mats.length]}>
      <planeGeometry args={[1.25, 1.6]} />
      <meshStandardMaterial color={DARK_WINDOW} roughness={0.25} metalness={0.3} />
    </instancedMesh>
  );
}

/** Gable roof along the footprint's oriented bounding box (generic unnamed houses/sheds). */
function GableRoof({ b, color }: { b: BuildingData; color: string }) {
  const o = b.obb;
  const geom = useMemo(() => {
    const rise = Math.min(6, o.width * 0.38);
    const s = new THREE.Shape([
      new THREE.Vector2(-o.width / 2 - 0.5, 0),
      new THREE.Vector2(o.width / 2 + 0.5, 0),
      new THREE.Vector2(0, rise),
    ]);
    const g = new THREE.ExtrudeGeometry(s, { depth: o.length + 1, bevelEnabled: false });
    g.translate(0, 0, -(o.length + 1) / 2);
    return g;
  }, [o.width, o.length]);
  useEffect(() => () => geom.dispose(), [geom]);
  return (
    <mesh
      geometry={geom}
      position={[o.x, b.top, o.z]}
      rotation={[0, -o.angle + Math.PI / 2, 0]}
      castShadow
      receiveShadow
    >
      <meshStandardMaterial color={color} roughness={0.9} />
    </mesh>
  );
}

function renderCustomBuilding(b: BuildingData, campus: Campus) {
  switch (b.kind) {
    case "rubin":
      return <AnnaRubin key={b.id} b={b} campus={campus} />;
    case "theobald":
      return <Theobald key={b.id} b={b} campus={campus} />;
    case "schure":
      return <Schure key={b.id} b={b} campus={campus} />;
    case "salten":
      return <Salten key={b.id} b={b} campus={campus} />;
    case "ferentinos":
      return <Ferentinos key={b.id} b={b} campus={campus} />;
    case "sac":
      return <Sac key={b.id} b={b} campus={campus} />;
    case "recreation":
      return <RecreationHall key={b.id} b={b} campus={campus} />;
    case "riland":
      return <Riland key={b.id} b={b} campus={campus} />;
    case "serota":
      return <Serota key={b.id} b={b} campus={campus} />;
    case "rockefeller":
      return <Rockefeller key={b.id} b={b} campus={campus} />;
    case "briic":
      return <Briic key={b.id} b={b} campus={campus} />;
    case "education":
      return <EducationHall key={b.id} b={b} campus={campus} />;
    case "foley":
      return <FoleyHall key={b.id} b={b} campus={campus} />;
    case "sculpture":
      return <SculptureStudio key={b.id} b={b} campus={campus} />;
    case "stables_cottage":
      return <StablesCottage key={b.id} b={b} campus={campus} />;
    case "gerry":
      return <GerryHouse key={b.id} b={b} campus={campus} />;
    default:
      if (isStyledEstate(b.kind)) {
        return <StyledEstateHouse key={b.id} b={b} campus={campus} />;
      }
      return null;
  }
}

export function Buildings({ campus, shadows = true }: { campus: Campus; shadows?: boolean }) {
  if (campus.theme === "urban") {
    return (
      <group>
        <ManhattanCity campus={campus} shadows={shadows} />
        <ManhattanLandmarks campus={campus} />
        <ColumbusCircle campus={campus} shadows={shadows} />
        <ManhattanStorefronts campus={campus} shadows={shadows} />
      </group>
    );
  }
  return <SuburbanBuildings campus={campus} />;
}

function SuburbanBuildings({ campus }: { campus: Campus }) {
  const { parts, brick } = useMemo(() => {
    const brick = brickTexture().clone();
    brick.repeat.set(0.5, 0.5);
    brick.needsUpdate = true;
    const parts = campus.buildings.map((b) => {
      const g = extrude(b);
      const h = hash(b.id);
      let wall: THREE.MeshStandardMaterial;
      if (b.kind === "mansion") {
        // Red brick (reference photo); trim, roof and windows come from <Mansion>.
        wall = new THREE.MeshStandardMaterial({ map: brick, color: "#f4e4dc", roughness: 0.92 });
      } else if (b.kind === "house") {
        wall = new THREE.MeshStandardMaterial({ color: HOUSE_WALLS[Math.floor(h * 4)], roughness: 0.92 });
      } else {
        wall = new THREE.MeshStandardMaterial({ map: brick, color: WALL_TINTS[Math.floor(h * 4)], roughness: 0.92 });
      }
      applyLookToMaterial(wall, { bounce: 1.0, gradMinY: -2, gradMaxY: 14, gradDark: 0.14 });
      const roof = applyLookToMaterial(new THREE.MeshStandardMaterial({ color: "#8d8a84", roughness: 0.95 }), { bounce: 0.2 });
      return { b, g, mats: [roof, wall], col: trimesh(g), roofColor: ROOFS[Math.floor(h * 3)] };
    });
    return { parts, brick };
  }, [campus]);

  useEffect(() => {
    return () => {
      for (const { g, mats } of parts) {
        g.dispose();
        for (const m of mats) m.dispose();
      }
      brick.dispose();
    };
  }, [parts, brick]);

  const generic = useMemo(() => campus.buildings.filter((b) => isGenericKind(b.kind)), [campus]);

  return (
    <group>
      {parts.map(({ b, g, mats, roofColor }) => {
        const custom = renderCustomBuilding(b, campus);
        if (custom) return custom;
        return (
          <group key={b.id}>
            <mesh geometry={g} material={mats} castShadow receiveShadow />
            {b.kind === "house" && <GableRoof b={b} color={roofColor} />}
          </group>
        );
      })}
      <AcademicQuadProps campus={campus} />
      <WindowInstances campus={campus} buildings={generic} />
      <RigidBody type="fixed" colliders={false}>
        {parts.map(({ b, col }) => (
          <TrimeshCollider key={b.id} args={[col.vertices, col.indices]} />
        ))}
      </RigidBody>
    </group>
  );
}
