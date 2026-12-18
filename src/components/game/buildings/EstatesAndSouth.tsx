"use client";

import { useMemo } from "react";
import * as THREE from "three";
import {
  edgeFacing,
  edgesFacing,
  footprintRects,
  gabledRoofGeom,
  gableTriangleGeom,
  glassMat,
  hippedRoofGeom,
  obbFrame,
  onEdge,
  polygonEdges,
  wallMat,
  type BuildingEdge,
  type WallSurface,
} from "@/lib/game/building-geom";
import type { BuildingData, BuildingKind, Campus } from "@/lib/game/campus-data";
import { BoxBatch, FootprintMass, pushEdgeBand, pushOnEdge, pushPerimeterBand, type BoxItem } from "./primitives";

export type BuildingProps = { b: BuildingData; campus: Campus };

function pushFramedWindow(
  recess: BoxItem[],
  glass: BoxItem[],
  trim: BoxItem[],
  e: BuildingEdge,
  s: number,
  y: number,
  w: number,
  h: number,
  shutters?: BoxItem[],
) {
  pushOnEdge(recess, e, s, y, 0.03, w, h, 0.06);
  pushOnEdge(glass, e, s, y, 0.06, w - 0.14, h - 0.14, 0.04);
  // Perimeter frame + cross mullions
  pushOnEdge(trim, e, s, y + h / 2 - 0.05, 0.1, w + 0.14, 0.12, 0.1);
  pushOnEdge(trim, e, s, y - h / 2 + 0.04, 0.12, w + 0.2, 0.14, 0.16);
  pushOnEdge(trim, e, s - w / 2 + 0.05, y, 0.1, 0.1, h, 0.09);
  pushOnEdge(trim, e, s + w / 2 - 0.05, y, 0.1, 0.1, h, 0.09);
  pushOnEdge(trim, e, s, y, 0.09, w - 0.14, 0.05, 0.05);
  pushOnEdge(trim, e, s, y, 0.09, 0.05, h - 0.14, 0.05);
  if (shutters) {
    const sw = Math.min(0.45, w * 0.36);
    pushOnEdge(shutters, e, s - w / 2 - sw / 2 - 0.05, y, 0.08, sw, h, 0.06);
    pushOnEdge(shutters, e, s + w / 2 + sw / 2 + 0.05, y, 0.08, sw, h, 0.06);
  }
}

function pushDoor(
  recess: BoxItem[],
  glass: BoxItem[],
  trim: BoxItem[],
  e: BuildingEdge,
  s: number,
  groundY: number,
  w = 2.0,
  h = 2.5,
) {
  const yc = groundY + h / 2;
  pushOnEdge(recess, e, s, yc, 0.03, w, h, 0.08);
  pushOnEdge(glass, e, s, yc + 0.25, 0.07, w - 0.28, h - 0.75, 0.04);
  pushOnEdge(trim, e, s, groundY + h, 0.12, w + 0.24, 0.16, 0.14);
  pushOnEdge(trim, e, s - w / 2, yc, 0.1, 0.14, h, 0.12);
  pushOnEdge(trim, e, s + w / 2, yc, 0.1, 0.14, h, 0.12);
  pushOnEdge(trim, e, s, yc, 0.09, 0.08, h - 0.1, 0.07);
}

