"use client";

import { useMemo } from "react";
import * as THREE from "three";
import type { BuildingEdge } from "@/lib/game/building-geom";
import { applyLookToMaterial } from "@/lib/game/look-uniforms";
import {
  edgeFacing,
  edgesFacing,
  onEdge,
  polygonEdges,
  wallMat,
} from "@/lib/game/building-geom";
import type { BuildingData, Campus, XZ } from "@/lib/game/campus-data";
import type { BoxItem } from "./primitives";
import {
  BoxBatch,
  FootprintMass,
  pushEdgeBand,
  pushOnEdge,
  pushPerimeterBand,
} from "./primitives";

export type BuildingProps = { b: BuildingData; campus: Campus };

function dot2(ax: number, az: number, bx: number, bz: number): number {
  return ax * bx + az * bz;
}

function sampleGround(campus: Campus, e: BuildingEdge, s: number, out = 0.4): number {
  const [x, , z] = onEdge(e, s, 0, out);
  return campus.heightAt(x, z);
}

/** Shared horizontal-strip helper between two signed offsets `s0 < s1` along an edge. */
function pushEdgeSpan(
  list: BoxItem[],
  e: BuildingEdge,
  s0: number,
  s1: number,
  yCenter: number,
  height: number,
  depth: number,
  out: number,
) {
  const w = s1 - s0;
  if (w <= 0.05) return;
  pushOnEdge(list, e, (s0 + s1) / 2, yCenter, out, w, height, depth);
}

/** Push a recessed dark-glass entrance assembly (used by Anna Rubin & Theobald). */
function pushRubinEntrance(
  lists: {
    backing: BoxItem[];
    glass: BoxItem[];
    frame: BoxItem[];
    silver: BoxItem[];
    concrete: BoxItem[];
  },
  campus: Campus,
  b: BuildingData,
  e: BuildingEdge,
  s: number,
  width: number,
  g: number,
  yTop: number,
  doubleDoor: boolean,
) {
  const localG = sampleGround(campus, e, s, 0.35);
  const yEmbed = Math.min(g, localG, b.base) - 0.35;
  const yDoorBot = Math.min(Math.max(localG, b.base - 0.15), yTop - 2.35);
  const totalH = Math.max(2.0, yTop - yEmbed);
  const openH = Math.max(2.0, yTop - yDoorBot);

  // Dark shadow backing strictly in front of wall (no coplanar face at out = 0)
  pushOnEdge(lists.backing, e, s, (yEmbed + yTop) / 2, 0.03, width, totalH, 0.04);

  // Dark-bronze portal surround (slightly deeper to accentuate recess)
  const frameT = 0.14;
  pushOnEdge(lists.frame, e, s - width / 2 + frameT / 2, (yEmbed + yTop) / 2, 0.09, frameT, totalH, 0.14);
  pushOnEdge(lists.frame, e, s + width / 2 - frameT / 2, (yEmbed + yTop) / 2, 0.09, frameT, totalH, 0.14);
  pushOnEdge(lists.frame, e, s, yTop - frameT / 2, 0.09, width, frameT, 0.14);

  // Glazing spanning opening above threshold
  pushOnEdge(lists.glass, e, s, (yDoorBot + yTop) / 2, 0.065, width - frameT * 1.6, openH - frameT, 0.02);

  // Horizontal transom bar
  const transomY = Math.min(yTop - 0.42, yDoorBot + 2.2);
  pushOnEdge(lists.frame, e, s, transomY, 0.1, width - frameT, 0.09, 0.06);
  // Base kickplate
  pushOnEdge(lists.frame, e, s, yDoorBot + 0.11, 0.1, width - frameT, 0.22, 0.06);

  if (doubleDoor) {
    const doorPairW = Math.min(width - frameT * 2, 2.0);
    // Center astragal
    pushOnEdge(lists.frame, e, s, (yDoorBot + transomY) / 2, 0.1, 0.07, transomY - yDoorBot, 0.06);
    // Door jambs (separating sidelights when wider than 2.4 m)
    if (width > doorPairW + 0.6) {
      pushOnEdge(lists.frame, e, s - doorPairW / 2, (yDoorBot + yTop) / 2, 0.1, 0.08, openH, 0.06);
      pushOnEdge(lists.frame, e, s + doorPairW / 2, (yDoorBot + yTop) / 2, 0.1, 0.08, openH, 0.06);
      // Center transom mullion above doors
      pushOnEdge(lists.frame, e, s, (transomY + yTop) / 2, 0.1, 0.06, yTop - transomY, 0.05);
    }
    // Silver push bars on both leaves
    const barY = yDoorBot + 1.02;
    const barW = doorPairW * 0.34;
    pushOnEdge(lists.silver, e, s - doorPairW * 0.25, barY, 0.12, barW, 0.04, 0.04);
    pushOnEdge(lists.silver, e, s + doorPairW * 0.25, barY, 0.12, barW, 0.04, 0.04);
  } else {
    // Single narrow exit door push bar
    const barW = Math.max(0.45, width - frameT * 2 - 0.22);
    pushOnEdge(lists.silver, e, s, yDoorBot + 1.02, 0.12, barW, 0.04, 0.04);
  }

  // Concrete threshold pad embedded into terrain
  const padTop = yDoorBot;
  const padBot = yEmbed;
  pushOnEdge(lists.concrete, e, s, (padBot + padTop) / 2, 0.28, width + 0.35, Math.max(0.25, padTop - padBot), 0.56);
}

/** Add projecting brick piers and recessed vertical slot openings along a long Rubin/Theobald facade. */
function pushRubinLongWall(
  lists: {
    brick: BoxItem[];
    backing: BoxItem[];
    glass: BoxItem[];
    frame: BoxItem[];
    silver: BoxItem[];
    concrete: BoxItem[];
  },
  campus: Campus,
  b: BuildingData,
  e: BuildingEdge,
  g: number,
  top: number,
  fasciaBot: number,
  withCenterEntrance: boolean,
) {
  const margin = 1.2;
  const span = Math.max(4, e.len - margin * 2);
  const bays = Math.max(2, Math.round(span / 9.5));
  const step = span / bays;
  const pierW = 0.8;
  const pierD = 0.45;
  const pierTop = top + 0.16;

  for (let i = 0; i <= bays; i++) {
    const s = -span / 2 + i * step;
    const localG = sampleGround(campus, e, s, pierD * 0.5);
    const yBot = Math.min(g, localG, b.base) - 0.5;
    pushOnEdge(lists.brick, e, s, (yBot + pierTop) / 2, pierD / 2, pierW, pierTop - yBot, pierD);
  }

  const centerBay = Math.floor(bays / 2);
  for (let i = 0; i < bays; i++) {
    const sBay = -span / 2 + (i + 0.5) * step;
    if (withCenterEntrance && i === centerBay) {
      pushRubinEntrance(lists, campus, b, e, sBay, 4.2, g, fasciaBot, true);
    } else if (i % 2 === 1 || (bays <= 5 && i === centerBay)) {
      pushRubinEntrance(lists, campus, b, e, sBay, 1.0, g, fasciaBot, false);
    }
  }
}

/** Push a low louvered rooftop mechanical hood / HVAC unit. */
function pushLouveredUnit(
  bodyList: BoxItem[],
  louverList: BoxItem[],
  capList: BoxItem[],
  pos: [number, number, number],
  w: number,
  h: number,
  d: number,
  rotY: number,
  slatCount = 4,
) {
  const [cx, cy, cz] = pos;
  const rot: [number, number, number] = [0, rotY, 0];
  bodyList.push({ pos, size: [w, h, d], rot });
  capList.push({ pos: [cx, cy + h / 2 + 0.04, cz], size: [w + 0.12, 0.08, d + 0.12], rot });

  const cos = Math.cos(rotY);
  const sin = Math.sin(rotY);
  const toWorld = (lx: number, ly: number, lz: number): [number, number, number] => [
    cx + lx * cos + lz * sin,
    cy + ly,
    cz - lx * sin + lz * cos,
  ];

  const spanH = h * 0.72;
  const yStart = -spanH / 2 + spanH / (slatCount * 2);
  const yStep = spanH / slatCount;
  for (let i = 0; i < slatCount; i++) {
    const ly = yStart + i * yStep;
    // Front & back (+Z / -Z)
    louverList.push({ pos: toWorld(0, ly, d / 2 + 0.025), size: [w - 0.24, 0.07, 0.04], rot });
    louverList.push({ pos: toWorld(0, ly, -d / 2 - 0.025), size: [w - 0.24, 0.07, 0.04], rot });
    // Left & right (+X / -X)
    louverList.push({ pos: toWorld(w / 2 + 0.025, ly, 0), size: [0.04, 0.07, d - 0.24], rot });
    louverList.push({ pos: toWorld(-w / 2 - 0.025, ly, 0), size: [0.04, 0.07, d - 0.24], rot });
  }
}

