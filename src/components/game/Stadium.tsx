"use client";

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { Campus } from "@/lib/game/campus-data";
import { drapePatch, offset } from "@/lib/game/drape";
import { infieldUV, LACROSSE_GOAL_X, paintField, SOCCER } from "@/lib/game/field-paint";
import { ovalPoint, stadiumLayout, toLocal, toWorld, trackOuter, type StadiumLayout } from "@/lib/game/stadium";
import { StaticShapes, type StaticShape } from "@/lib/game/static-colliders";

/**
 * President's Stadium (reference: public/athletics-football-field.jpg): blue eight-lane 400 m
 * track, painted multi-sport turf infield, soccer and lacrosse goals, and an aluminium grandstand
 * with a press box along one straight. Layout: lib/game/stadium.ts; markings: lib/game/field-paint.ts.
 */
const TRACK_BLUE = "#3E89AB";
const SEG = 48; // samples per straight / bend

export function Stadium({ campus, shadows }: { campus: Campus; shadows: boolean }) {
  const S = useMemo(() => stadiumLayout(campus.areas, campus.roads, campus.buildings), [campus]);
  if (!S) return null;
  return <StadiumScene campus={campus} S={S} shadows={shadows} />;
}

/** Ring (or, with r0 = 0, the filled oval) between two radii, draped on the terrain. */
function ovalBand(campus: Campus, S: StadiumLayout, r0: number, r1: number, nv: number, lift: number, uv?: boolean) {
  return drapePatch(
    campus,
    SEG * 4,
    nv,
    (u, v) => {
      const [X, Y] = ovalPoint(S, u, r0 + (r1 - r0) * v);
      return toWorld(S, X, Y);
    },
    lift,
    uv
      ? (x, z) => {
          const { X, Y } = toLocal(S, x, z);
          return infieldUV(S, X, Y);
        }
      : undefined,
  );
}

