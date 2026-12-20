"use client";

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { AreaKind, Campus, XZ } from "@/lib/game/campus-data";
import { inStadium, stadiumLayout } from "@/lib/game/stadium";
import { addSurface } from "@/lib/game/surface-height";
import { applyLookToMaterial } from "@/lib/game/look-uniforms";
import { asphaltTexture, concreteTexture, paverTexture } from "@/lib/game/textures";

/**
 * Hard surfaces from OSM areas (plaza, parking, courts, pitches) as polygons draped on the
 * terrain: triangulated, then subdivided until every edge is < MAX_EDGE so they follow slopes.
 * Matched to the ~8.6 m DEM grid to avoid excessive triangle subdivision on startup.
 */
const MAX_EDGE = 8;

type Tri = [XZ, XZ, XZ];

function subdivide(t: Tri, out: Tri[]) {
  const [a, b, c] = t;
  const ab = Math.hypot(a[0] - b[0], a[1] - b[1]);
  const bc = Math.hypot(b[0] - c[0], b[1] - c[1]);
  const ca = Math.hypot(c[0] - a[0], c[1] - a[1]);
  if (Math.max(ab, bc, ca) <= MAX_EDGE || out.length > 400000) {
    out.push(t);
    return;
  }
  const m = (p: XZ, q: XZ): XZ => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const mab = m(a, b);
  const mbc = m(b, c);
  const mca = m(c, a);
  subdivide([a, mab, mca], out);
  subdivide([mab, b, mbc], out);
  subdivide([mca, mbc, c], out);
  subdivide([mab, mbc, mca], out);
}

function drape(campus: Campus, polys: XZ[][], lift: number, uvScale: number) {
  const pos: number[] = [];
  const uv: number[] = [];
  for (const poly of polys) {
    if (poly.length < 3) continue;
    const contour = poly.map(([x, z]) => new THREE.Vector2(x, z));
    const faces = THREE.ShapeUtils.triangulateShape(contour, []);
    const tris: Tri[] = [];
    for (const [i, j, k] of faces) subdivide([poly[i], poly[j], poly[k]], tris);
    for (const t of tris) {
      // order each triangle so its normal faces +Y
      const [a, b, c] = t;
      const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      const ordered = cross < 0 ? [a, b, c] : [a, c, b];
      for (const [x, z] of ordered) {
        pos.push(x, campus.heightAt(x, z) + lift, z);
        uv.push(x * uvScale, z * uvScale);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

/** Outline strips (yellow lot edges, white court lines) draped like the polygons. */
function outline(campus: Campus, polys: XZ[][], width: number, lift: number) {
  const pos: number[] = [];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const [ax, az] = poly[i];
      const [bx, bz] = poly[(i + 1) % poly.length];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.1) continue;
      const nx = (-(bz - az) / len) * (width / 2);
      const nz = ((bx - ax) / len) * (width / 2);
      const n = Math.max(1, Math.ceil(len / 4));
      for (let k = 0; k < n; k++) {
        const t0 = k / n;
        const t1 = (k + 1) / n;
        const p0: XZ = [ax + (bx - ax) * t0, az + (bz - az) * t0];
        const p1: XZ = [ax + (bx - ax) * t1, az + (bz - az) * t1];
        const q = [
          [p0[0] - nx, p0[1] - nz],
          [p0[0] + nx, p0[1] + nz],
          [p1[0] - nx, p1[1] - nz],
          [p1[0] + nx, p1[1] + nz],
        ];
        for (const idx of [0, 1, 2, 1, 3, 2]) {
          const [x, z] = q[idx];
          pos.push(x, campus.heightAt(x, z) + lift, z);
        }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

const off = (f: number) => ({ polygonOffset: true, polygonOffsetFactor: f, polygonOffsetUnits: f });

export function Surfaces({ campus }: { campus: Campus }) {
  const meshes = useMemo(() => {
    const isUrban = campus.theme === "urban";
    const of = (k: AreaKind) => campus.areas.filter((a) => a.kind === k).map((a) => a.pts);
    const mon = isUrban ? campus.props?.monument : undefined;
    const plaza = of("plaza").filter((pts) => {
      if (!mon || pts.length === 0) return true;
      const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
      const cz = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      return Math.hypot(cx - mon.x, cz - mon.z) > 26;
    });
    const parking = of("parking");
    const courts = of("court");
    // The President's Stadium track is drawn by <Stadium>; keep any other tracks.
    const S = isUrban ? null : stadiumLayout(campus.areas, campus.roads, campus.buildings);
    const tracks = of("track").filter((pts) => !S || !pts.some(([x, z]) => inStadium(S, x, z, 10)));

    const paver = (isUrban ? concreteTexture() : paverTexture()).clone();
    paver.needsUpdate = true;
    const asphalt = asphaltTexture().clone();
    asphalt.needsUpdate = true;

    const list = [
      { g: drape(campus, parking, 0.05, 1 / 8), m: new THREE.MeshStandardMaterial({ map: asphalt, roughness: 0.95, ...off(-2) }) },
      { g: outline(campus, parking, 0.18, 0.08), m: new THREE.MeshStandardMaterial({ color: "#e3b52a", ...off(-4) }) },
      {
        g: drape(campus, plaza, 0.06, isUrban ? 1 / 4 : 1 / 3),
        m: applyLookToMaterial(
          new THREE.MeshStandardMaterial({ map: paver, ...(isUrban ? { color: "#6c6a65" } : {}), roughness: 0.92, ...off(-2) }),
          { bounce: 0.15 },
        ),
      },
      { g: drape(campus, courts, 0.05, 1 / 10), m: new THREE.MeshStandardMaterial({ color: "#3f6b8f", roughness: 0.9, ...off(-2) }) },
      { g: outline(campus, courts, 0.1, 0.08), m: new THREE.MeshStandardMaterial({ color: "#eef2f4", ...off(-4) }) },
      { g: drape(campus, tracks, 0.04, 1 / 10), m: new THREE.MeshStandardMaterial({ color: "#b0553e", roughness: 0.95, ...off(-1) }) },
    ];
    // Filled surfaces carry vehicles (lib/game/surface-height.ts); painted outlines are too thin to matter.
    for (const [i, x] of list.entries()) if (i !== 1 && i !== 4) addSurface(campus, x.g);
    if (isUrban) {
      const water = of("water").filter((pts) => {
        if (!mon || pts.length === 0) return true;
        const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
        const cz = pts.reduce((s, p) => s + p[1], 0) / pts.length;
        return Math.hypot(cx - mon.x, cz - mon.z) > 22;
      });
      if (water.length > 0) {
        list.push({
          g: drape(campus, water, 0.03, 1 / 12),
          m: new THREE.MeshStandardMaterial({ color: "#3b6e8c", roughness: 0.18, metalness: 0.25, ...off(-1) }),
        });
      }
    }
    return list;
  }, [campus]);

  useEffect(() => {
    return () => {
      for (const x of meshes) {
        x.g.dispose();
        x.m.map?.dispose();
        x.m.dispose();
      }
    };
  }, [meshes]);

  return (
    <group>
      {meshes.map((x, i) => (
        <mesh key={i} geometry={x.g} material={x.m} receiveShadow />
      ))}
    </group>
  );
}
