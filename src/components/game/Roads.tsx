"use client";

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { pointInPolygon, type Campus, type RoadData, type XZ } from "@/lib/game/campus-data";
import { asphaltTexture, concreteTexture } from "@/lib/game/textures";
import { at, mansionLayout } from "@/lib/game/mansion";
import { addSurface } from "@/lib/game/surface-height";

/**
 * OSM roads and footpaths as ribbons draped on the terrain (crisp up close, unlike the
 * painted ground texture underneath, which still carries them at distance and on the map).
 */

type Builder = { pos: number[]; uv: number[]; idx: number[] };
const newBuilder = (): Builder => ({ pos: [], uv: [], idx: [] });

/** Resample a polyline every `step` meters, keeping original vertices. */
function densify(pts: XZ[], step: number) {
  const out: { x: number; z: number; d: number }[] = [];
  let d = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      out.push({ x: ax + (bx - ax) * t, z: az + (bz - az) * t, d: d + len * t });
    }
    d += len;
  }
  const [lx, lz] = pts[pts.length - 1];
  out.push({ x: lx, z: lz, d });
  return out;
}

/** Adds a ribbon of half-width `hw` along `pts`, `lift` meters above the terrain. */
function ribbon(
  b: Builder,
  campus: Campus,
  pts: XZ[],
  hw: number,
  lift: number,
  vScale: number,
  uScale: number,
  dash?: [number, number],
) {
  const s = densify(pts, 2);
  if (s.length < 2) return;
  const base = b.pos.length / 3;
  for (let i = 0; i < s.length; i++) {
    const p = s[i];
    const a = s[Math.max(0, i - 1)];
    const c = s[Math.min(s.length - 1, i + 1)];
    let dx = c.x - a.x;
    let dz = c.z - a.z;
    const L = Math.hypot(dx, dz) || 1;
    dx /= L;
    dz /= L;
    const nx = -dz;
    const nz = dx;
    for (const side of [-1, 1]) {
      const x = p.x + nx * hw * side;
      const z = p.z + nz * hw * side;
      // Use the higher of edge and centre ground so the ribbon never sinks on cambered ground.
      const y = Math.max(campus.heightAt(x, z), campus.heightAt(p.x, p.z)) + lift;
      b.pos.push(x, y, z);
      b.uv.push(((side + 1) / 2) * uScale, p.d * vScale);
    }
  }
  for (let i = 0; i < s.length - 1; i++) {
    if (dash) {
      const phase = s[i].d % (dash[0] + dash[1]);
      if (phase > dash[0]) continue;
    }
    const a = base + i * 2;
    // winding so faces point up (+Y)
    b.idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
}

function toGeometry(b: Builder) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(b.pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(b.uv, 2));
  g.setIndex(b.idx);
  g.computeVertexNormals();
  return g;
}

/**
 * Split a polyline into the runs that lie outside `cut`, sampling every metre. Used to stop
 * roads at the edge of the mansion's gravel forecourt, which takes over as the drive.
 */
function outside(pts: XZ[], cut: (x: number, z: number) => boolean): XZ[][] {
  const runs: XZ[][] = [];
  let cur: XZ[] = [];
  const flush = () => {
    if (cur.length >= 2) runs.push(cur);
    cur = [];
  };
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));
    for (let k = i === 0 ? 0 : 1; k <= n; k++) {
      const x = ax + ((bx - ax) * k) / n;
      const z = az + ((bz - az) * k) / n;
      if (cut(x, z)) flush();
      else cur.push([x, z]);
    }
  }
  flush();
  return runs;
}

/**
 * Inside a road's asphalt (curb included) or a parking lot. OSM footways often carry straight
 * across both (crossings, lot walkways); drawn as concrete they read as stray white strips on
 * the asphalt, so footways are cut where they pass over pavement. Road segments are bucketed
 * on a coarse grid so the test stays cheap.
 */
function pavementTest(campus: Campus) {
  const G = 25;
  const segs = new Map<string, [number, number, number, number, number][]>();
  for (const r of campus.roads) {
    if (r.kind !== "road") continue;
    const hw = r.w / 2 + 0.45;
    for (let i = 0; i < r.pts.length - 1; i++) {
      const [ax, az] = r.pts[i];
      const [bx, bz] = r.pts[i + 1];
      const s: [number, number, number, number, number] = [ax, az, bx, bz, hw];
      for (let gi = Math.floor((Math.min(ax, bx) - hw) / G); gi <= Math.floor((Math.max(ax, bx) + hw) / G); gi++)
        for (let gj = Math.floor((Math.min(az, bz) - hw) / G); gj <= Math.floor((Math.max(az, bz) + hw) / G); gj++) {
          const k = `${gi},${gj}`;
          if (!segs.has(k)) segs.set(k, []);
          segs.get(k)!.push(s);
        }
    }
  }
  const lots = campus.areas
    .filter((a) => a.kind === "parking")
    .map((a) => {
      const xs = a.pts.map((p) => p[0]);
      const zs = a.pts.map((p) => p[1]);
      return { pts: a.pts, x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
    });
  return (x: number, z: number) => {
    for (const [ax, az, bx, bz, hw] of segs.get(`${Math.floor(x / G)},${Math.floor(z / G)}`) ?? []) {
      const dx = bx - ax, dz = bz - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(x - ax - dx * t, z - az - dz * t) < hw) return true;
    }
    for (const l of lots) if (x > l.x0 && x < l.x1 && z > l.z0 && z < l.z1 && pointInPolygon(x, z, l.pts)) return true;
    return false;
  };
}