/** 1898 Tudor Revival Whitney Stables — Education Hall (20-pt inverted-T, 139.7 × 54.3 m). */
export function EducationHall({ b, campus }: BuildingProps) {
  const { mats, batches, roofs, cupolas, crossGables, clock, canopy } = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const frame = obbFrame(b);
    const g = b.top - b.height;
    const wingEave = g + 4.4;
    const wingRidge = g + 9.5;
    const centerEave = g + 5.6;
    const centerRidge = g + 11.2;

    const stuccoMat = wallMat("stucco", "#D2C29E", 0.5);
    const brickMat = wallMat("brick", "#783B30", 0.5);
    const timberMat = wallMat("flat", "#4A3628", 1, 0.9);
    const slateMat = wallMat("flat", "#4A525B", 1, 0.88);
    const recessMat = wallMat("flat", "#1B1E22", 1, 0.95);
    const winGlass = glassMat("#26323C", 0.18, 0.45);
    const bronzeMat = wallMat("flat", "#4E3B28", 1, 0.45, 0.65);
    const clockFaceMat = wallMat("flat", "#ECE4CE", 1, 0.75);

    const brick: BoxItem[] = [];
    const timber: BoxItem[] = [];
    const stucco: BoxItem[] = [];
    const slate: BoxItem[] = [];
    const recess: BoxItem[] = [];
    const glass: BoxItem[] = [];

    // Perimeter brick water-table base + Tudor half-timbering + casement windows
    const baseH = g + 1.35 - (b.base - 1);
    const baseY = b.base - 1 + baseH / 2;
    pushPerimeterBand(brick, edges, baseY, baseH, 0.24, 0.04);
    pushPerimeterBand(timber, edges, g + 1.4, 0.18, 0.28, 0.05);
    pushPerimeterBand(timber, edges, wingEave - 0.12, 0.24, 0.34, 0.08);
    pushPerimeterBand(timber, edges, g + 3.05, 0.14, 0.12, 0.05);

    for (const e of edges) {
      if (e.len < 3) continue;
      // Vertical brick piers every ~6.5 m
      const nPiers = Math.max(2, Math.round(e.len / 6.5) + 1);
      for (let i = 0; i < nPiers; i++) {
        const s = -e.len / 2 + (i * e.len) / (nPiers - 1);
        pushOnEdge(brick, e, s, baseY + 0.1, 0.14, 0.42, baseH + 0.2, 0.3);
      }
      // Half-timber vertical studs every ~1.8 m
      const nStuds = Math.floor(e.len / 1.8);
      for (let i = 1; i < nStuds; i++) {
        const s = -e.len / 2 + i * (e.len / nStuds);
        pushOnEdge(timber, e, s, (g + 1.4 + wingEave) / 2, 0.06, 0.13, wingEave - (g + 1.4), 0.1);
      }
      // Casement windows along long edges
      if (e.len >= 8) {
        const nWin = Math.max(1, Math.floor((e.len - 3.6) / 4.2));
        for (let i = 0; i < nWin; i++) {
          const s = -((nWin - 1) * 4.2) / 2 + i * 4.2;
          pushFramedWindow(recess, glass, timber, e, s, g + 2.45, 1.35, 1.65);
        }
      }
    }

    // Compound steep slate gable roofs over the real 20-pt OSM footprint
    const rects = footprintRects(b, 1.4);
    const roofList = rects.map((r) => {
      const w = r.x1 - r.x0;
      const d = r.z1 - r.z0;
      const along: "x" | "z" = w >= d ? "x" : "z";
      const span = Math.min(w, d);
      const rise = Math.max(3.6, Math.min(5.2, span * 0.28));
      const [wx, wz] = frame.toWorld((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2);
      return {
        geom: gabledRoofGeom(w, d, rise, along, 0.65),
        pos: [wx, wingEave, wz] as [number, number, number],
        rotY: frame.rotY,
      };
    });

    // Projecting taller triple-gabled central pavilion over SSE edge e7 (B≈169°, L≈26.1)
    const sseEdges = edgesFacing(edges, 169, 30);
    const centerEdge =
      sseEdges.find((e) => e.len > 20 && e.len < 35) ?? edgeFacing(edges, 169, 30) ?? edges[0];
    const sideSse = sseEdges.filter((e) => e !== centerEdge && e.len > 30);

    const pavDepth = 17.5;
    const pavPos = onEdge(centerEdge, 0, (wingEave - 0.2 + centerEave) / 2, -pavDepth / 2);
    stucco.push({
      pos: pavPos,
      size: [centerEdge.len + 0.4, centerEave - wingEave + 0.2, pavDepth],
      rot: [0, centerEdge.rotY, 0],
    });
    // Timber bands on upper center pavilion
    pushEdgeBand(timber, centerEdge, centerEave - 0.14, 0.24, 0.36, 0.14);
    for (let i = -5; i <= 5; i++) {
      pushOnEdge(timber, centerEdge, i * 2.2, (wingEave + centerEave) / 2, 0.1, 0.14, centerEave - wingEave, 0.12);
    }

    // Main center pavilion roof + 3 front-facing cross-gables
    const gableMeshes: {
      roof: THREE.BufferGeometry;
      tri: THREE.BufferGeometry;
      pos: [number, number, number];
      triPos: [number, number, number];
      rotY: number;
    }[] = [];

    const addCrossGable = (e: BuildingEdge, s: number, baseY0: number, span: number, depth: number, rise: number) => {
      const rPos = onEdge(e, s, baseY0, -depth / 2 + 0.35);
      const tPos = onEdge(e, s, baseY0, 0.42);
      gableMeshes.push({
        roof: gabledRoofGeom(span, depth, rise, "z", 0.45),
        tri: gableTriangleGeom(span - 0.1, rise - 0.05),
        pos: rPos,
        triPos: tPos,
        rotY: e.rotY,
      });
      // Vertical king-post + collar beam on gable face
      pushOnEdge(timber, e, s, baseY0 + rise * 0.48, 0.48, 0.16, rise * 0.9, 0.1);
      pushOnEdge(timber, e, s, baseY0 + rise * 0.4, 0.48, span * 0.56, 0.14, 0.1);
      if (span <= 7.5) {
        pushFramedWindow(recess, glass, timber, e, s, baseY0 + 1.05, 1.35, 1.35);
      }
    };

    // Triple-gable central pavilion (center gable reaches centerRidge = g + 11.2)
    addCrossGable(centerEdge, 0, centerEave, 10.0, 14.0, centerRidge - centerEave);
    addCrossGable(centerEdge, -8.2, centerEave - 0.1, 7.2, 11.5, 4.1);
    addCrossGable(centerEdge, 8.2, centerEave - 0.1, 7.2, 11.5, 4.1);
    // Upper pavilion flanking windows
    pushFramedWindow(recess, glass, timber, centerEdge, -8.2, centerEave - 0.55, 1.6, 1.35);
    pushFramedWindow(recess, glass, timber, centerEdge, 8.2, centerEave - 0.55, 1.6, 1.35);

    // Symmetric cross-gables & dormers on SSE east/west wings
    for (const we of sideSse) {
      for (const frac of [-0.36, 0, 0.36]) {
        addCrossGable(we, we.len * frac, wingEave, 5.2, 8.5, 3.2);
      }
      for (const frac of [-0.18, 0.18]) {
        addCrossGable(we, we.len * frac, wingEave + 1.2, 2.0, 3.2, 1.4);
      }
    }

    // Center SSE entrance door + hipped slate canopy
    const entryGround = campus.heightAt(centerEdge.mid[0], centerEdge.mid[1]);
    pushDoor(recess, glass, timber, centerEdge, 0, entryGround, 3.2, 2.8);
    const canopyEave = g + 3.2;
    const canopyDepth = 3.2;
    const canopyW = 9.6;
    const canopyRoof = {
      geom: hippedRoofGeom(canopyW, canopyDepth, 1.3, 0.35),
      pos: onEdge(centerEdge, 0, canopyEave, canopyDepth / 2 + 0.1),
      rotY: centerEdge.rotY,
    };
    pushOnEdge(timber, centerEdge, 0, canopyEave - 0.14, canopyDepth / 2 + 0.1, canopyW + 0.2, 0.24, canopyDepth + 0.2);
    for (const sx of [-4.2, -1.6, 1.6, 4.2]) {
      const [px, , pz] = onEdge(centerEdge, sx, 0, canopyDepth - 0.2);
      const py = campus.heightAt(px, pz);
      const pierH = Math.max(0.8, g + 1.4 - py);
      pushOnEdge(brick, centerEdge, sx, py + pierH / 2, canopyDepth - 0.2, 0.55, pierH, 0.55);
      const postH = Math.max(0.5, canopyEave - 0.2 - (py + pierH));
      pushOnEdge(timber, centerEdge, sx, py + pierH + postH / 2, canopyDepth - 0.2, 0.22, postH, 0.22);
    }

    // Giant circular bronze clock in center gable peak
    const clockPos = onEdge(centerEdge, 0, centerEave + 2.45, 0.52);

    // 5 square louvered ridge cupolas along the main E-W spine
    const cupolaOffsets = [-46, -24, 0, 24, 46];
    const cupolaList = cupolaOffsets.map((s) => {
      const yBase = s === 0 ? centerRidge - 0.55 : wingRidge - 0.65;
      const inDist = s === 0 ? 7.5 : 15.0;
      return { pos: onEdge(centerEdge, s, yBase, -inDist), rotY: centerEdge.rotY };
    });

    // 4 tall red-brick chimneys along the ridge
    for (const s of [-56, -14, 14, 56]) {
      const p = onEdge(centerEdge, s, wingRidge + 0.6, -15.0);
      brick.push({ pos: p, size: [1.2, 3.4, 1.2], rot: [0, centerEdge.rotY, 0] });
      slate.push({ pos: [p[0], p[1] + 1.8, p[2]], size: [1.45, 0.24, 1.45], rot: [0, centerEdge.rotY, 0] });
    }

    return {
      mats: { stuccoMat, brickMat, timberMat, slateMat, recessMat, winGlass, bronzeMat, clockFaceMat, wingEave },
      batches: { brick, timber, stucco, slate, recess, glass },
      roofs: roofList,
      cupolas: cupolaList,
      crossGables: gableMeshes,
      clock: { pos: clockPos, rotY: centerEdge.rotY },
      canopy: canopyRoof,
    };
  }, [b, campus]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={mats.wingEave} wall={mats.stuccoMat} roof={mats.slateMat} />
      <BoxBatch items={batches.brick} material={mats.brickMat} />
      <BoxBatch items={batches.stucco} material={mats.stuccoMat} />
      <BoxBatch items={batches.timber} material={mats.timberMat} />
      <BoxBatch items={batches.slate} material={mats.slateMat} />
      <BoxBatch items={batches.recess} material={mats.recessMat} castShadow={false} />
      <BoxBatch items={batches.glass} material={mats.winGlass} castShadow={false} />
      {roofs.map((r, i) => (
        <mesh key={i} geometry={r.geom} material={mats.slateMat} position={r.pos} rotation={[0, r.rotY, 0]} castShadow receiveShadow />
      ))}
      {crossGables.map((cg, i) => (
        <group key={i}>
          <mesh geometry={cg.roof} material={mats.slateMat} position={cg.pos} rotation={[0, cg.rotY, 0]} castShadow receiveShadow />
          <mesh geometry={cg.tri} material={mats.stuccoMat} position={cg.triPos} rotation={[0, cg.rotY, 0]} castShadow receiveShadow />
        </group>
      ))}
      <mesh geometry={canopy.geom} material={mats.slateMat} position={canopy.pos} rotation={[0, canopy.rotY, 0]} castShadow receiveShadow />
      {/* Center gable bronze clock */}
      <group position={clock.pos} rotation={[0, clock.rotY, 0]}>
        <mesh rotation={[Math.PI / 2, 0, 0]} material={mats.bronzeMat}>
          <cylinderGeometry args={[1.18, 1.18, 0.14, 24]} />
        </mesh>
        <mesh position={[0, 0, 0.08]} rotation={[Math.PI / 2, 0, 0]} material={mats.clockFaceMat}>
          <cylinderGeometry args={[1.02, 1.02, 0.04, 24]} />
        </mesh>
        <mesh position={[0, 0.34, 0.12]} material={mats.timberMat}>
          <boxGeometry args={[0.09, 0.72, 0.04]} />
        </mesh>
        <mesh position={[0.24, -0.02, 0.12]} rotation={[0, 0, -Math.PI / 2.2]} material={mats.timberMat}>
          <boxGeometry args={[0.09, 0.52, 0.04]} />
        </mesh>
      </group>
      {/* Ridge cupolas */}
      {cupolas.map((c, i) => (
        <group key={i} position={c.pos} rotation={[0, c.rotY, 0]}>
          <mesh position={[0, 0.9, 0]} material={mats.stuccoMat} castShadow>
            <boxGeometry args={[1.9, 1.8, 1.9]} />
          </mesh>
          <mesh position={[0, 1.0, 0]} material={mats.timberMat}>
            <boxGeometry args={[1.98, 0.72, 1.1]} />
          </mesh>
          <mesh position={[0, 1.0, 0]} material={mats.timberMat}>
            <boxGeometry args={[1.1, 0.72, 1.98]} />
          </mesh>
          <mesh position={[0, 2.85, 0]} rotation={[0, Math.PI / 4, 0]} material={mats.slateMat} castShadow>
            <coneGeometry args={[1.65, 2.1, 4]} />
          </mesh>
          <mesh position={[0, 4.15, 0]} material={mats.bronzeMat}>
            <cylinderGeometry args={[0.03, 0.05, 0.75, 6]} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

/** Henry C. Foley Hall (formerly Midge Karr) — hybrid N/E modern brick + S 1898 shingled Whitney Gym. */
export function FoleyHall({ b, campus }: BuildingProps) {
  const { mats, batches, gymRoof, crossGables, finials, neDrum, porchRoof } = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const g = b.top - b.height;
    const modTop = g + 7.6;
    const gymEave = g + 6.0;
    const gymRidge = g + 10.2;

    const brickMat = wallMat("brick", "#A89F91", 0.5);
    const bronzeMat = wallMat("flat", "#262422", 1, 0.5, 0.45);
    const flatRoofMat = wallMat("flat", "#34383E", 1, 0.92);
    const shingleMat = wallMat("siding", "#44302B", 0.65);
    const stoneMat = wallMat("fieldstone", "#7A7060", 0.5);
    const gableStuccoMat = wallMat("stucco", "#A6947A", 0.5);
    const slateMat = wallMat("flat", "#363A40", 1, 0.88);
    const whiteMat = wallMat("flat", "#E6E2D8", 1, 0.85);
    const rtuMat = wallMat("flat", "#B4B8BC", 1, 0.55, 0.3);
    const darkGlass = glassMat("#26302E", 0.16, 0.5);

    const bronze: BoxItem[] = [];
    const glass: BoxItem[] = [];
    const shingle: BoxItem[] = [];
    const stone: BoxItem[] = [];
    const white: BoxItem[] = [];
    const rtu: BoxItem[] = [];

    // Wing A: Modern N & E tan-taupe brick with dark-bronze coping & 2-story ribbon windows
    pushPerimeterBand(bronze, edges, modTop - 0.08, 0.24, 0.34, 0.05);
    for (const e of edges) {
      if (e.len < 6) continue;
      // Skip southernmost faces covered by the 1898 Whitney Gym
      if (e.mid[1] > 783) continue;
      pushEdgeBand(bronze, e, g + 3.65, 0.22, 0.16, 0.06);
      const rw = e.len - 2.6;
      if (rw > 2) {
        for (const ry of [g + 2.0, g + 5.3]) {
          pushOnEdge(bronze, e, 0, ry, 0.04, rw, 1.95, 0.08);
          pushOnEdge(glass, e, 0, ry, 0.08, rw - 0.18, 1.75, 0.04);
          const nMul = Math.floor(rw / 1.8);
          for (let i = 1; i < nMul; i++) {
            const s = -rw / 2 + i * (rw / nMul);
            pushOnEdge(bronze, e, s, ry, 0.11, 0.08, 1.85, 0.08);
          }
        }
      }
    }

    // Recessed SE modern entrance canopy on East edge (e7, B≈86°)
    const eastEdge = edgeFacing(edges, 86, 25);
    if (eastEdge) {
      const es = eastEdge.len * 0.16;
      pushOnEdge(bronze, eastEdge, es, g + 3.4, 1.4, 8.5, 0.34, 2.8);
      pushOnEdge(glass, eastEdge, es, g + 1.6, 0.1, 5.2, 3.0, 0.06);
    }

    // Rounded NE accent drum
    const drumPos: [number, number, number] = [780.0, g + 3.8, 742.0];

    // 3 RTUs on flat modern roof
    for (const [rx, rz] of [
      [773, 748],
      [775, 761],
      [770, 770],
    ]) {
      rtu.push({ pos: [rx, modTop + 0.7, rz], size: [3.2, 1.4, 2.2] });
    }

    // Wing B: South historic 1898 Whitney Gym (~44 m E-W × 16.5 m N-S, centered at (763, 786.5))
    const southEdge = edgeFacing(edges, 176, 25) ?? edges[0];
    const gymRotY = southEdge.rotY;
    const gymCenter: [number, number] = [763.0, 786.5];
    const gymW = 44.0;
    const gymD = 16.5;
    const gymBodyH = gymEave - (b.base - 1);
    shingle.push({
      pos: [gymCenter[0], b.base - 1 + gymBodyH / 2, gymCenter[1]],
      size: [gymW, gymBodyH, gymD],
      rot: [0, gymRotY, 0],
    });
    // Fieldstone base
    const stoneH = g + 1.8 - (b.base - 1);
    stone.push({
      pos: [gymCenter[0], b.base - 1 + stoneH / 2, gymCenter[1]],
      size: [gymW + 0.44, stoneH, gymD + 0.44],
      rot: [0, gymRotY, 0],
    });
    // Steep dark slate gable roof reaching gymRidge = g + 10.2
    const roofObj = {
      geom: gabledRoofGeom(gymW + 0.6, gymD + 0.7, gymRidge - gymEave, "x", 0.65),
      pos: [gymCenter[0], gymEave, gymCenter[1]] as [number, number, number],
      rotY: gymRotY,
    };

    // Synthetic south face edge of Wing B for clean cross-gable/porch placement
    const sn: [number, number] = [Math.sin(gymRotY), Math.cos(gymRotY)];
    const sr: [number, number] = [sn[1], -sn[0]];
    const atGymS = (s: number, y: number, out: number): [number, number, number] => [
      gymCenter[0] + sr[0] * s + sn[0] * (gymD / 2 + out),
      y,
      gymCenter[1] + sr[1] * s + sn[1] * (gymD / 2 + out),
    ];

    const cgList: {
      roof: THREE.BufferGeometry;
      tri: THREE.BufferGeometry;
      pos: [number, number, number];
      triPos: [number, number, number];
      rotY: number;
    }[] = [];
    const finialList: [number, number, number][] = [];

    // 3 crisp white-trimmed central cross-gables facing south
    for (const s of [-10, 0, 10]) {
      const span = 5.8;
      const rise = 3.6;
      const depth = 6.2;
      cgList.push({
        roof: gabledRoofGeom(span, depth, rise, "z", 0.45),
        tri: gableTriangleGeom(span - 0.1, rise - 0.08),
        pos: atGymS(s, gymEave, -depth / 2 + 0.35),
        triPos: atGymS(s, gymEave, 0.4),
        rotY: gymRotY,
      });
      finialList.push(atGymS(s, gymEave + rise + 0.55, 0.42));
      white.push({ pos: atGymS(s, gymEave + 1.15, 0.46), size: [1.8, 1.5, 0.14], rot: [0, gymRotY, 0] });
      glass.push({ pos: atGymS(s, gymEave + 1.15, 0.52), size: [1.45, 1.2, 0.06], rot: [0, gymRotY, 0] });
    }
    // White eave fascia along Wing B south face + regular 2nd-floor windows
    white.push({ pos: atGymS(0, gymEave - 0.12, 0.25), size: [gymW + 0.8, 0.28, 0.35], rot: [0, gymRotY, 0] });
    for (let s = -18; s <= 18; s += 4.5) {
      white.push({ pos: atGymS(s, g + 4.0, 0.08), size: [1.5, 1.8, 0.12], rot: [0, gymRotY, 0] });
      glass.push({ pos: atGymS(s, g + 4.0, 0.14), size: [1.2, 1.5, 0.05], rot: [0, gymRotY, 0] });
    }

    // White-post covered south porch (16 × 2.8 m)
    const porchW = 16.0;
    const porchD = 2.8;
    const porchEave = g + 2.9;
    white.push({ pos: atGymS(0, porchEave - 0.12, porchD / 2), size: [porchW, 0.24, porchD], rot: [0, gymRotY, 0] });
    for (let i = -3; i <= 3; i++) {
      const sx = i * (porchW / 6.6);
      const [px, , pz] = atGymS(sx, 0, porchD - 0.2);
      const py = campus.heightAt(px, pz);
      const ch = Math.max(0.8, porchEave - 0.2 - py);
      white.push({ pos: [px, py + ch / 2, pz], size: [0.22, ch, 0.22], rot: [0, gymRotY, 0] });
    }
    const pRoof = {
      geom: hippedRoofGeom(porchW, porchD, 0.85, 0.3),
      pos: atGymS(0, porchEave, porchD / 2),
      rotY: gymRotY,
    };

    // Tall fieldstone exterior chimney on west end of Wing B
    const chimPos: [number, number, number] = [
      gymCenter[0] - sr[0] * (gymW / 2 + 0.6),
      g + 5.6,
      gymCenter[1] - sr[1] * (gymW / 2 + 0.6),
    ];
    stone.push({ pos: chimPos, size: [1.4, 11.2, 1.8], rot: [0, gymRotY, 0] });

    return {
      mats: {
        brickMat,
        bronzeMat,
        flatRoofMat,
        shingleMat,
        stoneMat,
        gableStuccoMat,
        slateMat,
        whiteMat,
        rtuMat,
        darkGlass,
        modTop,
      },
      batches: { bronze, glass, shingle, stone, white, rtu },
      gymRoof: roofObj,
      crossGables: cgList,
      finials: finialList,
      neDrum: drumPos,
      porchRoof: pRoof,
    };
  }, [b, campus]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={mats.modTop} wall={mats.brickMat} roof={mats.flatRoofMat} />
      <BoxBatch items={batches.bronze} material={mats.bronzeMat} />
      <BoxBatch items={batches.shingle} material={mats.shingleMat} />
      <BoxBatch items={batches.stone} material={mats.stoneMat} />
      <BoxBatch items={batches.white} material={mats.whiteMat} />
      <BoxBatch items={batches.rtu} material={mats.rtuMat} />
      <BoxBatch items={batches.glass} material={mats.darkGlass} castShadow={false} />
      {/* Rounded NE modern drum */}
      <group position={neDrum}>
        <mesh material={mats.brickMat} castShadow receiveShadow>
          <cylinderGeometry args={[4.2, 4.2, 7.6, 20]} />
        </mesh>
        <mesh position={[0, -1.6, 0]} material={mats.darkGlass}>
          <cylinderGeometry args={[4.28, 4.28, 1.8, 20]} />
        </mesh>
        <mesh position={[0, 1.6, 0]} material={mats.darkGlass}>
          <cylinderGeometry args={[4.28, 4.28, 1.8, 20]} />
        </mesh>
        <mesh position={[0, 3.78, 0]} material={mats.bronzeMat}>
          <cylinderGeometry args={[4.35, 4.35, 0.24, 20]} />
        </mesh>
      </group>
      {/* Historic Whitney Gym roof, cross-gables, finials & south porch */}
      <mesh geometry={gymRoof.geom} material={mats.slateMat} position={gymRoof.pos} rotation={[0, gymRoof.rotY, 0]} castShadow receiveShadow />
      {crossGables.map((cg, i) => (
        <group key={i}>
          <mesh geometry={cg.roof} material={mats.slateMat} position={cg.pos} rotation={[0, cg.rotY, 0]} castShadow receiveShadow />
          <mesh geometry={cg.tri} material={mats.gableStuccoMat} position={cg.triPos} rotation={[0, cg.rotY, 0]} castShadow receiveShadow />
        </group>
      ))}
      {finials.map((pos, i) => (
        <mesh key={i} position={pos} material={mats.whiteMat}>
          <coneGeometry args={[0.14, 1.1, 6]} />
        </mesh>
      ))}
      <mesh geometry={porchRoof.geom} material={mats.slateMat} position={porchRoof.pos} rotation={[0, porchRoof.rotY, 0]} castShadow receiveShadow />
    </group>
  );
}

/** Sculpture Studio — barn-red clapboard & weathered red gable roof over tall concrete foundation. */
export function SculptureStudio({ b, campus }: BuildingProps) {
  const { mats, batches, mainRoof, entryRoof, entryTri } = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const g = b.top - b.height;
    const eaveY = g + 4.4;
    const rise = Math.max(2.4, b.height - 4.4);

    const wall = wallMat("siding", "#8A3B31", 0.65);
    const roof = wallMat("flat", "#863C34", 1, 0.9);
    const found = wallMat("flat", "#9D9484", 1, 0.94);
    const dark = wallMat("flat", "#3C4045", 1, 0.6, 0.35);
    const winGlass = glassMat("#252F37", 0.2, 0.4);

    const foundItems: BoxItem[] = [];
    const darkItems: BoxItem[] = [];
    const glassItems: BoxItem[] = [];
    const wallItems: BoxItem[] = [];

    const fH = g + 1.7 - (b.base - 1);
    pushPerimeterBand(foundItems, edges, b.base - 1 + fH / 2, fH, 0.26, 0.06);

    const neEdge = edgeFacing(edges, 48, 30) ?? edges[0];
    const swEdge = edgeFacing(edges, 228, 30);

    for (const s of [-9.5, -3.2, 3.2, 9.5]) {
      if (swEdge) pushFramedWindow(darkItems, glassItems, darkItems, swEdge, s, g + 2.95, 1.25, 1.35);
    }
    for (const s of [-9.5, 9.5]) {
      pushFramedWindow(darkItems, glassItems, darkItems, neEdge, s, g + 2.95, 1.25, 1.35);
    }

    // Shallow NE cross-gable entry with double dark metal doors
    const eg = campus.heightAt(neEdge.mid[0], neEdge.mid[1]);
    pushOnEdge(wallItems, neEdge, 0, (eg + eaveY) / 2, 0.4, 4.0, Math.max(2.5, eaveY - eg), 0.85);
    pushOnEdge(darkItems, neEdge, 0, eg + 1.25, 0.86, 2.2, 2.5, 0.12);

    const mRoof = {
      geom: gabledRoofGeom(neEdge.len + 0.4, 12.6, rise, "x", 0.55),
      pos: [b.obb.x, eaveY, b.obb.z] as [number, number, number],
      rotY: neEdge.rotY,
    };
    const eRoof = {
      geom: gabledRoofGeom(4.2, 2.2, 1.8, "z", 0.35),
      pos: onEdge(neEdge, 0, eaveY - 0.1, 0.25),
      rotY: neEdge.rotY,
    };
    const eTri = {
      geom: gableTriangleGeom(4.0, 1.7),
      pos: onEdge(neEdge, 0, eaveY - 0.1, 0.86),
      rotY: neEdge.rotY,
    };

    return {
      mats: { wall, roof, found, dark, winGlass, eaveY },
      batches: { foundItems, darkItems, glassItems, wallItems },
      mainRoof: mRoof,
      entryRoof: eRoof,
      entryTri: eTri,
    };
  }, [b, campus]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={mats.eaveY} wall={mats.wall} roof={mats.roof} />
      <BoxBatch items={batches.foundItems} material={mats.found} />
      <BoxBatch items={batches.wallItems} material={mats.wall} />
      <BoxBatch items={batches.darkItems} material={mats.dark} />
      <BoxBatch items={batches.glassItems} material={mats.winGlass} castShadow={false} />
      <mesh geometry={mainRoof.geom} material={mats.roof} position={mainRoof.pos} rotation={[0, mainRoof.rotY, 0]} castShadow receiveShadow />
      <mesh geometry={entryRoof.geom} material={mats.roof} position={entryRoof.pos} rotation={[0, entryRoof.rotY, 0]} castShadow receiveShadow />
      <mesh geometry={entryTri.geom} material={mats.wall} position={entryTri.pos} rotation={[0, entryTri.rotY, 0]} castShadow receiveShadow />
    </group>
  );
}

