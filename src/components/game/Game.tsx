"use client";

import { useCallback, useEffect } from "react";
import dynamic from "next/dynamic";
import { unlockAudio } from "@/lib/game/audio";
import type { CampusId } from "@/lib/game/campus-data";
import { useGame } from "@/lib/store/game-store";
import { HUD } from "@/components/ui/HUD";
import { PauseMenu, StartScreen } from "@/components/ui/Menus";
import { TouchControls } from "@/components/ui/TouchControls";
import { isMobilePlay } from "@/lib/game/perf";

// Three.js + Rapier (WASM) only run in the browser.
const GameCanvas = dynamic(() => import("./GameCanvas"), { ssr: false });

function lockPointer() {
  if (isMobilePlay()) return;
  const el = document.querySelector<HTMLElement>("[data-game-canvas]");
  // requestPointerLock can reject (e.g. user gesture rules); mouse-drag look still works.
  try {
    const p = el?.requestPointerLock() as unknown as Promise<void> | undefined;
    p?.catch?.(() => {});
  } catch {
    /* ignore */
  }
}

export function Game() {
  const started = useGame((s) => s.started);
  const paused = useGame((s) => s.paused);

  const begin = useCallback(() => {
    unlockAudio();
    useGame.getState().start();
    lockPointer();
  }, []);

  const resume = useCallback(() => {
    unlockAudio();
    useGame.getState().setPaused(false);
    lockPointer();
  }, []);

  const handleSelectCampus = useCallback((id: CampusId) => {
    if (document.pointerLockElement) document.exitPointerLock();
    useGame.getState().selectCampus(id);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const g = useGame.getState();
      if (!g.started) return;
      if (e.code === "Escape" || e.code === "KeyP") {
        if (g.mapOpen) {
          g.toggleMap();
          lockPointer();
        } else if (g.paused) resume();
        else g.setPaused(true);
      } else if (!g.paused && e.code === "KeyM") {
        g.toggleMap();
        // The map needs a free cursor; the game resumes mouse-look when it closes.
        if (g.mapOpen) lockPointer();
        else if (document.pointerLockElement) document.exitPointerLock();
      } else if (!g.paused && e.code === "KeyT") {
        g.cycleTimeMode();
      }
    };
    // Browsers swallow Esc while pointer-locked and just release the lock: treat that as pause.
    const onLockChange = () => {
      const g = useGame.getState();
      if (isMobilePlay()) return;
      if (!document.pointerLockElement && g.started && !g.paused && !g.mapOpen) g.setPaused(true);
    };
    // Clicking the world re-captures the mouse after a resume or a lost lock.
    const onClick = (e: MouseEvent) => {
      const g = useGame.getState();
      const el = document.querySelector("[data-game-canvas]");
      if (g.started && !g.paused && !g.mapOpen && !document.pointerLockElement && el?.contains(e.target as Node)) lockPointer();
    };
    window.addEventListener("click", onClick);
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerlockchange", onLockChange);
    return () => {
      window.removeEventListener("click", onClick);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerlockchange", onLockChange);
    };
  }, [resume]);

  useEffect(() => {
    if ((!started || paused) && document.pointerLockElement) document.exitPointerLock();
  }, [started, paused]);

  return (
    <div className="fixed inset-0 overflow-hidden bg-[#0e1114] touch-none">
      <GameCanvas />
      <TouchControls />
      {started && <HUD />}
      {!started && <StartScreen onStart={begin} />}
      {started && paused && <PauseMenu onResume={resume} onSelectCampus={handleSelectCampus} />}
    </div>
  );
}
