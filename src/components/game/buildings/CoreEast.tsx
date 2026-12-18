"use client";

import { useMemo } from "react";
import * as THREE from "three";
import type { BuildingEdge } from "@/lib/game/building-geom";
import {
  edgeFacing,
  edgesFacing,
  gabledRoofGeom,
  gableTriangleGeom,
  onEdge,
  polygonEdges,
  wallMat,
  glassMat,
} from "@/lib/game/building-geom";
import type { BuildingData, Campus } from "@/lib/game/campus-data";
import {
  BoxBatch,
  type BoxItem,
  FootprintMass,
  pushEdgeBand,
  pushOnEdge,
  pushPerimeterBand,
} from "./primitives";

type BuildingProps = { b: BuildingData; campus: Campus };

type WindowOpts = {
  cols?: number;
  rows?: number;
  frameW?: number;
  sill?: BoxItem[];
  lintel?: BoxItem[];
  baseOut?: number;
};

/** Push a recessed dark-backed, glazed, mullioned window onto `e` with no coplanar faces. */
function pushWindow(
  backing: BoxItem[],
  glass: BoxItem[],
  frames: BoxItem[],
  e: BuildingEdge,
  s: number,
  y: number,
  w: number,
  h: number,
  opts: WindowOpts = {},
) {
  const { cols = 1, rows = 1, frameW = 0.07, sill, lintel, baseOut = 0 } = opts;
  pushOnEdge(backing, e, s, y, baseOut + 0.03, w, h, 0.02);
  pushOnEdge(glass, e, s, y, baseOut + 0.06, Math.max(0.05, w - frameW * 1.4), Math.max(0.05, h - frameW * 1.4), 0.02);

  // Outer perimeter frame
  const fOut = baseOut + 0.1;
  const fD = 0.06;
  pushOnEdge(frames, e, s, y + h / 2 - frameW / 2, fOut, w, frameW, fD);
  pushOnEdge(frames, e, s, y - h / 2 + frameW / 2, fOut, w, frameW, fD);
  pushOnEdge(frames, e, s - w / 2 + frameW / 2, y, fOut, frameW, h, fD);
  pushOnEdge(frames, e, s + w / 2 - frameW / 2, y, fOut, frameW, h, fD);

  // Interior mullions
  const mW = frameW * 0.65;
  for (let i = 1; i < cols; i++) {
    const mx = -w / 2 + (w * i) / cols;
    pushOnEdge(frames, e, s + mx, y, fOut, mW, h - frameW, fD * 0.9);
  }
  for (let j = 1; j < rows; j++) {
    const my = -h / 2 + (h * j) / rows;
    pushOnEdge(frames, e, s, y + my, fOut, w - frameW, mW, fD * 0.9);
  }

  if (sill) pushOnEdge(sill, e, s, y - h / 2 - 0.07, baseOut + 0.09, w + 0.18, 0.12, 0.18);
  if (lintel) pushOnEdge(lintel, e, s, y + h / 2 + 0.08, baseOut + 0.08, w + 0.18, 0.15, 0.16);
}

/** Solid extruded triangular gable-end wall centered on Z = 0, base at Y = 0, peak at Y = rise. */
function extrudedGableGeom(span: number, rise: number, thickness: number): THREE.ExtrudeGeometry {
  const s = new THREE.Shape([
    new THREE.Vector2(-span / 2, 0),
    new THREE.Vector2(span / 2, 0),
    new THREE.Vector2(0, rise),
  ]);
  const g = new THREE.ExtrudeGeometry(s, { depth: thickness, bevelEnabled: false });
  g.translate(0, 0, -thickness / 2);
  g.computeVertexNormals();
  return g;
}

/** Molded semicircular archivolt ring starting at Z = 0. */
function archivoltGeom(rIn: number, rOut: number, depth: number): THREE.ExtrudeGeometry {
  const s = new THREE.Shape();
  s.absarc(0, 0, rOut, 0, Math.PI, false);
  s.lineTo(-rIn, 0);
  s.absarc(0, 0, rIn, Math.PI, 0, true);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, {
    depth,
    curveSegments: 32,
    bevelEnabled: true,
    bevelThickness: 0.035,
    bevelSize: 0.035,
    bevelSegments: 2,
  });
  g.computeVertexNormals();
  return g;
}

/** Single-polygon projecting pavilion facade with a rectangular + semicircular arch cutout. */
function pavilionFacadeGeom(
  w: number,
  h: number,
  openW: number,
  springY: number,
  openR: number,
  depth: number,
): THREE.ExtrudeGeometry {
  const hw = w / 2;
  const ho = openW / 2;
  const s = new THREE.Shape();
  s.moveTo(-hw, 0);
  s.lineTo(-ho, 0);
  s.lineTo(-ho, springY);
  s.absarc(0, springY, openR, Math.PI, 0, true);
  s.lineTo(ho, springY);
  s.lineTo(ho, 0);
  s.lineTo(hw, 0);
  s.lineTo(hw, h);
  s.lineTo(-hw, h);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth, curveSegments: 36, bevelEnabled: false });
  g.computeVertexNormals();
  return g;
}

/** Sample ground elevation safely at an offset on an edge. */
function groundOnEdge(campus: Campus, e: BuildingEdge, s: number, out: number): number {
  const p = onEdge(e, s, 0, out);
  return campus.heightAt(p[0], p[2]);
}

// ============================================================================
// 1. Ferentinos Health Science Building (osm-way-595698586, formerly Wisser)
// ============================================================================