/** Goal net in the goal's frame (x away from the goal line, y up, z across): back panel sloping from the crossbar to the ground, plus side triangles. */
function netGeometry(w: number, h: number, back: number) {
  const hw = w / 2;
  const v = [
    0, h, -hw, 0, h, hw, back, 0, hw,
    0, h, -hw, back, 0, hw, back, 0, -hw,
    0, 0, -hw, 0, h, -hw, back, 0, -hw,
    0, 0, hw, back, 0, hw, 0, h, hw,
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

function StadiumScene({ campus, S, shadows }: { campus: Campus; S: StadiumLayout; shadows: boolean }) {
  const ro = trackOuter(S);

  const surfaces = useMemo(() => {
    const lines: THREE.BufferGeometry[] = [];
    for (let k = 0; k <= S.lanes; k++) {
      const r = S.ri + k * S.lane;
      lines.push(ovalBand(campus, S, r - 0.05, r + 0.05, 1, 0.1));
    }
    // Finish line across all lanes at the end of the home straight (in front of the stand).
    const fx = S.straight / 2;
    const side = S.stand.side;
    lines.push(
      drapePatch(campus, 1, 8, (u, v) => toWorld(S, fx - 0.05 + 0.1 * u, side * (S.ri + (ro - S.ri) * v)), 0.1),
    );
    const field = paintField(S);
    return {
      infield: ovalBand(campus, S, 0, S.ri, 14, 0.07, true),
      track: ovalBand(campus, S, S.ri, ro, 3, 0.08),
      lines,
      mats: {
        infield: new THREE.MeshStandardMaterial({ map: field, roughness: 0.95, ...offset(-3) }),
        track: new THREE.MeshStandardMaterial({ color: TRACK_BLUE, roughness: 0.9, ...offset(-3) }),
        line: new THREE.MeshStandardMaterial({ color: "#f2f4f6", roughness: 0.8, ...offset(-5) }),
      },
    };
  }, [campus, S, ro]);
  useEffect(() => {
    return () => {
      surfaces.infield.dispose();
      surfaces.track.dispose();
      for (const g of surfaces.lines) g.dispose();
      surfaces.mats.infield.map?.dispose();
      for (const m of Object.values(surfaces.mats)) m.dispose();
    };
  }, [surfaces]);

  /* Grandstand: stepped rows rising away from the track, walkway and press box at the back. */
  const stand = useMemo(() => {
    const st = S.stand;
    const dir: [number, number] = [S.b[0] * st.side, S.b[1] * st.side];
    const rot = Math.atan2(dir[0], dir[1]);
    const depth = st.rows * st.rowDepth;
    const origin = toWorld(S, 0, st.side * st.y0);
    const corners = [
      [-st.len / 2, 0],
      [st.len / 2, 0],
      [-st.len / 2, depth + 3],
      [st.len / 2, depth + 3],
    ].map(([X, d]) => {
      const [x, z] = toWorld(S, X, st.side * (st.y0 + d));
      return campus.heightAt(x, z);
    });
    const base = Math.min(...corners) - 0.3;
    const lift = Math.max(...corners) - base; // keep the front row clear of higher ground
    const rows = Array.from({ length: st.rows }, (_, k) => ({
      z: k * st.rowDepth + st.rowDepth / 2,
      h: lift + 0.5 + (k + 1) * st.rise,
    }));
    const deckH = lift + 0.5 + st.rows * st.rise;
    const shapes: StaticShape[] = [];
    const local = (lz: number) => [origin[0] + dir[0] * lz, origin[1] + dir[1] * lz] as const;
    for (const r of rows) {
      const [x, z] = local(r.z);
      shapes.push({ type: "box", x, y: base + r.h / 2, z, hx: st.len / 2, hy: r.h / 2, hz: st.rowDepth / 2, rotY: rot });
    }
    const [dx, dz] = local(depth + 1.5);
    shapes.push({ type: "box", x: dx, y: base + deckH / 2, z: dz, hx: st.len / 2, hy: deckH / 2, hz: 1.5, rotY: rot });
    return { origin, rot, base, rows, deckH, depth, len: st.len, shapes };
  }, [campus, S]);

  /* Goals: soccer at both soccer goal lines, lacrosse at the crease centres. Local X, Y. */
  const goals = useMemo(() => {
    const out: { X: number; facing: number; w: number; h: number; d: number; kind: "soccer" | "lax" }[] = [];
    for (const e of [-1, 1]) {
      out.push({ X: e * SOCCER.length / 2, facing: -e, w: 7.32, h: 2.44, d: 2, kind: "soccer" });
      out.push({ X: e * LACROSSE_GOAL_X, facing: -e, w: 1.83, h: 1.83, d: 1.8, kind: "lax" });
    }
    const shapes: StaticShape[] = [];
    for (const g of out) {
      for (const s of [-1, 1]) {
        const [x, z] = toWorld(S, g.X, s * g.w / 2);
        const y = campus.heightAt(x, z);
        shapes.push({ type: "cylinder", x, y: y + g.h / 2, z, halfHeight: g.h / 2, radius: 0.08 });
      }
    }
    const nets = out.map((g) => netGeometry(g.w, g.h, g.facing * -g.d));
    return { out, shapes, nets };
  }, [campus, S]);
  useEffect(() => {
    return () => {
      for (const g of goals.nets) g.dispose();
    };
  }, [goals]);

  const colliders = useMemo(() => [...stand.shapes, ...goals.shapes], [stand, goals]);

  const mats = useMemo(
    () => ({
      concrete: new THREE.MeshStandardMaterial({ color: "#b9bdc3", roughness: 0.9 }),
      seat: new THREE.MeshStandardMaterial({ color: "#2d5fae", roughness: 0.6, metalness: 0.2 }),
      alu: new THREE.MeshStandardMaterial({ color: "#d4d8de", roughness: 0.4, metalness: 0.6 }),
      wall: new THREE.MeshStandardMaterial({ color: "#eef1f4", roughness: 0.8 }),
      glass: new THREE.MeshStandardMaterial({ color: "#26323d", roughness: 0.15, metalness: 0.5 }),
      roof: new THREE.MeshStandardMaterial({ color: "#2b4f86", roughness: 0.7 }),
      post: new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.5 }),
      net: new THREE.MeshStandardMaterial({ color: "#ffffff", transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }),
    }),
    [],
  );
  useEffect(() => {
    return () => {
      for (const m of Object.values(mats)) m.dispose();
    };
  }, [mats]);

  // A group in the field frame: local +X along the pitch, local +Z across it (toWorld's Y).
  const fieldRot = Math.atan2(-S.a[1], S.a[0]);
  const press = { w: 18, h: 3.2, d: 3 };

  return (
    <group>
      <mesh geometry={surfaces.infield} material={surfaces.mats.infield} receiveShadow />
      <mesh geometry={surfaces.track} material={surfaces.mats.track} receiveShadow />
      {surfaces.lines.map((g, i) => (
        <mesh key={i} geometry={g} material={surfaces.mats.line} receiveShadow />
      ))}

      {/* Grandstand */}
      <group position={[stand.origin[0], stand.base, stand.origin[1]]} rotation={[0, stand.rot, 0]}>
        {stand.rows.map((r, i) => (
          <group key={i}>
            <mesh material={mats.concrete} position={[0, r.h / 2, r.z]} castShadow={shadows} receiveShadow>
              <boxGeometry args={[stand.len, r.h, 0.86]} />
            </mesh>
            <mesh material={i % 4 === 3 ? mats.alu : mats.seat} position={[0, r.h + 0.05, r.z - 0.12]} receiveShadow>
              <boxGeometry args={[stand.len - 0.4, 0.1, 0.42]} />
            </mesh>
          </group>
        ))}
        {/* aisles */}
        {[-0.3, 0, 0.3].map((f) => (
          <mesh key={f} material={mats.alu} position={[f * stand.len, stand.deckH / 2 + 0.02, stand.depth / 2]} rotation={[-Math.atan2(stand.deckH, stand.depth), 0, 0]}>
            <boxGeometry args={[1.2, 0.05, Math.hypot(stand.depth, stand.deckH)]} />
          </mesh>
        ))}
        {/* back deck, rail and press box */}
        <mesh material={mats.concrete} position={[0, stand.deckH / 2, stand.depth + 1.5]} castShadow={shadows} receiveShadow>
          <boxGeometry args={[stand.len, stand.deckH, 3]} />
        </mesh>
        <mesh material={mats.alu} position={[0, stand.deckH + 0.55, stand.depth + 2.95]}>
          <boxGeometry args={[stand.len, 1.1, 0.08]} />
        </mesh>
        <group position={[0, stand.deckH, stand.depth + 1.5]}>
          <mesh material={mats.wall} position={[0, press.h / 2, 0]} castShadow={shadows}>
            <boxGeometry args={[press.w, press.h, press.d]} />
          </mesh>
          <mesh material={mats.glass} position={[0, press.h * 0.58, -press.d / 2 - 0.01]} rotation={[0, Math.PI, 0]}>
            <planeGeometry args={[press.w - 1.2, 1.3]} />
          </mesh>
          <mesh material={mats.roof} position={[0, press.h + 0.15, -0.3]} castShadow={shadows}>
            <boxGeometry args={[press.w + 0.8, 0.3, press.d + 1.4]} />
          </mesh>
        </group>
      </group>

      {/* Goals */}
      <group position={[S.c[0], 0, S.c[1]]} rotation={[0, fieldRot, 0]}>
        {goals.out.map((g, i) => {
          const [x, z] = toWorld(S, g.X, 0);
          const y = campus.heightAt(x, z);
          return (
            <group key={i} position={[g.X, y, 0]}>
              {[-1, 1].map((s) => (
                <mesh key={s} material={mats.post} position={[0, g.h / 2, (s * g.w) / 2]} castShadow={shadows}>
                  <cylinderGeometry args={[0.06, 0.06, g.h, 8]} />
                </mesh>
              ))}
              <mesh material={mats.post} position={[0, g.h, 0]} rotation={[Math.PI / 2, 0, 0]} castShadow={shadows}>
                <cylinderGeometry args={[0.06, 0.06, g.w, 8]} />
              </mesh>
              <mesh material={mats.net} geometry={goals.nets[i]} />
            </group>
          );
        })}
      </group>

      <StaticShapes shapes={colliders} />
    </group>
  );
}
