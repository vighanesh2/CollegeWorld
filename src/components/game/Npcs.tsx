"use client";

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { pointInPolygon, type Campus, type XZ } from "@/lib/game/campus-data";
import { isMobilePlay } from "@/lib/game/perf";

/**
 * Cheap procedural crowds. Walkers are instanced; event and pie scenes are a handful of
 * simple meshes. No colliders, so people do not block roads or sidewalks.
 */

const SHIRTS = ["#c4452d", "#2f5f9a", "#e0b23a", "#2f6d4f", "#6b3f78", "#d7d2c8", "#1f2933", "#b85c38"];
const PANTS = ["#243044", "#3a3f48", "#5c4636", "#1d3a32", "#4a5562"];
const SKINS = ["#f1c7a8", "#d7a07a", "#b97a52", "#8d5a3c", "#6b422c", "#efd0b4"];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _hide = new THREE.Vector3(0, 0, 0);
const _color = new THREE.Color();

type Route = { pts: XZ[]; cum: number[]; len: number };
type Walker = {
  route: Route;
  s: number;
  dir: 1 | -1;
  speed: number;
  phase: number;
  shirt: string;
  pants: string;
  skin: string;
};

function hash(x: number, z: number) {
  const v = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return v - Math.floor(v);
}

function inBuilding(campus: Campus, x: number, z: number, pad = 0.6) {
  for (const b of campus.buildings) {
    const dx = x - b.obb.x;
    const dz = z - b.obb.z;
    const reach = Math.hypot(b.obb.length, b.obb.width) * 0.5 + 1.5 + pad;
    if (dx * dx + dz * dz > reach * reach) continue;
    if (b.pts.length >= 3 && pointInPolygon(x, z, b.pts)) return true;
  }
  return false;
}

function nearCampus(campus: Campus, x: number, z: number, r: number) {
  for (const b of campus.buildings) {
    if (!b.isCampus && campus.theme === "urban") continue;
    if (Math.hypot(x - b.obb.x, z - b.obb.z) < r) return true;
  }
  if (campus.theme !== "urban") {
    return pointInPolygon(x, z, campus.campus) || Math.hypot(x - campus.spawn.x, z - campus.spawn.z) < r;
  }
  return Math.hypot(x - campus.spawn.x, z - campus.spawn.z) < r;
}

function polyline(pts: XZ[]): Route | null {
  if (pts.length < 2) return null;
  const cum = [0];
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    cum.push(len);
  }
  if (len < 16) return null;
  return { pts, cum, len };
}

function sampleRoute(route: Route, s: number) {
  const d = ((s % route.len) + route.len) % route.len;
  let i = 1;
  while (i < route.cum.length - 1 && route.cum[i] < d) i++;
  const a = route.pts[i - 1];
  const b = route.pts[i];
  const span = route.cum[i] - route.cum[i - 1] || 1;
  const t = (d - route.cum[i - 1]) / span;
  const x = a[0] + (b[0] - a[0]) * t;
  const z = a[1] + (b[1] - a[1]) * t;
  const ux = (b[0] - a[0]) / span;
  const uz = (b[1] - a[1]) / span;
  return { x, z, ux, uz };
}

function offsetPolyline(pts: XZ[], dist: number): XZ[] {
  const out: XZ[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz) || 1;
    out.push([pts[i][0] + (-dz / len) * dist, pts[i][1] + (dx / len) * dist]);
  }
  return out;
}

function collectRoutes(campus: Campus, kind: "campus" | "city"): Route[] {
  const routes: Route[] = [];
  const urban = campus.theme === "urban";

  for (const road of campus.roads) {
    if (road.pts.length < 2) continue;
    if (kind === "campus" && road.kind === "foot") {
      const mid = road.pts[Math.floor(road.pts.length / 2)];
      if (!nearCampus(campus, mid[0], mid[1], urban ? 90 : 220)) continue;
      const route = polyline(road.pts);
      if (route) routes.push(route);
    }
    if (road.kind !== "road" || road.w < 6) continue;
    const mid = road.pts[Math.floor(road.pts.length / 2)];
    const campusSide = nearCampus(campus, mid[0], mid[1], urban ? 110 : 260);
    if (kind === "campus" && !campusSide) continue;
    if (kind === "city" && campusSide && Math.hypot(mid[0] - campus.spawn.x, mid[1] - campus.spawn.z) < 40) continue;
    if (kind === "city" && !urban) continue;
    const side = road.w * 0.5 + 1.45;
    for (const dist of [side, -side]) {
      const pts = offsetPolyline(road.pts, dist).filter(([x, z]) => !inBuilding(campus, x, z));
      const route = polyline(pts);
      if (route) routes.push(route);
    }
  }
  return routes;
}