/* ============================================================================
 * 1. Anna Rubin Hall (osm-way-595698606)
 * ========================================================================== */

export function AnnaRubin({ b, campus }: BuildingProps) {
  const mats = useMemo(
    () => ({
      brick: wallMat("brick", "#9E785A", 0.5),
      roof: wallMat("flat", "#62605C", 1, 0.94),
      fascia: wallMat("stucco", "#DFCBB2", 0.35, 0.88),
      coping: wallMat("flat", "#36322E", 1, 0.45, 0.55),
      backing: wallMat("flat", "#141618", 1, 0.95),
      frame: wallMat("flat", "#2C2A28", 1, 0.42, 0.5),
      silver: wallMat("flat", "#D0D3D6", 1, 0.3, 0.78),
      concrete: wallMat("flat", "#C0B9AF", 1, 0.92),
      hvac: wallMat("flat", "#4A4E52", 1, 0.6, 0.35),
      glass: applyLookToMaterial(
        new THREE.MeshStandardMaterial({
          color: "#283742",
          roughness: 0.18,
          metalness: 0.38,
        }),
        { isGlass: true, bounce: 0.3 },
      ),
    }),
    [],
  );

  const data = useMemo(() => {
    const g = b.top - b.height;
    const top = b.top;
    const edges = polygonEdges(b.pts);

    const lists = {
      brick: [] as BoxItem[],
      fascia: [] as BoxItem[],
      coping: [] as BoxItem[],
      backing: [] as BoxItem[],
      glass: [] as BoxItem[],
      frame: [] as BoxItem[],
      silver: [] as BoxItem[],
      concrete: [] as BoxItem[],
      hvac: [] as BoxItem[],
      louvers: [] as BoxItem[],
    };

    const fasciaH = 0.85;
    const fasciaD = 0.22;
    const fasciaTop = top - 0.08;
    const fasciaBot = fasciaTop - fasciaH;

    // Continuous tan fascia + dark metal coping around entire perimeter
    pushPerimeterBand(lists.fascia, edges, fasciaTop - fasciaH / 2, fasciaH, fasciaD, fasciaD / 2);
    pushPerimeterBand(lists.coping, edges, top - 0.02, 0.12, 0.28, 0.12);

    const eNE = edgeFacing(edges, 40);
    const eSE = edgeFacing(edges, 130);
    const eSW = edgeFacing(edges, 220);
    const eNW = edgeFacing(edges, 310);

    // Short SW road end: windowless brick + recessed center 4.6 m entrance + corner exit niches
    if (eSW) {
      pushRubinEntrance(lists, campus, b, eSW, 0, 4.6, g, fasciaBot, true);
      const sCorner = Math.max(3.5, eSW.len / 2 - 1.1);
      pushRubinEntrance(lists, campus, b, eSW, -sCorner, 1.2, g, fasciaBot, false);
      pushRubinEntrance(lists, campus, b, eSW, sCorner, 1.2, g, fasciaBot, false);
    }

    // Short NE end: central recessed double-door exit + corner exit niches
    if (eNE) {
      pushRubinEntrance(lists, campus, b, eNE, 0, 3.2, g, fasciaBot, true);
      const sCorner = Math.max(3.5, eNE.len / 2 - 1.1);
      pushRubinEntrance(lists, campus, b, eNE, -sCorner, 1.2, g, fasciaBot, false);
      pushRubinEntrance(lists, campus, b, eNE, sCorner, 1.2, g, fasciaBot, false);
    }

    // Long SE quad wall & NW wall
    if (eSE) pushRubinLongWall(lists, campus, b, eSE, g, top, fasciaBot, true);
    if (eNW) pushRubinLongWall(lists, campus, b, eNW, g, top, fasciaBot, false);

    // Low dark rooftop HVAC units near center
    if (eSE) {
      pushLouveredUnit(lists.hvac, lists.louvers, lists.coping, onEdge(eSE, -6.5, top + 0.45, -13.5), 3.6, 0.9, 2.4, eSE.rotY, 3);
      pushLouveredUnit(lists.hvac, lists.louvers, lists.coping, onEdge(eSE, 4.5, top + 0.4, -12.8), 2.8, 0.8, 2.2, eSE.rotY, 3);
      pushLouveredUnit(lists.hvac, lists.louvers, lists.coping, onEdge(eSE, 11.0, top + 0.35, -14.2), 2.1, 0.7, 1.8, eSE.rotY, 2);
    }

    return lists;
  }, [b, campus]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={b.top} wall={mats.brick} roof={mats.roof} />
      <BoxBatch items={data.brick} material={mats.brick} />
      <BoxBatch items={data.fascia} material={mats.fascia} />
      <BoxBatch items={data.coping} material={mats.coping} />
      <BoxBatch items={data.backing} material={mats.backing} castShadow={false} />
      <BoxBatch items={data.glass} material={mats.glass} castShadow={false} />
      <BoxBatch items={data.frame} material={mats.frame} />
      <BoxBatch items={data.silver} material={mats.silver} />
      <BoxBatch items={data.concrete} material={mats.concrete} />
      <BoxBatch items={data.hvac} material={mats.hvac} />
      <BoxBatch items={data.louvers} material={mats.backing} castShadow={false} />
    </group>
  );
}

/* ============================================================================
 * 2. Theobald Science Center (osm-way-595698610)
 * ========================================================================== */

