"use client";

import { useEffect, useMemo, useRef, type RefObject } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import type { Campus } from "@/lib/game/campus-data";
import { StaticShapes, type StaticShape } from "@/lib/game/static-colliders";
import { live } from "@/lib/store/game-store";

/**
 * Mayfest street fair on West 61st Street, in front of the Guiliano Center.
 * The block is closed to traffic with barricades and rope on all four sides.
 */

const BROADWAY = { x: 26.3, z: -12.6 };
const WEST_END = { x: -26.8, z: -41.3 };
const ROAD_HALF = 3.1;

const DX = WEST_END.x - BROADWAY.x;
const DZ = WEST_END.z - BROADWAY.z;
const FULL_LEN = Math.hypot(DX, DZ);
const UX = DX / FULL_LEN;
const UZ = DZ / FULL_LEN;
/** Left side when looking west along 61st: the Guiliano sidewalk. */
const GX = UZ;
const GZ = -UX;

const EAST_INSET = 8.2;
const WEST_INSET = 5;
export const MAYFEST_EAST = {
  x: BROADWAY.x + UX * EAST_INSET,
  z: BROADWAY.z + UZ * EAST_INSET,
};
export const MAYFEST_WEST = {
  x: WEST_END.x - UX * WEST_INSET,
  z: WEST_END.z - UZ * WEST_INSET,
};
const FEST_LEN = FULL_LEN - EAST_INSET - WEST_INSET;
const YAW = Math.atan2(UX, UZ);

export function inMayfestStreet(x: number, z: number, pad = 1.4) {
  const dx = x - MAYFEST_EAST.x;
  const dz = z - MAYFEST_EAST.z;
  const along = dx * UX + dz * UZ;
  const side = dx * GX + dz * GZ;
  return along > -pad && along < FEST_LEN + pad && Math.abs(side) < ROAD_HALF + pad;
}

function at(s: number, side: number) {
  return {
    x: MAYFEST_EAST.x + UX * s + GX * side,
    z: MAYFEST_EAST.z + UZ * s + GZ * side,
  };
}

function Person({
  shirt,
  pants,
  skin,
  arms = "down",
}: {
  shirt: string;
  pants: string;
  skin: string;
  arms?: "down" | "up" | "out";
}) {
  const armRot: [number, number, number] =
    arms === "up" ? [0, 0, 2.5] : arms === "out" ? [0, 0, 1.2] : [0.15, 0, 0.12];
  const armRotR: [number, number, number] =
    arms === "up" ? [0, 0, -2.5] : arms === "out" ? [0, 0, -1.2] : [0.15, 0, -0.12];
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
      <mesh position={[-0.09, 0.36, 0]}>
        <boxGeometry args={[0.12, 0.7, 0.13]} />
        <meshLambertMaterial color={pants} />
      </mesh>
      <mesh position={[0.09, 0.36, 0]}>
        <boxGeometry args={[0.12, 0.7, 0.13]} />
        <meshLambertMaterial color={pants} />
      </mesh>
      <mesh position={[-0.28, arms === "down" ? 1.05 : 1.28, 0]} rotation={armRot}>
        <boxGeometry args={[0.09, 0.5, 0.1]} />
        <meshLambertMaterial color={shirt} />
      </mesh>
      <mesh position={[0.28, arms === "down" ? 1.05 : 1.28, 0]} rotation={armRotR}>
        <boxGeometry args={[0.09, 0.5, 0.1]} />
        <meshLambertMaterial color={shirt} />
      </mesh>
    </group>
  );
}