function routeNear(route: Route, x: number, z: number, r: number) {
  const mid = route.pts[Math.floor(route.pts.length / 2)];
  return Math.hypot(mid[0] - x, mid[1] - z) < r;
}

function makeWalkers(campus: Campus, routes: Route[], count: number, seed: number): Walker[] {
  const walkers: Walker[] = [];
  if (routes.length === 0) return walkers;
  const nearby = routes.filter((route) => routeNear(route, campus.spawn.x, campus.spawn.z, campus.theme === "urban" ? 90 : 120));
  const pool = nearby.length >= 3 ? nearby : routes;
  for (let i = 0; i < count; i++) {
    const route = pool[Math.floor(hash(i + seed, seed * 0.3) * pool.length) % pool.length];
    const s = hash(i * 1.7, seed) * route.len;
    const at = sampleRoute(route, s);
    if (inBuilding(campus, at.x, at.z)) continue;
    walkers.push({
      route,
      s,
      dir: hash(i, seed + 4) < 0.5 ? 1 : -1,
      speed: 1.15 + hash(seed, i) * 0.55,
      phase: hash(i, seed + 9) * Math.PI * 2,
      shirt: SHIRTS[(i + seed) % SHIRTS.length],
      pants: PANTS[(i + seed * 2) % PANTS.length],
      skin: SKINS[(i + seed) % SKINS.length],
    });
  }
  return walkers;
}

