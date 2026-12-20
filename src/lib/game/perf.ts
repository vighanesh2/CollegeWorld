export type PerfTier = "low" | "medium" | "high";
export type QualityMode = "auto" | PerfTier;

export type TierConfig = {
  tier: PerfTier;
  index: 0 | 1 | 2;
  label: string;
  /** Maximum device pixel ratio cap (smoothly scaled via gl.setPixelRatio). */
  maxDpr: number;
  /** Hard cap on drawing-buffer pixels so large or Retina windows stay cheap. */
  maxPixels: number;
  /** Whether the directional sun/moon light casts real-time shadows. */
  shadows: boolean;
  /** Shadow map resolution (when shadows are enabled). */
  shadowMapSize: 1024 | 2048;
  /** Fraction of instanced grass blades rendered (0..1). */
  grassRatio: number;
  /** Distance (m) within which parked cars render as full GLB models instead of box stand-ins. */
  carDetailDist: number;
  /** Distance (m) within which trees render as full models instead of low-poly stand-ins. */
  treeDetailDist: number;
  /** Number of pooled local point lights on nearby campus lamp posts at night. */
  lampLights: number;
};

export const TIER_CONFIG: Record<PerfTier, TierConfig> = {
  low: {
    tier: "low",
    index: 0,
    label: "Low",
    maxDpr: 0.6,
    maxPixels: 650_000,
    shadows: false,
    shadowMapSize: 1024,
    grassRatio: 0.16,
    carDetailDist: 32,
    treeDetailDist: 60,
    lampLights: 1,
  },
  medium: {
    tier: "medium",
    index: 1,
    label: "Medium",
    maxDpr: 0.8,
    maxPixels: 1_000_000,
    shadows: false,
    shadowMapSize: 1024,
    grassRatio: 0.32,
    carDetailDist: 46,
    treeDetailDist: 85,
    lampLights: 1,
  },
  high: {
    tier: "high",
    index: 2,
    label: "High",
    maxDpr: 1.0,
    maxPixels: 1_500_000,
    shadows: true,
    shadowMapSize: 1024,
    grassRatio: 0.5,
    carDetailDist: 60,
    treeDetailDist: 100,
    lampLights: 2,
  },
};

export const TIER_ORDER: readonly PerfTier[] = ["low", "medium", "high"];

export function stepTierDown(tier: PerfTier): PerfTier {
  if (tier === "high") return "medium";
  return "low";
}

export function stepTierUp(tier: PerfTier): PerfTier {
  if (tier === "low") return "medium";
  return "high";
}

/** Phones and coarse-pointer tablets. Used to start cheap and show touch controls. */
export function isMobilePlay(): boolean {
  if (typeof window === "undefined") return false;
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  const noHover = window.matchMedia("(hover: none)").matches;
  const touch = navigator.maxTouchPoints > 0;
  const w = window.innerWidth;
  const h = window.innerHeight;
  const narrow = Math.min(w, h) <= 820;
  const phoneSized = w <= 900 || h <= 540;
  return coarse || noHover || phoneSized || (touch && narrow);
}

/** Pick a sensible initial tier in "auto" mode based on coarse hardware hints. */
export function initialAutoTier(): PerfTier {
  if (typeof navigator === "undefined") return "medium";
  if (isMobilePlay()) return "low";
  const cores = navigator.hardwareConcurrency ?? 8;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  if (cores <= 4 || mem <= 4) return "low";
  return "medium";
}