function RopeRun({
  campus,
  s0,
  s1,
  side,
}: {
  campus: Campus;
  s0: number;
  s1: number;
  side: number;
}) {
  const posts = useMemo(() => {
    const out: { x: number; y: number; z: number }[] = [];
    const span = s1 - s0;
    const n = Math.max(2, Math.round(span / 3.1));
    for (let i = 0; i <= n; i++) {
      const p = at(s0 + (span * i) / n, side);
      out.push({ x: p.x, y: campus.heightAt(p.x, p.z), z: p.z });
    }
    return out;
  }, [campus, s0, s1, side]);

  return (
    <group>
      {posts.map((p, i) => (
        <mesh key={`p-${i}`} position={[p.x, p.y + 0.52, p.z]}>
          <cylinderGeometry args={[0.045, 0.055, 1.04, 6]} />
          <meshLambertMaterial color="#d8dde3" />
        </mesh>
      ))}
      {posts.slice(0, -1).map((p, i) => {
        const q = posts[i + 1];
        const mx = (p.x + q.x) / 2;
        const mz = (p.z + q.z) / 2;
        const my = (p.y + q.y) / 2 + 0.86;
        const len = Math.hypot(q.x - p.x, q.z - p.z);
        const yaw = Math.atan2(q.x - p.x, q.z - p.z);
        return (
          <mesh key={`r-${i}`} position={[mx, my, mz]} rotation={[0, yaw, 0]}>
            <boxGeometry args={[0.035, 0.035, len]} />
            <meshLambertMaterial color="#c45c2a" />
          </mesh>
        );
      })}
    </group>
  );
}

function CrossRope({ campus, s }: { campus: Campus; s: number }) {
  const posts = [-3.3, -1.65, 0, 1.65, 3.3].map((side) => {
    const p = at(s, side);
    return { x: p.x, y: campus.heightAt(p.x, p.z), z: p.z };
  });
  return (
    <group>
      {posts.map((p, i) => (
        <mesh key={`cp-${i}`} position={[p.x, p.y + 0.52, p.z]}>
          <cylinderGeometry args={[0.045, 0.055, 1.04, 6]} />
          <meshLambertMaterial color="#d8dde3" />
        </mesh>
      ))}
      {posts.slice(0, -1).map((p, i) => {
        const q = posts[i + 1];
        const mx = (p.x + q.x) / 2;
        const mz = (p.z + q.z) / 2;
        const my = (p.y + q.y) / 2 + 0.9;
        const len = Math.hypot(q.x - p.x, q.z - p.z);
        const yaw = Math.atan2(q.x - p.x, q.z - p.z);
        return (
          <mesh key={`cr-${i}`} position={[mx, my, mz]} rotation={[0, yaw, 0]}>
            <boxGeometry args={[0.035, 0.035, len]} />
            <meshLambertMaterial color="#c45c2a" />
          </mesh>
        );
      })}
    </group>
  );
}

function Barricade({ campus, s }: { campus: Campus; s: number }) {
  const c = at(s, 0);
  const y = campus.heightAt(c.x, c.z);
  return (
    <group position={[c.x, y, c.z]} rotation={[0, YAW, 0]}>
      {([-2.15, 2.15] as const).map((x) => (
        <mesh key={x} position={[x, 0.48, 0]}>
          <boxGeometry args={[0.1, 0.96, 0.1]} />
          <meshLambertMaterial color="#f2f2f2" />
        </mesh>
      ))}
      <mesh position={[0, 0.78, 0]}>
        <boxGeometry args={[5.5, 0.16, 0.08]} />
        <meshLambertMaterial color="#f08a1a" />
      </mesh>
      <mesh position={[0, 0.42, 0]}>
        <boxGeometry args={[5.5, 0.16, 0.08]} />
        <meshLambertMaterial color="#f4f1ea" />
      </mesh>
      <mesh position={[0, 1.02, 0.02]}>
        <boxGeometry args={[1.7, 0.28, 0.04]} />
        <meshLambertMaterial color="#f4d24a" />
      </mesh>
    </group>
  );
}