export function Theobald({ b, campus }: BuildingProps) {
  const mats = useMemo(
    () => ({
      brick: wallMat("brick", "#A27E60", 0.5),
      annexBrick: wallMat("brick", "#B88060", 0.5),
      roof: wallMat("flat", "#62605C", 1, 0.94),
      fascia: wallMat("stucco", "#DFCBB2", 0.35, 0.88),
      coping: wallMat("flat", "#36322E", 1, 0.45, 0.55),
      backing: wallMat("flat", "#141618", 1, 0.95),
      frame: wallMat("flat", "#2C2A28", 1, 0.42, 0.5),
      silver: wallMat("flat", "#D0D3D6", 1, 0.3, 0.78),
      concrete: wallMat("flat", "#C0B9AF", 1, 0.92),
      penthouse: wallMat("stucco", "#C6C4BE", 0.3, 0.85),
      hvacSilver: wallMat("flat", "#B8BDC2", 1, 0.36, 0.65),
      hvacDark: wallMat("flat", "#4A4E52", 1, 0.6, 0.35),
      louver: wallMat("flat", "#3A3E42", 1, 0.55, 0.4),
      glass: applyLookToMaterial(
        new THREE.MeshStandardMaterial({
          color: "#283742",
          roughness: 0.18,
          metalness: 0.38,
        }),
        { isGlass: true, bounce: 0.3 },
      ),
    }),
    [],
  );

  const data = useMemo(() => {
    const g = b.top - b.height;
    const top = b.top;
    const y0 = b.base - 1;
    const edges = polygonEdges(b.pts);

    const lists = {
      brick: [] as BoxItem[],
      annexBrick: [] as BoxItem[],
      annexRoof: [] as BoxItem[],
      fascia: [] as BoxItem[],
      coping: [] as BoxItem[],
      backing: [] as BoxItem[],
      glass: [] as BoxItem[],
      frame: [] as BoxItem[],
      silver: [] as BoxItem[],
      concrete: [] as BoxItem[],
      penthouse: [] as BoxItem[],
      hvacSilver: [] as BoxItem[],
      hvacDark: [] as BoxItem[],
      louver: [] as BoxItem[],
    };

    const eSW = edgeFacing(edges, 220); // e0 (~26.6 m)
    const eSE = edgeFacing(edges, 130); // e5 (~54.0 m)
    const eNE = edgeFacing(edges, 40); // e6 (~29.8 m)
    const eNW = edgeFacing(edges, 310); // e7 (~68.5 m)

    const fasciaH = 0.85;
    const fasciaD = 0.22;
    const fasciaTop = top - 0.08;
    const fasciaBot = fasciaTop - fasciaH;

    // Tan fascia + dark coping ONLY on the main body edges (e0, e5, e6, e7)
    const mainEdges = [eSW, eSE, eNE, eNW].filter((e): e is BuildingEdge => e !== null);
    for (const e of mainEdges) {
      pushEdgeBand(lists.fascia, e, fasciaTop - fasciaH / 2, fasciaH, fasciaD, fasciaD / 2, -fasciaD * 0.45);
      pushEdgeBand(lists.coping, e, top - 0.02, 0.12, 0.28, 0.12, -0.14);
    }

    // Short SW road end (e0)
    if (eSW) {
      pushRubinEntrance(lists, campus, b, eSW, 0, 4.6, g, fasciaBot, true);
      const sCorner = Math.max(3.5, eSW.len / 2 - 1.1);
      pushRubinEntrance(lists, campus, b, eSW, -sCorner, 1.2, g, fasciaBot, false);
      pushRubinEntrance(lists, campus, b, eSW, sCorner, 1.2, g, fasciaBot, false);
    }

    // Short NE end (e6)
    if (eNE) {
      pushRubinEntrance(lists, campus, b, eNE, 0, 3.2, g, fasciaBot, true);
      const sCorner = Math.max(3.5, eNE.len / 2 - 1.1);
      pushRubinEntrance(lists, campus, b, eNE, -sCorner, 1.2, g, fasciaBot, false);
      pushRubinEntrance(lists, campus, b, eNE, sCorner, 1.2, g, fasciaBot, false);
    }

    // Long NW quad wall (e7) & SE main wall (e5)
    if (eNW) pushRubinLongWall(lists, campus, b, eNW, g, top, fasciaBot, true);
    if (eSE) pushRubinLongWall(lists, campus, b, eSE, g, top, fasciaBot, false);

    // Distinct SE corner annex (e2, e3, e4): warmer red-orange brick, taller, NO tan fascia
    const eAnnexSE =
      edgesFacing(edges, 130).find((e) => e !== eSE && e.len > 6) ?? null;
    if (eAnnexSE) {
      const annexW = 14.0; // along e3.right (B=40°/220°)
      const annexD = 14.8; // along e3.n (B=130°/310°)
      const annexTop = top + 0.95;
      const annexH = annexTop - y0;
      const outCenter = -(annexD / 2 - 0.1);
      const rot: [number, number, number] = [0, eAnnexSE.rotY, 0];

      // Main annex mass
      lists.annexBrick.push({
        pos: onEdge(eAnnexSE, 0, y0 + annexH / 2, outCenter),
        size: [annexW, annexH, annexD],
        rot,
      });

      // Flat dark roof cap sitting cleanly above annex mass
      lists.annexRoof.push({
        pos: onEdge(eAnnexSE, 0, annexTop + 0.015, outCenter),
        size: [annexW - 0.18, 0.03, annexD - 0.18],
        rot,
      });

      // Thin dark metal coping around all 4 edges of annex (NO tan fascia)
      const cY = annexTop + 0.04;
      const cH = 0.12;
      const cD = 0.24;
      pushOnEdge(lists.coping, eAnnexSE, 0, cY, outCenter + annexD / 2, annexW + cD, cH, cD);
      pushOnEdge(lists.coping, eAnnexSE, 0, cY, outCenter - annexD / 2, annexW + cD, cH, cD);
      pushOnEdge(lists.coping, eAnnexSE, annexW / 2, cY, outCenter, cD, cH, annexD + cD);
      pushOnEdge(lists.coping, eAnnexSE, -annexW / 2, cY, outCenter, cD, cH, annexD + cD);

      // Recessed off-white rooftop penthouse box (~7 x 5 x 1.4 m)
      const pentW = 7.0;
      const pentD = 5.0;
      const pentH = 1.4;
      const pentPos = onEdge(eAnnexSE, -2.0, annexTop + pentH / 2, outCenter - 1.6);
      lists.penthouse.push({ pos: pentPos, size: [pentW, pentH, pentD], rot });
      lists.coping.push({
        pos: [pentPos[0], annexTop + pentH + 0.04, pentPos[2]],
        size: [pentW + 0.18, 0.08, pentD + 0.18],
        rot,
      });

      // 2 prominent louvered silver-metal rooftop HVAC hoods on the annex
      pushLouveredUnit(
        lists.hvacSilver,
        lists.louver,
        lists.coping,
        onEdge(eAnnexSE, 3.6, annexTop + 0.78, outCenter + 2.4),
        2.9,
        1.56,
        2.3,
        eAnnexSE.rotY,
        5,
      );
      pushLouveredUnit(
        lists.hvacSilver,
        lists.louver,
        lists.coping,
        onEdge(eAnnexSE, 3.6, annexTop + 0.78, outCenter - 2.4),
        2.9,
        1.56,
        2.3,
        eAnnexSE.rotY,
        5,
      );
    }

    // Low dark rooftop HVAC units on the main roof
    if (eNW) {
      pushLouveredUnit(lists.hvacDark, lists.louver, lists.coping, onEdge(eNW, -8.0, top + 0.42, -13.5), 3.4, 0.84, 2.3, eNW.rotY, 3);
      pushLouveredUnit(lists.hvacDark, lists.louver, lists.coping, onEdge(eNW, 7.5, top + 0.38, -14.0), 2.8, 0.76, 2.0, eNW.rotY, 3);
    }

    return lists;
  }, [b, campus]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={b.top} wall={mats.brick} roof={mats.roof} />
      <BoxBatch items={data.brick} material={mats.brick} />
      <BoxBatch items={data.annexBrick} material={mats.annexBrick} />
      <BoxBatch items={data.annexRoof} material={mats.roof} castShadow={false} />
      <BoxBatch items={data.fascia} material={mats.fascia} />
      <BoxBatch items={data.coping} material={mats.coping} />
      <BoxBatch items={data.backing} material={mats.backing} castShadow={false} />
      <BoxBatch items={data.glass} material={mats.glass} castShadow={false} />
      <BoxBatch items={data.frame} material={mats.frame} />
      <BoxBatch items={data.silver} material={mats.silver} />
      <BoxBatch items={data.concrete} material={mats.concrete} />
      <BoxBatch items={data.penthouse} material={mats.penthouse} />
      <BoxBatch items={data.hvacSilver} material={mats.hvacSilver} />
      <BoxBatch items={data.hvacDark} material={mats.hvacDark} />
      <BoxBatch items={data.louver} material={mats.louver} castShadow={false} />
    </group>
  );
}

/* ============================================================================
 * 3. Harry J. Schure Hall (osm-way-595698608)
 * ========================================================================== */

/** Helper to push a multi-pane glazed window strip with blind backing & dark mullions. */
function pushMultiPaneWindow(
  lists: {
    blinds: BoxItem[];
    glass: BoxItem[];
    mullion: BoxItem[];
  },
  e: BuildingEdge,
  s: number,
  yBot: number,
  yTop: number,
  w: number,
  panes: number,
  midRail = false,
) {
  const h = yTop - yBot;
  if (h <= 0.1 || w <= 0.1) return;
  const yc = (yBot + yTop) / 2;

  pushOnEdge(lists.blinds, e, s, yc, 0.035, w, h, 0.02);
  pushOnEdge(lists.glass, e, s, yc, 0.065, w, h, 0.02);

  // Outer perimeter & vertical mullions
  const mT = 0.065;
  pushOnEdge(lists.mullion, e, s, yTop - mT / 2, 0.1, w, mT, 0.06);
  pushOnEdge(lists.mullion, e, s, yBot + mT / 2, 0.1, w, mT, 0.06);
  for (let i = 0; i <= panes; i++) {
    const sx = s - w / 2 + (w * i) / panes;
    pushOnEdge(lists.mullion, e, sx, yc, 0.1, mT, h, 0.06);
  }
  if (midRail) {
    pushOnEdge(lists.mullion, e, s, yBot + h * 0.56, 0.1, w, mT * 0.85, 0.055);
  }
}

