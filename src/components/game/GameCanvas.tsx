"use client";

import { memo, Suspense, use, useEffect, useRef } from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { CuboidCollider, Physics, RigidBody } from "@react-three/rapier";
import { attachInput } from "@/lib/game/input";
import { getCampus, loadCampus, type Campus, type CampusId } from "@/lib/game/campus-data";
import {
  isMobilePlay,
  stepTierDown,
  stepTierUp,
  TIER_CONFIG,
  type PerfTier,
  type QualityMode,
  type TierConfig,
} from "@/lib/game/perf";
import { live, useGame } from "@/lib/store/game-store";
import { AudioSystem } from "./AudioSystem";
import { Buildings } from "./Buildings";
import { CentralPark } from "./CentralPark";
import { FarLawn } from "./FarLawn";
import { Grass } from "./Grass";
import { ManhattanProps } from "./ManhattanProps";
import { Mansion } from "./Mansion";
import { Mayfest } from "./Mayfest";
import { Npcs } from "./Npcs";
import { Stadium } from "./Stadium";
import { Player } from "./Player";
import { Vehicles } from "./Vehicles";
import { Props } from "./Props";
import { Roads } from "./Roads";
import { SkySystem } from "./SkySystem";
import { Surfaces } from "./Surfaces";
import { Terrain } from "./Terrain";
import { Vegetation } from "./Vegetation";

// @react-three/fiber 9 still constructs THREE.Clock on every Canvas mount.
// Three r183+ logs a deprecation for that constructor; v10 removes Clock entirely.
if (typeof window !== "undefined") {
  const originalWarn = console.warn.bind(console);
  console.warn = (...args: unknown[]) => {
    const msg = typeof args[0] === "string" ? args[0] : "";
    if (msg.startsWith("THREE.Clock: This module has been deprecated")) return;
    originalWarn(...args);
  };
}

const campusPromises = new Map<CampusId, Promise<Campus>>();

function getOrStartCampus(id: CampusId): Promise<Campus> {
  const existing = campusPromises.get(id);
  if (existing) return existing;
  const p = loadCampus(id, (frac) => {
    if (useGame.getState().campusId === id) {
      useGame.getState().setLoadProgress(frac * 0.45);
    }
  })
    .then((c) => {
      if (useGame.getState().campusId === id) {
        useGame.getState().setLoadProgress(0.5);
      }
      return c;
    })
    .catch((e: Error) => {
      campusPromises.delete(id);
      if (useGame.getState().campusId === id) {
        useGame.getState().setLoadError(e.message);
      }
      throw e;
    });
  campusPromises.set(id, p);
  return p;
}

function LoadProgressTracker({ campusId }: { campusId: CampusId }) {
  useEffect(() => {
    if (getCampus(campusId)) {
      useGame.getState().setLoadProgress(0.5);
    }
    const mgr = THREE.DefaultLoadingManager;
    const prevProgress = mgr.onProgress;
    const prevLoad = mgr.onLoad;
    mgr.onProgress = (url, loaded, total) => {
      prevProgress?.(url, loaded, total);
      if (useGame.getState().campusId !== campusId) return;
      const frac = total > 0 ? loaded / total : 1;
      useGame.getState().setLoadProgress(0.5 + frac * 0.45);
    };
    mgr.onLoad = () => {
      prevLoad?.();
      if (useGame.getState().campusId !== campusId) return;
      useGame.getState().setLoadProgress(0.95);
    };
    return () => {
      mgr.onProgress = prevProgress;
      mgr.onLoad = prevLoad;
    };
  }, [campusId]);
  return null;
}

function ReadySignal({ campusId }: { campusId: CampusId }) {
  const done = useRef(false);
  useFrame(() => {
    if (!done.current && useGame.getState().campusId === campusId) {
      done.current = true;
      useGame.getState().setReady();
    }
  });
  return null;
}