/** Unnamed 1898 Tudor Revival Whitney Stables Cottage (osm-way-615951720). */
export function StablesCottage({ b }: BuildingProps) {
  const { mats, batches, roofs, crossGables } = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const frame = obbFrame(b);
    const g = b.top - b.height;
    const eaveY = g + 4.8;

    const stucco = wallMat("stucco", "#B8A88C", 0.5);
    const brick = wallMat("brick", "#7C3D32", 0.5);
    const timber = wallMat("flat", "#4B3629", 1, 0.9);
    const slate = wallMat("flat", "#363B42", 1, 0.88);
    const winGlass = glassMat("#25313A", 0.2, 0.45);

    const brickItems: BoxItem[] = [];
    const timberItems: BoxItem[] = [];
    const glassItems: BoxItem[] = [];

    const bH = g + 1.3 - (b.base - 1);
    pushPerimeterBand(brickItems, edges, b.base - 1 + bH / 2, bH, 0.22, 0.04);
    pushPerimeterBand(timberItems, edges, g + 1.35, 0.16, 0.26, 0.05);
    pushPerimeterBand(timberItems, edges, eaveY - 0.12, 0.2, 0.3, 0.07);

    for (const e of edges) {
      if (e.len < 4) continue;
      const n = Math.max(1, Math.floor((e.len - 2.4) / 3.6));
      for (let i = 0; i < n; i++) {
        const s = -((n - 1) * 3.6) / 2 + i * 3.6;
        pushFramedWindow(timberItems, glassItems, timberItems, e, s, g + 2.7, 1.2, 1.5);
      }
    }

    const rects = footprintRects(b, 0.9);
    const roofList = rects.map((r) => {
      const w = r.x1 - r.x0;
      const d = r.z1 - r.z0;
      const along: "x" | "z" = w >= d ? "x" : "z";
      const [wx, wz] = frame.toWorld((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2);
      return {
        geom: gabledRoofGeom(w, d, Math.min(4.0, Math.min(w, d) * 0.32), along, 0.55),
        pos: [wx, eaveY, wz] as [number, number, number],
        rotY: frame.rotY,
      };
    });

    const northEdge = edgeFacing(edges, 350, 30) ?? edges[0];
    const cgList = [-5.8, 0, 5.8].map((s) => ({
      roof: gabledRoofGeom(4.2, 5.5, 2.8, "z", 0.35),
      tri: gableTriangleGeom(4.0, 2.7),
      pos: onEdge(northEdge, s, eaveY, -2.3),
      triPos: onEdge(northEdge, s, eaveY, 0.35),
      rotY: northEdge.rotY,
    }));

    // Red-brick chimney
    brickItems.push({ pos: [b.obb.x + 2.5, eaveY + 3.2, b.obb.z - 0.8], size: [1.0, 3.0, 1.0] });

    return {
      mats: { stucco, brick, timber, slate, winGlass, eaveY },
      batches: { brickItems, timberItems, glassItems },
      roofs: roofList,
      crossGables: cgList,
    };
  }, [b]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={mats.eaveY} wall={mats.stucco} roof={mats.slate} />
      <BoxBatch items={batches.brickItems} material={mats.brick} />
      <BoxBatch items={batches.timberItems} material={mats.timber} />
      <BoxBatch items={batches.glassItems} material={mats.winGlass} castShadow={false} />
      {roofs.map((r, i) => (
        <mesh key={i} geometry={r.geom} material={mats.slate} position={r.pos} rotation={[0, r.rotY, 0]} castShadow receiveShadow />
      ))}
      {crossGables.map((cg, i) => (
        <group key={i}>
          <mesh geometry={cg.roof} material={mats.slate} position={cg.pos} rotation={[0, cg.rotY, 0]} castShadow receiveShadow />
          <mesh geometry={cg.tri} material={mats.stucco} position={cg.triPos} rotation={[0, cg.rotY, 0]} castShadow receiveShadow />
        </group>
      ))}
    </group>
  );
}

