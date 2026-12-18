export type PerfTier = "low" | "medium" | "high";
export type QualityMode = "auto" | PerfTier;

export type TierConfig = {
  tier: PerfTier;
  index: 0 | 1 | 2;
  label: string;
  /** Maximum device pixel ratio cap (smoothly scaled via gl.setPixelRatio). */
  maxDpr: number;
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
    maxDpr: 0.75,
    shadows: false,
    shadowMapSize: 1024,
    grassRatio: 0.28,
    carDetailDist: 38,
    treeDetailDist: 75,
    lampLights: 1,
  },
  medium: {
    tier: "medium",
    index: 1,
    label: "Medium",
    maxDpr: 1.0,
    shadows: true,
    shadowMapSize: 1024,
    grassRatio: 0.62,
    carDetailDist: 55,
    treeDetailDist: 100,
    lampLights: 2,
  },
  high: {
    tier: "high",
    index: 2,
    label: "High",
    maxDpr: 1.75,
    shadows: true,
    shadowMapSize: 2048,
    grassRatio: 1.0,
    carDetailDist: 75,
    treeDetailDist: 125,
    lampLights: 3,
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

/** Pick a sensible initial tier in "auto" mode based on coarse hardware hints. */
export function initialAutoTier(): PerfTier {
  if (typeof navigator === "undefined") return "high";
  const cores = navigator.hardwareConcurrency ?? 8;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  if (cores <= 2 || mem <= 2) return "low";
  if (cores <= 4 || mem <= 4) return "medium";
  return "high";
}