export function Schure({ b, campus }: BuildingProps) {
  const mats = useMemo(
    () => ({
      brick: wallMat("brick", "#A37C5C", 0.5),
      roof: wallMat("flat", "#605D58", 1, 0.94),
      coping: wallMat("flat", "#C8C9C4", 1, 0.34, 0.72),
      precast: wallMat("stucco", "#DCD0BC", 0.35, 0.88),
      spandrel: wallMat("stucco", "#D2C6B0", 0.35, 0.9),
      concrete: wallMat("flat", "#C4BCAE", 1, 0.88),
      blinds: wallMat("flat", "#D8D6D0", 1, 0.92),
      backing: wallMat("flat", "#181C20", 1, 0.95),
      mullion: wallMat("flat", "#2C3034", 1, 0.42, 0.52),
      silver: wallMat("flat", "#D0D3D6", 1, 0.28, 0.8),
      penthouse: wallMat("flat", "#A8ADB2", 1, 0.46, 0.55),
      louver: wallMat("flat", "#3A3E42", 1, 0.55, 0.4),
      glass: applyLookToMaterial(
        new THREE.MeshStandardMaterial({
          color: "#2F3D47",
          roughness: 0.16,
          metalness: 0.4,
          transparent: true,
          opacity: 0.68,
        }),
        { isGlass: true, bounce: 0.3 },
      ),
      doorGlass: applyLookToMaterial(
        new THREE.MeshStandardMaterial({
          color: "#2A3842",
          roughness: 0.16,
          metalness: 0.38,
          transparent: true,
          opacity: 0.8,
        }),
        { isGlass: true, bounce: 0.3 },
      ),
    }),
    [],
  );

  const data = useMemo(() => {
    const g = b.top - b.height;
    const top = b.top;
    const edges = polygonEdges(b.pts);

    const lists = {
      brick: [] as BoxItem[],
      coping: [] as BoxItem[],
      precast: [] as BoxItem[],
      spandrel: [] as BoxItem[],
      concrete: [] as BoxItem[],
      blinds: [] as BoxItem[],
      backing: [] as BoxItem[],
      glass: [] as BoxItem[],
      doorGlass: [] as BoxItem[],
      mullion: [] as BoxItem[],
      silver: [] as BoxItem[],
      penthouse: [] as BoxItem[],
      louver: [] as BoxItem[],
    };

    // Crisp silver aluminum coping around entire perimeter
    pushPerimeterBand(lists.coping, edges, top + 0.05, 0.18, 0.3, 0.1);

    // Identify key wings cleanly by bearing & length
    const swEdges = edgesFacing(edges, 220).sort((a, c) => c.len - a.len);
    const e7 = swEdges[0] ?? null; // main quad SW wing (~63.6 m)
    const e9 = swEdges[1] ?? null; // projecting NW quad wing (~26.2 m)

    const seEdges = edgesFacing(edges, 130).sort((a, c) => a.len - c.len);
    const e8 = seEdges.find((e) => e.len < 10) ?? null; // concave return (~6.8 m)
    const e6 = seEdges.find((e) => e.len >= 12 && e.len <= 22) ?? null; // SE end (~16.0 m)

    const special = new Set<BuildingEdge>();
    if (e7) special.add(e7);
    if (e8) special.add(e8);
    if (e9) special.add(e9);
    if (e6) special.add(e6);

    // Helper for 2-story concrete-framed window strips (SE portion of e7 & e6)
    const pushConcreteFramedStrip = (e: BuildingEdge, s: number, w = 3.0) => {
      const fT = 0.18;
      const fD = 0.2;
      const pushFramedOpening = (y0: number, y1: number) => {
        const h = y1 - y0;
        const yc = (y0 + y1) / 2;
        pushOnEdge(lists.concrete, e, s, y0 - fT / 2, fD / 2, w + fT * 2, fT, fD);
        pushOnEdge(lists.concrete, e, s, y1 + fT / 2, fD / 2, w + fT * 2, fT, fD);
        pushOnEdge(lists.concrete, e, s - w / 2 - fT / 2, yc, fD / 2, fT, h, fD);
        pushOnEdge(lists.concrete, e, s + w / 2 + fT / 2, yc, fD / 2, fT, h, fD);
        pushMultiPaneWindow(lists, e, s, y0, y1, w, 3, false);
      };
      pushFramedOpening(g + 1.15, g + 3.05);
      pushFramedOpening(g + 4.95, g + 6.85);
    };

    // Main entrance wing e7 (63.6 m facing SW) — NO projecting canopy!
    if (e7 && e8) {
      const concaveSign =
        dot2(e8.mid[0] - e7.mid[0], e8.mid[1] - e7.mid[1], e7.right[0], e7.right[1]) < 0 ? -1 : 1;
      const towardSE = -concaveSign;
      const sConcave = concaveSign * (e7.len / 2);
      const atDist = (d: number) => sConcave + towardSE * d;

      const bayPitch = 4.8;
      const dStart = 4.5; // blank brick corner bay
      const bayW = 4.0;
      const finW = 0.42;
      const finD = 0.42;
      const finTop = top - 0.15;

      // 5 projecting tan precast vertical fins
      for (let i = 0; i <= 4; i++) {
        const sFin = atDist(dStart + i * bayPitch);
        const localG = sampleGround(campus, e7, sFin, finD * 0.5);
        const yBot = Math.min(g, localG, b.base) - 0.5;
        pushOnEdge(lists.precast, e7, sFin, (yBot + finTop) / 2, finD / 2, finW, finTop - yBot, finD);
      }

      // Horizontal precast head band across the 4 main bays
      const sBandA = atDist(dStart);
      const sBandB = atDist(dStart + 4 * bayPitch);
      pushEdgeSpan(
        lists.precast,
        e7,
        Math.min(sBandA, sBandB) - finW / 2,
        Math.max(sBandA, sBandB) + finW / 2,
        g + 7.08,
        0.24,
        0.28,
        0.14,
      );

      // 4 large 2-story glazed 4-pane-wide bays
      const spandrelBot = g + 3.45;
      const spandrelTop = g + 4.95;
      const upperTop = g + 6.96;

      for (let i = 0; i < 4; i++) {
        const sBay = atDist(dStart + (i + 0.5) * bayPitch);
        const localG = sampleGround(campus, e7, sBay, 0.35);
        const yEmbed = Math.min(g, localG, b.base) - 0.35;

        if (i === 0) {
          // Bay 1 (closest to concave corner): 3-door silver-framed flush/recessed glass entrance + transom
          const yDoorBot = Math.min(Math.max(localG, b.base - 0.1), spandrelBot - 2.65);
          const transomY = yDoorBot + 2.25;
          const totalH = spandrelBot - yEmbed;
          const openH = spandrelBot - yDoorBot;

          pushOnEdge(lists.backing, e7, sBay, (yEmbed + spandrelBot) / 2, 0.03, bayW + 0.16, totalH, 0.04);
          pushOnEdge(lists.doorGlass, e7, sBay, (yDoorBot + spandrelBot) / 2, 0.065, bayW, openH, 0.02);

          // Silver outer frame, transom bar, kickplate, and 3-door vertical stiles
          const sT = 0.09;
          pushOnEdge(lists.silver, e7, sBay, spandrelBot - sT / 2, 0.1, bayW + 0.12, sT, 0.07);
          pushOnEdge(lists.silver, e7, sBay, transomY, 0.1, bayW + 0.08, 0.09, 0.07);
          pushOnEdge(lists.silver, e7, sBay, yDoorBot + 0.11, 0.1, bayW + 0.08, 0.22, 0.07);
          for (let d = 0; d <= 3; d++) {
            const sx = sBay - bayW / 2 + (bayW * d) / 3;
            pushOnEdge(lists.silver, e7, sx, (yDoorBot + spandrelBot) / 2, 0.1, sT, openH, 0.07);
          }
          // 3 silver push bars
          const doorW = bayW / 3;
          for (let d = 0; d < 3; d++) {
            const sx = sBay - bayW / 2 + (d + 0.5) * doorW;
            pushOnEdge(lists.silver, e7, sx, yDoorBot + 1.02, 0.125, doorW * 0.62, 0.04, 0.04);
          }
          // Flush threshold pad
          pushOnEdge(
            lists.concrete,
            e7,
            sBay,
            (yEmbed + yDoorBot) / 2,
            0.35,
            bayW + 0.36,
            Math.max(0.25, yDoorBot - yEmbed),
            0.7,
          );
        } else {
          // Bays 2–4: tall floor-to-ceiling 4-pane lower glazing
          const yLowBot = Math.min(Math.max(localG + 0.05, b.base), spandrelBot - 2.4);
          pushOnEdge(lists.concrete, e7, sBay, (yEmbed + yLowBot) / 2, 0.1, bayW + 0.38, Math.max(0.2, yLowBot - yEmbed), 0.2);
          pushMultiPaneWindow(lists, e7, sBay, yLowBot, spandrelBot, bayW, 4, true);
        }

        // Ribbed tan precast spandrel with 3 raised vertical ribs (back face strictly > 0)
        const spH = spandrelTop - spandrelBot;
        const spY = (spandrelBot + spandrelTop) / 2;
        pushOnEdge(lists.spandrel, e7, sBay, spY, 0.09, bayPitch - finW, spH, 0.14);
        for (const rx of [-1.1, 0, 1.1]) {
          pushOnEdge(lists.precast, e7, sBay + rx, spY, 0.19, 0.18, spH - 0.02, 0.1);
        }

        // 4-pane upper ribbon window
        pushMultiPaneWindow(lists, e7, sBay, spandrelTop, upperTop, bayW, 4, false);
      }

      // Further SE along e7 past the 4 main bays: 2-story concrete-framed window strips
      for (let d = dStart + 4 * bayPitch + 3.8; d <= e7.len - 2.6; d += 4.6) {
        pushConcreteFramedStrip(e7, atDist(d), 3.0);
      }

      // Rooftop chimney near concave corner
      const chimPos = onEdge(e7, atDist(3.0), top + 1.1, -3.5);
      lists.brick.push({ pos: chimPos, size: [1.1, 2.2, 1.1], rot: [0, e7.rotY, 0] });
      lists.coping.push({
        pos: [chimPos[0], top + 2.25, chimPos[2]],
        size: [1.28, 0.1, 1.28],
        rot: [0, e7.rotY, 0],
      });

      // Slatted metal HVAC penthouse behind bays 2–3
      pushLouveredUnit(
        lists.penthouse,
        lists.louver,
        lists.coping,
        onEdge(e7, atDist(dStart + 2.0 * bayPitch), top + 0.9, -7.5),
        10.0,
        1.8,
        5.0,
        e7.rotY,
        5,
      );
    }

    // SE end wall e6 (16.0 m): matching 2-story concrete-framed window strips
    if (e6) {
      const count = 3;
      const pitch = 4.6;
      for (let i = 0; i < count; i++) {
        pushConcreteFramedStrip(e6, (i - (count - 1) / 2) * pitch, 3.0);
      }
    }

    // Projecting NW wing e9 (4 bays) & concave return e8 (1 bay): paired narrow vertical windows
    const pushPairedSlitBay = (e: BuildingEdge, s: number) => {
      const surroundW = 2.1;
      const surroundD = 0.25;
      const slitW = 0.55;
      const yBot = g + 1.05;
      const yMid0 = g + 3.15;
      const yMid1 = g + 4.75;
      const yTop = g + 6.9;
      const h = yTop - yBot;
      const jambW = (surroundW - slitW * 2) / 3;

      // Projecting 2-story tan precast surround (left, center, right vertical piers + head + flat spandrel)
      pushOnEdge(lists.precast, e, s - surroundW / 2 + jambW / 2, (yBot + yTop) / 2, surroundD / 2, jambW, h, surroundD);
      pushOnEdge(lists.precast, e, s, (yBot + yTop) / 2, surroundD / 2, jambW, h, surroundD);
      pushOnEdge(lists.precast, e, s + surroundW / 2 - jambW / 2, (yBot + yTop) / 2, surroundD / 2, jambW, h, surroundD);
      pushOnEdge(lists.precast, e, s, yTop + 0.1, surroundD / 2, surroundW + 0.08, 0.2, surroundD);
      pushOnEdge(lists.spandrel, e, s, (yMid0 + yMid1) / 2, surroundD * 0.42, surroundW - 0.04, yMid1 - yMid0, surroundD * 0.84);

      const slitOffset = jambW / 2 + slitW / 2;
      for (const side of [-1, 1]) {
        const sx = s + side * slitOffset;
        pushMultiPaneWindow(lists, e, sx, yBot + 0.12, yMid0, slitW, 1, false);
        pushMultiPaneWindow(lists, e, sx, yMid1, yTop - 0.06, slitW, 1, false);
      }
    };

    if (e9) {
      pushEdgeBand(lists.concrete, e9, g + 1.0, 0.22, 0.28, 0.14, -0.08);
      for (let i = 0; i < 4; i++) {
        pushPairedSlitBay(e9, (i - 1.5) * 4.6);
      }
    }
    if (e8) {
      pushEdgeBand(lists.concrete, e8, g + 1.0, 0.22, 0.28, 0.14, 0);
      pushPairedSlitBay(e8, 0);
    }

    // Rear / side edges (e0..e5): restrained rhythmic 2-story punched windows with tan precast sills/lintels
    for (const e of edges) {
      if (special.has(e) || e.len < 8) continue;
      const usable = e.len - 6.0; // skip 3 m near corners
      const count = Math.max(1, Math.floor(usable / 5.2) + 1);
      const step = count > 1 ? usable / (count - 1) : 0;
      for (let i = 0; i < count; i++) {
        const s = count > 1 ? -usable / 2 + i * step : 0;
        for (const [y0, y1] of [
          [g + 1.25, g + 2.95],
          [g + 5.05, g + 6.75],
        ] as const) {
          pushMultiPaneWindow(lists, e, s, y0, y1, 2.8, 3, false);
          pushOnEdge(lists.precast, e, s, y0 - 0.08, 0.11, 2.96, 0.14, 0.22);
          pushOnEdge(lists.precast, e, s, y1 + 0.08, 0.09, 2.96, 0.16, 0.18);
        }
      }
    }

    return lists;
  }, [b, campus]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={b.top} wall={mats.brick} roof={mats.roof} />
      <BoxBatch items={data.brick} material={mats.brick} />
      <BoxBatch items={data.coping} material={mats.coping} />
      <BoxBatch items={data.precast} material={mats.precast} />
      <BoxBatch items={data.spandrel} material={mats.spandrel} />
      <BoxBatch items={data.concrete} material={mats.concrete} />
      <BoxBatch items={data.blinds} material={mats.blinds} castShadow={false} />
      <BoxBatch items={data.backing} material={mats.backing} castShadow={false} />
      <BoxBatch items={data.glass} material={mats.glass} castShadow={false} />
      <BoxBatch items={data.doorGlass} material={mats.doorGlass} castShadow={false} />
      <BoxBatch items={data.mullion} material={mats.mullion} />
      <BoxBatch items={data.silver} material={mats.silver} />
      <BoxBatch items={data.penthouse} material={mats.penthouse} />
      <BoxBatch items={data.louver} material={mats.louver} castShadow={false} />
    </group>
  );
}