function Banner({ campus }: { campus: Campus }) {
  const tex = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = 128;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#1f6feb";
    ctx.fillRect(0, 0, 512, 128);
    ctx.fillStyle = "#ffe27a";
    ctx.fillRect(0, 0, 512, 14);
    ctx.fillRect(0, 114, 512, 14);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 72px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("MAYFEST", 256, 68);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }, []);
  useEffect(() => () => tex.dispose(), [tex]);

  const left = at(2.4, 2.7);
  const right = at(2.4, -2.7);
  const y = (campus.heightAt(left.x, left.z) + campus.heightAt(right.x, right.z)) / 2;
  const mid = at(2.4, 0);

  return (
    <group>
      {[left, right].map((p, i) => (
        <mesh key={i} position={[p.x, campus.heightAt(p.x, p.z) + 1.7, p.z]}>
          <cylinderGeometry args={[0.06, 0.07, 3.4, 6]} />
          <meshLambertMaterial color="#ece7dc" />
        </mesh>
      ))}
      <mesh position={[mid.x, y + 2.85, mid.z]} rotation={[0, YAW + Math.PI, 0]}>
        <planeGeometry args={[5.2, 1.15]} />
        <meshLambertMaterial map={tex} />
      </mesh>
      <mesh position={[mid.x - UX * 0.03, y + 2.85, mid.z - UZ * 0.03]} rotation={[0, YAW, 0]}>
        <planeGeometry args={[5.2, 1.15]} />
        <meshLambertMaterial map={tex} />
      </mesh>
    </group>
  );
}

function IceCreamVan({ campus }: { campus: Campus }) {
  const p = at(8.2, 1.45);
  const y = campus.heightAt(p.x, p.z);
  return (
    <group position={[p.x, y, p.z]} rotation={[0, YAW, 0]}>
      <mesh position={[0, 1.22, -0.25]}>
        <boxGeometry args={[2.3, 1.85, 4.5]} />
        <meshLambertMaterial color="#fff7ee" />
      </mesh>
      <mesh position={[0, 1.05, 2.15]}>
        <boxGeometry args={[2.15, 1.35, 1.15]} />
        <meshLambertMaterial color="#f7c6d4" />
      </mesh>
      <mesh position={[0, 1.55, 2.55]}>
        <boxGeometry args={[1.7, 0.55, 0.08]} />
        <meshLambertMaterial color="#7ec8ea" />
      </mesh>
      <mesh position={[0, 2.22, -0.2]}>
        <boxGeometry args={[2.2, 0.22, 4.4]} />
        <meshLambertMaterial color="#f2a0b8" />
      </mesh>
      <mesh position={[0, 1.55, -2.52]}>
        <boxGeometry args={[2.05, 0.7, 0.08]} />
        <meshLambertMaterial color="#7ec8ea" />
      </mesh>
      {/* Serving window and striped awning face the open street */}
      <mesh position={[-1.17, 1.42, -0.35]}>
        <boxGeometry args={[0.06, 0.95, 1.85]} />
        <meshLambertMaterial color="#9ad7f2" emissive="#9ad7f2" emissiveIntensity={0.35} />
      </mesh>
      <mesh position={[-1.38, 1.98, -0.35]} rotation={[0, 0, 0.35]}>
        <boxGeometry args={[0.55, 0.06, 2.05]} />
        <meshLambertMaterial color="#e85d4c" />
      </mesh>
      <mesh position={[-1.18, 0.78, -0.35]}>
        <boxGeometry args={[0.08, 0.08, 1.9]} />
        <meshLambertMaterial color="#f0c14a" />
      </mesh>
      {/* Cone painted on the street side so the van reads as ice cream */}
      <mesh position={[-1.18, 1.35, 1.15]} rotation={[0, 0, Math.PI]}>
        <coneGeometry args={[0.22, 0.48, 8]} />
        <meshLambertMaterial color="#e0b15a" />
      </mesh>
      <mesh position={[-1.18, 1.68, 1.15]}>
        <sphereGeometry args={[0.18, 8, 6]} />
        <meshLambertMaterial color="#f4a0b8" />
      </mesh>
      {([-0.95, 0.95] as const).map((x) =>
        ([-1.45, 1.55] as const).map((z) => (
          <mesh key={`${x}-${z}`} position={[x, 0.4, z]} rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.4, 0.4, 0.26, 10]} />
            <meshLambertMaterial color="#1c1f24" />
          </mesh>
        )),
      )}
      <mesh position={[0, 2.55, -0.2]}>
        <coneGeometry args={[0.32, 0.62, 8]} />
        <meshLambertMaterial color="#f6d27a" />
      </mesh>
      <mesh position={[0, 2.95, -0.2]}>
        <sphereGeometry args={[0.26, 8, 6]} />
        <meshLambertMaterial color="#f3a0b5" />
      </mesh>
      <mesh position={[0.16, 3.12, -0.2]}>
        <sphereGeometry args={[0.16, 8, 6]} />
        <meshLambertMaterial color="#fff4d2" />
      </mesh>
      <group position={[-1.55, 0, -0.15]} rotation={[0, -Math.PI / 2, 0]}>
        <Person shirt="#f4f1ea" pants="#3a3f48" skin="#d7a07a" />
      </group>
      <group position={[-2.35, 0, 0.7]} rotation={[0, Math.PI / 2, 0]}>
        <Person shirt="#2f5f9a" pants="#243044" skin="#f1c7a8" arms="out" />
      </group>
      <group position={[-2.3, 0, -0.85]} rotation={[0, Math.PI / 2, 0]}>
        <Person shirt="#e0b23a" pants="#1d3a32" skin="#8d5a3c" />
      </group>
    </group>
  );
}