const isDirt = (r: RoadData) => r.hw === "path" || r.hw === "bridleway" || r.hw === "track";

export function Roads({ campus }: { campus: Campus }) {
  const { asphalt, curb, concrete, dirt, lines, mats, textures } = useMemo(() => {
    const A = newBuilder();
    const C = newBuilder();
    const F = newBuilder();
    const D = newBuilder();
    const Lns = newBuilder();
    const grounds = mansionLayout(campus.buildings, campus.landmarks);
    const court = grounds && at(grounds, grounds.court.t);
    const inCourt = (x: number, z: number) =>
      !!grounds && !!court && Math.hypot(x - court[0], z - court[1]) < grounds.court.r - 1.5;
    const near = (pts: XZ[]) =>
      !!grounds && !!court && pts.some(([x, z]) => Math.hypot(x - court[0], z - court[1]) < grounds.court.r + 200);
    const onPavement = pavementTest(campus);
    for (const r of campus.roads) {
      if (r.pts.length < 2) continue;
      let runs = near(r.pts) ? outside(r.pts, inCourt) : [r.pts];
      if (r.kind === "foot") runs = runs.flatMap((pts) => outside(pts, onPavement));
      for (const pts of runs) {
        if (r.kind === "road") {
          ribbon(C, campus, pts, r.w / 2 + 0.45, 0.03, 1, 1);
          ribbon(A, campus, pts, r.w / 2, 0.08, 1 / 8, r.w / 8);
          if (r.w >= 7) ribbon(Lns, campus, pts, 0.08, 0.1, 1, 1, r.hw === "primary" ? undefined : [3, 3]);
        } else if (isDirt(r)) {
          ribbon(D, campus, pts, r.w / 2, 0.08, 1 / 4, 1);
        } else {
          ribbon(F, campus, pts, r.w / 2, 0.11, 1 / 1.6, r.w / 1.6);
        }
      }
    }
    const asphaltTex = asphaltTexture().clone();
    asphaltTex.needsUpdate = true;
    const concreteTex = concreteTexture().clone();
    concreteTex.needsUpdate = true;
    const common = { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 };
    const asphalt = toGeometry(A);
    const curb = toGeometry(C);
    const concrete = toGeometry(F);
    const dirt = toGeometry(D);
    for (const g of [curb, asphalt, concrete, dirt]) addSurface(campus, g);
    return {
      asphalt,
      curb,
      concrete,
      dirt,
      lines: toGeometry(Lns),
      mats: {
        asphalt: new THREE.MeshStandardMaterial({ map: asphaltTex, roughness: 0.95, ...common, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }),
        curb: new THREE.MeshStandardMaterial({ color: "#b9b2a4", roughness: 0.9, ...common, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
        concrete: new THREE.MeshStandardMaterial({ map: concreteTex, roughness: 0.9, ...common, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
        dirt: new THREE.MeshStandardMaterial({ color: "#a8936e", roughness: 1, ...common }),
        lines: new THREE.MeshStandardMaterial({ color: "#e3c45a", roughness: 0.7, ...common, polygonOffsetFactor: -5, polygonOffsetUnits: -5 }),
      },
      textures: [asphaltTex, concreteTex],
    };
  }, [campus]);

  useEffect(() => {
    return () => {
      asphalt.dispose();
      curb.dispose();
      concrete.dispose();
      dirt.dispose();
      lines.dispose();
      for (const m of Object.values(mats)) m.dispose();
      for (const t of textures) t.dispose();
    };
  }, [asphalt, curb, concrete, dirt, lines, mats, textures]);

  return (
    <group>
      <mesh geometry={curb} material={mats.curb} receiveShadow />
      <mesh geometry={asphalt} material={mats.asphalt} receiveShadow />
      <mesh geometry={lines} material={mats.lines} />
      <mesh geometry={dirt} material={mats.dirt} receiveShadow />
      <mesh geometry={concrete} material={mats.concrete} receiveShadow />
    </group>
  );
}
