"use client";

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { BuildingEdge } from "@/lib/game/building-geom";
import {
  edgeFacing,
  edgesFacing,
  gabledRoofGeom,
  gableTriangleGeom,
  glassMat,
  onEdge,
  polygonEdges,
  wallMat,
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

/** Dispose a map of memoized BufferGeometries on change/unmount. */
function useDisposeGeoms(geoms: Record<string, THREE.BufferGeometry>) {
  useEffect(() => {
    return () => {
      for (const g of Object.values(geoms)) g.dispose();
    };
  }, [geoms]);
}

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
  pushOnEdge(
    glass,
    e,
    s,
    y,
    baseOut + 0.065,
    Math.max(0.05, w - frameW * 1.4),
    Math.max(0.05, h - frameW * 1.4),
    0.02,
  );

  // Outer perimeter frame (proud of glass for crisp depth at 20–60 m)
  const fOut = baseOut + 0.11;
  const fD = 0.075;
  pushOnEdge(frames, e, s, y + h / 2 - frameW / 2, fOut, w, frameW, fD);
  pushOnEdge(frames, e, s, y - h / 2 + frameW / 2, fOut, w, frameW, fD);
  pushOnEdge(frames, e, s - w / 2 + frameW / 2, y, fOut, frameW, h, fD);
  pushOnEdge(frames, e, s + w / 2 - frameW / 2, y, fOut, frameW, h, fD);

  // Interior mullions
  const mW = frameW * 0.65;
  for (let i = 1; i < cols; i++) {
    const mx = -w / 2 + (w * i) / cols;
    pushOnEdge(frames, e, s + mx, y, fOut - 0.005, mW, h - frameW, fD * 0.85);
  }
  for (let j = 1; j < rows; j++) {
    const my = -h / 2 + (h * j) / rows;
    pushOnEdge(frames, e, s, y + my, fOut - 0.005, w - frameW, mW, fD * 0.85);
  }

  if (sill) pushOnEdge(sill, e, s, y - h / 2 - 0.08, baseOut + 0.11, w + 0.22, 0.14, 0.22);
  if (lintel) pushOnEdge(lintel, e, s, y + h / 2 + 0.09, baseOut + 0.095, w + 0.22, 0.17, 0.19);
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
function archivoltGeom(rIn: number, rOut: number, depth: number, curveSegments = 22): THREE.ExtrudeGeometry {
  const s = new THREE.Shape();
  s.absarc(0, 0, rOut, 0, Math.PI, false);
  s.lineTo(-rIn, 0);
  s.absarc(0, 0, rIn, Math.PI, 0, true);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, {
    depth,
    curveSegments,
    bevelEnabled: true,
    bevelThickness: 0.03,
    bevelSize: 0.03,
    bevelSegments: 1,
  });
  g.computeVertexNormals();
  return g;
}