function Goodies({ campus }: { campus: Campus }) {
  const p = at(13.4, -1.7);
  const y = campus.heightAt(p.x, p.z);
  return (
    <group position={[p.x, y, p.z]} rotation={[0, YAW, 0]}>
      <mesh position={[0, 0.46, 0]}>
        <boxGeometry args={[1.7, 0.08, 0.72]} />
        <meshLambertMaterial color="#d7b07a" />
      </mesh>
      {([-0.7, 0.7] as const).map((x) => (
        <mesh key={x} position={[x, 0.22, 0]}>
          <boxGeometry args={[0.08, 0.44, 0.6]} />
          <meshLambertMaterial color="#6d5438" />
        </mesh>
      ))}
      <mesh position={[-0.4, 0.62, 0]}>
        <boxGeometry args={[0.38, 0.24, 0.32]} />
        <meshLambertMaterial color="#e85d4c" />
      </mesh>
      <mesh position={[0.15, 0.6, 0.05]}>
        <boxGeometry args={[0.32, 0.2, 0.28]} />
        <meshLambertMaterial color="#3d8fd1" />
      </mesh>
      <mesh position={[0.52, 0.64, -0.05]}>
        <boxGeometry args={[0.28, 0.28, 0.24]} />
        <meshLambertMaterial color="#f0c14a" />
      </mesh>
      <mesh position={[0, 1.55, -0.28]}>
        <boxGeometry args={[1.8, 0.08, 0.08]} />
        <meshLambertMaterial color="#2f6d4f" />
      </mesh>
      <mesh position={[0, 1.15, -0.28]}>
        <boxGeometry args={[1.55, 0.7, 0.04]} />
        <meshLambertMaterial color="#f4efe4" />
      </mesh>
      <group position={[0.15, 0, 0.85]} rotation={[0, Math.PI, 0]}>
        <Person shirt="#2f6d4f" pants="#243044" skin="#b97a52" arms="out" />
      </group>
      <group position={[-0.55, 0, -0.95]}>
        <Person shirt="#c4452d" pants="#3a3f48" skin="#f1c7a8" />
      </group>
      <group position={[0.6, 0, -1.05]} rotation={[0, 0.3, 0]}>
        <Person shirt="#6b3f78" pants="#5c4636" skin="#efd0b4" arms="out" />
      </group>
    </group>
  );
}