/** Gerry House (Delbarton) — blush-pink stucco, slate hip roof, forest-green shutters, terracotta pots. */
export function GerryHouse({ b, campus }: BuildingProps) {
  const { mats, batches, roofs, pots } = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const frame = obbFrame(b);
    const g = b.top - b.height;
    const eaveY = g + 5.8;

    const stucco = wallMat("stucco", "#E5CAC1", 0.45);
    const slate = wallMat("flat", "#545B63", 1, 0.88);
    const white = wallMat("flat", "#F2F1ED", 1, 0.82);
    const shutter = wallMat("flat", "#1E3A32", 1, 0.85);
    const terra = wallMat("flat", "#A8644D", 1, 0.88);
    const dark = wallMat("flat", "#1B2026", 1, 0.9);
    const winGlass = glassMat("#283540", 0.18, 0.48);

    const whiteItems: BoxItem[] = [];
    const shutterItems: BoxItem[] = [];
    const darkItems: BoxItem[] = [];
    const glassItems: BoxItem[] = [];
    const stuccoItems: BoxItem[] = [];

    pushPerimeterBand(whiteItems, edges, eaveY - 0.14, 0.28, 0.42, 0.14);
    pushPerimeterBand(whiteItems, edges, g + 0.8, 0.18, 0.2, 0.05);

    const seEntry = edgeFacing(edges, 135, 50);
    for (const e of edges) {
      if (e.len < 6) continue;
      const n = Math.max(1, Math.floor((e.len - 3.0) / 3.8));
      for (let i = 0; i < n; i++) {
        const s = -((n - 1) * 3.8) / 2 + i * 3.8;
        if (e === seEntry && Math.abs(s) < 2.2) continue;
        pushFramedWindow(darkItems, glassItems, whiteItems, e, s, g + 2.0, 1.2, 1.85, shutterItems);
        pushFramedWindow(darkItems, glassItems, whiteItems, e, s, g + 4.45, 1.15, 1.6, shutterItems);
      }
    }

    // Ornate white classical SE courtyard entry surround
    if (seEntry) {
      const eg = campus.heightAt(seEntry.mid[0], seEntry.mid[1]);
      pushDoor(darkItems, glassItems, whiteItems, seEntry, 0, eg, 1.9, 2.7);
      pushOnEdge(whiteItems, seEntry, -1.3, eg + 1.55, 0.22, 0.34, 3.1, 0.34);
      pushOnEdge(whiteItems, seEntry, 1.3, eg + 1.55, 0.22, 0.34, 3.1, 0.34);
      pushOnEdge(whiteItems, seEntry, 0, eg + 3.25, 0.28, 3.2, 0.38, 0.48);
      pushOnEdge(whiteItems, seEntry, -0.7, eg + 3.65, 0.28, 1.25, 0.22, 0.36);
      pushOnEdge(whiteItems, seEntry, 0.7, eg + 3.65, 0.28, 1.25, 0.22, 0.36);
    }

    const rects = footprintRects(b, 0.95);
    const roofList = rects.map((r) => {
      const w = r.x1 - r.x0;
      const d = r.z1 - r.z0;
      const [wx, wz] = frame.toWorld((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2);
      return {
        geom: hippedRoofGeom(w, d, 2.4, 0.75),
        pos: [wx, eaveY, wz] as [number, number, number],
        rotY: frame.rotY,
      };
    });

    // Tall blush-stucco chimneys with terracotta pots
    const potList: [number, number, number][] = [];
    for (const r of roofList.slice(0, 4)) {
      const cy = eaveY + 2.4;
      stuccoItems.push({ pos: [r.pos[0], cy, r.pos[2]], size: [1.15, 2.8, 1.15], rot: [0, r.rotY, 0] });
      whiteItems.push({ pos: [r.pos[0], cy + 1.48, r.pos[2]], size: [1.35, 0.18, 1.35], rot: [0, r.rotY, 0] });
      potList.push([r.pos[0] - 0.26, cy + 1.76, r.pos[2]], [r.pos[0] + 0.26, cy + 1.76, r.pos[2]]);
    }

    return {
      mats: { stucco, slate, white, shutter, terra, dark, winGlass, eaveY },
      batches: { whiteItems, shutterItems, darkItems, glassItems, stuccoItems },
      roofs: roofList,
      pots: potList,
    };
  }, [b, campus]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={mats.eaveY} wall={mats.stucco} roof={mats.slate} />
      <BoxBatch items={batches.whiteItems} material={mats.white} />
      <BoxBatch items={batches.shutterItems} material={mats.shutter} />
      <BoxBatch items={batches.stuccoItems} material={mats.stucco} />
      <BoxBatch items={batches.darkItems} material={mats.dark} castShadow={false} />
      <BoxBatch items={batches.glassItems} material={mats.winGlass} castShadow={false} />
      {roofs.map((r, i) => (
        <mesh key={i} geometry={r.geom} material={mats.slate} position={r.pos} rotation={[0, r.rotY, 0]} castShadow receiveShadow />
      ))}
      {pots.map((pos, i) => (
        <mesh key={i} position={pos} material={mats.terra}>
          <cylinderGeometry args={[0.14, 0.17, 0.42, 8]} />
        </mesh>
      ))}
    </group>
  );
}