/** Single-polygon projecting pavilion facade with a semicircular arch (and optional jambs) cutout. */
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
  if (springY > 0.001) s.lineTo(-ho, springY);
  s.absarc(0, springY, openR, Math.PI, 0, true);
  if (springY > 0.001) s.lineTo(ho, 0);
  s.lineTo(hw, 0);
  s.lineTo(hw, h);
  s.lineTo(-hw, h);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth, curveSegments: 24, bevelEnabled: false });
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
      // Warm reddish-terracotta brick matching sunlit & overcast refs (03, 06)
      brick: wallMat("brick", "#AA5437", 0.5, 0.9),
      roof: wallMat("flat", "#585759", 1, 0.94),
      coping: wallMat("flat", "#DFD8CB", 1, 0.82),
      // Pale warm cream-buff limestone for center pavilion, stringcourses & window surrounds
      limestone: wallMat("stucco", "#D8CEBC", 0.35, 0.85),
      // Slightly deeper buff for recessed soffits/corbel shadow contrast
      limestoneTrim: wallMat("flat", "#CFC4B0", 1, 0.84),
      backing: wallMat("flat", "#141A1F", 1, 0.96),
      glassClear: glassMat("#22323A", 0.16, 0.42),
      // Sky-catching dark blue-gray glass for the recessed semicircular fanlight
      glassArch: glassMat("#2B4454", 0.16, 0.45),
      // Iconic pale sea-green frosted outer/upper curtain-wall panes (03, 06)
      glassFrosted: glassMat("#B8CCC2", 0.46, 0.1),
      glassSkylight: glassMat("#6D8B99", 0.18, 0.38),
      mullion: wallMat("flat", "#F2EFEA", 1, 0.52, 0.08),
      // Darker shadowed grid mullions inside the deep fanlight arch (06)
      archMullion: wallMat("flat", "#363E46", 1, 0.55, 0.2),
      darkMetal: wallMat("flat", "#2D3135", 1, 0.48, 0.3),
      rtu: wallMat("flat", "#D2D5D8", 1, 0.55, 0.25),
      step: wallMat("flat", "#C4BEB2", 1, 0.88),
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
    const limestoneTrim: BoxItem[] = [];
    const backing: BoxItem[] = [];
    const glassClear: BoxItem[] = [];
    const glassFrosted: BoxItem[] = [];
    const mullion: BoxItem[] = [];
    const archMullion: BoxItem[] = [];
    const darkMetal: BoxItem[] = [];
    const rtu: BoxItem[] = [];
    const step: BoxItem[] = [];

    const belt1Y = g + 3.38;
    const belt2Y = g + 7.75;
    const pavilionTop = top + 0.18;
    const upperPavH = pavilionTop - belt2Y;
    const archR = 2.55;

    if (!ne) {
      return {
        ne: null as BuildingEdge | null,
        brick,
        coping,
        limestone,
        limestoneTrim,
        backing,
        glassClear,
        glassFrosted,
        mullion,
        archMullion,
        darkMetal,
        rtu,
        step,
        belt1Y,
        belt2Y,
        upperPavH,
        archR,
      };
    }

    // Perimeter low stone water-table plinth, horizontal stringcourses & parapet coping
    pushPerimeterBand(limestoneTrim, edges, g + 0.22, 0.44, 0.14, 0.06);
    pushPerimeterBand(limestone, edges, belt1Y, 0.24, 0.22, 0.1);
    pushPerimeterBand(limestone, edges, belt2Y, 0.24, 0.24, 0.11);
    pushPerimeterBand(coping, edges, top + 0.1, 0.2, 0.34, 0.04);

    // Subtle crisp vertical limestone corner reveal/quoins? None on real building (clean brick corners).
    // Center pavilion projects 0.85 m proud of the main brick plane (out = 0), creating a real deep recess
    // for the 4-leaf entrance doors, the 12x5 curtain wall, and the semicircular fanlight (03, 06).
    const pavW = 14.0;
    const pavOut = 0.85;
    const bayHalf = 3.45; // 6.90 m wide 2nd-floor recessed curtain-wall bay
    const entryHalf = 2.1; // 4.20 m wide ground-floor recessed entry alcove

    // 1. Ground-floor projecting brick piers under pavilion (s = -7.0..-2.1 and +2.1..+7.0)
    const gfPierW = pavW / 2 - entryHalf; // 4.90 m
    const gfPierTop = belt1Y - 0.1;
    const gfPierH = gfPierTop - (b.base - 1);
    for (const side of [-1, 1]) {
      const sx = side * (entryHalf + gfPierW / 2);
      pushOnEdge(brick, ne, sx, b.base - 1 + gfPierH / 2, (pavOut - 0.05) / 2, gfPierW, gfPierH, pavOut + 0.05);
      // Matching projecting plinth base & limestone coping cap overhanging pier face
      pushOnEdge(limestoneTrim, ne, sx, g + 0.22, pavOut + 0.05, gfPierW + 0.06, 0.44, 0.14);
      pushOnEdge(limestone, ne, sx, belt1Y, (pavOut + 0.14) / 2, gfPierW + 0.16, 0.24, pavOut + 0.24);
    }

    // 2. Twin round-arched recessed stone niches on the projecting brick piers (s = ±3.35, face at pavOut)
    for (const side of [-1, 1]) {
      const sx = side * 3.35;
      pushOnEdge(limestone, ne, sx, g + 0.88, pavOut + 0.09, 1.24, 0.16, 0.22);
      pushOnEdge(limestone, ne, sx - 0.5, g + 1.54, pavOut + 0.05, 0.18, 1.18, 0.12);
      pushOnEdge(limestone, ne, sx + 0.5, g + 1.54, pavOut + 0.05, 0.18, 1.18, 0.12);
      pushOnEdge(backing, ne, sx, g + 1.54, pavOut + 0.025, 0.84, 1.18, 0.02);
      pushOnEdge(limestoneTrim, ne, sx, g + 1.12, pavOut + 0.08, 0.34, 0.3, 0.18);
    }

    // 3. Twin pinecone finial plinth bases on the inner coping ledge flanking the entry (s = ±2.48, per 06)
    for (const side of [-1, 1]) {
      pushOnEdge(limestoneTrim, ne, side * 2.48, belt1Y + 0.22, 0.62, 0.44, 0.2, 0.44);
    }

    // 4. Deeply recessed ground-floor entrance (4-leaf white-framed glass doors) + limestone soffit beam
    const frontGround = groundOnEdge(campus, ne, 0, 1.4);
    const doorBaseY = Math.min(g + 0.2, Math.max(b.base, Math.max(g, frontGround)));
    const doorH = 2.48;
    const doorW = 3.84;
    const doorYC = doorBaseY + doorH / 2;

    // Pale limestone beam spanning above the recessed doors up to the 2nd-floor belt course
    const beamY0 = doorBaseY + doorH + 0.04;
    const beamH = Math.max(0.25, belt1Y + 0.08 - beamY0);
    pushOnEdge(limestone, ne, 0, beamY0 + beamH / 2, 0.32, entryHalf * 2 + 0.06, beamH, 0.74);
    // Recessed limestone jamb reveals
    for (const side of [-1, 1]) {
      pushOnEdge(limestoneTrim, ne, side * (doorW / 2 + 0.11), doorYC, 0.12, 0.22, doorH + 0.08, 0.26);
    }
    // 4-leaf glass doors with crisp white mullions, kickplates & subtle dark vertical pulls
    pushWindow(backing, glassClear, mullion, ne, 0, doorYC, doorW, doorH, {
      cols: 4,
      rows: 2,
      frameW: 0.075,
    });
    pushOnEdge(mullion, ne, 0, doorBaseY + 0.18, 0.115, doorW - 0.08, 0.3, 0.06);
    for (const px of [-0.14, 0.14, -1.06, 1.06]) {
      pushOnEdge(darkMetal, ne, px, doorBaseY + 1.08, 0.16, 0.03, 0.38, 0.05);
    }

    // Wide stone entrance landing, steps to sloped ground & sleek dark handrails when stepped
    const landingW = entryHalf * 2 + 0.8;
    const landingH = Math.max(0.25, doorBaseY - (b.base - 1));
    pushOnEdge(step, ne, 0, doorBaseY - landingH / 2, 1.15, landingW, landingH, 2.3);
    const drop = doorBaseY - frontGround;
    if (drop > 0.08) {
      const nSteps = Math.min(5, Math.max(1, Math.ceil(drop / 0.17)));
      for (let i = 1; i <= nSteps; i++) {
        const sy = doorBaseY - (drop * i) / (nSteps + 0.2);
        const sh = Math.max(0.2, sy - (b.base - 1));
        pushOnEdge(step, ne, 0, sy - sh / 2, 2.3 + i * 0.36, landingW + i * 0.24, sh, 0.38);
      }
      const runLen = nSteps * 0.36 + 0.3;
      const railAng = Math.atan2(drop, runLen);
      for (const side of [-1, 1]) {
        const rx = side * (landingW / 2 - 0.18);
        pushOnEdge(darkMetal, ne, rx, doorBaseY + 0.48, 2.25, 0.045, 0.96, 0.045);
        pushOnEdge(darkMetal, ne, rx, frontGround + 0.48, 2.3 + runLen, 0.045, 0.96, 0.045);
        darkMetal.push({
          pos: onEdge(ne, rx, doorBaseY + 0.92 - drop / 2, 2.28 + runLen / 2),
          size: [Math.hypot(runLen, drop) + 0.1, 0.045, 0.05],
          rot: [0, ne.rotY - Math.PI / 2, -railAng],
        });
      }
    }

    // 5. 2nd-floor projecting pale limestone flank piers (s = -7.0..-3.45 and +3.45..+7.0)
    const flankW = pavW / 2 - bayHalf; // 3.55 m
    const flankY0 = belt1Y + 0.08;
    const flankH = belt2Y - flankY0;
    for (const side of [-1, 1]) {
      const sx = side * (bayHalf + flankW / 2);
      pushOnEdge(limestone, ne, sx, flankY0 + flankH / 2, (pavOut - 0.05) / 2, flankW, flankH, pavOut + 0.05);
      // Narrow vertical 2nd-floor window on each limestone flank (clearly visible in 03 & 06)
      pushWindow(backing, glassClear, darkMetal, ne, side * 5.35, g + 5.2, 0.78, 1.72, {
        cols: 1,
        rows: 2,
        frameW: 0.055,
        sill: limestoneTrim,
        baseOut: pavOut,
      });
      // Projecting horizontal stringcourse molding across pavilion flanks at belt2Y
      pushOnEdge(limestoneTrim, ne, sx, belt2Y, pavOut + 0.08, flankW + 0.1, 0.22, 0.18);
    }

    // 6. Deeply recessed 12x5 lower rectangular curtain-wall grid (belt1Y + 0.10 to g + 6.85)
    const openW = bayHalf * 2; // 6.90 m
    const rectY0 = belt1Y + 0.1;
    const rectY1 = g + 6.85;
    const rectH = rectY1 - rectY0;
    const rectYC = rectY0 + rectH / 2;

    // Continuous limestone sill ledge along base of curtain wall
    pushOnEdge(limestoneTrim, ne, 0, rectY0 - 0.02, 0.24, openW + 0.06, 0.12, 0.44);
    pushOnEdge(backing, ne, 0, rectYC, 0.04, openW, rectH, 0.02);

    const cols = 12;
    const rows = 5;
    const cw = openW / cols;
    const ch = rectH / rows;
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const px = -openW / 2 + (c + 0.5) * cw;
        const py = rectY0 + (r + 0.5) * ch;
        // Left 3 cols, right 3 cols, and top 2 rows are frosted pale sea-green (per 06)
        const isFrosted = c < 3 || c >= cols - 3 || r >= rows - 2;
        pushOnEdge(isFrosted ? glassFrosted : glassClear, ne, px, py, 0.08, cw - 0.03, ch - 0.03, 0.02);
      }
    }
    // 13 vertical and 6 horizontal crisp white aluminum mullions
    for (let c = 0; c <= cols; c++) {
      const mx = -openW / 2 + c * cw;
      const isHeavy = c === 0 || c === cols || c === 3 || c === cols - 3;
      pushOnEdge(mullion, ne, mx, rectYC, 0.125, isHeavy ? 0.08 : 0.055, rectH, isHeavy ? 0.085 : 0.06);
    }
    for (let r = 0; r <= rows; r++) {
      const my = rectY0 + r * ch;
      const isHeavy = r === 0 || r === rows || r === rows - 2;
      pushOnEdge(mullion, ne, 0, my, 0.125, openW, isHeavy ? 0.095 : 0.055, isHeavy ? 0.09 : 0.06);
    }

    // 7. Recessed limestone spandrel beam between curtain wall (rectY1) and arch springline (belt2Y)
    const spanH = belt2Y - rectY1 + 0.04;
    pushOnEdge(limestone, ne, 0, rectY1 + spanH / 2, 0.23, openW + 0.12, spanH, 0.56);

    // 8. Rectangular 8x4 dark-mullioned grid clipped to semicircular fanlight (spring at belt2Y)
    const archCols = 8;
    const archRows = 4;
    const archSpan = archR * 2;
    for (let i = -archCols / 2 + 1; i < archCols / 2; i++) {
      const mx = (i * archSpan) / archCols;
      const maxH = Math.sqrt(Math.max(0, archR * archR - mx * mx));
      if (maxH > 0.08) {
        pushOnEdge(archMullion, ne, mx, belt2Y + maxH / 2, 0.125, 0.055, maxH, 0.065);
      }
    }
    for (let j = 1; j < archRows; j++) {
      const dy = (j * archR) / archRows;
      const halfSpan = Math.sqrt(Math.max(0, archR * archR - dy * dy));
      if (halfSpan > 0.08) {
        pushOnEdge(archMullion, ne, 0, belt2Y + dy, 0.125, halfSpan * 2, 0.055, 0.065);
      }
    }
    // Sill bar under fanlight
    pushOnEdge(limestoneTrim, ne, 0, belt2Y + 0.02, 0.34, archSpan + 0.12, 0.12, 0.62);

    // 9. Twin bold scrolled limestone corbel brackets beneath the archivolt imposts (s = ±2.80, per 06)
    for (const side of [-1, 1]) {
      const sx = side * 2.8;
      // Impost cap block projecting under the archivolt ring
      pushOnEdge(limestoneTrim, ne, sx, belt2Y + 0.04, 0.86, 0.66, 0.24, 0.42);
      // Stepped console body descending against the recessed spandrel beam
      pushOnEdge(limestone, ne, sx, belt2Y - 0.28, 0.76, 0.58, 0.42, 0.44);
      pushOnEdge(limestone, ne, sx, belt2Y - 0.58, 0.68, 0.48, 0.24, 0.32);
    }

    // 10. 3rd-floor square windows on the pale limestone pavilion (outer framed + inner punch, per 03 & 06)
    const win3Y = g + 9.05;
    for (const side of [-1, 1]) {
      // Outer square window inside raised square limestone surround frame (aligned above 2nd-floor window)
      pushOnEdge(limestoneTrim, ne, side * 5.35, win3Y, pavOut + 0.04, 1.48, 1.48, 0.1);
      pushWindow(backing, glassClear, darkMetal, ne, side * 5.35, win3Y, 0.8, 0.8, {
        cols: 1,
        rows: 1,
        frameW: 0.05,
        baseOut: pavOut + 0.08,
      });
      // Inner small deeply-recessed plain square punch window flanking the arch spandrel
      pushWindow(backing, glassClear, darkMetal, ne, side * 3.82, win3Y, 0.68, 0.68, {
        cols: 1,
        rows: 1,
        frameW: 0.045,
        baseOut: pavOut,
      });
    }

    // 11. Projecting pavilion cornice overhang, crisp shadow reveal & metal coping cap
    pushOnEdge(darkMetal, ne, 0, pavilionTop - 0.14, pavOut + 0.03, pavW + 0.02, 0.06, 0.06);
    pushOnEdge(limestone, ne, 0, pavilionTop + 0.02, pavOut / 2 + 0.12, pavW + 0.42, 0.22, pavOut + 0.42);
    pushOnEdge(coping, ne, 0, pavilionTop + 0.16, pavOut / 2 + 0.14, pavW + 0.5, 0.1, pavOut + 0.48);

    // 12. Flanking brick wing windows on NE front (2 per wing on 2nd and 3rd floor, per 03 & 06)
    for (const s of [-12.7, -9.6, 9.6, 12.7]) {
      pushWindow(backing, glassClear, mullion, ne, s, g + 5.2, 1.12, 1.82, {
        cols: 1,
        rows: 2,
        frameW: 0.06,
        sill: limestone,
        lintel: limestone,
      });
      pushOnEdge(limestone, ne, s, win3Y, 0.05, 1.56, 1.56, 0.11);
      pushWindow(backing, glassClear, mullion, ne, s, win3Y, 0.88, 0.88, {
        cols: 1,
        rows: 1,
        frameW: 0.055,
        baseOut: 0.09,
      });
    }

    // Side & rear facades (e0 NW, e1 SW rear, e2 SE) aligned to the exact same 2nd & 3rd floor datums
    const addRhythmicFacade = (e: BuildingEdge | undefined, stations: number[]) => {
      if (!e) return;
      for (const s of stations) {
        pushWindow(backing, glassClear, mullion, e, s, g + 5.2, 1.15, 1.82, {
          cols: 1,
          rows: 2,
          frameW: 0.06,
          sill: limestone,
          lintel: limestone,
        });
        pushOnEdge(limestone, e, s, win3Y, 0.05, 1.56, 1.56, 0.11);
        pushWindow(backing, glassClear, mullion, e, s, win3Y, 0.88, 0.88, {
          cols: 1,
          rows: 1,
          frameW: 0.055,
          baseOut: 0.09,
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
      pushOnEdge(brick, nw, bs, bumpTop - bumpH / 2, 0.85, 4.5, bumpH, 1.9);
      pushOnEdge(coping, nw, bs, bumpTop + 0.09, 0.85, 4.7, 0.18, 2.08);
      pushOnEdge(darkMetal, nw, bs - 1.0, g + 2.0, 1.83, 1.3, 1.1, 0.06);
      pushOnEdge(darkMetal, nw, bs + 1.0, g + 2.0, 1.83, 1.3, 1.1, 0.06);
    }

    // Rooftop skylight curb & silver-white RTU with intake louver
    const cx = b.obb.x;
    const cz = b.obb.z;
    coping.push({
      pos: [cx, top + 0.18, cz],
      size: [4.65, 0.36, 4.65],
      rot: [0, ne.rotY, 0],
    });
    rtu.push({
      pos: onEdge(ne, -7.2, top + 0.65, -20.5),
      size: [3.8, 1.3, 2.4],
      rot: [0, ne.rotY, 0],
    });
    darkMetal.push({
      pos: onEdge(ne, -7.2, top + 0.65, -19.27),
      size: [2.4, 0.7, 0.06],
      rot: [0, ne.rotY, 0],
    });

    // Twin chunky square brick approach piers with pale limestone caps flanking NE plaza (per 03)
    for (const s of [-3.9, 3.9]) {
      const p = onEdge(ne, s, 0, 3.6);
      const by = campus.heightAt(p[0], p[2]);
      const bh = 1.12 + 0.45;
      brick.push({ pos: [p[0], by + 1.12 - bh / 2, p[2]], size: [0.82, bh, 0.82], rot: [0, ne.rotY, 0] });
      limestone.push({ pos: [p[0], by + 1.19, p[2]], size: [0.96, 0.14, 0.96], rot: [0, ne.rotY, 0] });
    }

    return {
      ne,
      brick,
      coping,
      limestone,
      limestoneTrim,
      backing,
      glassClear,
      glassFrosted,
      mullion,
      archMullion,
      darkMetal,
      rtu,
      step,
      belt1Y,
      belt2Y,
      upperPavH,
      archR,
    };
  }, [b, campus, g, top]);

  const geoms = useMemo(() => {
    const r = data.archR;
    return {
      // Upper 3rd-floor + frieze pale limestone pavilion face with semicircular arch cutout (depth 0.90)
      upperPavilion: pavilionFacadeGeom(14.0, Math.max(0.8, data.upperPavH), r * 2, 0, r, 0.9),
      archivolt: archivoltGeom(r - 0.03, r + 0.46, 0.2, 22),
      archBack: new THREE.CircleGeometry(r + 0.02, 24, 0, Math.PI),
      archGlass: new THREE.CircleGeometry(r + 0.02, 24, 0, Math.PI),
      corbelScroll: new THREE.CylinderGeometry(0.14, 0.14, 0.44, 12),
      finialSphere: new THREE.SphereGeometry(0.18, 12, 10),
      finialCone: new THREE.ConeGeometry(0.11, 0.22, 10),
      nicheArch: new THREE.CircleGeometry(0.42, 14, 0, Math.PI),
      nicheHood: archivoltGeom(0.41, 0.59, 0.08, 14),
      urnBody: new THREE.SphereGeometry(0.16, 10, 8),
      urnNeck: new THREE.CylinderGeometry(0.08, 0.11, 0.14, 8),
      skylight: new THREE.ConeGeometry(4.5 / Math.SQRT2, 0.9, 4),
    };
  }, [data.archR, data.upperPavH]);

  useDisposeGeoms(geoms);

  if (!data.ne) return null;
  const ne = data.ne;
  const pavOut = 0.85;

  return (
    <group>
      <FootprintMass pts={b.pts} y0={b.base - 1} y1={top} wall={mats.brick} roof={mats.roof} />

      <BoxBatch items={data.brick} material={mats.brick} />
      <BoxBatch items={data.coping} material={mats.coping} />
      <BoxBatch items={data.limestone} material={mats.limestone} />
      <BoxBatch items={data.limestoneTrim} material={mats.limestoneTrim} />
      <BoxBatch items={data.backing} material={mats.backing} castShadow={false} />
      <BoxBatch items={data.glassClear} material={mats.glassClear} castShadow={false} />
      <BoxBatch items={data.glassFrosted} material={mats.glassFrosted} castShadow={false} />
      <BoxBatch items={data.mullion} material={mats.mullion} castShadow={false} />
      <BoxBatch items={data.archMullion} material={mats.archMullion} castShadow={false} />
      <BoxBatch items={data.darkMetal} material={mats.darkMetal} />
      <BoxBatch items={data.rtu} material={mats.rtu} />
      <BoxBatch items={data.step} material={mats.step} />

      {/* Upper 3rd-floor & frieze projecting pale limestone pavilion (front face at out = 0.85) */}
      <group position={onEdge(ne, 0, data.belt2Y, -0.05)} rotation={[0, ne.rotY, 0]}>
        <mesh geometry={geoms.upperPavilion} material={mats.limestone} castShadow receiveShadow />
      </group>

      {/* Deeply recessed semicircular fanlight & molded archivolt ring */}
      <group position={onEdge(ne, 0, data.belt2Y, 0)} rotation={[0, ne.rotY, 0]}>
        <mesh position={[0, 0, 0.04]} geometry={geoms.archBack} material={mats.backing} />
        <mesh position={[0, 0, 0.08]} geometry={geoms.archGlass} material={mats.glassArch} />
        <mesh position={[0, 0, 0.78]} geometry={geoms.archivolt} material={mats.limestoneTrim} castShadow receiveShadow />
      </group>

      {/* Scrolled bottom volutes on the twin corbel brackets */}
      {[-1, 1].map((side) => (
        <mesh
          key={`corbel-${side}`}
          position={onEdge(ne, side * 2.8, data.belt2Y - 0.64, 0.78)}
          rotation={[0, ne.rotY, Math.PI / 2]}
          geometry={geoms.corbelScroll}
          material={mats.limestoneTrim}
          castShadow
        />
      ))}

      {/* Twin stone pinecone finials on the brick pier coping ledges flanking the entry (s = ±2.48) */}
      {[-1, 1].map((side) => (
        <group
          key={`finial-${side}`}
          position={onEdge(ne, side * 2.48, data.belt1Y + 0.32, 0.62)}
          rotation={[0, ne.rotY, 0]}
        >
          <mesh position={[0, 0.2, 0]} scale={[1, 1.32, 1]} geometry={geoms.finialSphere} material={mats.limestone} castShadow />
          <mesh position={[0, 0.47, 0]} geometry={geoms.finialCone} material={mats.limestone} castShadow />
        </group>
      ))}

      {/* Twin round-arched recessed stone niches on the projecting brick piers */}
      {[-1, 1].map((side) => (
        <group key={`niche-${side}`} position={onEdge(ne, side * 3.35, g + 2.13, pavOut)} rotation={[0, ne.rotY, 0]}>
          <mesh position={[0, 0, 0.036]} geometry={geoms.nicheArch} material={mats.backing} />
          <mesh position={[0, 0, 0.02]} geometry={geoms.nicheHood} material={mats.limestone} castShadow />
          <mesh position={[0, -0.68, 0.11]} scale={[1, 1.28, 1]} geometry={geoms.urnBody} material={mats.limestone} castShadow />
          <mesh position={[0, -0.46, 0.11]} geometry={geoms.urnNeck} material={mats.limestone} castShadow />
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
      // Warm sunlit terracotta red-brown brick (lifted from #8C4735 per ref 07)
      brick: wallMat("brick", "#A8563C", 0.5, 0.9),
      serviceRoof: wallMat("flat", "#4A4C50", 1, 0.94),
      // Warm light taupe-gray gabled roof matching sunlit slope in ref 07
      gableRoof: wallMat("flat", "#8A7E70", 1, 0.84, 0.05),
      bronze: wallMat("flat", "#2D2926", 1, 0.48, 0.28),
      backing: wallMat("flat", "#141618", 1, 0.96),
      glass: glassMat("#243038", 0.16, 0.42),
      // Slightly brighter reflective lower storefront glass (matches ref 07 & 04 ground bays)
      glassLower: glassMat("#3D4E56", 0.2, 0.35),
      coping: wallMat("flat", "#D4CCC0", 1, 0.84),
      finial: wallMat("flat", "#36393C", 1, 0.4, 0.45),
      vent: wallMat("flat", "#B4B8BC", 1, 0.55, 0.25),
      step: wallMat("flat", "#C0BAB0", 1, 0.88),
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
    const glassLower: BoxItem[] = [];
    const coping: BoxItem[] = [];
    const vent: BoxItem[] = [];
    const step: BoxItem[] = [];

    if (!sw) {
      return {
        sw: null as BuildingEdge | null,
        brick,
        bronze,
        backing,
        glass,
        glassLower,
        coping,
        vent,
        step,
        siloY0: b.base - 1,
        siloTop: g + 9.2,
      };
    }

    // Subtle stone water-table plinth & flat-roof perimeter coping on NE extension edges
    pushPerimeterBand(coping, edges, g + 0.18, 0.36, 0.12, 0.05);
    for (const e of edges) {
      if (e === sw || e === nw || e === e6) continue;
      pushEdgeBand(coping, e, eaveY + 0.1, 0.2, 0.32, 0.04, -0.14);
    }

    // Main SW facade (e8, 56.7 m) — symmetric 4 + 1 + 4 bay rhythm (dark bronze frames, ref 07)
    const swDoorG = groundOnEdge(campus, sw, 0, 1.5);
    const swDoorY = Math.min(g + 0.25, Math.max(b.base, Math.max(g, swDoorG)));

    // Bold deep-projecting brick piers framing the center 2-story recessed atrium bay (s = ±4.75)
    const centerPierH = eaveY - 1.2 - (b.base - 1);
    for (const side of [-1, 1]) {
      pushOnEdge(brick, sw, side * 4.75, b.base - 1 + centerPierH / 2, 0.24, 1.12, centerPierH, 0.56);
    }
    pushOnEdge(brick, sw, 0, g + 6.3, 0.24, 10.62, 0.62, 0.56);

    // Center 1st-floor storefront glazing + double entrance doors
    pushWindow(backing, glass, bronze, sw, 0, g + 1.55, 8.4, 3.05, { cols: 6, rows: 1, frameW: 0.08 });
    pushWindow(backing, glass, bronze, sw, 0, swDoorY + 1.15, 2.3, 2.3, {
      cols: 2,
      rows: 1,
      frameW: 0.09,
      baseOut: 0.02,
    });
    // Spandrel transom & subtle horizontal railing between 1st & 2nd floor in center atrium (ref 07)
    pushOnEdge(bronze, sw, 0, g + 3.22, 0.16, 8.48, 0.36, 0.18);
    pushOnEdge(coping, sw, 0, g + 3.44, 0.22, 8.4, 0.08, 0.12);
    // Center 2nd-floor glazing
    pushWindow(backing, glass, bronze, sw, 0, g + 4.7, 8.4, 2.55, { cols: 6, rows: 1, frameW: 0.08 });

    // SW entry landing & steps
    const swLandingH = Math.max(0.25, swDoorY - (b.base - 1));
    pushOnEdge(step, sw, 0, swDoorY - swLandingH / 2, 0.95, 6.8, swLandingH, 1.9);
    if (swDoorY - swDoorG > 0.08) {
      const n = Math.min(5, Math.ceil((swDoorY - swDoorG) / 0.18));
      for (let i = 1; i <= n; i++) {
        const sy = swDoorY - ((swDoorY - swDoorG) * i) / (n + 0.2);
        const sh = Math.max(0.2, sy - (b.base - 1));
        pushOnEdge(step, sw, 0, sy - sh / 2, 1.9 + i * 0.35, 6.8 + i * 0.3, sh, 0.36);
      }
    }

    // Flanking 4 bays on left and 4 bays on right
    const bays = [-23.8, -18.4, -13.0, -7.6, 7.6, 13.0, 18.4, 23.8];
    for (const s of bays) {
      // Ground-floor recessed dark-bronze storefront bay (4.2 x 2.9 m) with brighter reflective glazing
      pushWindow(backing, glassLower, bronze, sw, s, g + 1.5, 4.2, 2.9, { cols: 4, rows: 1, frameW: 0.075 });
      pushOnEdge(coping, sw, s, g + 3.04, 0.13, 4.38, 0.13, 0.18);
      // 2nd-floor shorter 3-pane ribbon window (4.0 x 1.48 m) with crisp stone sill & bronze lintel
      pushWindow(backing, glass, bronze, sw, s, g + 5.05, 4.0, 1.48, {
        cols: 3,
        rows: 1,
        frameW: 0.07,
        sill: coping,
        lintel: bronze,
      });
    }

    // Separating ~1.0 m projecting brick piers (deeper relief for crisp sunlight/shadow rhythm)
    const piers = [-26.5, -21.1, -15.7, -10.3, 10.3, 15.7, 21.1, 26.5];
    const pierH = eaveY - 1.24 - (b.base - 1);
    for (const s of piers) {
      pushOnEdge(brick, sw, s, b.base - 1 + pierH / 2, 0.16, 1.04, pierH, 0.4);
    }

    // Continuous full-length dark 3rd-floor clerestory ribbon under deep overhanging eaves (54.4 x 1.08 m)
    const clW = 54.4;
    const clH = 1.08;
    const clY = eaveY - 0.72;
    const clCols = Math.round(clW / 1.8);
    pushWindow(backing, glass, bronze, sw, 0, clY, clW, clH, { cols: clCols, rows: 1, frameW: 0.075 });
    // Continuous stone sill band separating brick frieze from clerestory ribbon
    pushOnEdge(coping, sw, 0, clY - clH / 2 - 0.06, 0.18, 55.2, 0.12, 0.28);

    // Deep overhanging dark-bronze eave fascia & soffit trim along SW (e8)
    pushOnEdge(bronze, sw, 0, eaveY - 0.08, 0.92, 56.8, 0.3, 0.2);
    pushOnEdge(bronze, sw, 0, eaveY - 0.24, 0.48, 56.8, 0.06, 1.02);

    // Sleek dark-bronze ridge cap along main SW gable roof
    bronze.push({
      pos: onEdge(sw, 0, eaveY + ridgeRise + 0.06, -9.5),
      size: [56.24, 0.14, 0.3],
      rot: [0, sw.rotY, 0],
    });

    // Raked stone coping strips along both NW and SE brick gable parapet end walls
    const gableSpan = 19.2;
    const gableRise = ridgeRise + 0.28;
    const slopeLen = Math.hypot(gableSpan / 2, gableRise) + 0.22;
    const slopeAng = Math.atan2(gableRise, gableSpan / 2);
    for (const endSide of [-1, 1]) {
      const endS = endSide * 28.14; // flush outer face at ±28.35 for 0.42 m thick parapet
      for (const zSide of [-1, 1]) {
        coping.push({
          pos: onEdge(sw, endS, eaveY + gableRise / 2 + 0.07, -9.5 + zSide * (gableSpan / 4)),
          size: [slopeLen, 0.15, 0.56],
          rot: [0, sw.rotY + Math.PI / 2, zSide * slopeAng],
        });
      }
    }

    // Parallel lower NE gable wing fascia, ridge cap & raked coping (s = 15.8, out = -24.5)
    const neSpan = 11.6;
    const neRise = 2.8;
    const neParapetRise = neRise + 0.2;
    const neSlopeLen = Math.hypot(neSpan / 2, neParapetRise) + 0.18;
    const neSlopeAng = Math.atan2(neParapetRise, neSpan / 2);
    for (const zSide of [-1, 1]) {
      bronze.push({
        pos: onEdge(sw, 15.8, eaveY - 0.08, -24.5 + zSide * (neSpan / 2 + 0.56)),
        size: [17.7, 0.24, 0.16],
        rot: [0, sw.rotY, 0],
      });
    }
    bronze.push({
      pos: onEdge(sw, 15.8, eaveY + neRise + 0.05, -24.5),
      size: [17.64, 0.12, 0.26],
      rot: [0, sw.rotY, 0],
    });
    for (const endSide of [-1, 1]) {
      const endS = 15.8 + endSide * 8.82;
      for (const zSide of [-1, 1]) {
        coping.push({
          pos: onEdge(sw, endS, eaveY + neParapetRise / 2 + 0.06, -24.5 + zSide * (neSpan / 4)),
          size: [neSlopeLen, 0.14, 0.48],
          rot: [0, sw.rotY + Math.PI / 2, zSide * neSlopeAng],
        });
      }
    }

    // NW end (e7) ground & 2nd-floor windows with crisp stone sills
    if (nw) {
      for (const s of [-4.2, 4.2]) {
        pushWindow(backing, glass, bronze, nw, s, g + 1.9, 3.2, 2.2, { cols: 3, rows: 1, frameW: 0.07, sill: coping });
        pushWindow(backing, glass, bronze, nw, s, g + 5.05, 3.2, 1.48, { cols: 3, rows: 1, frameW: 0.07, sill: coping });
      }
    }

    // NE Campus Drive e6 (22.2 m) dark-bronze ribbon windows & eave fascia
    if (e6) {
      for (const s of [-6.8, 0, 6.8]) {
        pushWindow(backing, glass, bronze, e6, s, g + 1.9, 5.2, 2.4, { cols: 4, rows: 1, frameW: 0.07, sill: coping });
        pushWindow(backing, glass, bronze, e6, s, g + 5.05, 5.2, 1.48, { cols: 4, rows: 1, frameW: 0.07, sill: coping });
      }
      pushOnEdge(bronze, e6, 0, eaveY - 0.08, 0.9, e6.len + 0.4, 0.28, 0.2);
      pushOnEdge(bronze, e6, 0, eaveY - 0.24, 0.46, e6.len + 0.4, 0.06, 0.98);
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
      pushWindow(backing, glass, bronze, e4, 0, g + 5.2, 8.8, 2.2, { cols: 6, rows: 1, frameW: 0.08, sill: coping });

      // Flat dark entrance canopy with crisp pale fascia edge + 2 slender support columns
      const canopyY = g + 3.45;
      pushOnEdge(bronze, e4, 0, canopyY, 1.5, 9.8, 0.26, 3.0);
      pushOnEdge(coping, e4, 0, canopyY + 0.14, 1.5, 9.9, 0.06, 3.08);
      for (const side of [-1, 1]) {
        const colBase = groundOnEdge(campus, e4, side * 4.3, 2.65);
        const colH = Math.max(1.5, canopyY - colBase + 0.3);
        pushOnEdge(bronze, e4, side * 4.3, canopyY - colH / 2, 2.65, 0.18, colH, 0.18);
      }
      const padH = Math.max(0.25, e4Y - (b.base - 1));
      pushOnEdge(step, e4, 0, e4Y - padH / 2, 1.45, 9.8, padH, 2.9);
    }

    // NE extension windows on e0 and e2
    if (e0) {
      for (const s of [-2.4, 2.4]) {
        pushWindow(backing, glass, bronze, e0, s, g + 2.0, 3.2, 2.2, { cols: 3, rows: 1, frameW: 0.07, sill: coping });
        pushWindow(backing, glass, bronze, e0, s, g + 5.1, 3.2, 1.48, { cols: 3, rows: 1, frameW: 0.07, sill: coping });
      }
    }
    if (e2) {
      pushWindow(backing, glass, bronze, e2, 0, g + 2.2, 4.8, 2.2, { cols: 4, rows: 1, frameW: 0.07, sill: coping });
      pushWindow(backing, glass, bronze, e2, 0, g + 5.2, 4.8, 1.48, { cols: 4, rows: 1, frameW: 0.07, sill: coping });
    }

    // Discreet rooftop mechanical vents on the flat NE service roof
    vent.push({ pos: onEdge(sw, -1.5, eaveY + 0.45, -22.5), size: [1.6, 0.9, 1.4], rot: [0, sw.rotY, 0] });
    vent.push({ pos: onEdge(sw, 2.2, eaveY + 0.38, -23.2), size: [1.2, 0.76, 1.2], rot: [0, sw.rotY, 0] });

    // Narrow vertical slit windows with crisp stone sills on the round silo/turret at (470.5, -264.5)
    const siloX = 470.5;
    const siloZ = -264.5;
    const siloR = 2.6;
    const siloTop = g + 9.2;
    const slitAngles = [2.25, 2.7, Math.PI, -2.7, -2.25];
    for (const ang of slitAngles) {
      const nx = Math.sin(ang);
      const nz = Math.cos(ang);
      const wy = g + 6.35;
      bronze.push({
        pos: [siloX + nx * (siloR + 0.045), wy, siloZ + nz * (siloR + 0.045)],
        size: [0.52, 2.25, 0.09],
        rot: [0, ang, 0],
      });
      glass.push({
        pos: [siloX + nx * (siloR + 0.085), wy, siloZ + nz * (siloR + 0.085)],
        size: [0.36, 2.08, 0.03],
        rot: [0, ang, 0],
      });
      coping.push({
        pos: [siloX + nx * (siloR + 0.08), wy - 1.18, siloZ + nz * (siloR + 0.08)],
        size: [0.64, 0.14, 0.18],
        rot: [0, ang, 0],
      });
    }

    return {
      sw,
      brick,
      bronze,
      backing,
      glass,
      glassLower,
      coping,
      vent,
      step,
      siloY0: b.base - 1,
      siloTop,
    };
  }, [b, campus, eaveY, g, ridgeRise]);

  const geoms = useMemo(() => {
    const siloH = data.siloTop - data.siloY0;
    return {
      // Main SW gable roof: run = 54.68 + 1.6 = 56.28 (tucked cleanly inside ±28.14 brick parapets), span = 21.0
      mainRoof: gabledRoofGeom(54.68, 19.4, ridgeRise, "x", 0.8),
      mainGableWall: extrudedGableGeom(19.2, ridgeRise + 0.28, 0.42),
      loftFrame: gableTriangleGeom(2.5, 1.25),
      loftGlass: gableTriangleGeom(2.15, 1.05),
      // Parallel lower gable wing over NE e0/e2 extension (tucked cleanly inside ±8.82 parapets)
      neRoof: gabledRoofGeom(16.44, 11.5, 2.8, "x", 0.6),
      neGableWall: extrudedGableGeom(11.6, 3.0, 0.36),
      // Round conical-roofed silo/turret
      siloBody: new THREE.CylinderGeometry(2.6, 2.6, siloH, 20),
      siloPlinth: new THREE.CylinderGeometry(2.7, 2.7, 0.4, 20),
      siloCornice: new THREE.CylinderGeometry(2.76, 2.68, 0.24, 20),
      siloCone: new THREE.ConeGeometry(3.05, 3.6, 20),
      finialRod: new THREE.CylinderGeometry(0.04, 0.06, 0.72, 8),
      finialBall: new THREE.SphereGeometry(0.11, 10, 8),
    };
  }, [data.siloTop, data.siloY0, ridgeRise]);

  useDisposeGeoms(geoms);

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
      <BoxBatch items={data.glassLower} material={mats.glassLower} castShadow={false} />
      <BoxBatch items={data.coping} material={mats.coping} />
      <BoxBatch items={data.vent} material={mats.vent} />
      <BoxBatch items={data.step} material={mats.step} />

      {/* Main SW gable wing roof (uninterrupted warm taupe-gray per ref 07) */}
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
          position={onEdge(sw, side * 28.14, eaveY, -9.5)}
          rotation={[0, sw.rotY + (side * Math.PI) / 2, 0]}
        >
          <mesh geometry={geoms.mainGableWall} material={mats.brick} castShadow receiveShadow />
          <mesh position={[0, 2.55, 0.23]} geometry={geoms.loftFrame} material={mats.bronze} />
          <mesh position={[0, 2.63, 0.25]} geometry={geoms.loftGlass} material={mats.glass} />
        </group>
      ))}

      {/* Parallel lower gable wing over NE Campus Drive extension */}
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
          position={onEdge(sw, 15.8 + side * 8.82, eaveY, -24.5)}
          rotation={[0, sw.rotY + (side * Math.PI) / 2, 0]}
          geometry={geoms.neGableWall}
          material={mats.brick}
          castShadow
          receiveShadow
        />
      ))}

      {/* Round conical-roofed silo/turret at NE notch */}
      <group position={[470.5, 0, -264.5]}>
        <mesh position={[0, data.siloY0 + siloH / 2, 0]} geometry={geoms.siloBody} material={mats.brick} castShadow receiveShadow />
        <mesh position={[0, g + 0.18, 0]} geometry={geoms.siloPlinth} material={mats.coping} receiveShadow />
        <mesh position={[0, data.siloTop - 0.1, 0]} geometry={geoms.siloCornice} material={mats.coping} castShadow />
        <mesh position={[0, data.siloTop + 1.8, 0]} geometry={geoms.siloCone} material={mats.gableRoof} castShadow receiveShadow />
        <mesh position={[0, data.siloTop + 3.92, 0]} geometry={geoms.finialRod} material={mats.finial} />
        <mesh position={[0, data.siloTop + 4.3, 0]} geometry={geoms.finialBall} material={mats.finial} />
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
      // Warm brick matching adjacent SAC (ref 04 & 07)
      brick: wallMat("brick", "#A4523A", 0.5, 0.9),
      flatRoof: wallMat("flat", "#505256", 1, 0.94),
      coping: wallMat("flat", "#CCCBC4", 1, 0.82),
      // Bright silver-gray standing-seam gym roof (modest metalness so it stays bright without an envMap)
      gymRoof: wallMat("flat", "#B8BFC4", 1, 0.48, 0.24),
      gymSeam: wallMat("flat", "#949DA4", 1, 0.52, 0.28),
      seRoof: wallMat("flat", "#66696D", 1, 0.82, 0.08),
      bronze: wallMat("flat", "#2D2926", 1, 0.48, 0.28),
      canopy: wallMat("flat", "#CFD4D8", 1, 0.46, 0.24),
      backing: wallMat("flat", "#141618", 1, 0.96),
      glass: glassMat("#26343E", 0.16, 0.42),
      // Crisp sky-catching narrow window slits on NW gym wall (visible in ref 07 & 04)
      glassSlit: glassMat("#6A7D88", 0.2, 0.35),
      hvac: wallMat("flat", "#B0B4B8", 1, 0.55, 0.25),
      step: wallMat("flat", "#C0C2BC", 1, 0.88),
    }),
    [],
  );

  const data = useMemo(() => {
    const edges = polygonEdges(b.pts);
    const ne = edgeFacing(edges, 39) ?? edges[0]; // e14 L=40.5
    const nwGym = edgeFacing(edges, 309); // e1 L=20.4
    const swGym = edgesFacing(edges, 219).find((e) => e.len > 23) ?? null; // e2 L=24.8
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
    const glassSlit: BoxItem[] = [];
    const hvac: BoxItem[] = [];
    const step: BoxItem[] = [];

    const gymEaveY = g + 7.2;
    const gymRise = 3.7; // ridge reaches g + 10.9
    const seEaveY = g + 5.4;
    const seRise = 2.6;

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
        glassSlit,
        hvac,
        step,
        gymEaveY,
        gymRise,
        seEaveY,
        seRise,
      };
    }

    // Perimeter pale coping around 1-story base roof (skip e15..e17 party wall shared with taller SAC)
    for (const e of edges) {
      if (e.i === 15 || e.i === 16 || e.i === 17) continue;
      if (e !== nwGym && e !== swGym) {
        pushEdgeBand(coping, e, baseRoofY + 0.1, 0.2, 0.3, 0.04, -0.13);
      }
      pushEdgeBand(coping, e, g + 0.18, 0.36, 0.12, 0.05, -0.05);
    }

    // 1. Central NE-SW gymnasium upper brick mass aligned flush to OSM e1 (s=+11.2) & e2 (out=-45.2, w=24.8)
    const gymS = -1.2;
    const gymOut = -29.2;
    const gymW = 24.8; // NW-SE (local X)
    const gymL = 32.0; // NE-SW (local Z)
    const gymUpperH = gymEaveY - baseRoofY;
    brick.push({
      pos: onEdge(ne, gymS, baseRoofY + gymUpperH / 2, gymOut),
      size: [gymW, gymUpperH, gymL],
      rot: [0, ne.rotY, 0],
    });

    // Overhanging eave fascia & soffit along NW and SE eaves of the bright silver-gray gym roof
    const gymOv = 0.6;
    for (const xSide of [-1, 1]) {
      canopy.push({
        pos: onEdge(ne, gymS + xSide * (gymW / 2 + gymOv - 0.05), gymEaveY - 0.1, gymOut),
        size: [0.14, 0.24, gymL - 0.08],
        rot: [0, ne.rotY, 0],
      });
      bronze.push({
        pos: onEdge(ne, gymS + xSide * (gymW / 2 + gymOv / 2), gymEaveY - 0.22, gymOut),
        size: [gymOv + 0.02, 0.05, gymL - 0.1],
        rot: [0, ne.rotY, 0],
      });
    }

    // Standing-seam ribs & ridge cap along both slopes of the gym roof
    const halfSpan = gymW / 2 + gymOv;
    const slopeLen = Math.hypot(halfSpan, gymRise);
    const slopeAng = Math.atan2(gymRise, halfSpan);
    for (let z = -(gymL / 2 - 1.0); z <= gymL / 2 - 1.0; z += 1.8) {
      for (const xSide of [-1, 1]) {
        gymSeam.push({
          pos: onEdge(ne, gymS + xSide * (halfSpan / 2), gymEaveY + gymRise / 2 + 0.05, gymOut + z),
          size: [slopeLen, 0.055, 0.055],
          rot: [0, ne.rotY, -xSide * slopeAng],
        });
      }
    }
    canopy.push({
      pos: onEdge(ne, gymS, gymEaveY + gymRise + 0.06, gymOut),
      size: [0.3, 0.12, gymL - 0.36],
      rot: [0, ne.rotY, 0],
    });

    // Small rooftop ridge vents visible in ref 07
    for (const vz of [-6.5, 4.5]) {
      hvac.push({
        pos: onEdge(ne, gymS, gymEaveY + gymRise + 0.42, gymOut + vz),
        size: [0.9, 0.72, 0.9],
        rot: [0, ne.rotY, 0],
      });
    }

    // Raked pale coping along NE & SW brick gym gable parapet end walls
    const gHalf = gymW / 2;
    const gRise = gymRise + 0.18;
    const gSlopeLen = Math.hypot(gHalf, gRise) + 0.2;
    const gSlopeAng = Math.atan2(gRise, gHalf);
    for (const endSide of [-1, 1]) {
      const endOut = gymOut + endSide * (gymL / 2 - 0.18);
      for (const xSide of [-1, 1]) {
        coping.push({
          pos: onEdge(ne, gymS + xSide * (gHalf / 2), gymEaveY + gRise / 2 + 0.06, endOut),
          size: [gSlopeLen, 0.14, 0.48],
          rot: [0, ne.rotY, -xSide * gSlopeAng],
        });
      }
    }

    // Subtle vertical projecting brick pilasters on blank SW gym gable end (e2) so it reads with crisp depth
    if (swGym) {
      const pilH = gymEaveY - (b.base - 1);
      for (const ps of [-10.2, -5.1, 0, 5.1, 10.2]) {
        pushOnEdge(brick, swGym, ps, b.base - 1 + pilH / 2, 0.12, 0.68, pilH, 0.28);
        pushOnEdge(coping, swGym, ps, gymEaveY + 0.05, 0.14, 0.78, 0.14, 0.34);
      }
    }

    // 5 tall narrow vertical window slits along NW gym wall (e1, ref 07 & 04)
    if (nwGym) {
      for (let i = -2; i <= 2; i++) {
        pushWindow(backing, glassSlit, canopy, nwGym, i * 4.4, g + 3.9, 0.76, 4.4, {
          cols: 1,
          rows: 4,
          frameW: 0.065,
          sill: coping,
          lintel: coping,
        });
      }
    }

    // 2. 1-story NE lobby wing (Campus Drive e14) — crisp glazed storefront + bright-silver canopy + windows
    const lobbyG = groundOnEdge(campus, ne, 0, 2.0);
    const lobbyY = Math.min(g + 0.25, Math.max(b.base, Math.max(g, lobbyG)));
    pushWindow(backing, glass, bronze, ne, 0, g + 1.8, 10.2, 3.45, { cols: 8, rows: 1, frameW: 0.08 });
    pushWindow(backing, glass, bronze, ne, 0, lobbyY + 1.15, 2.4, 2.3, {
      cols: 2,
      rows: 1,
      frameW: 0.09,
      baseOut: 0.02,
    });
    for (const px of [-0.14, 0.14]) {
      pushOnEdge(canopy, ne, px, lobbyY + 1.08, 0.16, 0.03, 0.4, 0.05);
    }

    // Crisp bright-silver metal entrance canopy with dark underside & 4 slender columns
    const canopyY = g + 3.7;
    pushOnEdge(canopy, ne, 0, canopyY, 1.55, 11.4, 0.24, 3.1);
    pushOnEdge(bronze, ne, 0, canopyY - 0.13, 1.5, 11.1, 0.04, 2.95);
    for (const cx of [-5.0, -1.9, 1.9, 5.0]) {
      const colBase = groundOnEdge(campus, ne, cx, 2.75);
      const colH = Math.max(1.5, canopyY - colBase + 0.3);
      pushOnEdge(bronze, ne, cx, canopyY - colH / 2, 2.75, 0.16, colH, 0.16);
    }
    const padH = Math.max(0.25, lobbyY - (b.base - 1));
    pushOnEdge(step, ne, 0, lobbyY - padH / 2, 1.5, 11.0, padH, 3.0);

    // Rhythmic narrow windows flanking the NE lobby entrance
    for (const s of [-16.5, -13.5, -10.5, -7.5, 7.5, 10.5, 13.5, 16.5]) {
      pushWindow(backing, glass, bronze, ne, s, g + 2.7, 1.0, 2.45, {
        cols: 1,
        rows: 2,
        frameW: 0.065,
        sill: coping,
        lintel: coping,
      });
    }

    // Secondary rhythmic windows & subtle clerestory on SE wing exterior edges (e12 NE, e9 SE, e4 SW)
    if (neSe) {
      for (const s of [-10.0, -6.0, -2.0, 2.0, 6.0, 10.0]) {
        pushWindow(backing, glass, bronze, neSe, s, g + 2.7, 1.3, 2.15, {
          cols: 2,
          rows: 1,
          frameW: 0.065,
          sill: coping,
        });
      }
      pushWindow(backing, glass, bronze, neSe, 0, g + 4.35, 22.0, 0.65, { cols: 14, rows: 1, frameW: 0.055 });
    }
    if (seEnd) {
      for (const s of [-3.6, 0, 3.6]) {
        pushWindow(backing, glass, bronze, seEnd, s, g + 2.7, 1.25, 2.05, {
          cols: 1,
          rows: 2,
          frameW: 0.065,
          sill: coping,
        });
      }
    }
    if (swMid) {
      for (const s of [-6.5, -2.2, 2.2, 6.5]) {
        pushWindow(backing, glass, bronze, swMid, s, g + 2.7, 1.45, 2.05, {
          cols: 2,
          rows: 1,
          frameW: 0.065,
          sill: coping,
        });
      }
    }

    // 3. SE fitness/locker wing (24 x 15 m, brick eave g + 5.4, ridge g + 8.0)
    const seS = -35.5;
    const seOut = -20.5;
    const seW = 24.0;
    const seD = 15.0;
    const seUpperH = seEaveY - baseRoofY;
    brick.push({
      pos: onEdge(ne, seS, baseRoofY + seUpperH / 2, seOut),
      size: [seW, seUpperH, seD],
      rot: [0, ne.rotY, 0],
    });
    // Eave fascia, ridge cap & raked coping for SE wing gable roof
    for (const zSide of [-1, 1]) {
      bronze.push({
        pos: onEdge(ne, seS, seEaveY - 0.08, seOut + zSide * (seD / 2 + 0.56)),
        size: [seW - 0.08, 0.22, 0.14],
        rot: [0, ne.rotY, 0],
      });
    }
    bronze.push({
      pos: onEdge(ne, seS, seEaveY + seRise + 0.05, seOut),
      size: [seW - 0.32, 0.12, 0.24],
      rot: [0, ne.rotY, 0],
    });
    const seHalf = seD / 2;
    const seParapetRise = seRise + 0.12;
    const seSlopeLen = Math.hypot(seHalf, seParapetRise) + 0.16;
    const seSlopeAng = Math.atan2(seParapetRise, seHalf);
    for (const endSide of [-1, 1]) {
      const endS = seS + endSide * (seW / 2 - 0.16);
      for (const zSide of [-1, 1]) {
        coping.push({
          pos: onEdge(ne, endS, seEaveY + seParapetRise / 2 + 0.05, seOut + zSide * (seHalf / 2)),
          size: [seSlopeLen, 0.13, 0.44],
          rot: [0, ne.rotY + Math.PI / 2, zSide * seSlopeAng],
        });
      }
    }

    // 3 rooftop HVAC units on flat roof zones with curbs & dark intake louver panels
    const hvacSpecs: [number, number, number, number, number][] = [
      [-8.0, -5.5, 3.2, 1.1, 2.0],
      [13.0, -6.0, 2.8, 1.0, 1.8],
      [-28.0, -35.0, 3.4, 1.2, 2.2],
    ];
    for (const [hs, hout, hw, hh, hd] of hvacSpecs) {
      bronze.push({
        pos: onEdge(ne, hs, baseRoofY + 0.1, hout),
        size: [hw + 0.2, 0.2, hd + 0.2],
        rot: [0, ne.rotY, 0],
      });
      hvac.push({
        pos: onEdge(ne, hs, baseRoofY + 0.2 + hh / 2, hout),
        size: [hw, hh, hd],
        rot: [0, ne.rotY, 0],
      });
      bronze.push({
        pos: onEdge(ne, hs, baseRoofY + 0.2 + hh / 2, hout + hd / 2 + 0.03),
        size: [hw * 0.65, hh * 0.55, 0.05],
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
      glassSlit,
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
      // Gym roof: ridge along local Z (NE-SW), tucked inside 0.36 m thick NE/SW gable parapets
      gymRoof: gabledRoofGeom(24.8, 30.44, data.gymRise, "z", 0.6),
      gymGableWall: extrudedGableGeom(24.8, data.gymRise + 0.16, 0.36),
      // SE fitness/locker medium-gray gable roof: ridge along local X (parallel to e14)
      seRoof: gabledRoofGeom(22.48, 15.0, data.seRise, "x", 0.6),
      seGableWall: extrudedGableGeom(15.0, data.seRise + 0.12, 0.32),
    }),
    [data.gymRise, data.seRise],
  );

  useDisposeGeoms(geoms);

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
      <BoxBatch items={data.glassSlit} material={mats.glassSlit} castShadow={false} />
      <BoxBatch items={data.hvac} material={mats.hvac} />
      <BoxBatch items={data.step} material={mats.step} />

      {/* Central NE-SW gymnasium bright silver-gray standing-seam gable roof */}
      <mesh
        position={onEdge(ne, -1.2, data.gymEaveY, -29.2)}
        rotation={[0, ne.rotY, 0]}
        geometry={geoms.gymRoof}
        material={mats.gymRoof}
        castShadow
        receiveShadow
      />
      {/* Solid brick gable-end parapet triangles on NE & SW ends of gym */}
      {[-1, 1].map((side) => (
        <mesh
          key={`gym-gable-${side}`}
          position={onEdge(ne, -1.2, data.gymEaveY, -29.2 + side * (16.0 - 0.18))}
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
          position={onEdge(ne, -35.5 + side * (12.0 - 0.16), data.seEaveY, -20.5)}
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