function LandmarkRings({ campus }: { campus: Campus }) {
  const group = useRef<THREE.Group>(null);
  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    group.current?.children.forEach((c, i) => {
      const m = (c as THREE.Mesh).material as THREE.MeshBasicMaterial;
      m.opacity = 0.25 + Math.sin(t * 2 + i) * 0.12;
    });
  });
  return (
    <group ref={group}>
      {campus.landmarks.map((l) => (
        <mesh key={l.id} position={[l.at[0], campus.heightAt(l.at[0], l.at[1]) + 0.12, l.at[1]]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[1.6, 2, 40]} />
          <meshBasicMaterial color="#ffd45c" transparent opacity={0.3} depthWrite={false} />
        </mesh>
      ))}
    </group>
  );
}

/** Invisible walls just inside the terrain edge. */
function Bounds({ campus }: { campus: Campus }) {
  const { xmin, xmax, zmin, zmax } = campus.bounds;
  const cx = (xmin + xmax) / 2;
  const cz = (zmin + zmax) / 2;
  const hx = (xmax - xmin) / 2 - 40;
  const hz = (zmax - zmin) / 2 - 40;
  return (
    <RigidBody type="fixed" colliders={false}>
      <CuboidCollider args={[hx, 400, 1]} position={[cx, 200, cz - hz]} />
      <CuboidCollider args={[hx, 400, 1]} position={[cx, 200, cz + hz]} />
      <CuboidCollider args={[1, 400, hz]} position={[cx - hx, 200, cz]} />
      <CuboidCollider args={[1, 400, hz]} position={[cx + hx, 200, cz]} />
    </RigidBody>
  );
}

function World({ campusId, shadows }: { campusId: CampusId; shadows: boolean }) {
  const campus = use(getOrStartCampus(campusId));
  const paused = useGame((s) => s.paused);
  return (
    <>
      {/* Step physics before every other frame callback, so the player controller and camera read
          the interpolated (smooth) body positions of this frame, not last frame's. */}
      <Physics gravity={[0, -20, 0]} paused={paused} timeStep={1 / 60} updatePriority={-1}>
        <Terrain campus={campus} />
        <Roads campus={campus} />
        <Surfaces campus={campus} />
        <Buildings campus={campus} shadows={shadows} />
        {campus.theme === "suburban" && <Mansion campus={campus} shadows={shadows} />}
        {campus.theme === "suburban" && <Stadium campus={campus} shadows={shadows} />}
        {campus.theme === "urban" && <ManhattanProps campus={campus} shadows={shadows} />}
        {campus.theme === "urban" && <CentralPark campus={campus} />}
        <Npcs campus={campus} />
        {campus.theme === "urban" && <Mayfest campus={campus} />}
        <Bounds campus={campus} />
        <Player campus={campus} />
        {/* Stream heavy optional GLB layers in separate Suspense boundaries so the user can enter
            as soon as the core campus and player avatar are ready. */}
        <Suspense fallback={null}>
          <Vegetation campus={campus} shadows={shadows} />
        </Suspense>
        <Suspense fallback={null}>
          <Grass campus={campus} />
        </Suspense>
        <FarLawn campus={campus} />
        <Suspense fallback={null}>
          <Props campus={campus} shadows={shadows} />
        </Suspense>
        <Suspense fallback={null}>
          <Vehicles campus={campus} />
        </Suspense>
      </Physics>
      <LandmarkRings campus={campus} />
      <AudioSystem campus={campus} />
      <ReadySignal campusId={campusId} />
    </>
  );
}

const WARMUP_SEC = 4.0;
const LOW_FPS_THRESHOLD = 28;
const LOW_FPS_HOLD_SEC = 3.0;
const HIGH_FPS_THRESHOLD = 52;
const HIGH_FPS_HOLD_SEC = 8.0;
const STEP_DOWN_COOLDOWN_SEC = 12.0;
const NOTICE_DURATION_MS = 3500;
const CONTEXT_LOST_MSG = "Graphics context lost — reload to restore";

const CANVAS_DPR: [number, number] = [0.5, 1];
const CANVAS_GL = { antialias: false, powerPreference: "high-performance" as const };
const CANVAS_CAMERA = { fov: 60, near: 0.2, far: 4500, position: [0, 80, 0] as [number, number, number] };