function Walkers({ campus, walkers }: { campus: Campus; walkers: Walker[] }) {
  const torso = useRef<THREE.InstancedMesh>(null);
  const head = useRef<THREE.InstancedMesh>(null);
  const legL = useRef<THREE.InstancedMesh>(null);
  const legR = useRef<THREE.InstancedMesh>(null);
  const armL = useRef<THREE.InstancedMesh>(null);
  const armR = useRef<THREE.InstancedMesh>(null);
  const n = Math.max(1, walkers.length);
  const liveWalkers = useRef<Walker[]>([]);
  useEffect(() => {
    liveWalkers.current = walkers.map((w) => ({ ...w }));
  }, [walkers]);

  const geoms = useMemo(
    () => ({
      torso: new THREE.BoxGeometry(0.34, 0.5, 0.2),
      head: new THREE.SphereGeometry(0.125, 8, 6),
      leg: new THREE.BoxGeometry(0.11, 0.68, 0.12),
      arm: new THREE.BoxGeometry(0.09, 0.5, 0.1),
    }),
    [],
  );
  const mats = useMemo(
    () => ({
      shirt: new THREE.MeshLambertMaterial({ color: "#ffffff" }),
      skin: new THREE.MeshLambertMaterial({ color: "#ffffff" }),
      pants: new THREE.MeshLambertMaterial({ color: "#ffffff" }),
    }),
    [],
  );

  useLayoutEffect(() => {
    const meshes = [torso.current, head.current, legL.current, legR.current, armL.current, armR.current];
    walkers.forEach((w, i) => {
      torso.current?.setColorAt(i, _color.set(w.shirt));
      head.current?.setColorAt(i, _color.set(w.skin));
      legL.current?.setColorAt(i, _color.set(w.pants));
      legR.current?.setColorAt(i, _color.set(w.pants));
      armL.current?.setColorAt(i, _color.set(w.shirt));
      armR.current?.setColorAt(i, _color.set(w.shirt));
    });
    for (const mesh of meshes) {
      if (mesh?.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }, [walkers]);

  useFrame((state, dt) => {
    const people = liveWalkers.current;
    if (people.length === 0) return;
    const cam = state.camera.position;
    const step = Math.min(dt, 0.05);
    for (let i = 0; i < people.length; i++) {
      const w = people[i];
      w.s += w.dir * w.speed * step;
      if (w.s > w.route.len) {
        w.s = w.route.len;
        w.dir = -1;
      } else if (w.s < 0) {
        w.s = 0;
        w.dir = 1;
      }
      const at = sampleRoute(w.route, w.s);
      const far = Math.hypot(at.x - cam.x, at.z - cam.z) > 170 || inBuilding(campus, at.x, at.z, 0.2);
      const y = campus.heightAt(at.x, at.z);
      const yaw = Math.atan2(at.ux * w.dir, at.uz * w.dir);
      const swing = far ? 0 : Math.sin(state.clock.elapsedTime * 7.2 + w.phase) * 0.55;
      const bob = far ? 0 : Math.abs(Math.sin(state.clock.elapsedTime * 7.2 + w.phase)) * 0.03;

      const place = (mesh: THREE.InstancedMesh | null, lx: number, ly: number, lz: number, pitch: number) => {
        if (!mesh) return;
        if (far) {
          _m.compose(_p.set(0, -40, 0), _q.identity(), _hide);
        } else {
          _e.set(pitch, yaw, 0);
          _q.setFromEuler(_e);
          const c = Math.cos(yaw);
          const s = Math.sin(yaw);
          _p.set(at.x + lx * c + lz * s, y + ly + bob, at.z - lx * s + lz * c);
          _m.compose(_p, _q, _s);
        }
        mesh.setMatrixAt(i, _m);
      };

      place(torso.current, 0, 1.02, 0, 0);
      place(head.current, 0, 1.42, 0.02, 0);
      place(legL.current, -0.09, 0.36, 0, swing);
      place(legR.current, 0.09, 0.36, 0, -swing);
      place(armL.current, -0.24, 1.02, 0, -swing * 0.8);
      place(armR.current, 0.24, 1.02, 0, swing * 0.8);
    }
    for (const mesh of [torso.current, head.current, legL.current, legR.current, armL.current, armR.current]) {
      if (mesh) mesh.instanceMatrix.needsUpdate = true;
    }
  });

  if (walkers.length === 0) return null;
  return (
    <group>
      <instancedMesh ref={torso} args={[geoms.torso, mats.shirt, n]} frustumCulled={false} />
      <instancedMesh ref={head} args={[geoms.head, mats.skin, n]} frustumCulled={false} />
      <instancedMesh ref={legL} args={[geoms.leg, mats.pants, n]} frustumCulled={false} />
      <instancedMesh ref={legR} args={[geoms.leg, mats.pants, n]} frustumCulled={false} />
      <instancedMesh ref={armL} args={[geoms.arm, mats.shirt, n]} frustumCulled={false} />
      <instancedMesh ref={armR} args={[geoms.arm, mats.shirt, n]} frustumCulled={false} />
    </group>
  );
}

function Mouth({ kind }: { kind: "smile" | "open" | "oh" | "laugh" }) {
  if (kind === "smile") {
    return (
      <mesh position={[0, -0.03, 0.11]} rotation={[0.4, 0, 0]}>
        <torusGeometry args={[0.035, 0.008, 4, 8, Math.PI]} />
        <meshLambertMaterial color="#5a2a28" />
      </mesh>
    );
  }
  const r = kind === "oh" ? 0.028 : kind === "laugh" ? 0.032 : 0.04;
  return (
    <mesh position={[0, -0.035, 0.112]}>
      <sphereGeometry args={[r, 6, 5]} />
      <meshLambertMaterial color="#3a1c1c" />
    </mesh>
  );
}

function Eyes({ wide }: { wide?: boolean }) {
  const s = wide ? 0.022 : 0.016;
  return (
    <group>
      <mesh position={[-0.04, 0.02, 0.11]}>
        <sphereGeometry args={[s, 6, 4]} />
        <meshLambertMaterial color="#1a1410" />
      </mesh>
      <mesh position={[0.04, 0.02, 0.11]}>
        <sphereGeometry args={[s, 6, 4]} />
        <meshLambertMaterial color="#1a1410" />
      </mesh>
    </group>
  );
}

function StandingPerson({
  shirt,
  pants,
  skin,
  mouth,
  shout,
}: {
  shirt: string;
  pants: string;
  skin: string;
  mouth: "smile" | "open" | "oh" | "laugh";
  shout?: boolean;
}) {
  return (
    <group>
      <mesh position={[0, 1.02, 0]}>
        <boxGeometry args={[0.36, 0.52, 0.22]} />
        <meshLambertMaterial color={shirt} />
      </mesh>
      <mesh position={[0, 1.42, 0.02]}>
        <sphereGeometry args={[0.13, 8, 6]} />
        <meshLambertMaterial color={skin} />
      </mesh>
      <Eyes wide={mouth === "oh" || mouth === "open"} />
      <group position={[0, 1.42, 0.02]}>
        <Mouth kind={mouth} />
      </group>
      <mesh position={[-0.09, 0.36, 0]}>
        <boxGeometry args={[0.12, 0.7, 0.13]} />
        <meshLambertMaterial color={pants} />
      </mesh>
      <mesh position={[0.09, 0.36, 0]}>
        <boxGeometry args={[0.12, 0.7, 0.13]} />
        <meshLambertMaterial color={pants} />
      </mesh>
      <mesh position={[-0.28, shout ? 1.42 : 1.05, 0]} rotation={shout ? [0, 0, 2.55] : [0.15, 0, 0.15]}>
        <boxGeometry args={[0.09, 0.52, 0.1]} />
        <meshLambertMaterial color={shirt} />
      </mesh>
      <mesh position={[0.28, shout ? 1.42 : 1.05, 0]} rotation={shout ? [0, 0, -2.55] : [0.15, 0, -0.15]}>
        <boxGeometry args={[0.09, 0.52, 0.1]} />
        <meshLambertMaterial color={shirt} />
      </mesh>
    </group>
  );
}

function EventBooth({
  campus,
  x,
  z,
  yaw,
}: {
  campus: Campus;
  x: number;
  z: number;
  yaw: number;
}) {
  const y = campus.heightAt(x, z);
  const bounce = useRef<THREE.Group>(null);
  useFrame((state) => {
    if (!bounce.current) return;
    bounce.current.position.y = Math.abs(Math.sin(state.clock.elapsedTime * 5.5)) * 0.06;
  });
  return (
    <group position={[x, y, z]} rotation={[0, yaw, 0]}>
      <mesh position={[0, 0.42, 0]}>
        <boxGeometry args={[1.7, 0.06, 0.7]} />
        <meshLambertMaterial color="#c4a574" />
      </mesh>
      <mesh position={[-0.72, 0.2, 0.26]}>
        <boxGeometry args={[0.06, 0.4, 0.06]} />
        <meshLambertMaterial color="#6d5438" />
      </mesh>
      <mesh position={[0.72, 0.2, 0.26]}>
        <boxGeometry args={[0.06, 0.4, 0.06]} />
        <meshLambertMaterial color="#6d5438" />
      </mesh>
      <mesh position={[-0.72, 0.2, -0.26]}>
        <boxGeometry args={[0.06, 0.4, 0.06]} />
        <meshLambertMaterial color="#6d5438" />
      </mesh>
      <mesh position={[0.72, 0.2, -0.26]}>
        <boxGeometry args={[0.06, 0.4, 0.06]} />
        <meshLambertMaterial color="#6d5438" />
      </mesh>
      <mesh position={[0, 0.5, 0]}>
        <boxGeometry args={[0.42, 0.08, 0.28]} />
        <meshLambertMaterial color="#d9dde2" />
      </mesh>
      <group ref={bounce} position={[0, 0, 0.85]}>
        <group position={[-0.7, 0, 0]}>
          <StandingPerson shirt="#c4452d" pants="#243044" skin="#f1c7a8" mouth="open" shout />
        </group>
        <group position={[0.15, 0, 0.1]}>
          <StandingPerson shirt="#2f5f9a" pants="#3a3f48" skin="#b97a52" mouth="laugh" shout />
        </group>
        <group position={[0.85, 0, -0.05]}>
          <StandingPerson shirt="#e0b23a" pants="#1d3a32" skin="#8d5a3c" mouth="open" shout />
        </group>
      </group>
      <group position={[-1.5, 0, 1.5]} rotation={[0, 0.4, 0]}>
        <StandingPerson shirt="#6b3f78" pants="#4a5562" skin="#d7a07a" mouth="smile" />
      </group>
      <group position={[1.55, 0, 1.35]} rotation={[0, -0.5, 0]}>
        <StandingPerson shirt="#2f6d4f" pants="#5c4636" skin="#efd0b4" mouth="oh" />
      </group>
    </group>
  );
}

function Chair() {
  return (
    <group>
      <mesh position={[0, 0.46, 0]}>
        <boxGeometry args={[0.52, 0.07, 0.5]} />
        <meshLambertMaterial color="#c4a06a" />
      </mesh>
      <mesh position={[0, 0.82, -0.22]}>
        <boxGeometry args={[0.52, 0.62, 0.07]} />
        <meshLambertMaterial color="#c4a06a" />
      </mesh>
      {(
        [
          [-0.18, 0.18],
          [0.18, 0.18],
          [-0.18, -0.18],
          [0.18, -0.18],
        ] as const
      ).map(([x, z]) => (
        <mesh key={`${x}-${z}`} position={[x, 0.22, z]}>
          <boxGeometry args={[0.06, 0.44, 0.06]} />
          <meshLambertMaterial color="#6a4a2c" />
        </mesh>
      ))}
    </group>
  );
}

/** Seated student getting a pie in the face, with classmates watching, in front of Guiliano. */
function PieScene({ campus }: { campus: Campus }) {
  const root = useRef<THREE.Group>(null);
  const thrower = useRef<THREE.Group>(null);
  const pie = useRef<THREE.Group>(null);
  const splat = useRef<THREE.Group>(null);
  const victimHead = useRef<THREE.Group>(null);
  const arm = useRef<THREE.Group>(null);
  const y = campus.heightAt(17.1, 4.2);

  useFrame((state) => {
    const t = state.clock.elapsedTime % 8;
    const wind = THREE.MathUtils.clamp((t - 0.3) / 1.0, 0, 1);
    const hit = t > 1.55 && t < 6.4;
    const recover = THREE.MathUtils.clamp((t - 6.4) / 1.2, 0, 1);
    if (thrower.current) thrower.current.position.x = 1.15 - wind * 0.28 + recover * 0.28;
    if (arm.current) arm.current.rotation.x = -0.4 - wind * 1.1 + (hit ? 0.2 : 0);
    if (pie.current) {
      const held = t < 1.4;
      pie.current.visible = held || (t >= 1.4 && t < 1.7);
      if (held) {
        pie.current.position.set(0.95 - wind * 0.2, 1.22, 0.55);
      } else {
        const k = THREE.MathUtils.clamp((t - 1.4) / 0.25, 0, 1);
        pie.current.position.set(0.7 - k * 0.62, 1.22 + k * 0.12, 0.42 - k * 0.28);
      }
    }
    if (splat.current) splat.current.visible = hit;
    if (victimHead.current) {
      victimHead.current.rotation.x = hit ? -0.35 : 0;
      victimHead.current.rotation.z = hit ? Math.sin(state.clock.elapsedTime * 9) * 0.08 : 0;
    }
  });

  return (
    <group ref={root} position={[17.1, y, 4.2]} rotation={[0, Math.PI / 2, 0]} scale={1.2}>
      <Chair />
      <group position={[0, 0.02, 0.02]}>
        <mesh position={[0, 0.62, 0.02]}>
          <boxGeometry args={[0.34, 0.28, 0.22]} />
          <meshLambertMaterial color="#2f5f9a" />
        </mesh>
        <mesh position={[0, 0.48, 0.22]} rotation={[1.15, 0, 0]}>
          <boxGeometry args={[0.3, 0.12, 0.36]} />
          <meshLambertMaterial color="#243044" />
        </mesh>
        <mesh position={[-0.1, 0.28, 0.38]}>
          <boxGeometry args={[0.11, 0.42, 0.12]} />
          <meshLambertMaterial color="#243044" />
        </mesh>
        <mesh position={[0.1, 0.28, 0.38]}>
          <boxGeometry args={[0.11, 0.42, 0.12]} />
          <meshLambertMaterial color="#243044" />
        </mesh>
        <mesh position={[0, 0.9, 0.02]}>
          <boxGeometry args={[0.36, 0.42, 0.22]} />
          <meshLambertMaterial color="#2f5f9a" />
        </mesh>
        <group ref={victimHead} position={[0, 1.28, 0.04]}>
          <mesh>
            <sphereGeometry args={[0.13, 8, 6]} />
            <meshLambertMaterial color="#d7a07a" />
          </mesh>
          <Eyes wide />
          <Mouth kind="oh" />
          <group ref={splat}>
            <mesh position={[0, -0.01, 0.12]}>
              <sphereGeometry args={[0.145, 8, 6]} />
              <meshLambertMaterial color="#f7f3ea" />
            </mesh>
            <mesh position={[-0.07, 0.05, 0.1]}>
              <sphereGeometry args={[0.06, 6, 4]} />
              <meshLambertMaterial color="#f3e7b0" />
            </mesh>
            <mesh position={[0.06, -0.06, 0.09]}>
              <sphereGeometry args={[0.055, 6, 4]} />
              <meshLambertMaterial color="#efe0a4" />
            </mesh>
            <mesh position={[0.02, -0.18, 0.04]}>
              <sphereGeometry args={[0.045, 6, 4]} />
              <meshLambertMaterial color="#f7f3ea" />
            </mesh>
          </group>
        </group>
        <mesh position={[-0.24, 0.78, 0.08]} rotation={[0.4, 0, 0.3]}>
          <boxGeometry args={[0.09, 0.42, 0.1]} />
          <meshLambertMaterial color="#2f5f9a" />
        </mesh>
        <mesh position={[0.24, 0.78, 0.08]} rotation={[0.4, 0, -0.3]}>
          <boxGeometry args={[0.09, 0.42, 0.1]} />
          <meshLambertMaterial color="#2f5f9a" />
        </mesh>
      </group>

      <group ref={thrower} position={[1.15, 0, 0.72]} rotation={[0, -Math.PI / 2, 0]}>
        <StandingPerson shirt="#c4452d" pants="#3a3f48" skin="#f1c7a8" mouth="laugh" />
        <group ref={arm} position={[0.26, 1.22, 0.05]}>
          <mesh position={[0, -0.22, 0]}>
            <boxGeometry args={[0.09, 0.48, 0.1]} />
            <meshLambertMaterial color="#c4452d" />
          </mesh>
        </group>
      </group>

      <group ref={pie}>
        <mesh rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.17, 0.15, 0.05, 10]} />
          <meshLambertMaterial color="#c9b48a" />
        </mesh>
        <mesh position={[0, 0.025, 0]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.14, 0.14, 0.035, 10]} />
          <meshLambertMaterial color="#f3e6b0" />
        </mesh>
      </group>

      <group position={[-1.35, 0, -0.15]} rotation={[0, 0.9, 0]}>
        <StandingPerson shirt="#e0b23a" pants="#1d3a32" skin="#8d5a3c" mouth="laugh" />
      </group>
      <group position={[1.45, 0, -0.35]} rotation={[0, -1.1, 0]}>
        <StandingPerson shirt="#6b3f78" pants="#5c4636" skin="#b97a52" mouth="oh" />
      </group>
      <group position={[-1.2, 0, 1.15]} rotation={[0, 2.2, 0]}>
        <StandingPerson shirt="#2f6d4f" pants="#4a5562" skin="#efd0b4" mouth="open" />
      </group>
      <group position={[0.15, 0, -1.25]} rotation={[0, 0.15, 0]}>
        <StandingPerson shirt="#b85c38" pants="#243044" skin="#6b422c" mouth="laugh" />
      </group>
    </group>
  );
}

export function Npcs({ campus }: { campus: Campus }) {
  const campusWalkers = useMemo(() => {
    const routes = collectRoutes(campus, "campus");
    const mobile = isMobilePlay();
    const count = campus.theme === "urban" ? (mobile ? 10 : 18) : mobile ? 14 : 28;
    return makeWalkers(campus, routes, count, 3);
  }, [campus]);
  const cityWalkers = useMemo(() => {
    if (campus.theme !== "urban") return [];
    return makeWalkers(campus, collectRoutes(campus, "city"), isMobilePlay() ? 8 : 16, 11);
  }, [campus]);

  const booth =
    campus.theme === "urban"
      ? { x: 16.3, z: 18.4, yaw: -Math.PI / 2 }
      : { x: 422, z: -274, yaw: 0.4 };

  return (
    <group>
      <Walkers campus={campus} walkers={campusWalkers} />
      <Walkers campus={campus} walkers={cityWalkers} />
      <EventBooth campus={campus} x={booth.x} z={booth.z} yaw={booth.yaw} />
      {campus.theme === "urban" && <PieScene campus={campus} />}
    </group>
  );
}