/* ============================================================================
 * 4. Salten Hall (osm-way-596259293)
 * ========================================================================== */

export function Salten({ b, campus }: BuildingProps) {
  const mats = useMemo(
    () => ({
      brick: wallMat("brick", "#3A4048", 0.5),
      roof: wallMat("flat", "#34383E", 1, 0.94),
      coping: wallMat("flat", "#AEB3B8", 1, 0.36, 0.7),
      soffit: wallMat("flat", "#D2D6D2", 1, 0.85),
      mullion: wallMat("flat", "#22262B", 1, 0.4, 0.55),
      trim: wallMat("flat", "#BCC0C4", 1, 0.28, 0.8),
      blinds: wallMat("flat", "#B8C0C4", 1, 0.9),
      backing: wallMat("flat", "#121518", 1, 0.95),
      concrete: wallMat("flat", "#A6AAB0", 1, 0.9),
      screen: wallMat("flat", "#2E3339", 1, 0.52, 0.45),
      slat: wallMat("flat", "#1E2227", 1, 0.55, 0.4),
      glass: applyLookToMaterial(
        new THREE.MeshStandardMaterial({
          color: "#2B353E",
          roughness: 0.16,
          metalness: 0.42,
          transparent: true,
          opacity: 0.7,
        }),
        { isGlass: true, bounce: 0.3 },
      ),
    }),
    [],
  );

  const data = useMemo(() => {
    const g = b.top - b.height;
    const top = b.top;
    const edges = polygonEdges(b.pts);

    const lists = {
      brick: [] as BoxItem[],
      roof: [] as BoxItem[],
      coping: [] as BoxItem[],
      soffit: [] as BoxItem[],
      mullion: [] as BoxItem[],
      trim: [] as BoxItem[],
      blinds: [] as BoxItem[],
      backing: [] as BoxItem[],
      glass: [] as BoxItem[],
      concrete: [] as BoxItem[],
      screen: [] as BoxItem[],
      slat: [] as BoxItem[],
    };

    // Thin light-grey metal coping around entire perimeter
    pushPerimeterBand(lists.coping, edges, top + 0.04, 0.12, 0.26, 0.08);

    const eNW = edgeFacing(edges, 311); // e5 (~27.7 m)
    const eNE = edgeFacing(edges, 41); // e6 (~25.5 m)
    const eSE = edgeFacing(edges, 131); // e7 (~47.0 m)
    const eSW = edgeFacing(edges, 221); // e8 (~24.7 m)

    const sillY = g + 1.0;
    const headY = g + 2.45;
    const winH = headY - sillY;
    const winY = (sillY + headY) / 2;

    const pushRibbon = (e: BuildingEdge, s0: number, s1: number) => {
      const w = s1 - s0;
      if (w < 1.2) return;
      const sc = (s0 + s1) / 2;
      pushOnEdge(lists.blinds, e, sc, winY, 0.04, w, winH, 0.02);
      pushOnEdge(lists.glass, e, sc, winY, 0.065, w, winH, 0.02);
      // Crisp silver aluminum head & sill trim
      pushOnEdge(lists.trim, e, sc, headY + 0.04, 0.1, w + 0.08, 0.08, 0.14);
      pushOnEdge(lists.trim, e, sc, sillY - 0.04, 0.1, w + 0.08, 0.08, 0.14);
      // Dark mullions every ~1.15 m
      const panes = Math.max(2, Math.round(w / 1.15));
      for (let i = 0; i <= panes; i++) {
        const sx = s0 + (w * i) / panes;
        pushOnEdge(lists.mullion, e, sx, winY, 0.095, 0.055, winH, 0.055);
      }
    };

    // Ribbon windows on e5, e6, e8 (stopping ~1.8 m from corners)
    for (const e of [eNW, eNE, eSW]) {
      if (e) pushRibbon(e, -e.len / 2 + 1.8, e.len / 2 - 1.8);
    }

    // Full-height flush roof/parapet overhang & corner pier at the e7 / e6 corner
    if (eSE && eNE) {
      const cornerSign =
        dot2(eNE.mid[0] - eSE.mid[0], eNE.mid[1] - eSE.mid[1], eSE.right[0], eSE.right[1]) >= 0 ? 1 : -1;
      const sCorner = cornerSign * (eSE.len / 2);

      const porchW = 8.4;
      const porchD = 3.2;
      const fasciaH = 1.35;
      const soffitY = top - fasciaH;
      const sPorch = sCorner - cornerSign * (porchW / 2);
      const rot: [number, number, number] = [0, eSE.rotY, 0];

      // Solid dark-brick flush overhang fascia
      lists.brick.push({
        pos: onEdge(eSE, sPorch, top - fasciaH / 2, porchD / 2),
        size: [porchW, fasciaH, porchD],
        rot,
      });

      // Dark roof cap on overhang + light-grey coping on 3 exposed outer edges
      lists.roof.push({
        pos: onEdge(eSE, sPorch, top + 0.01, porchD / 2),
        size: [porchW - 0.16, 0.02, porchD - 0.16],
        rot,
      });
      pushOnEdge(lists.coping, eSE, sPorch, top + 0.04, porchD, porchW + 0.26, 0.12, 0.26);
      pushOnEdge(lists.coping, eSE, sCorner, top + 0.04, porchD / 2, 0.26, 0.12, porchD + 0.26);
      pushOnEdge(lists.coping, eSE, sCorner - cornerSign * porchW, top + 0.04, porchD / 2, 0.26, 0.12, porchD + 0.26);

      // Smooth pale-grey soffit underneath
      pushOnEdge(lists.soffit, eSE, sPorch, soffitY - 0.03, porchD / 2 - 0.02, porchW - 0.14, 0.06, porchD - 0.14);

      // Massive solid dark-brick corner pier (1.35 m x 0.85 m)
      const pierW = 1.35;
      const pierD = 0.85;
      const sPier = sCorner - cornerSign * (pierW / 2);
      const outPier = porchD - pierD / 2;
      const [px, , pz] = onEdge(eSE, sPier, 0, outPier);
      const yPierBot = Math.min(g, campus.heightAt(px, pz), b.base) - 0.55;
      pushOnEdge(lists.brick, eSE, sPier, (yPierBot + soffitY) / 2, outPier, pierW, soffitY - yPierBot, pierD);

      // Recessed dark-framed glass double entrance doors under the overhang
      const sDoor = sCorner - cornerSign * 4.4;
      const doorW = 2.8;
      const localG = sampleGround(campus, eSE, sDoor, 0.35);
      const yEmbed = Math.min(g, localG, b.base) - 0.35;
      const yDoorBot = Math.min(Math.max(localG, b.base - 0.1), headY - 2.15);
      const doorH = headY - yDoorBot;

      pushOnEdge(lists.backing, eSE, sDoor, (yEmbed + headY) / 2, 0.03, doorW + 0.18, headY - yEmbed, 0.04);
      pushOnEdge(lists.glass, eSE, sDoor, (yDoorBot + headY) / 2, 0.065, doorW, doorH, 0.02);
      // Dark frame & center astragal
      pushOnEdge(lists.mullion, eSE, sDoor, headY - 0.045, 0.1, doorW + 0.12, 0.09, 0.07);
      pushOnEdge(lists.mullion, eSE, sDoor, yDoorBot + 0.1, 0.1, doorW + 0.12, 0.2, 0.07);
      pushOnEdge(lists.mullion, eSE, sDoor - doorW / 2, (yDoorBot + headY) / 2, 0.1, 0.09, doorH, 0.07);
      pushOnEdge(lists.mullion, eSE, sDoor + doorW / 2, (yDoorBot + headY) / 2, 0.1, 0.09, doorH, 0.07);
      pushOnEdge(lists.mullion, eSE, sDoor - 0.95, (yDoorBot + headY) / 2, 0.1, 0.07, doorH, 0.06);
      pushOnEdge(lists.mullion, eSE, sDoor + 0.95, (yDoorBot + headY) / 2, 0.1, 0.07, doorH, 0.06);
      pushOnEdge(lists.mullion, eSE, sDoor, (yDoorBot + headY) / 2, 0.1, 0.065, doorH, 0.06);
      // Silver push bars
      pushOnEdge(lists.trim, eSE, sDoor - 0.48, yDoorBot + 1.0, 0.12, 0.65, 0.04, 0.04);
      pushOnEdge(lists.trim, eSE, sDoor + 0.48, yDoorBot + 1.0, 0.12, 0.65, 0.04, 0.04);
      // Concrete entrance apron under overhang
      pushOnEdge(
        lists.concrete,
        eSE,
        sDoor,
        (yEmbed + yDoorBot) / 2,
        1.1,
        doorW + 1.0,
        Math.max(0.25, yDoorBot - yEmbed),
        2.2,
      );

      // Ribbon window along eSE (stopping clear of entrance doors under overhang)
      const sRibbonNear = sCorner - cornerSign * 6.4;
      const sRibbonFar = -cornerSign * (eSE.len / 2 - 1.8);
      pushRibbon(eSE, Math.min(sRibbonNear, sRibbonFar), Math.max(sRibbonNear, sRibbonFar));

      // Dark slatted rooftop mechanical screen set back above porch/center area
      pushLouveredUnit(
        lists.screen,
        lists.slat,
        lists.coping,
        onEdge(eSE, sCorner - cornerSign * 14.0, top + 0.7, -9.5),
        9.0,
        1.4,
        4.5,
        eSE.rotY,
        4,
      );
    } else if (eSE) {
      pushRibbon(eSE, -eSE.len / 2 + 1.8, eSE.len / 2 - 1.8);
    }

    return lists;
  }, [b, campus]);

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={b.top} wall={mats.brick} roof={mats.roof} />
      <BoxBatch items={data.brick} material={mats.brick} />
      <BoxBatch items={data.roof} material={mats.roof} castShadow={false} />
      <BoxBatch items={data.coping} material={mats.coping} />
      <BoxBatch items={data.soffit} material={mats.soffit} castShadow={false} />
      <BoxBatch items={data.blinds} material={mats.blinds} castShadow={false} />
      <BoxBatch items={data.backing} material={mats.backing} castShadow={false} />
      <BoxBatch items={data.glass} material={mats.glass} castShadow={false} />
      <BoxBatch items={data.mullion} material={mats.mullion} />
      <BoxBatch items={data.trim} material={mats.trim} />
      <BoxBatch items={data.concrete} material={mats.concrete} />
      <BoxBatch items={data.screen} material={mats.screen} />
      <BoxBatch items={data.slat} material={mats.slat} castShadow={false} />
    </group>
  );
}