function Photobooth({ campus, flash }: { campus: Campus; flash: RefObject<THREE.Mesh | null> }) {
  const p = at(19.2, 1.55);
  const y = campus.heightAt(p.x, p.z);
  return (
    <group position={[p.x, y, p.z]} rotation={[0, YAW, 0]}>
      <mesh position={[0, 1.15, 0.55]}>
        <boxGeometry args={[2.3, 2.2, 0.08]} />
        <meshLambertMaterial color="#f4d6ea" />
      </mesh>
      <mesh position={[0, 2.28, 0.55]}>
        <boxGeometry args={[2.45, 0.16, 0.12]} />
        <meshLambertMaterial color="#7b3fa0" />
      </mesh>
      {([-1.05, 1.05] as const).map((x) => (
        <mesh key={x} position={[x, 1.15, 0.55]}>
          <boxGeometry args={[0.1, 2.3, 0.1]} />
          <meshLambertMaterial color="#f0b429" />
        </mesh>
      ))}
      <mesh position={[0, 1.2, 0.48]}>
        <circleGeometry args={[0.28, 12]} />
        <meshLambertMaterial color="#ffe27a" />
      </mesh>
      <group position={[-0.4, 0, -0.15]} rotation={[0, Math.PI, 0]}>
        <Person shirt="#e85d8c" pants="#243044" skin="#f1c7a8" arms="up" />
      </group>
      <group position={[0.42, 0, -0.05]} rotation={[0, Math.PI, 0]}>
        <Person shirt="#2f5f9a" pants="#1d3a32" skin="#8d5a3c" arms="out" />
      </group>
      <group position={[0.05, 0, -1.35]}>
        <Person shirt="#1f2933" pants="#3a3f48" skin="#d7a07a" arms="out" />
      </group>
      <mesh position={[0.05, 1.28, -1.05]}>
        <boxGeometry args={[0.16, 0.1, 0.22]} />
        <meshLambertMaterial color="#22262c" />
      </mesh>
      <mesh ref={flash} position={[0.05, 1.55, -0.7]}>
        <sphereGeometry args={[0.08, 6, 4]} />
        <meshLambertMaterial color="#ffffff" emissive="#ffffff" emissiveIntensity={0.2} />
      </mesh>
    </group>
  );
}

function ObstacleCourse({ campus, bounce }: { campus: Campus; bounce: RefObject<THREE.Group | null> }) {
  const p = at(31.5, 0);
  const y = campus.heightAt(p.x, p.z);
  return (
    <group position={[p.x, y, p.z]} rotation={[0, YAW, 0]}>
      <mesh position={[0, 0.08, 0]}>
        <boxGeometry args={[4.6, 0.16, 13.2]} />
        <meshLambertMaterial color="#3aa0e8" />
      </mesh>
      <group ref={bounce}>
        {/* Entrance arch */}
        <mesh position={[-1.5, 1.15, 5.4]}>
          <cylinderGeometry args={[0.28, 0.32, 2.1, 8]} />
          <meshLambertMaterial color="#ff5a3c" />
        </mesh>
        <mesh position={[1.5, 1.15, 5.4]}>
          <cylinderGeometry args={[0.28, 0.32, 2.1, 8]} />
          <meshLambertMaterial color="#ff5a3c" />
        </mesh>
        <mesh position={[0, 2.25, 5.4]} rotation={[0, 0, Math.PI / 2]}>
          <cylinderGeometry args={[0.26, 0.26, 3.2, 8]} />
          <meshLambertMaterial color="#ffd23c" />
        </mesh>
        {/* Bounce pillars */}
        {(
          [
            [-1.3, 2.6, "#7b4dff"],
            [1.2, 1.4, "#2ecc71"],
            [-1.1, 0.1, "#ff7a1a"],
            [1.25, -1.3, "#ff4f9a"],
            [-1.2, -2.7, "#3d8bfd"],
            [1.15, -4.1, "#ffe14a"],
          ] as const
        ).map(([x, z, color]) => (
          <mesh key={`${x}-${z}`} position={[x, 0.85, z]}>
            <cylinderGeometry args={[0.42, 0.48, 1.5, 8]} />
            <meshLambertMaterial color={color} />
          </mesh>
        ))}
        {/* Crawl tunnel */}
        <mesh position={[0, 0.72, -0.6]} rotation={[Math.PI / 2, 0, 0]}>
          <torusGeometry args={[0.7, 0.22, 6, 12, Math.PI]} />
          <meshLambertMaterial color="#ff5a3c" />
        </mesh>
        {/* Slide */}
        <mesh position={[0, 0.7, -5.3]} rotation={[-0.55, 0, 0]}>
          <boxGeometry args={[1.5, 0.16, 2.4]} />
          <meshLambertMaterial color="#ffe14a" />
        </mesh>
        <mesh position={[0, 1.35, -4.3]}>
          <boxGeometry args={[1.7, 1.1, 0.7]} />
          <meshLambertMaterial color="#7b4dff" />
        </mesh>
      </group>
      <group position={[-1.3, 1.45, 2.6]}>
        <Person shirt="#ffffff" pants="#2f5f9a" skin="#f1c7a8" arms="up" />
      </group>
      <group position={[1.15, 1.45, -1.3]} rotation={[0, 0.6, 0]}>
        <Person shirt="#ffe14a" pants="#243044" skin="#8d5a3c" arms="out" />
      </group>
      <group position={[2.5, 0, 4.6]} rotation={[0, -0.8, 0]}>
        <Person shirt="#c4452d" pants="#3a3f48" skin="#d7a07a" />
      </group>
    </group>
  );
}

