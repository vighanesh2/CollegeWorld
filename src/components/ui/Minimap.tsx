"use client";

import { useEffect, useRef } from "react";
import { getCampus } from "@/lib/game/campus-data";
import { drawBadge, drawBaseMap, drawPlayerArrow, LANDMARK_STYLE, routeToWaypoint } from "@/lib/game/map-art";
import { vehicleRegistry } from "@/lib/game/vehicles";
import { live, useGame } from "@/lib/store/game-store";

/**
 * GTA-style radar: circular, centred on the player and rotated so the camera's view points up.
 * Zooms out with speed. Shows landmarks, parked vehicles you've used, the waypoint and GPS route.
 */
export function Minimap({ size = 210 }: { size?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const campusId = useGame((s) => s.campusId);
  const ready = useGame((s) => s.ready);

  useEffect(() => {
    const canvas = ref.current;
    const campus = ready ? getCampus(campusId) : null;
    if (!canvas || !campus) return;
    const dpr = window.devicePixelRatio || 1;
    const W = size * dpr;
    canvas.width = W;
    canvas.height = W;
    const ctx = canvas.getContext("2d")!;
    let raf = 0;
    let span = 220;

    const draw = () => {
      const g = useGame.getState();
      // view span grows with speed so drivers see further ahead
      span += (220 + live.speed * 14 - span) * 0.05;
      const k = W / span;
      const cx = live.x;
      const cz = live.z;
      const fx = -Math.sin(live.camYaw);
      const fz = -Math.cos(live.camYaw);
      const rot = -Math.PI / 2 - Math.atan2(fz, fx);

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, W, W);
      ctx.save();
      ctx.beginPath();
      ctx.arc(W / 2, W / 2, W / 2 - 2 * dpr, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = campus.theme === "urban" ? "#e5e3dd" : "#dde6cc";
      ctx.fillRect(0, 0, W, W);

      // world -> screen: centre, rotate, scale
      const toScreen = (x: number, z: number): [number, number] => {
        const dx = (x - cx) * k;
        const dz = (z - cz) * k;
        const c = Math.cos(rot);
        const s = Math.sin(rot);
        return [W / 2 + dx * c - dz * s, W / 2 + dx * s + dz * c];
      };
      ctx.save();
      ctx.translate(W / 2, W / 2);
      ctx.rotate(rot);
      ctx.scale(k, k);
      ctx.translate(-cx, -cz);
      drawBaseMap(ctx, campus, k, false);

      // GPS route
      const route = routeToWaypoint(campus, cx, cz, g.waypoint);
      if (route) {
        ctx.beginPath();
        route.forEach(([x, z], i) => (i ? ctx.lineTo(x, z) : ctx.moveTo(x, z)));
        ctx.strokeStyle = "#b83dba";
        ctx.lineWidth = 5 / k;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke();
      }
      ctx.restore();

      // icons (screen space, upright)
      const R = W / 2 - 12 * dpr;
      const clampToRing = (p: [number, number]): [number, number, boolean] => {
        const dx = p[0] - W / 2;
        const dy = p[1] - W / 2;
        const d = Math.hypot(dx, dy);
        return d > R ? [W / 2 + (dx / d) * R, W / 2 + (dy / d) * R, true] : [p[0], p[1], false];
      };
      for (const l of campus.landmarks) {
        const st = LANDMARK_STYLE[l.id];
        const [x, y, edge] = clampToRing(toScreen(l.at[0], l.at[1]));
        if (edge && !g.discovered.includes(l.id)) continue;
        drawBadge(ctx, x, y, (edge ? 6 : 8) * dpr, st?.color ?? "#333", st?.glyph ?? "?", g.discovered.includes(l.id));
      }
      for (const v of vehicleRegistry.values()) {
        if (v.spec.id === g.driving) continue;
        const p = v.body.translation();
        const [x, y, edge] = clampToRing(toScreen(p.x, p.z));
        if (edge) continue;
        ctx.beginPath();
        ctx.arc(x, y, 5 * dpr, 0, Math.PI * 2);
        ctx.fillStyle = v.spec.kind === "bike" ? "#f2b632" : "#4fa3e0";
        ctx.fill();
        ctx.lineWidth = 1.5 * dpr;
        ctx.strokeStyle = "#fff";
        ctx.stroke();
      }
      if (g.waypoint) {
        const [x, y] = clampToRing(toScreen(g.waypoint[0], g.waypoint[1]));
        drawPin(ctx, x, y, 9 * dpr);
      }
      // player arrow: heading relative to the map's rotation
      const hx = Math.sin(live.heading);
      const hz = Math.cos(live.heading);
      const ang = Math.atan2(hz, hx) + rot + Math.PI / 2;
      drawPlayerArrow(ctx, W / 2, W / 2, ang, 9 * dpr);
      ctx.restore();

      // rim and north marker
      ctx.beginPath();
      ctx.arc(W / 2, W / 2, W / 2 - 2 * dpr, 0, Math.PI * 2);
      ctx.lineWidth = 4 * dpr;
      ctx.strokeStyle = "rgba(12,14,17,0.88)";
      ctx.stroke();
      const nx = Math.cos(rot - Math.PI / 2) * (W / 2 - 2 * dpr) + W / 2;
      const ny = Math.sin(rot - Math.PI / 2) * (W / 2 - 2 * dpr) + W / 2;
      ctx.beginPath();
      ctx.arc(nx, ny, 9 * dpr, 0, Math.PI * 2);
      ctx.fillStyle = "#0c0e11";
      ctx.fill();
      ctx.fillStyle = "#f5f5f2";
      ctx.font = `700 ${10 * dpr}px Inter, ui-sans-serif, system-ui`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("N", nx, ny + 0.5 * dpr);

      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [size, campusId, ready]);

  return (
    <canvas
      ref={ref}
      style={{ width: size, height: size }}
      className="rounded-full shadow-[0_8px_24px_rgba(0,0,0,0.45)] ring-1 ring-white/14"
      aria-label="Radar map"
    />
  );
}

/** Waypoint pin (screen space). */
export function drawPin(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.arc(x, y - r * 1.4, r, Math.PI * 0.75, Math.PI * 2.25);
  ctx.closePath();
  ctx.fillStyle = "#b83dba";
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = r * 0.22;
  ctx.shadowColor = "rgba(0,0,0,0.4)";
  ctx.shadowBlur = r * 0.6;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y - r * 1.4, r * 0.38, 0, Math.PI * 2);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.restore();
}