/* ============================================================================
 * 5. AcademicQuadProps (plaza fountain, terrace walls, kiosk, café & benches)
 * ========================================================================== */

export function AcademicQuadProps({ campus }: { campus: Campus }) {
  const mats = useMemo(
    () => ({
      brick: wallMat("brick", "#926850", 0.55),
      concrete: wallMat("flat", "#C0B8AC", 1, 0.9),
      nyitBlue: wallMat("flat", "#2E5B9A", 1, 0.55, 0.1),
      basinFloor: wallMat("flat", "#1B3A63", 1, 0.65, 0.1),
      nyitGold: wallMat("flat", "#D4A838", 1, 0.32, 0.72),
      water: new THREE.MeshStandardMaterial({
        color: "#4FA3D1",
        roughness: 0.08,
        metalness: 0.25,
        transparent: true,
        opacity: 0.78,
      }),
      spray: new THREE.MeshStandardMaterial({
        color: "#CBEBFA",
        roughness: 0.2,
        metalness: 0.05,
        transparent: true,
        opacity: 0.52,
        depthWrite: false,
      }),
      kioskDisplay: wallMat("flat", "#2A2E30", 1, 0.85),
      kioskGlass: new THREE.MeshStandardMaterial({
        color: "#222B30",
        roughness: 0.12,
        metalness: 0.55,
        transparent: true,
        opacity: 0.5,
      }),
      darkMetal: wallMat("flat", "#22262A", 1, 0.42, 0.65),
      cafeWhite: wallMat("flat", "#ECECE8", 1, 0.45, 0.1),
      parkGreen: wallMat("flat", "#1F332A", 1, 0.55, 0.25),
    }),
    [],
  );

  const geoms = useMemo(() => {
    // Hollow rectangular-profile gold rim (r = 2.24..2.50, y = 0..0.14) so water sits recessed inside
    const rimProfile = [
      new THREE.Vector2(2.24, 0),
      new THREE.Vector2(2.5, 0),
      new THREE.Vector2(2.5, 0.14),
      new THREE.Vector2(2.24, 0.14),
      new THREE.Vector2(2.24, 0),
    ];
    return {
      goldRim: new THREE.LatheGeometry(rimProfile, 40),
      tableBase: new THREE.CylinderGeometry(0.26, 0.28, 0.04, 16),
      tablePost: new THREE.CylinderGeometry(0.04, 0.04, 0.72, 12),
      tableTop: new THREE.CylinderGeometry(0.475, 0.475, 0.04, 24),
      binBody: new THREE.CylinderGeometry(0.24, 0.22, 0.88, 16),
      binLid: new THREE.CylinderGeometry(0.26, 0.26, 0.05, 16),
    };
  }, []);

  const layout = useMemo(() => {
    // Schure e7 orientation (bearing 220°): n points SW, right points SE
    const rad220 = (220 * Math.PI) / 180;
    const n220: XZ = [Math.sin(rad220), -Math.cos(rad220)];
    const r220: XZ = [n220[1], -n220[0]];
    const schureRotY = Math.atan2(n220[0], n220[1]);

    const brick: BoxItem[] = [];
    const concrete: BoxItem[] = [];
    const kioskDisplay: BoxItem[] = [];
    const kioskGlass: BoxItem[] = [];
    const darkMetal: BoxItem[] = [];
    const cafeWhite: BoxItem[] = [];
    const parkGreen: BoxItem[] = [];

    // Helper: low brick seat/planter wall segment centered at (cx, cz), oriented along rotY
    const pushWallSeg = (cx: number, cz: number, len: number, rotY: number) => {
      const y = campus.heightAt(cx, cz);
      const embed = 0.35;
      const wallH = 0.55;
      const wallW = 0.55;
      brick.push({
        pos: [cx, y + (wallH - embed) / 2, cz],
        size: [len, wallH + embed, wallW],
        rot: [0, rotY, 0],
      });
      concrete.push({
        pos: [cx, y + wallH + 0.04, cz],
        size: [len + 0.08, 0.08, wallW + 0.08],
        rot: [0, rotY, 0],
      });
    };

    // 2 short L-shaped brick seat/planter walls framing upper Schure terrace (center walk open)
    const lConfigs: Array<{ at: XZ; returnSide: 1 | -1 }> = [
      { at: [222, -460], returnSide: 1 },
      { at: [206, -472], returnSide: -1 },
    ];
    for (const cfg of lConfigs) {
      const mainLen = 4.6;
      const retLen = 2.4;
      pushWallSeg(cfg.at[0], cfg.at[1], mainLen, schureRotY);
      const rx = cfg.at[0] + r220[0] * (cfg.returnSide * (mainLen / 2 - 0.275)) + n220[0] * (retLen / 2 + 0.1);
      const rz = cfg.at[1] + r220[1] * (cfg.returnSide * (mainLen / 2 - 0.275)) + n220[1] * (retLen / 2 + 0.1);
      pushWallSeg(rx, rz, retLen, schureRotY + Math.PI / 2);
    }

    // Standalone brick bulletin kiosk near (196, -476)
    const kx = 196;
    const kz = -476;
    const ky = campus.heightAt(kx, kz);
    const kEmbed = 0.35;
    const kH = 2.35;
    const kW = 2.2;
    const kD = 0.8;
    const kRot: [number, number, number] = [0, schureRotY, 0];
    brick.push({ pos: [kx, ky + (kH - kEmbed) / 2, kz], size: [kW, kH + kEmbed, kD], rot: kRot });
    concrete.push({ pos: [kx, ky + kH + 0.07, kz], size: [kW + 0.24, 0.14, kD + 0.24], rot: kRot });
    concrete.push({ pos: [kx, ky + 0.06, kz], size: [kW + 0.16, 0.18, kD + 0.16], rot: kRot });

    for (const side of [-1, 1]) {
      const dispOut = kD / 2 + 0.025;
      const glassOut = kD / 2 + 0.05;
      const frameOut = kD / 2 + 0.04;
      const dy = ky + 1.38;
      kioskDisplay.push({
        pos: [kx + n220[0] * side * dispOut, dy, kz + n220[1] * side * dispOut],
        size: [1.55, 1.12, 0.04],
        rot: kRot,
      });
      kioskGlass.push({
        pos: [kx + n220[0] * side * glassOut, dy, kz + n220[1] * side * glassOut],
        size: [1.5, 1.08, 0.015],
        rot: kRot,
      });
      // Thin dark metal 4-sided surround frame
      darkMetal.push({
        pos: [kx + n220[0] * side * frameOut, dy + 0.58, kz + n220[1] * side * frameOut],
        size: [1.66, 0.06, 0.06],
        rot: kRot,
      });
      darkMetal.push({
        pos: [kx + n220[0] * side * frameOut, dy - 0.58, kz + n220[1] * side * frameOut],
        size: [1.66, 0.06, 0.06],
        rot: kRot,
      });
      for (const sx of [-0.8, 0.8]) {
        darkMetal.push({
          pos: [
            kx + n220[0] * side * frameOut + r220[0] * sx,
            dy,
            kz + n220[1] * side * frameOut + r220[1] * sx,
          ],
          size: [0.06, 1.16, 0.06],
          rot: kRot,
        });
      }
    }

    // White round café tables + 4 minimalist chairs each (cluster of 5 on Schure patio)
    const tableCoords: XZ[] = [
      [226, -466],
      [230, -463],
      [222, -469],
      [234, -460],
      [228, -468],
    ];
    const tables = tableCoords.map(([x, z], idx) => {
      const y = campus.heightAt(x, z);
      const chairs = idx % 2 === 0 ? 4 : 3;
      const baseAngle = schureRotY + idx * 0.45;
      for (let c = 0; c < chairs; c++) {
        const ang = baseAngle + (c * Math.PI * 2) / chairs;
        const dist = 0.68;
        const cx = x + Math.sin(ang) * dist;
        const cz = z + Math.cos(ang) * dist;
        const cy = campus.heightAt(cx, cz);
        // Face inward toward the table
        const cRotY = Math.atan2(x - cx, z - cz);
        const cRot: [number, number, number] = [0, cRotY, 0];
        const fx = Math.sin(cRotY);
        const fz = Math.cos(cRotY);
        const rx = fz;
        const rz = -fx;

        // Seat & backrest
        cafeWhite.push({ pos: [cx, cy + 0.45, cz], size: [0.42, 0.04, 0.4], rot: cRot });
        cafeWhite.push({
          pos: [cx - fx * 0.18, cy + 0.66, cz - fz * 0.18],
          size: [0.42, 0.36, 0.04],
          rot: cRot,
        });
        // 4 slim dark legs
        for (const sx of [-0.17, 0.17]) {
          for (const sz of [-0.16, 0.16]) {
            darkMetal.push({
              pos: [cx + rx * sx + fx * sz, cy + 0.22, cz + rz * sx + fz * sz],
              size: [0.03, 0.44, 0.03],
              rot: cRot,
            });
          }
        }
      }
      return { x, y, z };
    });

    // Dark green park benches (4 around fountain facing inward + 2 along plaza edge)
    const pushBench = (bx: number, bz: number, faceX: number, faceZ: number) => {
      const by = campus.heightAt(bx, bz);
      const rotY = Math.atan2(faceX - bx, faceZ - bz);
      const rot: [number, number, number] = [0, rotY, 0];
      const fx = Math.sin(rotY);
      const fz = Math.cos(rotY);
      const rx = fz;
      const rz = -fx;

      // Seat slats & backrest (convert YXZ tilt to XYZ for BoxBatch's default Euler order)
      const backEuler = new THREE.Euler(-0.14, rotY, 0, "YXZ").reorder("XYZ");
      parkGreen.push({ pos: [bx + fx * 0.04, by + 0.44, bz + fz * 0.04], size: [1.65, 0.05, 0.46], rot });
      parkGreen.push({
        pos: [bx - fx * 0.19, by + 0.72, bz - fz * 0.19],
        size: [1.65, 0.34, 0.05],
        rot: [backEuler.x, backEuler.y, backEuler.z],
      });
      // Leg supports
      for (const sx of [-0.68, 0.68]) {
        darkMetal.push({
          pos: [bx + rx * sx, by + 0.22, bz + rz * sx],
          size: [0.06, 0.46, 0.48],
          rot,
        });
      }
    };

    const fx0 = 195;
    const fz0 = -440;
    const fy0 = campus.heightAt(fx0, fz0);
    for (const deg of [40, 130, 220, 310]) {
      const a = (deg * Math.PI) / 180;
      pushBench(fx0 + Math.sin(a) * 4.5, fz0 - Math.cos(a) * 4.5, fx0, fz0);
    }
    // 2 benches along the plaza edges facing inward
    pushBench(184, -448, 195, -440);
    pushBench(208, -434, 195, -440);

    // Dark green waste bins
    const binCoords: XZ[] = [
      [199.5, -443.2],
      [190.5, -436.8],
      [220.2, -464.5],
      [198.2, -474.5],
    ];
    const bins = binCoords.map(([x, z]) => ({ x, y: campus.heightAt(x, z), z }));

    return {
      fountain: { x: fx0, y: fy0, z: fz0 },
      brick,
      concrete,
      kioskDisplay,
      kioskGlass,
      darkMetal,
      cafeWhite,
      parkGreen,
      tables,
      bins,
    };
  }, [campus]);

  const { fountain } = layout;

  return (
    <group>
      {/* Circular NYIT quad fountain at (195, -440) */}
      <group position={[fountain.x, fountain.y, fountain.z]}>
        {/* Stepped low concrete curb (embedded slightly for sloped terrain) */}
        <mesh position={[0, -0.08, 0]} material={mats.concrete} castShadow receiveShadow>
          <cylinderGeometry args={[2.8, 2.88, 0.52, 36]} />
        </mesh>
        {/* NYIT blue lower drum */}
        <mesh position={[0, 0.18 + 0.275, 0]} material={mats.nyitBlue} castShadow receiveShadow>
          <cylinderGeometry args={[2.4, 2.42, 0.55, 36]} />
        </mesh>
        {/* Hollow gold upper rim framing the water basin */}
        <mesh position={[0, 0.18 + 0.55, 0]} geometry={geoms.goldRim} material={mats.nyitGold} castShadow receiveShadow />
        {/* Dark-blue basin floor */}
        <mesh position={[0, 0.18 + 0.56, 0]} material={mats.basinFloor} receiveShadow>
          <cylinderGeometry args={[2.25, 2.25, 0.02, 32]} />
        </mesh>
        {/* Translucent pale-blue water disc recessed neatly inside the gold rim */}
        <mesh position={[0, 0.18 + 0.55 + 0.095, 0]} material={mats.water} receiveShadow>
          <cylinderGeometry args={[2.25, 2.25, 0.02, 32]} />
        </mesh>
        {/* Central tiered concrete pedestal */}
        <mesh position={[0, 0.18 + 0.58, 0]} material={mats.concrete} castShadow receiveShadow>
          <cylinderGeometry args={[0.42, 0.56, 0.65, 20]} />
        </mesh>
        <mesh position={[0, 0.18 + 0.96, 0]} material={mats.concrete} castShadow receiveShadow>
          <cylinderGeometry args={[0.82, 0.52, 0.18, 24]} />
        </mesh>
        <mesh position={[0, 0.18 + 1.28, 0]} material={mats.concrete} castShadow receiveShadow>
          <cylinderGeometry args={[0.18, 0.24, 0.48, 16]} />
        </mesh>
        <mesh position={[0, 0.18 + 1.56, 0]} material={mats.concrete} castShadow receiveShadow>
          <cylinderGeometry args={[0.42, 0.24, 0.12, 20]} />
        </mesh>
        {/* Subtle translucent vertical water-jet cylinder & spray plume */}
        <mesh position={[0, 0.18 + 2.02, 0]} material={mats.spray}>
          <cylinderGeometry args={[0.12, 0.05, 0.85, 14]} />
        </mesh>
        <mesh position={[0, 0.18 + 2.38, 0]} material={mats.spray}>
          <cylinderGeometry args={[0.26, 0.1, 0.28, 16]} />
        </mesh>
      </group>

      {/* White round café tables */}
      {layout.tables.map((t, i) => (
        <group key={`table-${i}`} position={[t.x, t.y, t.z]}>
          <mesh position={[0, 0.02, 0]} geometry={geoms.tableBase} material={mats.darkMetal} castShadow receiveShadow />
          <mesh position={[0, 0.37, 0]} geometry={geoms.tablePost} material={mats.darkMetal} castShadow receiveShadow />
          <mesh position={[0, 0.74, 0]} geometry={geoms.tableTop} material={mats.cafeWhite} castShadow receiveShadow />
        </group>
      ))}

      {/* Dark green waste bins */}
      {layout.bins.map((bin, i) => (
        <group key={`bin-${i}`} position={[bin.x, bin.y, bin.z]}>
          <mesh position={[0, 0.44, 0]} geometry={geoms.binBody} material={mats.parkGreen} castShadow receiveShadow />
          <mesh position={[0, 0.89, 0]} geometry={geoms.binLid} material={mats.darkMetal} castShadow receiveShadow />
        </group>
      ))}

      {/* Batched box geometry for terrace walls, kiosk, chairs, and benches */}
      <BoxBatch items={layout.brick} material={mats.brick} />
      <BoxBatch items={layout.concrete} material={mats.concrete} />
      <BoxBatch items={layout.kioskDisplay} material={mats.kioskDisplay} castShadow={false} />
      <BoxBatch items={layout.kioskGlass} material={mats.kioskGlass} castShadow={false} />
      <BoxBatch items={layout.darkMetal} material={mats.darkMetal} />
      <BoxBatch items={layout.cafeWhite} material={mats.cafeWhite} />
      <BoxBatch items={layout.parkGreen} material={mats.parkGreen} />
    </group>
  );
}