type EstateSpec = {
  surface: WallSurface;
  wall: string;
  roof: string;
  trim: string;
  frame?: string;
  shutter?: string;
  roofType: "hip" | "gable" | "flat";
  eaveRatio: number;
  stories: 1 | 2;
  chimneys?: number;
  dormers?: number;
  entryBearing?: number;
  sparse?: boolean;
  barnDoor?: boolean;
  porchBearing?: number;
};

const ESTATE_SPECS: Partial<Record<BuildingKind, EstateSpec>> = {
  tower: {
    surface: "stucco",
    wall: "#DED8CC",
    roof: "#856E57",
    trim: "#F0EEE8",
    roofType: "gable",
    eaveRatio: 0.67,
    stories: 2,
    chimneys: 1,
    entryBearing: 315,
  },
  simonson: {
    surface: "siding",
    wall: "#E6E4DE",
    roof: "#686C6F",
    trim: "#F4F3EF",
    roofType: "gable",
    eaveRatio: 0.64,
    stories: 2,
    dormers: 4,
    chimneys: 1,
    entryBearing: 68,
    porchBearing: 248,
  },
  balding: {
    surface: "stucco",
    wall: "#E2DFD7",
    roof: "#545254",
    trim: "#F0EEE8",
    roofType: "gable",
    eaveRatio: 0.66,
    stories: 2,
    chimneys: 1,
    entryBearing: 315,
  },
  greenlodge: {
    surface: "stucco",
    wall: "#DFDDD6",
    roof: "#444242",
    trim: "#EFECE6",
    frame: "#2A2E31",
    roofType: "hip",
    eaveRatio: 0.63,
    stories: 2,
    chimneys: 1,
  },
  whitney: {
    surface: "siding",
    wall: "#E3E0D8",
    roof: "#6A6462",
    trim: "#F0EEE8",
    roofType: "gable",
    eaveRatio: 0.62,
    stories: 2,
    chimneys: 2,
    dormers: 1,
    entryBearing: 225,
  },
  north: {
    surface: "stucco",
    wall: "#E4DDD0",
    roof: "#4B4947",
    trim: "#F2EFE9",
    roofType: "gable",
    eaveRatio: 0.63,
    stories: 2,
    entryBearing: 248,
  },
  bushbrown: {
    surface: "brick",
    wall: "#763C31",
    roof: "#6A6E71",
    trim: "#EBEAE4",
    shutter: "#2F4448",
    roofType: "hip",
    eaveRatio: 0.68,
    stories: 2,
    dormers: 5,
    chimneys: 3,
    entryBearing: 315,
    porchBearing: 315,
  },
  marylai: {
    surface: "stucco",
    wall: "#8C8276",
    roof: "#60635D",
    trim: "#D6D2CA",
    frame: "#2A2E32",
    roofType: "gable",
    eaveRatio: 0.68,
    stories: 2,
  },
  tytel: {
    surface: "brick",
    wall: "#8C4839",
    roof: "#42464A",
    trim: "#F0EFEB",
    shutter: "#3B4248",
    roofType: "gable",
    eaveRatio: 0.64,
    stories: 2,
    chimneys: 1,
  },
  print: {
    surface: "siding",
    wall: "#E2E0DA",
    roof: "#5C6062",
    trim: "#F0EEE8",
    roofType: "gable",
    eaveRatio: 0.62,
    stories: 1,
  },
  barn: {
    surface: "batten",
    wall: "#E0E0DC",
    roof: "#4A4946",
    trim: "#484744",
    frame: "#3A3936",
    roofType: "gable",
    eaveRatio: 0.62,
    stories: 1,
    sparse: true,
    barnDoor: true,
  },
  food: {
    surface: "brick",
    wall: "#8E5A4B",
    roof: "#3E4042",
    trim: "#C8CACB",
    frame: "#2B2D30",
    roofType: "flat",
    eaveRatio: 1.0,
    stories: 1,
    sparse: true,
  },
};

