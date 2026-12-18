import { create } from "zustand";
import { setActiveCampusId, type CampusId } from "@/lib/game/campus-data";
import { initialAutoTier, TIER_CONFIG, type PerfTier, type QualityMode } from "@/lib/game/perf";
import type { TimeMode } from "@/lib/game/time-of-day";

export type Quality = QualityMode;

/** A drivable vehicle in the world (the bicycle, or a parked car the player has taken). */
export type VehicleSpec = {
  id: string;
  kind: "bike" | "car";
  /** Car model index (see lib/game/car-models.ts); -1 for the bicycle. */
  model: number;
  /** Index into campus.cars when this car was taken from a parking stall. */
  parked?: number;
  x: number;
  z: number;
  ry: number;
};

type GameState = {
  campusId: CampusId;
  ready: boolean;
  loadProgress: number;
  loadError: string | null;
  paused: boolean;
  started: boolean;
  mapOpen: boolean;
  nearLandmark: string | null;
  discovered: string[];
  sensitivity: number;
  muted: boolean;
  volume: number;
  quality: Quality;
  /** Currently active graphics tier (matches `quality` when manual, or auto-selected). */
  activeTier: PerfTier;
  /** Brief unobtrusive notice shown when adaptive graphics steps quality up/down. */
  perfNotice: string | null;
  /** Sky/lighting clock mode: "auto" tracks the user's local time. */
  timeMode: TimeMode;
  vehicles: VehicleSpec[];
  /** campus.cars indices no longer parked (the player drove them off). */
  takenCars: number[];
  /** Id of the vehicle the player is in, or null on foot. */
  driving: string | null;
  /** Interaction prompt ("Ride bicycle", "Drive car"...), or null. */
  prompt: string | null;
  /** Map waypoint in scene metres. */
  waypoint: [number, number] | null;
  selectCampus: (id: CampusId) => void;
  addVehicle: (v: VehicleSpec) => void;
  takeCar: (index: number, v: VehicleSpec) => void;
  setDriving: (id: string | null) => void;
  setPrompt: (p: string | null) => void;
  setWaypoint: (w: [number, number] | null) => void;
  setReady: () => void;
  setLoadProgress: (p: number) => void;
  setLoadError: (e: string) => void;
  start: () => void;
  setPaused: (p: boolean) => void;
  toggleMap: () => void;
  setNear: (id: string | null) => void;
  discover: (id: string) => void;
  setSensitivity: (v: number) => void;
  setMuted: (m: boolean) => void;
  setVolume: (v: number) => void;
  toggleMuted: () => void;
  setQuality: (q: Quality) => void;
  setActiveTier: (t: PerfTier) => void;
  setPerfNotice: (msg: string | null) => void;
  setTimeMode: (m: TimeMode) => void;
  cycleTimeMode: () => void;
};

export const useGame = create<GameState>((set) => ({
  campusId: "old-westbury",
  ready: false,
  loadProgress: 0,
  loadError: null,
  paused: false,
  started: false,
  mapOpen: false,
  nearLandmark: null,
  discovered: [],
  sensitivity: 1,
  muted: false,
  volume: 0.75,
  quality: "auto",
  activeTier: initialAutoTier(),
  perfNotice: null,
  timeMode: "auto",
  vehicles: [],
  takenCars: [],
  driving: null,
  prompt: null,
  waypoint: null,
  selectCampus: (campusId) =>
    set((s) => {
      if (s.campusId === campusId) return s;
      setActiveCampusId(campusId);
      live.hasPos = false;
      live.speed = 0;
      return {
        campusId,
        started: false,
        ready: false,
        loadProgress: 0,
        loadError: null,
        paused: false,
        mapOpen: false,
        nearLandmark: null,
        discovered: [],
        vehicles: [],
        takenCars: [],
        driving: null,
        prompt: null,
        waypoint: null,
      };
    }),
  addVehicle: (v) => set((s) => (s.vehicles.some((o) => o.id === v.id) ? s : { vehicles: [...s.vehicles, v] })),
  takeCar: (index, v) =>
    set((s) =>
      s.takenCars.includes(index) ? s : { takenCars: [...s.takenCars, index], vehicles: [...s.vehicles, v] },
    ),
  setDriving: (driving) => set({ driving }),
  setPrompt: (prompt) => set((s) => (s.prompt === prompt ? s : { prompt })),
  setWaypoint: (waypoint) => set({ waypoint }),
  setReady: () => set({ ready: true, loadProgress: 1 }),
  setLoadProgress: (loadProgress) =>
    set((s) => (loadProgress > s.loadProgress ? { loadProgress: Math.min(1, loadProgress) } : s)),
  setLoadError: (loadError) => set({ loadError }),
  start: () => set({ started: true, paused: false }),
  setPaused: (paused) => set({ paused }),
  toggleMap: () => set((s) => ({ mapOpen: !s.mapOpen })),
  setNear: (nearLandmark) =>
    set((s) => (s.nearLandmark === nearLandmark ? s : { nearLandmark })),
  discover: (id) =>
    set((s) => (s.discovered.includes(id) ? s : { discovered: [...s.discovered, id] })),
  setSensitivity: (sensitivity) => set({ sensitivity }),
  setMuted: (muted) => set({ muted }),
  setVolume: (volume) => set({ volume: Math.max(0, Math.min(1, volume)) }),
  toggleMuted: () => set((s) => ({ muted: !s.muted })),
  setQuality: (quality) =>
    set((s) => ({
      quality,
      activeTier: quality === "auto" ? s.activeTier : quality,
      perfNotice: null,
    })),
  setActiveTier: (activeTier) => set((s) => (s.activeTier === activeTier ? s : { activeTier })),
  setPerfNotice: (perfNotice) => set({ perfNotice }),
  setTimeMode: (timeMode) => set({ timeMode }),
  cycleTimeMode: () =>
    set((s) => ({
      timeMode: s.timeMode === "auto" ? "day" : s.timeMode === "day" ? "night" : "auto",
    })),
}));

/**
 * Mutable, non-React state written every frame by the player controller and
 * sky system. Kept out of Zustand to avoid per-frame re-renders.
 */
export const live = {
  hasPos: false,
  x: 0,
  z: 0,
  heading: 0,
  /** Speed in m/s of whatever the player is moving with (feet or vehicle). */
  speed: 0,
  /** Camera orbit yaw (rad); the camera looks along (-sin, -cos). */
  camYaw: 0,
  /** Current blended fractional hour (0..24) driving the sky and lamps. */
  hour: 12,
  /** 0 = full day, 1 = full night (used by lamp posts to glow warmly at dusk/night). */
  nightFactor: 0,
  /** Active adaptive graphics tier (0 = low, 1 = medium, 2 = high) for zero-re-render LOD reads. */
  perfTier: TIER_CONFIG[initialAutoTier()].index as 0 | 1 | 2,
  grassRatio: TIER_CONFIG[initialAutoTier()].grassRatio,
  carDetailDist: TIER_CONFIG[initialAutoTier()].carDetailDist,
  treeDetailDist: TIER_CONFIG[initialAutoTier()].treeDetailDist,
  lampLights: TIER_CONFIG[initialAutoTier()].lampLights,
  /** Smoothed frames per second. */
  fps: 60,
};