function targetPixelRatio(cfg: TierConfig): number {
  const mobile = isMobilePlay();
  const raw = Math.min(window.devicePixelRatio || 1, mobile ? Math.min(cfg.maxDpr, 0.7) : cfg.maxDpr);
  const budget = mobile ? Math.min(cfg.maxPixels, 480_000) : cfg.maxPixels;
  const px = Math.max(1, window.innerWidth) * Math.max(1, window.innerHeight) * raw * raw;
  if (px <= budget) return raw;
  return Math.max(0.45, raw * Math.sqrt(budget / px));
}

function syncLiveTier(cfg: TierConfig) {
  live.perfTier = cfg.index;
  live.grassRatio = cfg.grassRatio;
  live.carDetailDist = cfg.carDetailDist;
  live.treeDetailDist = cfg.treeDetailDist;
  live.lampLights = cfg.lampLights;
}

function applyPixelRatio(gl: THREE.WebGLRenderer, cfg: TierConfig): number {
  const dpr = targetPixelRatio(cfg);
  if (Math.abs(gl.getPixelRatio() - dpr) > 0.001) {
    gl.setPixelRatio(dpr);
  }
  return dpr;
}

function applyRendererTier(gl: THREE.WebGLRenderer, cfg: TierConfig): number {
  const dpr = applyPixelRatio(gl, cfg);
  if (gl.shadowMap.enabled !== cfg.shadows) {
    gl.shadowMap.enabled = cfg.shadows;
    gl.shadowMap.needsUpdate = true;
  } else if (cfg.shadows) {
    gl.shadowMap.needsUpdate = true;
  }
  return dpr;
}

type PerfState = {
  warmup: number;
  ema: number;
  lowTime: number;
  highTime: number;
  cooldown: number;
  lastTier: PerfTier | null;
  lastQuality: QualityMode | null;
  noticeTimer: number | null;
};

function PerformanceManager({ activeTier }: { activeTier: PerfTier }) {
  const gl = useThree((s) => s.gl);
  const setDpr = useThree((s) => s.setDpr);
  const perfRef = useRef<PerfState>({
    warmup: 0,
    ema: 60,
    lowTime: 0,
    highTime: 0,
    cooldown: 0,
    lastTier: null,
    lastQuality: null,
    noticeTimer: null,
  });

  useEffect(() => {
    const cfg = TIER_CONFIG[activeTier];
    const p = perfRef.current;
    if (p.lastTier !== activeTier) {
      p.lastTier = activeTier;
      p.lowTime = 0;
      p.highTime = 0;
    }
    syncLiveTier(cfg);
    setDpr(applyRendererTier(gl, cfg));
  }, [activeTier, gl, setDpr]);

  useEffect(() => {
    const p = perfRef.current;
    const onResize = () => {
      const cfg = TIER_CONFIG[useGame.getState().activeTier];
      setDpr(applyPixelRatio(gl, cfg));
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (p.noticeTimer !== null) {
        window.clearTimeout(p.noticeTimer);
        p.noticeTimer = null;
      }
    };
  }, [gl, setDpr]);

  useFrame((_, rawDt) => {
    const p = perfRef.current;
    const state = useGame.getState();
    const tier = state.activeTier;

    if (p.lastTier !== tier) {
      p.lastTier = tier;
      p.lowTime = 0;
      p.highTime = 0;
      const cfg = TIER_CONFIG[tier];
      syncLiveTier(cfg);
      applyRendererTier(gl, cfg);
    } else {
      applyPixelRatio(gl, TIER_CONFIG[tier]);
    }

    if (p.lastQuality !== state.quality) {
      p.lastQuality = state.quality;
      p.lowTime = 0;
      p.highTime = 0;
      if (state.quality === "auto") {
        p.warmup = 0;
        p.ema = 60;
      }
    }

    if (state.quality !== "auto") return;
    if (!state.started || !state.ready || state.paused || document.hidden) return;
    if (rawDt <= 0) return;

    const dt = Math.min(rawDt, 0.1);
    if (p.warmup < WARMUP_SEC) {
      p.warmup += dt;
      return;
    }

    if (p.cooldown > 0) {
      p.cooldown = Math.max(0, p.cooldown - dt);
    }

    const fps = 1 / Math.max(dt, 1 / 240);
    p.ema += (fps - p.ema) * (1 - Math.exp(-dt * 2));
    live.fps = p.ema;

    let next: PerfTier | null = null;
    let msg: string | null = null;

    if (p.ema < LOW_FPS_THRESHOLD && tier !== "low") {
      p.lowTime += dt;
      p.highTime = 0;
      if (p.lowTime >= LOW_FPS_HOLD_SEC) {
        next = stepTierDown(tier);
        msg = `Graphics lowered to ${TIER_CONFIG[next].label}`;
        p.cooldown = STEP_DOWN_COOLDOWN_SEC;
      }
    } else if (p.ema > HIGH_FPS_THRESHOLD && tier === "low" && !isMobilePlay()) {
      p.highTime += dt;
      p.lowTime = 0;
      if (p.highTime >= HIGH_FPS_HOLD_SEC && p.cooldown <= 0) {
        next = stepTierUp(tier);
        msg = `Graphics raised to ${TIER_CONFIG[next].label}`;
      }
    } else {
      p.lowTime = 0;
      p.highTime = 0;
    }

    if (next !== null && msg !== null) {
      const nextCfg = TIER_CONFIG[next];
      p.lastTier = next;
      p.lowTime = 0;
      p.highTime = 0;
      syncLiveTier(nextCfg);
      applyRendererTier(gl, nextCfg);
      state.setActiveTier(next);

      if (p.noticeTimer !== null) {
        window.clearTimeout(p.noticeTimer);
      }
      const notice = msg;
      state.setPerfNotice(notice);
      p.noticeTimer = window.setTimeout(() => {
        perfRef.current.noticeTimer = null;
        if (useGame.getState().perfNotice === notice) {
          useGame.getState().setPerfNotice(null);
        }
      }, NOTICE_DURATION_MS);
    }
  });

  return null;
}