export function Ferentinos({ b, campus }: BuildingProps) {
  const g = b.top - b.height;
  const top = b.top;

  const mats = useMemo(
    () => ({
      brick: wallMat("brick", "#8B4226", 0.5),
      roof: wallMat("flat", "#555456", 1, 0.94),
      coping: wallMat("flat", "#C2BCB0", 1, 0.85),
      limestone: wallMat("stucco", "#C5B9A3", 0.35, 0.86),
      backing: wallMat("flat", "#141A1E", 1, 0.95),
      glassClear: glassMat("#24343B", 0.16, 0.5),
      glassFrosted: glassMat("#B2C4BA", 0.42, 0.15),
      glassSkylight: glassMat("#6D8996", 0.18, 0.45),
      mullion: wallMat("flat", "#ECE8DF", 1, 0.55, 0.1),
      rtu: wallMat("flat", "#D2D5D8", 1, 0.55, 0.35),
      louver: wallMat("flat", "#383C40", 1, 0.75, 0.25),
      step: wallMat("flat", "#B8B2A6", 1, 0.88),
    }),
    [],
  );

  const data = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const ne = edgeFacing(edges, 37) ?? edges[3] ?? edges[0];
    const nw = edgeFacing(edges, 308) ?? edges[0];
    const sw = edgeFacing(edges, 217) ?? edges[1];
    const se = edgeFacing(edges, 128) ?? edges[2];

    const brick: BoxItem[] = [];
    const coping: BoxItem[] = [];
    const limestone: BoxItem[] = [];
    const backing: BoxItem[] = [];
    const glassClear: BoxItem[] = [];
    const glassFrosted: BoxItem[] = [];
    const mullion: BoxItem[] = [];
    const rtu: BoxItem[] = [];
    const louver: BoxItem[] = [];
    const step: BoxItem[] = [];

    if (!ne) {
      return {
        ne: null as BuildingEdge | null,
        brick,
        coping,
        limestone,
        backing,
        glassClear,
        glassFrosted,
        mullion,
        rtu,
        louver,
        step,
        pavilionH: 0,
        pavilionY: g + 3.4,
        springY: g + 7.2,
        archR: 3.7,
      };
    }

    // Perimeter coping and continuous limestone stringcourses
    pushPerimeterBand(coping, edges, top + 0.11, 0.22, 0.34, 0.04);
    pushPerimeterBand(limestone, edges, g + 3.4, 0.22, 0.18, 0.09);
    pushPerimeterBand(limestone, edges, top - 0.85, 0.28, 0.26, 0.13);

    // Center pavilion dimensions on NE facade
    const pavilionY = g + 3.4;
    const pavilionTop = top + 0.15;
    const pavilionH = pavilionTop - pavilionY;
    const springY = g + 7.2;
    const archR = 3.7;
    const openW = archR * 2; // 7.4 m

    // Projecting pavilion sill ledge, cornice band, and subtle stepped coping
    pushOnEdge(limestone, ne, 0, pavilionY, 0.22, 13.8, 0.26, 0.48);
    pushOnEdge(limestone, ne, 0, top - 0.85, 0.49, 13.75, 0.28, 0.26);
    pushOnEdge(coping, ne, 0, pavilionTop + 0.11, 0.24, 13.85, 0.22, 0.4);

    // Subtle pilaster ribs framing the outer edges of the limestone pavilion
    for (const side of [-1, 1]) {
      pushOnEdge(limestone, ne, side * 6.35, pavilionY + pavilionH / 2, 0.41, 0.72, pavilionH - 0.2, 0.08);
      // Molded base & cap plinths on outer pilasters
      pushOnEdge(limestone, ne, side * 6.35, pavilionY + 0.22, 0.44, 0.88, 0.24, 0.14);
      pushOnEdge(limestone, ne, side * 6.35, top - 1.12, 0.44, 0.88, 0.24, 0.14);
    }

    // Deeply recessed 12x5 lower rectangular curtain-wall grid (g + 3.4 to g + 7.2)
    const rectY0 = pavilionY;
    const rectH = springY - rectY0;
    const rectYC = rectY0 + rectH / 2;
    pushOnEdge(backing, ne, 0, rectYC, 0.04, openW, rectH, 0.02);

    const cols = 12;
    const rows = 5;
    const cw = openW / cols;
    const ch = rectH / rows;
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const px = -openW / 2 + (c + 0.5) * cw;
        const py = rectY0 + (r + 0.5) * ch;
        const isFrosted = c < 2 || c >= cols - 2 || r === 0 || r === rows - 1;
        pushOnEdge(isFrosted ? glassFrosted : glassClear, ne, px, py, 0.07, cw - 0.03, ch - 0.03, 0.02);
      }
    }
    // 13 vertical and 6 horizontal crisp white mullions
    for (let c = 0; c <= cols; c++) {
      const mx = -openW / 2 + c * cw;
      const isHeavy = c === 0 || c === cols || c === 2 || c === cols - 2;
      pushOnEdge(mullion, ne, mx, rectYC, 0.11, isHeavy ? 0.08 : 0.055, rectH, isHeavy ? 0.08 : 0.06);
    }
    for (let r = 0; r <= rows; r++) {
      const my = rectY0 + r * ch;
      const isHeavy = r === 0 || r === rows;
      pushOnEdge(mullion, ne, 0, my, 0.11, openW, isHeavy ? 0.1 : 0.055, isHeavy ? 0.09 : 0.06);
    }

    // Rectangular 8x4 white mullion grid clipped to semicircular fanlight
    const archCols = 8;
    const archRows = 4;
    for (let i = -archCols / 2 + 1; i < archCols / 2; i++) {
      const mx = (i * openW) / archCols;
      const maxH = Math.sqrt(Math.max(0, archR * archR - mx * mx));
      if (maxH > 0.08) {
        pushOnEdge(mullion, ne, mx, springY + maxH / 2, 0.11, 0.055, maxH, 0.06);
      }
    }
    for (let j = 1; j < archRows; j++) {
      const dy = (j * archR) / archRows;
      const halfSpan = Math.sqrt(Math.max(0, archR * archR - dy * dy));
      if (halfSpan > 0.08) {
        pushOnEdge(mullion, ne, 0, springY + dy, 0.11, halfSpan * 2, 0.055, 0.06);
      }
    }

    // Keystone at crown of archivolt
    pushOnEdge(limestone, ne, 0, springY + archR + 0.28, 0.49, 0.44, 0.62, 0.28);

    // 2 scrolled limestone corbel brackets at s = ±3.92, y = g + 7.0
    for (const side of [-1, 1]) {
      const sx = side * 3.92;
      pushOnEdge(limestone, ne, sx, g + 7.08, 0.49, 0.56, 0.24, 0.26);
      pushOnEdge(limestone, ne, sx, g + 6.84, 0.45, 0.46, 0.28, 0.18);
      pushOnEdge(limestone, ne, sx, g + 6.62, 0.42, 0.34, 0.18, 0.12);
    }

    // 2 stone pinecone finials plinth bases on brick pier coping ledge at s = ±6.9, y = g + 3.55
    for (const side of [-1, 1]) {
      pushOnEdge(limestone, ne, side * 6.9, g + 3.6, 0.22, 0.46, 0.22, 0.46);
    }

    // Ground-floor entrance (4-leaf white-framed glass doors) + steps to sloped ground
    const frontGround = groundOnEdge(campus, ne, 0, 1.4);
    const doorBaseY = Math.min(g + 0.2, Math.max(b.base, Math.max(g, frontGround)));
    const doorH = 2.5;
    const doorW = 4.2;
    const doorYC = doorBaseY + doorH / 2;

    // Limestone portal surround & projecting lintel
    pushOnEdge(limestone, ne, -doorW / 2 - 0.18, doorYC, 0.12, 0.36, doorH + 0.1, 0.24);
    pushOnEdge(limestone, ne, doorW / 2 + 0.18, doorYC, 0.12, 0.36, doorH + 0.1, 0.24);
    pushOnEdge(limestone, ne, 0, doorBaseY + doorH + 0.2, 0.24, doorW + 0.9, 0.38, 0.48);
    pushOnEdge(limestone, ne, 0, doorBaseY + doorH + 0.44, 0.29, doorW + 1.1, 0.12, 0.58);

    // 4-leaf glass doors
    pushWindow(backing, glassClear, mullion, ne, 0, doorYC, doorW, doorH, {
      cols: 4,
      rows: 2,
      frameW: 0.08,
    });
    // Kickplates along bottom of each door leaf
    pushOnEdge(mullion, ne, 0, doorBaseY + 0.16, 0.11, doorW - 0.1, 0.26, 0.06);

    // Threshold landing & entry steps down to terrain
    const landingH = Math.max(0.25, doorBaseY - (b.base - 1));
    pushOnEdge(step, ne, 0, doorBaseY - landingH / 2, 0.9, doorW + 1.4, landingH, 1.8);
    const drop = doorBaseY - frontGround;
    if (drop > 0.08) {
      const nSteps = Math.min(6, Math.max(1, Math.ceil(drop / 0.18)));
      for (let i = 1; i <= nSteps; i++) {
        const sy = doorBaseY - (drop * i) / (nSteps + 0.2);
        const sh = Math.max(0.2, sy - (b.base - 1));
        pushOnEdge(step, ne, 0, sy - sh / 2, 1.8 + i * 0.36, doorW + 1.4 + i * 0.3, sh, 0.38);
      }
    }

    // 2 round-arched stone niches flanking the entrance at s = ±3.8
    for (const side of [-1, 1]) {
      const sx = side * 3.8;
      // Limestone surround jambs & sill
      pushOnEdge(limestone, ne, sx, g + 0.85, 0.12, 1.36, 0.18, 0.26);
      pushOnEdge(limestone, ne, sx - 0.56, g + 1.5, 0.09, 0.18, 1.2, 0.18);
      pushOnEdge(limestone, ne, sx + 0.56, g + 1.5, 0.09, 0.18, 1.2, 0.18);
      // Recessed dark shadow backing & small pedestal
      pushOnEdge(backing, ne, sx, g + 1.5, 0.03, 0.94, 1.2, 0.02);
      pushOnEdge(limestone, ne, sx, g + 1.08, 0.1, 0.34, 0.28, 0.2);
    }

    // Sparse wing windows on NE front (2 per wing on 2nd and 3rd floor)
    for (const s of [-12.8, -10.0, 10.0, 12.8]) {
      pushWindow(backing, glassClear, mullion, ne, s, g + 5.6, 1.2, 1.9, {
        cols: 2,
        rows: 2,
        frameW: 0.065,
        sill: limestone,
        lintel: limestone,
      });
      // 3rd-floor small square window with raised square limestone surround block
      pushOnEdge(limestone, ne, s, g + 8.8, 0.05, 1.5, 1.5, 0.1);
      pushWindow(backing, glassClear, mullion, ne, s, g + 8.8, 1.0, 1.0, {
        cols: 2,
        rows: 2,
        frameW: 0.055,
        baseOut: 0.08,
      });
    }

    // Side & rear facades (e0 NW, e1 SW rear, e2 SE)
    const addRhythmicFacade = (e: BuildingEdge | undefined, stations: number[]) => {
      if (!e) return;
      for (const s of stations) {
        pushWindow(backing, glassClear, mullion, e, s, g + 5.6, 1.2, 1.9, {
          cols: 2,
          rows: 2,
          frameW: 0.065,
          sill: limestone,
          lintel: limestone,
        });
        pushOnEdge(limestone, e, s, g + 8.8, 0.05, 1.5, 1.5, 0.1);
        pushWindow(backing, glassClear, mullion, e, s, g + 8.8, 1.0, 1.0, {
          cols: 2,
          rows: 2,
          frameW: 0.055,
          baseOut: 0.08,
        });
      }
    };
    addRhythmicFacade(nw, [-11.0, -6.6, -2.2, 2.2, 6.6, 11.0]);
    addRhythmicFacade(sw, [-10.4, -5.2, 0, 5.2, 10.4]);
    addRhythmicFacade(se, [-11.0, -6.6, -2.2, 2.2, 6.6, 11.0]);

    // Small NW (e0) mechanical bump-out (4.5 x 1.8 x 3.2 m)
    if (nw) {
      const bumpTop = g + 3.2;
      const bumpH = bumpTop - (b.base - 1);
      const bs = -9.4;
      pushOnEdge(brick, nw, bs, bumpTop - bumpH / 2, 0.9, 4.5, bumpH, 1.8);
      pushOnEdge(coping, nw, bs, bumpTop + 0.09, 0.9, 4.68, 0.18, 1.98);
      pushOnEdge(louver, nw, bs - 1.0, g + 2.0, 1.83, 1.3, 1.1, 0.06);
      pushOnEdge(louver, nw, bs + 1.0, g + 2.0, 1.83, 1.3, 1.1, 0.06);
    }

    // Rooftop skylight curb & silver-white RTU
    const cx = b.obb.x;
    const cz = b.obb.z;
    coping.push({
      pos: [cx, top + 0.18, cz],
      size: [4.65, 0.36, 4.65],
      rot: [0, ne.rotY, 0],
    });
    const rtuPos = onEdge(ne, -7.2, top + 0.65, -20.5);
    rtu.push({
      pos: rtuPos,
      size: [3.8, 1.3, 2.4],
      rot: [0, ne.rotY, 0],
    });
    const rtuLouverPos = onEdge(ne, -7.2, top + 0.65, -19.27);
    louver.push({
      pos: rtuLouverPos,
      size: [2.4, 0.7, 0.06],
      rot: [0, ne.rotY, 0],
    });

    // 6 low square brick entrance bollards flanking NE approach plaza ~4.5 m out from e3
    for (const s of [-6.2, -4.6, -3.0, 3.0, 4.6, 6.2]) {
      const p = onEdge(ne, s, 0, 4.5);
      const by = campus.heightAt(p[0], p[2]);
      const bh = 0.95 + 0.4; // extend 0.4 m into ground
      brick.push({ pos: [p[0], by + 0.95 - bh / 2, p[2]], size: [0.42, bh, 0.42], rot: [0, ne.rotY, 0] });
      limestone.push({ pos: [p[0], by + 1.01, p[2]], size: [0.5, 0.12, 0.5], rot: [0, ne.rotY, 0] });
    }

    return {
      ne,
      brick,
      coping,
      limestone,
      backing,
      glassClear,
      glassFrosted,
      mullion,
      rtu,
      louver,
      step,
      pavilionH,
      pavilionY,
      springY,
      archR,
    };
  }, [b, campus, g, top]);

  const geoms = useMemo(() => {
    const pavH = Math.max(0.5, data.pavilionH);
    const springLocal = data.springY - data.pavilionY;
    return {
      pavilion: pavilionFacadeGeom(13.4, pavH, data.archR * 2, springLocal, data.archR, 0.38),
      archivolt: archivoltGeom(3.65, 4.18, 0.2),
      archBack: new THREE.CircleGeometry(3.68, 36, 0, Math.PI),
      archFrosted: new THREE.RingGeometry(2.8, 3.68, 36, 1, 0, Math.PI),
      archClear: new THREE.CircleGeometry(2.8, 32, 0, Math.PI),
      corbelScroll: new THREE.CylinderGeometry(0.11, 0.11, 0.36, 12),
      finialSphere: new THREE.SphereGeometry(0.18, 14, 12),
      finialCone: new THREE.ConeGeometry(0.11, 0.2, 12),
      nicheArch: new THREE.CircleGeometry(0.47, 18, 0, Math.PI),
      nicheRing: new THREE.RingGeometry(0.47, 0.65, 20, 1, 0, Math.PI),
      urnBody: new THREE.SphereGeometry(0.18, 12, 10),
      urnNeck: new THREE.CylinderGeometry(0.08, 0.12, 0.14, 10),
      skylight: new THREE.ConeGeometry(4.5 / Math.SQRT2, 0.9, 4),
    };
  }, [data.archR, data.pavilionH, data.pavilionY, data.springY]);

  if (!data.ne) return null;
  const ne = data.ne;

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={top} wall={mats.brick} roof={mats.roof} />

      <BoxBatch items={data.brick} material={mats.brick} />
      <BoxBatch items={data.coping} material={mats.coping} />
      <BoxBatch items={data.limestone} material={mats.limestone} />
      <BoxBatch items={data.backing} material={mats.backing} castShadow={false} />
      <BoxBatch items={data.glassClear} material={mats.glassClear} castShadow={false} />
      <BoxBatch items={data.glassFrosted} material={mats.glassFrosted} castShadow={false} />
      <BoxBatch items={data.mullion} material={mats.mullion} castShadow={false} />
      <BoxBatch items={data.rtu} material={mats.rtu} />
      <BoxBatch items={data.louver} material={mats.louver} castShadow={false} />
      <BoxBatch items={data.step} material={mats.step} />

      {/* NE projecting pale buff limestone center pavilion with arched cutout */}
      <group position={onEdge(ne, 0, data.pavilionY, 0.01)} rotation={[0, ne.rotY, 0]}>
        <mesh geometry={geoms.pavilion} material={mats.limestone} castShadow receiveShadow />
      </group>

      {/* Semicircular fanlight glazing & molded archivolt ring */}
      <group position={onEdge(ne, 0, data.springY, 0)} rotation={[0, ne.rotY, 0]}>
        <mesh position={[0, 0, 0.04]} geometry={geoms.archBack} material={mats.backing} />
        <mesh position={[0, 0, 0.07]} geometry={geoms.archFrosted} material={mats.glassFrosted} />
        <mesh position={[0, 0, 0.072]} geometry={geoms.archClear} material={mats.glassClear} />
        <mesh position={[0, 0, 0.34]} geometry={geoms.archivolt} material={mats.limestone} castShadow receiveShadow />
      </group>

      {/* Corbel scroll cylinders */}
      {[-1, 1].map((side) => (
        <mesh
          key={`corbel-${side}`}
          position={onEdge(ne, side * 3.92, g + 6.56, 0.45)}
          rotation={[0, ne.rotY, Math.PI / 2]}
          geometry={geoms.corbelScroll}
          material={mats.limestone}
          castShadow
        />
      ))}

      {/* 2 stone pinecone finials on brick pier coping ledge */}
      {[-1, 1].map((side) => (
        <group key={`finial-${side}`} position={onEdge(ne, side * 6.9, g + 3.71, 0.22)} rotation={[0, ne.rotY, 0]}>
          <mesh position={[0, 0.2, 0]} scale={[1, 1.35, 1]} geometry={geoms.finialSphere} material={mats.limestone} castShadow />
          <mesh position={[0, 0.46, 0]} geometry={geoms.finialCone} material={mats.limestone} castShadow />
        </group>
      ))}

      {/* 2 round-arched stone niches with pale classical urn silhouettes */}
      {[-1, 1].map((side) => (
        <group key={`niche-${side}`} position={onEdge(ne, side * 3.8, g + 2.1, 0)} rotation={[0, ne.rotY, 0]}>
          <mesh position={[0, 0, 0.035]} geometry={geoms.nicheArch} material={mats.backing} />
          <mesh position={[0, 0, 0.09]} geometry={geoms.nicheRing} material={mats.limestone} />
          <mesh position={[0, -0.68, 0.14]} scale={[1, 1.35, 1]} geometry={geoms.urnBody} material={mats.limestone} castShadow />
          <mesh position={[0, -0.44, 0.14]} geometry={geoms.urnNeck} material={mats.limestone} castShadow />
        </group>
      ))}

      {/* Centered rooftop square pyramid skylight */}
      <mesh
        position={[b.obb.x, top + 0.36 + 0.45, b.obb.z]}
        rotation={[0, ne.rotY + Math.PI / 4, 0]}
        geometry={geoms.skylight}
        material={mats.glassSkylight}
        castShadow
      />
    </group>
  );
}