function Extras({ campus }: { campus: Campus }) {
  const popcorn = at(23.6, -1.65);
  const balloons = at(40.2, 1.4);
  const dj = at(40.4, -1.5);
  const py = campus.heightAt(popcorn.x, popcorn.z);
  const by = campus.heightAt(balloons.x, balloons.z);
  const dy = campus.heightAt(dj.x, dj.z);
  const bulbs = useMemo(() => {
    const out: { x: number; y: number; z: number; c: string }[] = [];
    const colors = ["#ff5a3c", "#ffe14a", "#3d8bfd", "#ff4f9a", "#2ecc71"];
    for (let s = 3; s < FEST_LEN - 2; s += 2.4) {
      for (const side of [-2.55, 2.55]) {
        const p = at(s, side);
        out.push({
          x: p.x,
          y: campus.heightAt(p.x, p.z) + 2.55,
          z: p.z,
          c: colors[Math.abs(Math.round(s + side)) % colors.length],
        });
      }
    }
    return out;
  }, [campus]);

  return (
    <group>
      {bulbs.map((b, i) => (
        <mesh key={i} position={[b.x, b.y, b.z]}>
          <sphereGeometry args={[0.07, 6, 4]} />
          <meshLambertMaterial color={b.c} emissive={b.c} emissiveIntensity={0.55} />
        </mesh>
      ))}

      <group position={[popcorn.x, py, popcorn.z]} rotation={[0, YAW, 0]}>
        <mesh position={[0, 0.7, 0]}>
          <boxGeometry args={[1.15, 1.15, 0.85]} />
          <meshLambertMaterial color="#f4efe4" />
        </mesh>
        <mesh position={[0, 1.4, 0]}>
          <boxGeometry args={[1.25, 0.18, 0.95]} />
          <meshLambertMaterial color="#e23b3b" />
        </mesh>
        <mesh position={[0, 1.7, 0]}>
          <sphereGeometry args={[0.28, 8, 6]} />
          <meshLambertMaterial color="#fff6d8" />
        </mesh>
        <group position={[0, 0, 0.9]} rotation={[0, Math.PI, 0]}>
          <Person shirt="#e23b3b" pants="#243044" skin="#b97a52" />
        </group>
      </group>

      <group position={[balloons.x, by, balloons.z]}>
        {(
          [
            [0, 2.3, 0, "#ff5a3c"],
            [0.35, 2.55, 0.1, "#3d8bfd"],
            [-0.3, 2.45, -0.15, "#ffe14a"],
            [0.1, 2.8, -0.2, "#ff4f9a"],
          ] as const
        ).map(([x, y, z, color], i) => (
          <mesh key={i} position={[x, y, z]}>
            <sphereGeometry args={[0.28, 8, 6]} />
            <meshLambertMaterial color={color} />
          </mesh>
        ))}
        <mesh position={[0, 1.05, 0]}>
          <cylinderGeometry args={[0.03, 0.03, 2.1, 5]} />
          <meshLambertMaterial color="#eeeeee" />
        </mesh>
      </group>

      <group position={[dj.x, dy, dj.z]} rotation={[0, YAW, 0]}>
        <mesh position={[0, 0.5, 0]}>
          <boxGeometry args={[1.5, 0.7, 0.7]} />
          <meshLambertMaterial color="#2a2e36" />
        </mesh>
        <mesh position={[-0.7, 0.85, 0]}>
          <boxGeometry args={[0.28, 0.7, 0.4]} />
          <meshLambertMaterial color="#1a1d22" />
        </mesh>
        <mesh position={[0.7, 0.85, 0]}>
          <boxGeometry args={[0.28, 0.7, 0.4]} />
          <meshLambertMaterial color="#1a1d22" />
        </mesh>
        <group position={[0, 0, 0.85]} rotation={[0, Math.PI, 0]}>
          <Person shirt="#6b3f78" pants="#1f2933" skin="#6b422c" arms="out" />
        </group>
      </group>

      {(
        [
          [5.2, -1.8, "#2f5f9a"],
          [11.2, 1.9, "#c4452d"],
          [17.5, -2.0, "#e0b23a"],
          [27.4, 2.0, "#2f6d4f"],
          [36.2, -1.9, "#b85c38"],
          [44.0, 1.6, "#6b3f78"],
        ] as const
      ).map(([s, side, shirt]) => {
        const p = at(s, side);
        return (
          <group
            key={`${s}-${side}`}
            position={[p.x, campus.heightAt(p.x, p.z), p.z]}
            rotation={[0, YAW + (side > 0 ? 0.4 : -0.4), 0]}
          >
            <Person shirt={shirt} pants="#243044" skin="#d7a07a" />
          </group>
        );
      })}
    </group>
  );
}