export function isStyledEstate(kind: BuildingKind) {
  return kind in ESTATE_SPECS;
}

/** Data-driven footprint-accurate renderer for estate houses, facilities, and LIU neighbors. */
export function StyledEstateHouse({ b, campus }: BuildingProps) {
  const spec = ESTATE_SPECS[b.kind] ?? ESTATE_SPECS.tower!;
  const { mats, batches, roofs, dormers } = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const frame = obbFrame(b);
    const g = b.top - b.height;
    const eaveY = spec.roofType === "flat" ? b.top : g + b.height * spec.eaveRatio;
    const rise = spec.roofType === "flat" ? 0 : Math.max(1.8, b.top - eaveY);

    const wall = wallMat(spec.surface, spec.wall, spec.surface === "siding" ? 0.6 : 0.5);
    const roof = wallMat("flat", spec.roof, 1, 0.89);
    const trim = wallMat("flat", spec.trim, 1, 0.84);
    const winFrame = wallMat("flat", spec.frame ?? spec.trim, 1, 0.72);
    const shutter = spec.shutter ? wallMat("flat", spec.shutter, 1, 0.86) : null;
    const dark = wallMat("flat", "#1D2228", 1, 0.92);
    const winGlass = glassMat("#283642", 0.18, 0.45);
    const chimMat = wallMat(spec.surface === "brick" ? "brick" : "stucco", spec.surface === "brick" ? spec.wall : spec.trim, 0.5);

    const trimItems: BoxItem[] = [];
    const frameItems: BoxItem[] = [];
    const shutterItems: BoxItem[] = [];
    const darkItems: BoxItem[] = [];
    const glassItems: BoxItem[] = [];
    const chimItems: BoxItem[] = [];

    pushPerimeterBand(trimItems, edges, eaveY - 0.1, spec.roofType === "flat" ? 0.22 : 0.24, 0.34, 0.08);

    const entryEdge = spec.entryBearing !== undefined ? edgeFacing(edges, spec.entryBearing, 50) : edges[0];
    const spacing = spec.sparse ? 6.5 : 3.6;

    for (const e of edges) {
      if (e.len < 4.5) continue;
      const n = Math.max(1, Math.floor((e.len - 2.6) / spacing));
      for (let i = 0; i < n; i++) {
        const s = -((n - 1) * spacing) / 2 + i * spacing;
        if (e === entryEdge && Math.abs(s) < 1.8) continue;
        pushFramedWindow(
          darkItems,
          glassItems,
          frameItems,
          e,
          s,
          g + (spec.stories === 1 ? 2.0 : 1.9),
          spec.sparse ? 1.0 : 1.15,
          spec.sparse ? 1.05 : 1.55,
          shutter ? shutterItems : undefined,
        );
        if (spec.stories === 2 && eaveY - g > 4.6) {
          pushFramedWindow(
            darkItems,
            glassItems,
            frameItems,
            e,
            s,
            g + 4.2,
            1.1,
            1.4,
            shutter ? shutterItems : undefined,
          );
        }
      }
    }

    if (entryEdge) {
      const eg = campus.heightAt(entryEdge.mid[0], entryEdge.mid[1]);
      if (spec.barnDoor) {
        pushOnEdge(frameItems, entryEdge, 0, eg + 1.7, 0.1, 4.0, 3.4, 0.16);
      } else {
        pushDoor(darkItems, glassItems, trimItems, entryEdge, 0, eg, 1.7, 2.4);
      }
    }

    // Optional porch canopy on posts
    if (spec.porchBearing !== undefined) {
      const pe = edgeFacing(edges, spec.porchBearing, 50);
      if (pe && pe.len >= 6) {
        const pw = Math.min(pe.len - 2, b.kind === "bushbrown" ? 7.5 : 14.0);
        const pd = 2.4;
        const py = g + 2.95;
        pushOnEdge(trimItems, pe, 0, py, pd / 2, pw, 0.24, pd);
        const cols = Math.max(2, Math.round(pw / 3.2) + 1);
        for (let i = 0; i < cols; i++) {
          const sx = -pw / 2 + 0.3 + (i * (pw - 0.6)) / (cols - 1);
          const [px, , pz] = onEdge(pe, sx, 0, pd - 0.2);
          const gy = campus.heightAt(px, pz);
          const ch = Math.max(0.8, py - 0.12 - gy);
          trimItems.push({ pos: [px, gy + ch / 2, pz], size: [0.22, ch, 0.22], rot: [0, pe.rotY, 0] });
        }
      }
    }

    // Compound roofs via footprintRects
    const roofList: { geom: THREE.BufferGeometry; pos: [number, number, number]; rotY: number }[] = [];
    if (spec.roofType !== "flat") {
      const rects = footprintRects(b, 0.95);
      for (const r of rects) {
        const w = r.x1 - r.x0;
        const d = r.z1 - r.z0;
        const along: "x" | "z" = w >= d ? "x" : "z";
        const [wx, wz] = frame.toWorld((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2);
        roofList.push({
          geom:
            spec.roofType === "hip"
              ? hippedRoofGeom(w, d, rise, 0.55)
              : gabledRoofGeom(w, d, rise, along, 0.55),
          pos: [wx, eaveY, wz],
          rotY: frame.rotY,
        });
      }
    }

    // Optional dormers along the longest edge
    const dormerList: { pos: [number, number, number]; rotY: number; geom: THREE.BufferGeometry }[] = [];
    if (spec.dormers && spec.roofType !== "flat") {
      const mainEdge = entryEdge && entryEdge.len >= 10 ? entryEdge : [...edges].sort((p, q) => q.len - p.len)[0];
      if (mainEdge) {
        const span = Math.min(mainEdge.len - 4, spec.dormers * 4.2);
        for (let i = 0; i < spec.dormers; i++) {
          const s = spec.dormers === 1 ? 0 : -span / 2 + (i * span) / (spec.dormers - 1);
          const dp = onEdge(mainEdge, s, eaveY + rise * 0.35, -1.6);
          trimItems.push({ pos: dp, size: [1.5, 1.35, 1.8], rot: [0, mainEdge.rotY, 0] });
          glassItems.push({ pos: onEdge(mainEdge, s, eaveY + rise * 0.35, -0.68), size: [0.95, 1.0, 0.06], rot: [0, mainEdge.rotY, 0] });
          dormerList.push({
            geom: gabledRoofGeom(1.75, 2.1, 0.85, "z", 0.2),
            pos: onEdge(mainEdge, s, eaveY + rise * 0.35 + 0.68, -1.6),
            rotY: mainEdge.rotY,
          });
        }
      }
    }

    // Optional chimneys
    if (spec.chimneys && spec.roofType !== "flat") {
      const n = spec.chimneys;
      for (let i = 0; i < n; i++) {
        const frac = n === 1 ? 0 : -0.28 + (i * 0.56) / (n - 1);
        const [cx, cz] = frame.toWorld(b.obb.length * frac, 0);
        chimItems.push({ pos: [cx, eaveY + rise + 0.4, cz], size: [1.0, 2.2, 1.0], rot: [0, frame.rotY, 0] });
      }
    }

    return {
      mats: { wall, roof, trim, winFrame, shutter, dark, winGlass, chimMat, eaveY },
      batches: { trimItems, frameItems, shutterItems, darkItems, glassItems, chimItems },
      roofs: roofList,
      dormers: dormerList,
    };
  }, [b, campus, spec]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={mats.eaveY} wall={mats.wall} roof={mats.roof} />
      <BoxBatch items={batches.trimItems} material={mats.trim} />
      <BoxBatch items={batches.frameItems} material={mats.winFrame} />
      {mats.shutter && <BoxBatch items={batches.shutterItems} material={mats.shutter} />}
      <BoxBatch items={batches.chimItems} material={mats.chimMat} />
      <BoxBatch items={batches.darkItems} material={mats.dark} castShadow={false} />
      <BoxBatch items={batches.glassItems} material={mats.winGlass} castShadow={false} />
      {roofs.map((r, i) => (
        <mesh key={i} geometry={r.geom} material={mats.roof} position={r.pos} rotation={[0, r.rotY, 0]} castShadow receiveShadow />
      ))}
      {dormers.map((d, i) => (
        <mesh key={i} geometry={d.geom} material={mats.roof} position={d.pos} rotation={[0, d.rotY, 0]} castShadow receiveShadow />
      ))}
    </group>
  );
}