// ============================================================================
// 2. Student Activity Center (SAC) (osm-way-615951710)
// ============================================================================

export function Sac({ b, campus }: BuildingProps) {
  const g = b.top - b.height;
  const eaveY = g + 7.8;
  const ridgeRise = 4.7; // ridgeY = g + 12.5

  const mats = useMemo(
    () => ({
      brick: wallMat("brick", "#8C4735", 0.5),
      serviceRoof: wallMat("flat", "#46484B", 1, 0.94),
      gableRoof: wallMat("flat", "#7A6F63", 1, 0.84, 0.06),
      bronze: wallMat("flat", "#2A2826", 1, 0.45, 0.4),
      backing: wallMat("flat", "#141618", 1, 0.95),
      glass: glassMat("#253038", 0.16, 0.5),
      coping: wallMat("flat", "#C2BCB0", 1, 0.85),
      finial: wallMat("flat", "#3A3D40", 1, 0.35, 0.65),
      step: wallMat("flat", "#B4AFA6", 1, 0.88),
    }),
    [],
  );

  const data = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const sw = edgeFacing(edges, 220) ?? edges[0];
    const nw = edgeFacing(edges, 310);
    const neEdges = edgesFacing(edges, 40).sort((a, c) => c.len - a.len);
    const e6 = neEdges[0] ?? null; // L ~ 22.2
    const e4 = neEdges[1] ?? null; // L ~ 12.5
    const e0 = neEdges[2] ?? null; // L ~ 10.7
    const e2 = neEdges.find((e) => e.len > 6 && e.len < 9.5) ?? null; // L ~ 8.0

    const brick: BoxItem[] = [];
    const bronze: BoxItem[] = [];
    const backing: BoxItem[] = [];
    const glass: BoxItem[] = [];
    const coping: BoxItem[] = [];
    const step: BoxItem[] = [];

    if (!sw) {
      return { sw: null as BuildingEdge | null, brick, bronze, backing, glass, coping, step, siloY0: b.base - 1, siloTop: g + 9.2 };
    }

    // Perimeter coping on flat-roofed NE extension edges
    for (const e of edges) {
      if (e === sw || e === nw || e === e6) continue;
      pushEdgeBand(coping, e, eaveY + 0.1, 0.2, 0.32, 0.04, -0.14);
    }

    // Main SW facade (e8, 56.7 m) — symmetric 4 + 1 + 4 bay rhythm (dark bronze frames)
    // Center recessed 2-story atrium bay (w = 8.4 m, s = 0)
    const swDoorG = groundOnEdge(campus, sw, 0, 1.5);
    const swDoorY = Math.min(g + 0.25, Math.max(b.base, Math.max(g, swDoorG)));

    // Deep brick surround piers flanking center bay
    for (const side of [-1, 1]) {
      const pierH = eaveY - 1.25 - (b.base - 1);
      pushOnEdge(brick, sw, side * 4.7, b.base - 1 + pierH / 2, 0.21, 1.0, pierH, 0.42);
    }
    pushOnEdge(brick, sw, 0, g + 6.35, 0.21, 10.4, 0.56, 0.42);

    // Center 1st-floor storefront glazing + double entrance doors
    pushWindow(backing, glass, bronze, sw, 0, g + 1.55, 8.4, 3.05, { cols: 6, rows: 1, frameW: 0.08 });
    pushWindow(backing, glass, bronze, sw, 0, swDoorY + 1.15, 2.3, 2.3, {
      cols: 2,
      rows: 1,
      frameW: 0.09,
      baseOut: 0.02,
    });
    // Spandrel transom between 1st & 2nd floor in center atrium
    pushOnEdge(bronze, sw, 0, g + 3.22, 0.14, 8.45, 0.34, 0.14);
    // Center 2nd-floor glazing
    pushWindow(backing, glass, bronze, sw, 0, g + 4.7, 8.4, 2.55, { cols: 6, rows: 1, frameW: 0.08 });

    // SW entry landing & steps
    const swLandingH = Math.max(0.25, swDoorY - (b.base - 1));
    pushOnEdge(step, sw, 0, swDoorY - swLandingH / 2, 0.9, 6.4, swLandingH, 1.8);
    if (swDoorY - swDoorG > 0.08) {
      const n = Math.min(5, Math.ceil((swDoorY - swDoorG) / 0.18));
      for (let i = 1; i <= n; i++) {
        const sy = swDoorY - ((swDoorY - swDoorG) * i) / (n + 0.2);
        const sh = Math.max(0.2, sy - (b.base - 1));
        pushOnEdge(step, sw, 0, sy - sh / 2, 1.8 + i * 0.35, 6.4 + i * 0.3, sh, 0.36);
      }
    }

    // Flanking 4 bays on left and 4 bays on right
    const bays = [-23.8, -18.4, -13.0, -7.6, 7.6, 13.0, 18.4, 23.8];
    for (const s of bays) {
      // Ground-floor recessed dark-bronze storefront bay (4.2 x 2.9 m)
      pushWindow(backing, glass, bronze, sw, s, g + 1.5, 4.2, 2.9, { cols: 4, rows: 1, frameW: 0.075 });
      pushOnEdge(bronze, sw, s, g + 3.0, 0.12, 4.35, 0.12, 0.16);
      // 2nd-floor shorter 3-pane ribbon window (4.0 x 1.45 m)
      pushWindow(backing, glass, bronze, sw, s, g + 5.05, 4.0, 1.45, {
        cols: 3,
        rows: 1,
        frameW: 0.07,
        sill: bronze,
      });
    }

    // Separating ~1.0 m projecting brick piers
    const piers = [-26.5, -21.1, -15.7, -10.3, 10.3, 15.7, 21.1, 26.5];
    const pierH = eaveY - 1.28 - (b.base - 1);
    for (const s of piers) {
      pushOnEdge(brick, sw, s, b.base - 1 + pierH / 2, 0.14, 1.0, pierH, 0.28);
    }

    // Continuous full-length dark 3rd-floor clerestory ribbon under roof overhang (54.0 x 1.05 m)
    const clW = 54.0;
    const clH = 1.05;
    const clY = eaveY - 0.72;
    const clCols = Math.round(clW / 1.8);
    pushWindow(backing, glass, bronze, sw, 0, clY, clW, clH, { cols: clCols, rows: 1, frameW: 0.07 });

    // Dark bronze eave fascia & overhanging soffit trim along SW (e8)
    pushOnEdge(bronze, sw, 0, eaveY - 0.08, 0.76, 56.9, 0.28, 0.18);
    pushOnEdge(bronze, sw, 0, eaveY - 0.22, 0.4, 56.9, 0.06, 0.84);

    // Raked coping strips along both NW and SE brick gable parapet end walls
    const gableSpan = 19.2;
    const gableRise = ridgeRise + 0.22;
    const slopeLen = Math.hypot(gableSpan / 2, gableRise) + 0.2;
    const slopeAng = Math.atan2(gableRise, gableSpan / 2);
    for (const endSide of [-1, 1]) {
      const endS = endSide * 28.35;
      for (const zSide of [-1, 1]) {
        const p = onEdge(sw, endS, eaveY + gableRise / 2 + 0.06, -9.5 + zSide * (gableSpan / 4));
        // Apply R_z before R_y (XYZ Euler order) so slope tilts in the building's local frame
        coping.push({
          pos: p,
          size: [slopeLen, 0.14, 0.54],
          rot: [0, sw.rotY + Math.PI / 2, zSide * slopeAng],
        });
      }
    }

    // NW end (e7) ground & 2nd-floor windows
    if (nw) {
      for (const s of [-4.2, 4.2]) {
        pushWindow(backing, glass, bronze, nw, s, g + 1.9, 3.2, 2.2, { cols: 3, rows: 1, frameW: 0.07, sill: bronze });
        pushWindow(backing, glass, bronze, nw, s, g + 5.05, 3.2, 1.45, { cols: 3, rows: 1, frameW: 0.07, sill: bronze });
      }
    }

    // NE Campus Drive e6 (22.2 m) dark-bronze ribbon windows & eave fascia
    if (e6) {
      for (const s of [-6.8, 0, 6.8]) {
        pushWindow(backing, glass, bronze, e6, s, g + 1.9, 5.2, 2.4, { cols: 4, rows: 1, frameW: 0.07, sill: bronze });
        pushWindow(backing, glass, bronze, e6, s, g + 5.05, 5.2, 1.45, { cols: 4, rows: 1, frameW: 0.07, sill: bronze });
      }
      pushOnEdge(bronze, e6, 0, eaveY - 0.08, 0.72, e6.len + 0.4, 0.26, 0.18);
    }

    // NE glazed Campus Drive entrance on e4 (12.5 m) with dark-bronze framing & flat dark canopy
    if (e4) {
      const e4G = groundOnEdge(campus, e4, 0, 2.0);
      const e4Y = Math.min(g + 0.25, Math.max(b.base, Math.max(g, e4G)));
      pushWindow(backing, glass, bronze, e4, 0, g + 1.65, 8.8, 3.2, { cols: 6, rows: 1, frameW: 0.08 });
      pushWindow(backing, glass, bronze, e4, 0, e4Y + 1.15, 2.3, 2.3, {
        cols: 2,
        rows: 1,
        frameW: 0.09,
        baseOut: 0.02,
      });
      pushWindow(backing, glass, bronze, e4, 0, g + 5.2, 8.8, 2.2, { cols: 6, rows: 1, frameW: 0.08, sill: bronze });

      // Flat dark entrance canopy + 2 slender support columns
      const canopyY = g + 3.45;
      pushOnEdge(bronze, e4, 0, canopyY, 1.45, 9.6, 0.24, 2.9);
      for (const side of [-1, 1]) {
        const colBase = groundOnEdge(campus, e4, side * 4.2, 2.55);
        const colH = Math.max(1.5, canopyY - colBase + 0.3);
        pushOnEdge(bronze, e4, side * 4.2, canopyY - colH / 2, 2.55, 0.18, colH, 0.18);
      }
      const padH = Math.max(0.25, e4Y - (b.base - 1));
      pushOnEdge(step, e4, 0, e4Y - padH / 2, 1.4, 9.6, padH, 2.8);
    }

    // NE extension windows on e0 and e2
    if (e0) {
      for (const s of [-2.4, 2.4]) {
        pushWindow(backing, glass, bronze, e0, s, g + 2.0, 3.2, 2.2, { cols: 3, rows: 1, frameW: 0.07, sill: bronze });
        pushWindow(backing, glass, bronze, e0, s, g + 5.1, 3.2, 1.45, { cols: 3, rows: 1, frameW: 0.07, sill: bronze });
      }
    }
    if (e2) {
      pushWindow(backing, glass, bronze, e2, 0, g + 2.2, 4.8, 2.2, { cols: 4, rows: 1, frameW: 0.07, sill: bronze });
      pushWindow(backing, glass, bronze, e2, 0, g + 5.2, 4.8, 1.45, { cols: 4, rows: 1, frameW: 0.07, sill: bronze });
    }

    // Narrow vertical slit windows on the round silo/turret at (470.5, -264.5)
    const siloX = 470.5;
    const siloZ = -264.5;
    const siloR = 2.6;
    const siloTop = g + 9.2;
    const slitAngles = [2.25, 2.7, Math.PI, -2.7, -2.25]; // facing NE / N / NW outward arc
    for (const ang of slitAngles) {
      const nx = Math.sin(ang);
      const nz = Math.cos(ang);
      const wx = siloX + nx * (siloR + 0.04);
      const wz = siloZ + nz * (siloR + 0.04);
      const wy = g + 6.4;
      bronze.push({ pos: [wx, wy, wz], size: [0.48, 2.15, 0.08], rot: [0, ang, 0] });
      glass.push({
        pos: [siloX + nx * (siloR + 0.075), wy, siloZ + nz * (siloR + 0.075)],
        size: [0.34, 1.98, 0.03],
        rot: [0, ang, 0],
      });
    }

    return {
      sw,
      brick,
      bronze,
      backing,
      glass,
      coping,
      step,
      siloY0: b.base - 1,
      siloTop,
    };
  }, [b, campus, eaveY, g, ridgeRise]);

  const geoms = useMemo(() => {
    const siloH = data.siloTop - data.siloY0;
    return {
      // Main SW gable roof: run = 55.5 + 1.2 = 56.7 (sits cleanly inside ±28.35 brick parapets), span = 20.6
      mainRoof: gabledRoofGeom(55.5, 19.4, ridgeRise, "x", 0.6),
      mainGableWall: extrudedGableGeom(19.2, ridgeRise + 0.22, 0.42),
      loftFrame: gableTriangleGeom(2.5, 1.25),
      loftGlass: gableTriangleGeom(2.15, 1.05),
      // Parallel lower gable wing over NE e0/e2 extension (18.0 x 11.5 m, eave at eaveY, rise 2.8)
      neRoof: gabledRoofGeom(16.8, 11.5, 2.8, "x", 0.6),
      neGableWall: extrudedGableGeom(11.6, 2.95, 0.36),
      // Round conical-roofed silo/turret
      siloBody: new THREE.CylinderGeometry(2.6, 2.6, siloH, 24),
      siloCornice: new THREE.CylinderGeometry(2.74, 2.74, 0.22, 24),
      siloCone: new THREE.ConeGeometry(3.0, 3.6, 20),
      finialRod: new THREE.CylinderGeometry(0.04, 0.06, 0.7, 10),
      finialBall: new THREE.SphereGeometry(0.11, 10, 10),
    };
  }, [data.siloTop, data.siloY0, ridgeRise]);

  if (!data.sw) return null;
  const sw = data.sw;
  const siloH = data.siloTop - data.siloY0;

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={eaveY} wall={mats.brick} roof={mats.serviceRoof} />

      <BoxBatch items={data.brick} material={mats.brick} />
      <BoxBatch items={data.bronze} material={mats.bronze} />
      <BoxBatch items={data.backing} material={mats.backing} castShadow={false} />
      <BoxBatch items={data.glass} material={mats.glass} castShadow={false} />
      <BoxBatch items={data.coping} material={mats.coping} />
      <BoxBatch items={data.step} material={mats.step} />

      {/* Main SW gable wing roof (warm taupe #7A6F63) */}
      <mesh
        position={onEdge(sw, 0, eaveY, -9.5)}
        rotation={[0, sw.rotY, 0]}
        geometry={geoms.mainRoof}
        material={mats.gableRoof}
        castShadow
        receiveShadow
      />

      {/* Raked brick gable parapet end walls + triangular loft windows */}
      {[-1, 1].map((side) => (
        <group
          key={`gable-${side}`}
          position={onEdge(sw, side * 28.35, eaveY, -9.5)}
          rotation={[0, sw.rotY + (side * Math.PI) / 2, 0]}
        >
          <mesh geometry={geoms.mainGableWall} material={mats.brick} castShadow receiveShadow />
          <mesh position={[0, 2.55, 0.23]} geometry={geoms.loftFrame} material={mats.bronze} />
          <mesh position={[0, 2.63, 0.25]} geometry={geoms.loftGlass} material={mats.glass} />
        </group>
      ))}

      {/* Parallel lower gable wing over NE Campus Drive extension (s = +6.8..+24.8, out = -18.7..-30.2) */}
      <mesh
        position={onEdge(sw, 15.8, eaveY, -24.5)}
        rotation={[0, sw.rotY, 0]}
        geometry={geoms.neRoof}
        material={mats.gableRoof}
        castShadow
        receiveShadow
      />
      {[-1, 1].map((side) => (
        <mesh
          key={`ne-gable-${side}`}
          position={onEdge(sw, 15.8 + side * 9.0, eaveY, -24.5)}
          rotation={[0, sw.rotY + (side * Math.PI) / 2, 0]}
          geometry={geoms.neGableWall}
          material={mats.brick}
          castShadow
          receiveShadow
        />
      ))}

      {/* Distinctive round conical-roofed silo/turret at NE notch */}
      <group position={[470.5, 0, -264.5]}>
        <mesh position={[0, data.siloY0 + siloH / 2, 0]} geometry={geoms.siloBody} material={mats.brick} castShadow receiveShadow />
        <mesh position={[0, data.siloTop - 0.1, 0]} geometry={geoms.siloCornice} material={mats.coping} castShadow />
        <mesh position={[0, data.siloTop + 1.8, 0]} geometry={geoms.siloCone} material={mats.gableRoof} castShadow receiveShadow />
        <mesh position={[0, data.siloTop + 3.9, 0]} geometry={geoms.finialRod} material={mats.finial} />
        <mesh position={[0, data.siloTop + 4.28, 0]} geometry={geoms.finialBall} material={mats.finial} />
      </group>
    </group>
  );
}