const GameCanvas = memo(function GameCanvas() {
  const campusId = useGame((s) => s.campusId);
  const activeTier = useGame((s) => s.activeTier);
  const shadows = TIER_CONFIG[activeTier].shadows;
  const shadowMapSize = TIER_CONFIG[activeTier].shadowMapSize;
  const wrap = useRef<HTMLDivElement>(null);
  const contextLostCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const el = wrap.current;
    const detachInput = el ? attachInput(el) : undefined;
    return () => {
      detachInput?.();
      contextLostCleanupRef.current?.();
      contextLostCleanupRef.current = null;
    };
  }, []);

  return (
    <div ref={wrap} className="absolute inset-0 touch-none" data-game-canvas>
      <Canvas
        shadows="percentage"
        dpr={CANVAS_DPR}
        camera={CANVAS_CAMERA}
        gl={CANVAS_GL}
        onCreated={({ gl }) => {
          gl.toneMapping = THREE.ACESFilmicToneMapping;
          gl.toneMappingExposure = 1.05;
          // Three r187 removed PCFSoftShadowMap; PCF is the supported soft-edge filter.
          gl.shadowMap.type = THREE.PCFShadowMap;
          const cfg = TIER_CONFIG[useGame.getState().activeTier];
          syncLiveTier(cfg);
          applyRendererTier(gl, cfg);

          contextLostCleanupRef.current?.();
          const canvas = gl.domElement;
          const onContextLost = (e: Event) => {
            e.preventDefault();
            const s = useGame.getState();
            if (s.started) s.setPerfNotice(CONTEXT_LOST_MSG);
            else s.setLoadError(CONTEXT_LOST_MSG);
          };
          canvas.addEventListener("webglcontextlost", onContextLost);
          contextLostCleanupRef.current = () => {
            canvas.removeEventListener("webglcontextlost", onContextLost);
          };
        }}
      >
        <LoadProgressTracker key={`load-${campusId}`} campusId={campusId} />
        <PerformanceManager activeTier={activeTier} />
        <SkySystem shadows={shadows} shadowMapSize={shadowMapSize} />
        <Suspense key={`world-${campusId}`} fallback={null}>
          <World key={campusId} campusId={campusId} shadows={shadows} />
        </Suspense>
      </Canvas>
    </div>
  );
});

export default GameCanvas;