export function Mayfest({ campus }: { campus: Campus }) {
  const bounce = useRef<THREE.Group>(null);
  const flash = useRef<THREE.Mesh>(null);
  const fairLight = useRef<THREE.PointLight>(null);
  const lightAt = at(FEST_LEN * 0.48, 0);

  const shapes = useMemo<StaticShape[]>(() => {
    const out: StaticShape[] = [];
    const addBox = (s: number, side: number, hx: number, hy: number, hz: number) => {
      const p = at(s, side);
      const y = campus.heightAt(p.x, p.z);
      out.push({ type: "box", x: p.x, y: y + hy, z: p.z, hx, hy, hz, rotY: YAW });
    };
    // Barricades close the roadway; sidewalks stay open so people can walk in.
    addBox(0, 0, 2.7, 0.55, 0.18);
    addBox(FEST_LEN, 0, 2.7, 0.55, 0.18);
    addBox(8.2, 1.45, 1.2, 1.15, 2.7);
    addBox(13.4, -1.7, 0.9, 0.55, 0.42);
    addBox(19.2, 1.55, 1.2, 1.15, 0.4);
    addBox(31.5, 0, 2.3, 0.7, 6.6);
    addBox(23.6, -1.65, 0.6, 0.8, 0.48);
    addBox(40.4, -1.5, 0.8, 0.6, 0.4);
    return out;
  }, [campus]);

  useFrame((state) => {
    const t = state.clock.elapsedTime;
    if (bounce.current) bounce.current.position.y = Math.abs(Math.sin(t * 2.4)) * 0.08;
    if (flash.current) {
      const mat = flash.current.material as THREE.MeshLambertMaterial;
      const on = t % 3.2 > 2.85;
      mat.emissiveIntensity = on ? 2.4 : 0.15;
    }
    if (fairLight.current) fairLight.current.intensity = 0.35 + live.nightFactor * 4.2;
  });

  if (campus.theme !== "urban") return null;

  return (
    <group>
      <StaticShapes shapes={shapes} />
      <pointLight
        ref={fairLight}
        position={[lightAt.x, campus.heightAt(lightAt.x, lightAt.z) + 4.6, lightAt.z]}
        color="#ffe2b0"
        distance={42}
        decay={1.2}
        intensity={0.6}
      />
      <Barricade campus={campus} s={0} />
      <Barricade campus={campus} s={FEST_LEN} />
      <CrossRope campus={campus} s={0.15} />
      <CrossRope campus={campus} s={FEST_LEN - 0.15} />
      <RopeRun campus={campus} s0={0} s1={FEST_LEN} side={ROAD_HALF + 0.25} />
      <RopeRun campus={campus} s0={0} s1={FEST_LEN} side={-(ROAD_HALF + 0.25)} />
      <Banner campus={campus} />
      <IceCreamVan campus={campus} />
      <Goodies campus={campus} />
      <Photobooth campus={campus} flash={flash} />
      <ObstacleCourse campus={campus} bounce={bounce} />
      <Extras campus={campus} />
    </group>
  );
}