// ============================================================================
// 3. Recreation Hall (osm-way-615951707)
// ============================================================================

export function RecreationHall({ b, campus }: BuildingProps) {
  const g = b.top - b.height;
  const baseRoofY = g + 5.0;

  const mats = useMemo(
    () => ({
      brick: wallMat("brick", "#8B4435", 0.5),
      flatRoof: wallMat("flat", "#4E4F52", 1, 0.94),
      coping: wallMat("flat", "#B8BCB8", 1, 0.82),
      gymRoof: wallMat("flat", "#AEB4B8", 1, 0.42, 0.55),
      gymSeam: wallMat("flat", "#8E959A", 1, 0.45, 0.6),
      seRoof: wallMat("flat", "#5C5C58", 1, 0.85, 0.08),
      bronze: wallMat("flat", "#2A2826", 1, 0.45, 0.4),
      canopy: wallMat("flat", "#C4C8CC", 1, 0.38, 0.55),
      backing: wallMat("flat", "#141618", 1, 0.95),
      glass: glassMat("#24313A", 0.16, 0.5),
      hvac: wallMat("flat", "#A4A8AC", 1, 0.55, 0.35),
      step: wallMat("flat", "#B4B6B2", 1, 0.88),
    }),
    [],
  );

  const data = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const ne = edgeFacing(edges, 39) ?? edges[0]; // e14 L=40.5
    const nwGym = edgeFacing(edges, 309); // e1 L=20.4
    const neSe = edgesFacing(edges, 39).find((e) => e !== ne && e.len > 15) ?? null; // e12 L=27.9
    const seEnd = edgeFacing(edges, 129); // e9 L=13.8
    const swMid = edgesFacing(edges, 219).find((e) => e.len > 19 && e.len < 23) ?? null; // e4 L=21.4

    const brick: BoxItem[] = [];
    const coping: BoxItem[] = [];
    const gymSeam: BoxItem[] = [];
    const bronze: BoxItem[] = [];
    const canopy: BoxItem[] = [];
    const backing: BoxItem[] = [];
    const glass: BoxItem[] = [];
    const hvac: BoxItem[] = [];
    const step: BoxItem[] = [];

    if (!ne) {
      return {
        ne: null as BuildingEdge | null,
        brick,
        coping,
        gymSeam,
        bronze,
        canopy,
        backing,
        glass,
        hvac,
        step,
        gymEaveY: g + 6.8,
        gymRise: 4.2,
        seEaveY: g + 5.2,
        seRise: 2.6,
      };
    }

    // Perimeter pale coping around 1-story base roof
    pushPerimeterBand(coping, edges, baseRoofY + 0.11, 0.22, 0.3, 0.04);

    // 1. Central NE-SW gymnasium upper brick box (28 x 32 m, centered at s = -7.6, out = -28.0 in e14 frame)
    const gymS = -7.6;
    const gymOut = -28.0;
    const gymW = 28.0; // NW-SE (local X)
    const gymL = 32.0; // NE-SW (local Z)
    const gymEaveY = g + 6.8;
    const gymRise = 4.2; // ridge reaches g + 11.0
    brick.push({
      pos: onEdge(ne, gymS, (g + 4.8 + gymEaveY) / 2, gymOut),
      size: [gymW, gymEaveY - (g + 4.8), gymL],
      rot: [0, ne.rotY, 0],
    });

    // Standing-seam ribs along both slopes of the bright silver-gray gym roof
    const halfSpan = gymW / 2 + 0.6;
    const slopeLen = Math.hypot(halfSpan, gymRise);
    const slopeAng = Math.atan2(gymRise, halfSpan);
    for (let z = -gymL / 2 + 1.0; z <= gymL / 2 - 1.0; z += 2.0) {
      for (const xSide of [-1, 1]) {
        const p = onEdge(ne, gymS + xSide * (halfSpan / 2), gymEaveY + gymRise / 2 + 0.05, gymOut + z);
        gymSeam.push({
          pos: p,
          size: [slopeLen, 0.06, 0.06],
          rot: [0, ne.rotY, -xSide * slopeAng],
        });
      }
    }

    // 5 tall narrow vertical dark-framed window slits (0.8 x 3.4 m) along NW wall (e1)
    if (nwGym) {
      for (let i = -2; i <= 2; i++) {
        pushWindow(backing, glass, bronze, nwGym, i * 4.5, g + 2.8, 0.8, 3.4, {
          cols: 1,
          rows: 3,
          frameW: 0.06,
          sill: coping,
        });
      }
    }

    // 2. NE lobby wing (Campus Drive e14) — glazed entrance + pale-silver metal canopy + rhythmic windows
    const lobbyG = groundOnEdge(campus, ne, 0, 2.0);
    const lobbyY = Math.min(g + 0.25, Math.max(b.base, Math.max(g, lobbyG)));
    pushWindow(backing, glass, bronze, ne, 0, g + 1.75, 10.0, 3.4, { cols: 8, rows: 1, frameW: 0.08 });
    pushWindow(backing, glass, bronze, ne, 0, lobbyY + 1.15, 2.4, 2.3, {
      cols: 2,
      rows: 1,
      frameW: 0.09,
      baseOut: 0.02,
    });
    // Crisp pale-silver metal entrance canopy + support columns
    const canopyY = g + 3.65;
    pushOnEdge(canopy, ne, 0, canopyY, 1.5, 11.2, 0.24, 3.0);
    for (const side of [-1, 1]) {
      const colBase = groundOnEdge(campus, ne, side * 4.9, 2.65);
      const colH = Math.max(1.5, canopyY - colBase + 0.3);
      pushOnEdge(bronze, ne, side * 4.9, canopyY - colH / 2, 2.65, 0.16, colH, 0.16);
    }
    const padH = Math.max(0.25, lobbyY - (b.base - 1));
    pushOnEdge(step, ne, 0, lobbyY - padH / 2, 1.45, 10.8, padH, 2.9);

    // Rhythmic narrow windows flanking the NE lobby entrance
    for (const s of [-16.5, -13.5, -10.5, -7.5, 7.5, 10.5, 13.5, 16.5]) {
      pushWindow(backing, glass, bronze, ne, s, g + 2.7, 1.0, 2.4, {
        cols: 1,
        rows: 2,
        frameW: 0.065,
        sill: coping,
      });
    }

    // Secondary rhythmic windows on SE wing exterior edges (e12 NE, e9 SE, e4 SW)
    if (neSe) {
      for (const s of [-10.0, -6.0, -2.0, 2.0, 6.0, 10.0]) {
        pushWindow(backing, glass, bronze, neSe, s, g + 2.7, 1.2, 2.1, {
          cols: 2,
          rows: 1,
          frameW: 0.065,
          sill: coping,
        });
      }
    }
    if (seEnd) {
      for (const s of [-3.6, 0, 3.6]) {
        pushWindow(backing, glass, bronze, seEnd, s, g + 2.7, 1.2, 2.0, {
          cols: 1,
          rows: 2,
          frameW: 0.065,
          sill: coping,
        });
      }
    }
    if (swMid) {
      for (const s of [-6.5, -2.2, 2.2, 6.5]) {
        pushWindow(backing, glass, bronze, swMid, s, g + 2.7, 1.4, 2.0, {
          cols: 2,
          rows: 1,
          frameW: 0.065,
          sill: coping,
        });
      }
    }

    // 3. SE fitness/locker wing (24 x 15 m, brick eave g + 5.2, ridge g + 7.8)
    const seEaveY = g + 5.2;
    const seRise = 2.6;
    brick.push({
      pos: onEdge(ne, -35.5, (g + 4.8 + seEaveY) / 2, -20.5),
      size: [24.0, seEaveY - (g + 4.8), 15.0],
      rot: [0, ne.rotY, 0],
    });

    // 3 rooftop HVAC units (#A4A8AC) on flat roof zones
    const hvacSpecs: [number, number, number, number, number][] = [
      [-8.0, -5.5, 3.2, 1.1, 2.0],
      [13.0, -6.0, 2.8, 1.0, 1.8],
      [-28.0, -35.0, 3.4, 1.2, 2.2],
    ];
    for (const [hs, hout, hw, hh, hd] of hvacSpecs) {
      hvac.push({
        pos: onEdge(ne, hs, baseRoofY + hh / 2, hout),
        size: [hw, hh, hd],
        rot: [0, ne.rotY, 0],
      });
    }

    return {
      ne,
      brick,
      coping,
      gymSeam,
      bronze,
      canopy,
      backing,
      glass,
      hvac,
      step,
      gymEaveY,
      gymRise,
      seEaveY,
      seRise,
    };
  }, [b, baseRoofY, campus, g]);

  const geoms = useMemo(
    () => ({
      // Gym roof: ridge along local Z (NE-SW), run = 30.8 + 1.2 = 32.0, span = 28.0 + 1.2 = 29.2
      gymRoof: gabledRoofGeom(28.0, 30.8, data.gymRise, "z", 0.6),
      gymGableWall: extrudedGableGeom(28.0, data.gymRise + 0.08, 0.34),
      // SE fitness/locker pitched gable wing: ridge along local X (parallel to e14), run = 24.0, span = 16.2
      seRoof: gabledRoofGeom(22.8, 15.0, data.seRise, "x", 0.6),
      seGableWall: extrudedGableGeom(15.0, data.seRise + 0.06, 0.32),
    }),
    [data.gymRise, data.seRise],
  );

  if (!data.ne) return null;
  const ne = data.ne;

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={baseRoofY} wall={mats.brick} roof={mats.flatRoof} />

      <BoxBatch items={data.brick} material={mats.brick} />
      <BoxBatch items={data.coping} material={mats.coping} />
      <BoxBatch items={data.gymSeam} material={mats.gymSeam} castShadow={false} />
      <BoxBatch items={data.bronze} material={mats.bronze} />
      <BoxBatch items={data.canopy} material={mats.canopy} />
      <BoxBatch items={data.backing} material={mats.backing} castShadow={false} />
      <BoxBatch items={data.glass} material={mats.glass} castShadow={false} />
      <BoxBatch items={data.hvac} material={mats.hvac} />
      <BoxBatch items={data.step} material={mats.step} />

      {/* Central NE-SW gymnasium bright silver-gray standing-seam gable roof */}
      <mesh
        position={onEdge(ne, -7.6, data.gymEaveY, -28.0)}
        rotation={[0, ne.rotY, 0]}
        geometry={geoms.gymRoof}
        material={mats.gymRoof}
        castShadow
        receiveShadow
      />
      {/* Solid blank brick gable-end triangles on NE & SW ends of gym */}
      {[-1, 1].map((side) => (
        <mesh
          key={`gym-gable-${side}`}
          position={onEdge(ne, -7.6, data.gymEaveY, -28.0 + side * 16.0)}
          rotation={[0, ne.rotY, 0]}
          geometry={geoms.gymGableWall}
          material={mats.brick}
          castShadow
          receiveShadow
        />
      ))}

      {/* SE fitness/locker medium-gray pitched gable wing */}
      <mesh
        position={onEdge(ne, -35.5, data.seEaveY, -20.5)}
        rotation={[0, ne.rotY, 0]}
        geometry={geoms.seRoof}
        material={mats.seRoof}
        castShadow
        receiveShadow
      />
      {[-1, 1].map((side) => (
        <mesh
          key={`se-gable-${side}`}
          position={onEdge(ne, -35.5 + side * 12.0, data.seEaveY, -20.5)}
          rotation={[0, ne.rotY + (side * Math.PI) / 2, 0]}
          geometry={geoms.seGableWall}
          material={mats.brick}
          castShadow
          receiveShadow
        />
      ))}
    </group>
  );
}
