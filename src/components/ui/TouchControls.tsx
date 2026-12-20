"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { clearTouchMove, input } from "@/lib/game/input";
import { isMobilePlay } from "@/lib/game/perf";
import { useGame } from "@/lib/store/game-store";

const STICK = 118;
const KNOB = 52;

function useTouchPlay() {
  const [touch, setTouch] = useState(false);
  useEffect(() => {
    const update = () => setTouch(isMobilePlay());
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return touch;
}

export function TouchControls() {
  const touch = useTouchPlay();
  const started = useGame((s) => s.started);
  const paused = useGame((s) => s.paused);
  const mapOpen = useGame((s) => s.mapOpen);
  const driving = useGame((s) => s.driving);
  const stickRef = useRef<HTMLDivElement>(null);
  const knobRef = useRef<HTMLDivElement>(null);
  const stickId = useRef<number | null>(null);
  const lookId = useRef<number | null>(null);
  const lookLast = useRef({ x: 0, y: 0 });
  const pinch = useRef<number | null>(null);

  useEffect(() => {
    if (!started || paused || mapOpen) {
      clearTouchMove();
      input.sprint = false;
      input.jump = false;
      input.interact = false;
      input.jumpAt = -1000;
      input.interactAt = -1000;
    }
    return () => {
      clearTouchMove();
      input.sprint = false;
      input.jump = false;
      input.interact = false;
      input.jumpAt = -1000;
      input.interactAt = -1000;
    };
  }, [started, paused, mapOpen]);

  if (!touch || !started || paused || mapOpen) return null;

  const setKnob = (x: number, y: number) => {
    if (knobRef.current) knobRef.current.style.transform = `translate(${x}px, ${y}px)`;
  };

  const onStickDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    stickId.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* Some synthetic or already-released pointers cannot be captured. */
    }
    onStickMove(e);
  };

  const onStickMove = (e: PointerEvent<HTMLDivElement>) => {
    if (stickId.current !== e.pointerId || !stickRef.current) return;
    const rect = stickRef.current.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let dx = e.clientX - cx;
    let dy = e.clientY - cy;
    const len = Math.hypot(dx, dy);
    const max = STICK / 2 - 8;
    if (len > max) {
      dx = (dx / len) * max;
      dy = (dy / len) * max;
    }
    setKnob(dx, dy);
    input.moveX = dx / max;
    input.moveY = dy / max;
  };

  const onStickUp = (e: PointerEvent<HTMLDivElement>) => {
    if (stickId.current !== e.pointerId) return;
    stickId.current = null;
    clearTouchMove();
    setKnob(0, 0);
  };

  const onLookDown = (e: PointerEvent<HTMLDivElement>) => {
    lookId.current = e.pointerId;
    lookLast.current = { x: e.clientX, y: e.clientY };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* Some synthetic or already-released pointers cannot be captured. */
    }
  };

  const onLookMove = (e: PointerEvent<HTMLDivElement>) => {
    if (lookId.current !== e.pointerId) return;
    input.dx += e.clientX - lookLast.current.x;
    input.dy += e.clientY - lookLast.current.y;
    lookLast.current = { x: e.clientX, y: e.clientY };
  };

  const onLookUp = (e: PointerEvent<HTMLDivElement>) => {
    if (lookId.current === e.pointerId) lookId.current = null;
  };

  const hold = (key: "sprint" | "jump" | "interact", down: boolean) => (e: PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (down) {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* Some synthetic or already-released pointers cannot be captured. */
      }
      if (key === "jump") input.jumpAt = performance.now();
      if (key === "interact") input.interactAt = performance.now();
    }
    input[key] = down;
  };

  const drivingNow = !!driving;
  const useLabel = drivingNow ? "Exit" : "Use";

  return (
    <div className="pointer-events-none absolute inset-0 z-10 select-none">
      <div
        className="pointer-events-auto absolute right-0 bottom-0 w-[62%] touch-none"
        style={{ top: "3.5rem" }}
        onPointerDown={onLookDown}
        onPointerMove={onLookMove}
        onPointerUp={onLookUp}
        onPointerCancel={onLookUp}
        onTouchStart={(e) => {
          if (e.touches.length === 2) {
            const a = e.touches[0];
            const b = e.touches[1];
            pinch.current = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
          }
        }}
        onTouchMove={(e) => {
          if (e.touches.length === 2 && pinch.current) {
            const a = e.touches[0];
            const b = e.touches[1];
            const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
            input.wheel += (pinch.current - dist) * 2.2;
            pinch.current = dist;
          }
        }}
        onTouchEnd={() => {
          pinch.current = null;
        }}
      />

      <div
        ref={stickRef}
        className="pointer-events-auto absolute touch-none rounded-full border border-white/20 bg-[#0c0e11]/45"
        style={{
          width: STICK,
          height: STICK,
          left: "max(16px, env(safe-area-inset-left))",
          bottom: "max(22px, env(safe-area-inset-bottom))",
        }}
        role="application"
        aria-label="Move"
        onPointerDown={onStickDown}
        onPointerMove={onStickMove}
        onPointerUp={onStickUp}
        onPointerCancel={onStickUp}
      >
        <div
          ref={knobRef}
          className="absolute rounded-full border border-white/30 bg-[#f5f5f2]/85"
          style={{
            width: KNOB,
            height: KNOB,
            left: (STICK - KNOB) / 2,
            top: (STICK - KNOB) / 2,
          }}
        />
      </div>

      <div
        className="pointer-events-auto absolute flex flex-col items-end gap-2"
        style={{
          right: "max(14px, env(safe-area-inset-right))",
          bottom: "max(22px, env(safe-area-inset-bottom))",
        }}
      >
        <button
          type="button"
          className="h-12 min-w-16 rounded-full border border-white/20 bg-[#0c0e11]/62 px-4 text-xs font-semibold uppercase tracking-[0.12em] text-white"
          onPointerDown={hold("sprint", true)}
          onPointerUp={hold("sprint", false)}
          onPointerCancel={hold("sprint", false)}
        >
          {drivingNow ? "Boost" : "Run"}
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="h-14 min-w-16 rounded-full border border-white/20 bg-[#0c0e11]/62 px-4 text-xs font-semibold uppercase tracking-[0.12em] text-white"
            onPointerDown={hold("jump", true)}
            onPointerUp={hold("jump", false)}
            onPointerCancel={hold("jump", false)}
          >
            {drivingNow ? "Brake" : "Jump"}
          </button>
          <button
            type="button"
            className="h-14 min-w-[4.5rem] rounded-full border border-white/25 bg-[#f5f5f2]/90 px-4 text-xs font-semibold uppercase tracking-[0.12em] text-[#0c0e11]"
            onPointerDown={hold("interact", true)}
            onPointerUp={hold("interact", false)}
            onPointerCancel={hold("interact", false)}
          >
            {useLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export { useTouchPlay };
