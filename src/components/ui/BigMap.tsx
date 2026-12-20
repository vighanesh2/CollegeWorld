"use client";

import { useEffect, useRef, useState } from "react";
import { getCampus } from "@/lib/game/campus-data";
import {
  drawBadge,
  drawBaseMap,
  drawPlayerArrow,
  LANDMARK_STYLE,
  mapArt,
  routeToWaypoint,
} from "@/lib/game/map-art";
import { vehicleRegistry } from "@/lib/game/vehicles";
import { live, useGame } from "@/lib/store/game-store";
import { drawPin } from "./Minimap";

/**
 * Full-screen GTA-style map: illustrated campus drawn from our OSM data,
 * drag to pan, scroll to zoom, click to set a GPS waypoint (right-click clears it).
 */
export function BigMap({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const campusId = useGame((s) => s.campusId);
  const ready = useGame((s) => s.ready);
  const campus = ready ? getCampus(campusId) : null;
  const view = useRef({ cx: live.x, cz: live.z, scale: campus?.theme === "urban" ? 0.95 : 1.1 }); // px per metre (CSS px)
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const setWaypoint = useGame((s) => s.setWaypoint);
  const waypoint = useGame((s) => s.waypoint);
  const pinch = useRef<number | null>(null);
  const [touchUi] = useState(() => typeof window !== "undefined" && window.innerWidth <= 900);

  useEffect(() => {
    view.current = { cx: live.x, cz: live.z, scale: campus?.theme === "urban" ? 0.95 : 1.1 };
    const canvas = ref.current;
    if (!canvas || !ready || !campus) return;
    const ctx = canvas.getContext("2d")!;
    let raf = 0;

    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      const v = view.current;
      const k = v.scale * dpr;
      const g = useGame.getState();
      const toScreen = (x: number, z: number): [number, number] => [
        (x - v.cx) * k + (w * dpr) / 2,
        (z - v.cz) * k + (h * dpr) / 2,
      ];

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = campus.theme === "urban" ? "#e5e3dd" : "#d9e3c8";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      // faint grid like a paper map
      ctx.strokeStyle = campus.theme === "urban" ? "rgba(80,80,80,0.07)" : "rgba(80,100,70,0.08)";
      ctx.lineWidth = 1;
      const step = 100 * k;
      const ox = ((((-v.cx * k + (w * dpr) / 2) % step) + step) % step);
      const oy = ((((-v.cz * k + (h * dpr) / 2) % step) + step) % step);
      for (let x = ox; x < canvas.width; x += step) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, canvas.height);
        ctx.stroke();
      }
      for (let y = oy; y < canvas.height; y += step) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(canvas.width, y);
        ctx.stroke();
      }

      ctx.setTransform(k, 0, 0, k, (w * dpr) / 2 - v.cx * k, (h * dpr) / 2 - v.cz * k);
      drawBaseMap(ctx, campus, k, true);

      const route = routeToWaypoint(campus, live.x, live.z, g.waypoint);
      if (route) {
        ctx.beginPath();
        route.forEach(([x, z], i) => (i ? ctx.lineTo(x, z) : ctx.moveTo(x, z)));
        ctx.strokeStyle = "#b83dba";
        ctx.lineWidth = Math.max(4, 7 / k);
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke();
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);

      // parking badges
      if (v.scale > 0.55) {
        const art = mapArt(campus);
        for (const [x, z] of art.parkingBadges) {
          const [sx, sy] = toScreen(x, z);
          drawBadge(ctx, sx, sy, 9 * dpr, "#c2378a", "P");
        }
      }
      // landmarks + labels
      for (const l of campus.landmarks) {
        const st = LANDMARK_STYLE[l.id];
        const [sx, sy] = toScreen(l.at[0], l.at[1]);
        const found = g.discovered.includes(l.id);
        drawBadge(ctx, sx, sy, 12 * dpr, st?.color ?? "#333", st?.glyph ?? "?");
        if (v.scale > 0.8) {
          ctx.font = `600 ${12 * dpr}px Inter, ui-sans-serif, system-ui`;
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          const label = found ? l.name : `${l.name} (not visited)`;
          ctx.lineWidth = 3.5 * dpr;
          ctx.strokeStyle = "rgba(255,255,255,0.92)";
          ctx.strokeText(label, sx + 17 * dpr, sy);
          ctx.fillStyle = "#1b2430";
          ctx.fillText(label, sx + 17 * dpr, sy);
        }
      }
      // vehicles
      for (const veh of vehicleRegistry.values()) {
        if (veh.spec.id === g.driving) continue;
        const p = veh.body.translation();
        const [sx, sy] = toScreen(p.x, p.z);
        drawBadge(ctx, sx, sy, 9 * dpr, veh.spec.kind === "bike" ? "#e0a21b" : "#3b8fd0", veh.spec.kind === "bike" ? "B" : "C");
      }
      if (g.waypoint) {
        const [sx, sy] = toScreen(g.waypoint[0], g.waypoint[1]);
        drawPin(ctx, sx, sy, 12 * dpr);
      }
      const [px, py] = toScreen(live.x, live.z);
      drawPlayerArrow(ctx, px, py, Math.atan2(Math.cos(live.heading), Math.sin(live.heading)) + Math.PI / 2, 12 * dpr);

      // scale bar
      const meters = v.scale > 2 ? 50 : v.scale > 0.8 ? 100 : 250;
      const bar = meters * v.scale * dpr;
      const bx = canvas.width - bar - 30 * dpr;
      const by = canvas.height - 70 * dpr;
      ctx.fillStyle = "rgba(12,14,17,0.88)";
      ctx.fillRect(bx, by, bar, 4 * dpr);
      ctx.font = `600 ${11 * dpr}px Inter, ui-sans-serif, system-ui`;
      ctx.textAlign = "center";
      ctx.fillText(`${meters} m`, bx + bar / 2, by - 9 * dpr);

      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [campus, campusId, ready]);

  const worldAt = (clientX: number, clientY: number): [number, number] => {
    const canvas = ref.current!;
    const r = canvas.getBoundingClientRect();
    const v = view.current;
    return [(clientX - r.left - r.width / 2) / v.scale + v.cx, (clientY - r.top - r.height / 2) / v.scale + v.cz];
  };

  if (!campus) return null;

  return (
    <div className="pointer-events-auto absolute inset-0 z-30 flex bg-[#0c0e11]/75 backdrop-blur-[2px]">
      <canvas
        ref={ref}
        className="absolute inset-0 h-full w-full touch-none cursor-grab active:cursor-grabbing"
        onPointerDown={(e) => {
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            /* Capture can fail if the pointer was already released. */
          }
          drag.current = { x: e.clientX, y: e.clientY, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const v = view.current;
          const dx = e.clientX - d.x;
          const dy = e.clientY - d.y;
          if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
          v.cx -= dx / v.scale;
          v.cz -= dy / v.scale;
          d.x = e.clientX;
          d.y = e.clientY;
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          if (d && !d.moved && e.button === 0) setWaypoint(worldAt(e.clientX, e.clientY));
        }}
        onPointerCancel={() => (drag.current = null)}
        onContextMenu={(e) => {
          e.preventDefault();
          setWaypoint(null);
        }}
        onWheel={(e) => {
          const v = view.current;
          const [wx, wz] = worldAt(e.clientX, e.clientY);
          const ns = Math.min(5, Math.max(0.3, v.scale * Math.exp(-e.deltaY * 0.0015)));
          // zoom around the cursor
          v.cx = wx - (wx - v.cx) * (v.scale / ns);
          v.cz = wz - (wz - v.cz) * (v.scale / ns);
          v.scale = ns;
        }}
        onTouchStart={(e) => {
          if (e.touches.length === 2) {
            drag.current = null;
            const a = e.touches[0];
            const b = e.touches[1];
            pinch.current = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
          }
        }}
        onTouchMove={(e) => {
          if (e.touches.length === 2 && pinch.current) {
            e.preventDefault();
            const a = e.touches[0];
            const b = e.touches[1];
            const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
            const midX = (a.clientX + b.clientX) / 2;
            const midY = (a.clientY + b.clientY) / 2;
            const v = view.current;
            const [wx, wz] = worldAt(midX, midY);
            const ns = Math.min(5, Math.max(0.3, v.scale * (dist / pinch.current)));
            v.cx = wx - (wx - v.cx) * (v.scale / ns);
            v.cz = wz - (wz - v.cz) * (v.scale / ns);
            v.scale = ns;
            pinch.current = dist;
          }
        }}
        onTouchEnd={() => {
          pinch.current = null;
        }}
      />

      <div className="pointer-events-none absolute bottom-[max(1.25rem,env(safe-area-inset-bottom))] left-1/2 z-10 flex max-w-[92vw] -translate-x-1/2 flex-wrap items-center justify-center gap-x-4 gap-y-1 rounded-[2px] border border-white/12 bg-[#0c0e11]/85 px-4 py-2 text-[11px] font-medium text-white/75 backdrop-blur-md">
        {touchUi ? (
          <>
            <span>Drag to pan</span>
            <span>Pinch to zoom</span>
            <span>Tap to set waypoint</span>
          </>
        ) : (
          <>
            <span>Drag to pan</span>
            <span>Scroll to zoom</span>
            <span>Click to set waypoint</span>
            <span>Right-click to clear</span>
            <span className="flex items-center gap-1.5">
              <kbd className="rounded-[2px] border border-white/18 bg-white/10 px-1.5 py-[3px] font-display text-[11px] font-bold uppercase leading-none tracking-[0.06em] text-[#f5f5f2]">
                M
              </kbd>
              <kbd className="rounded-[2px] border border-white/18 bg-white/10 px-1.5 py-[3px] font-display text-[11px] font-bold uppercase leading-none tracking-[0.06em] text-[#f5f5f2]">
                Esc
              </kbd>
              <span>Close</span>
            </span>
          </>
        )}
      </div>
      {touchUi && waypoint && (
        <button
          type="button"
          onClick={() => setWaypoint(null)}
          className="absolute left-5 top-[max(1.25rem,env(safe-area-inset-top))] z-10 cursor-pointer rounded-[2px] border border-white/12 bg-[#0c0e11]/85 px-4 py-2 text-xs font-semibold uppercase tracking-[0.1em] text-[#f5f5f2] backdrop-blur-md"
        >
          Clear pin
        </button>
      )}
      <button
        type="button"
        onClick={onClose}
        className="absolute right-[max(1.25rem,env(safe-area-inset-right))] top-[max(1.25rem,env(safe-area-inset-top))] z-10 cursor-pointer rounded-[2px] border border-white/12 bg-[#0c0e11]/85 px-4 py-2 text-xs font-semibold uppercase tracking-[0.1em] text-[#f5f5f2] backdrop-blur-md transition-colors hover:border-white/22 hover:bg-[#171a20]"
      >
        Close map
      </button>
    </div>
  );
}

