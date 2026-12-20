import * as THREE from "three";

export type TimeMode = "auto" | "day" | "night";

/** Default override hours when the user manually picks Day or Night. */
export const DAY_HOUR = 14.5; // 2:30 PM
export const NIGHT_HOUR = 22.5; // 10:30 PM

/** Old Westbury, NY latitude (deg) — tilts the sun/moon arc realistically toward the south (+Z). */
const LAT_RAD = (40.81 * Math.PI) / 180;

export function localHour(now: Date = new Date()): number {
  return now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
}

export function effectiveHour(mode: TimeMode, now: Date = new Date()): number {
  if (mode === "day") return DAY_HOUR;
  if (mode === "night") return NIGHT_HOUR;
  return localHour(now);
}

/** Shortest signed delta (hours) moving from `from` to `to` on a 24-hour clock. */
export function shortestHourDelta(from: number, to: number): number {
  return ((((to - from) % 24) + 36) % 24) - 12;
}

export function wrapHour(h: number): number {
  return ((h % 24) + 24) % 24;
}

export function formatClock(hour: number): string {
  const wrapped = wrapHour(hour);
  const totalMin = Math.floor(wrapped * 60) % (24 * 60);
  const h24 = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Compute a celestial unit vector in scene coords (+X east, -Z north, +Y up)
 * for a given solar-like hour (0..24, 12 = due south peak, 6 = east rise, 18 = west set)
 * and declination in radians.
 */
function bodyDirection(hour: number, declinationRad: number, out: THREE.Vector3): THREE.Vector3 {
  const hourAngle = ((hour - 12) / 24) * Math.PI * 2; // -PI/2 at 6h (east), 0 at 12h (south), +PI/2 at 18h (west)
  const sinAlt =
    Math.sin(LAT_RAD) * Math.sin(declinationRad) +
    Math.cos(LAT_RAD) * Math.cos(declinationRad) * Math.cos(hourAngle);
  const cosAlt = Math.sqrt(Math.max(0, 1 - sinAlt * sinAlt));
  // East (+X) and South (+Z) horizontal components
  const sinAz = -Math.sin(hourAngle) * Math.cos(declinationRad);
  const cosAz =
    Math.sin(declinationRad) * Math.cos(LAT_RAD) -
    Math.cos(declinationRad) * Math.sin(LAT_RAD) * Math.cos(hourAngle);
  // cosAz > 0 points North (-Z), so South (+Z) is -cosAz
  const hLen = Math.hypot(sinAz, cosAz) || 1;
  return out.set((sinAz / hLen) * cosAlt, sinAlt, (-cosAz / hLen) * cosAlt).normalize();
}

export type SkyState = {
  sunDir: THREE.Vector3;
  moonDir: THREE.Vector3;
  sunElev: number;
  moonElev: number;
  daylight: number;
  twilight: number;
  night: number;
  starOpacity: number;
  zenith: THREE.Color;
  skyMid: THREE.Color;
  horizon: THREE.Color;
  horizonSun: THREE.Color;
  glow: THREE.Color;
  fog: THREE.Color;
  sunTint: THREE.Color;
  shadeMul: THREE.Color;
  bounce: THREE.Color;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  keyDir: THREE.Vector3;
  keyColor: THREE.Color;
  keyIntensity: number;
  isMoonKey: boolean;
};

type SkyKeyframe = {
  hour: number;
  zenith: THREE.Color;
  skyMid: THREE.Color;
  horizon: THREE.Color;
  horizonSun: THREE.Color;
  glow: THREE.Color;
  sunTint: THREE.Color;
  shadeMul: THREE.Color;
  bounce: THREE.Color;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  sunColor: THREE.Color;
};

const srgb = (hex: string) => new THREE.Color(hex);
const lin = (r: number, g: number, b: number) => new THREE.Color(r, g, b);

/**
 * 9-keyframe Long Island coastal sky & lighting table (NYIT Old Westbury).
 * All colors are pre-allocated once at module load for zero per-frame allocations.
 */
const KEYFRAMES: readonly SkyKeyframe[] = [
  {
    // Night — deep luminous navy-blue, never flat black
    hour: 0.0,
    zenith: srgb("#081329"),
    skyMid: srgb("#102142"),
    horizon: srgb("#1a3159"),
    horizonSun: srgb("#203a66"),
    glow: srgb("#2c4a7c"),
    sunTint: lin(0.65, 0.78, 1.0),
    shadeMul: lin(0.14, 0.21, 0.36),
    bounce: lin(0.03, 0.028, 0.024),
    hemiSky: srgb("#2f4a7a"),
    hemiGround: srgb("#162133"),
    hemiIntensity: 0.62,
    sunColor: srgb("#9ec2ff"),
  },
  {
    // Blue hour — cool indigo sky with faint rosy-amber hint toward the east
    hour: 4.8,
    zenith: srgb("#13264f"),
    skyMid: srgb("#254378"),
    horizon: srgb("#4e6d9c"),
    horizonSun: srgb("#8f7884"),
    glow: srgb("#c98a72"),
    sunTint: lin(0.88, 0.78, 0.72),
    shadeMul: lin(0.22, 0.31, 0.48),
    bounce: lin(0.055, 0.045, 0.04),
    hemiSky: srgb("#5c78a8"),
    hemiGround: srgb("#2b3342"),
    hemiIntensity: 0.74,
    sunColor: srgb("#e0a888"),
  },
  {
    // Sunrise — soft apricot-peach horizon lifting into crisp cerulean
    hour: 6.2,
    zenith: srgb("#2e5fa0"),
    skyMid: srgb("#6b96c4"),
    horizon: srgb("#e6b694"),
    horizonSun: srgb("#ffbf7a"),
    glow: srgb("#ffae63"),
    sunTint: lin(1.06, 0.86, 0.68),
    shadeMul: lin(0.36, 0.44, 0.58),
    bounce: lin(0.13, 0.085, 0.05),
    hemiSky: srgb("#f0c6a4"),
    hemiGround: srgb("#5d5648"),
    hemiIntensity: 0.96,
    sunColor: srgb("#ffb36b"),
  },
  {
    // Morning — fresh, crisp Long Island azure & bright sunlit lawn clarity
    hour: 9.0,
    zenith: srgb("#2b72cc"),
    skyMid: srgb("#6ca9e6"),
    horizon: srgb("#c7e1f7"),
    horizonSun: srgb("#f5ead6"),
    glow: srgb("#fff1d0"),
    sunTint: lin(1.0, 0.96, 0.89),
    shadeMul: lin(0.41, 0.51, 0.66),
    bounce: lin(0.13, 0.09, 0.052),
    hemiSky: srgb("#d6e9ff"),
    hemiGround: srgb("#859472"),
    hemiIntensity: 1.58,
    sunColor: srgb("#fff1d6"),
  },
  {
    // Noon — clear coastal blue zenith, luminous horizon, crisp hue-keeping shade
    hour: 12.5,
    zenith: srgb("#2268c7"),
    skyMid: srgb("#5fa1e6"),
    horizon: srgb("#c2dff7"),
    horizonSun: srgb("#eef0ea"),
    glow: srgb("#fff8e6"),
    sunTint: lin(1.0, 0.98, 0.94),
    shadeMul: lin(0.42, 0.52, 0.66),
    bounce: lin(0.14, 0.098, 0.056),
    hemiSky: srgb("#dcecff"),
    hemiGround: srgb("#8c9a78"),
    hemiIntensity: 1.65,
    sunColor: srgb("#fff7e8"),
  },
  {
    // Afternoon — warm-crisp sunlight ideal for red brick & limestone
    hour: 15.5,
    zenith: srgb("#296dc4"),
    skyMid: srgb("#69a4e0"),
    horizon: srgb("#c9e0f4"),
    horizonSun: srgb("#f8e6c8"),
    glow: srgb("#ffefcc"),
    sunTint: lin(1.02, 0.96, 0.87),
    shadeMul: lin(0.43, 0.51, 0.65),
    bounce: lin(0.15, 0.10, 0.056),
    hemiSky: srgb("#dce9fa"),
    hemiGround: srgb("#8d9470"),
    hemiIntensity: 1.56,
    sunColor: srgb("#fff0d4"),
  },
  {
    // Golden hour — rich amber sun, honey-lit horizon, cool sapphire zenith
    hour: 18.0,
    zenith: srgb("#275394"),
    skyMid: srgb("#6f8eb5"),
    horizon: srgb("#e3ba92"),
    horizonSun: srgb("#ffc373"),
    glow: srgb("#ffb35c"),
    sunTint: lin(1.08, 0.84, 0.62),
    shadeMul: lin(0.38, 0.44, 0.58),
    bounce: lin(0.16, 0.098, 0.05),
    hemiSky: srgb("#f2c294"),
    hemiGround: srgb("#6a5b48"),
    hemiIntensity: 1.12,
    sunColor: srgb("#ffae57"),
  },
  {
    // Sunset — deep twilight cobalt overhead, glowing coral-apricot horizon
    hour: 19.3,
    zenith: srgb("#1c3266"),
    skyMid: srgb("#4e5a87"),
    horizon: srgb("#cf836b"),
    horizonSun: srgb("#ff944d"),
    glow: srgb("#ff8c42"),
    sunTint: lin(1.1, 0.72, 0.48),
    shadeMul: lin(0.3, 0.34, 0.48),
    bounce: lin(0.11, 0.068, 0.042),
    hemiSky: srgb("#d99476"),
    hemiGround: srgb("#473d3d"),
    hemiIntensity: 0.9,
    sunColor: srgb("#ff9045"),
  },
  {
    // Dusk — cool indigo twilight settling into deep blue night
    hour: 20.8,
    zenith: srgb("#0e1c3d"),
    skyMid: srgb("#1c325e"),
    horizon: srgb("#374f7a"),
    horizonSun: srgb("#6b5968"),
    glow: srgb("#7a5c63"),
    sunTint: lin(0.78, 0.74, 0.82),
    shadeMul: lin(0.18, 0.25, 0.4),
    bounce: lin(0.042, 0.036, 0.032),
    hemiSky: srgb("#415985"),
    hemiGround: srgb("#202838"),
    hemiIntensity: 0.7,
    sunColor: srgb("#b5b8d9"),
  },
];

const C_MOON_LIGHT = new THREE.Color("#9ec2ff");
const _sunColorTmp = new THREE.Color();

function lerpColor(out: THREE.Color, a: THREE.Color, b: THREE.Color, t: number): THREE.Color {
  return out.copy(a).lerp(b, t);
}

export function createSkyState(): SkyState {
  return {
    sunDir: new THREE.Vector3(0.4, 0.8, 0.4).normalize(),
    moonDir: new THREE.Vector3(-0.4, -0.8, -0.4).normalize(),
    sunElev: 0.8,
    moonElev: -0.8,
    daylight: 1,
    twilight: 0,
    night: 0,
    starOpacity: 0,
    zenith: new THREE.Color(),
    skyMid: new THREE.Color(),
    horizon: new THREE.Color(),
    horizonSun: new THREE.Color(),
    glow: new THREE.Color(),
    fog: new THREE.Color(),
    sunTint: new THREE.Color(1, 0.97, 0.92),
    shadeMul: new THREE.Color(0.42, 0.52, 0.66),
    bounce: new THREE.Color(0.14, 0.095, 0.055),
    hemiSky: new THREE.Color(),
    hemiGround: new THREE.Color(),
    hemiIntensity: 1.32,
    keyDir: new THREE.Vector3(0.4, 0.8, 0.4).normalize(),
    keyColor: new THREE.Color(),
    keyIntensity: 2.4,
    isMoonKey: false,
  };
}

/** Update `out` in place for a fractional hour (0..24) — zero heap allocations. */
export function updateSkyState(hour: number, out: SkyState): SkyState {
  const h = wrapHour(hour);

  // Scenic solar arc (mild +4° declination) and lower southern moon arc (-18° declination)
  // so both the sun and full moon stay framed comfortably in the third-person sky (peaking ~31° at midnight)
  // rather than sitting straight overhead out of view.
  bodyDirection(h, (4 * Math.PI) / 180, out.sunDir);
  bodyDirection(wrapHour(h + 12.2), (-18 * Math.PI) / 180, out.moonDir);

  const sunElev = out.sunDir.y;
  const moonElev = out.moonDir.y;
  out.sunElev = sunElev;
  out.moonElev = moonElev;

  const daylight = smoothstep(-0.04, 0.24, sunElev);
  const twilight = Math.exp(-(((sunElev - 0.01) / 0.14) ** 2));
  const night = 1 - smoothstep(-0.18, 0.06, sunElev);

  out.daylight = daylight;
  out.twilight = twilight;
  out.night = night;
  out.starOpacity = smoothstep(0.08, -0.14, sunElev);

  // Find bracketing keyframes on the wrapped 24-hour clock
  let i0 = KEYFRAMES.length - 1;
  for (let i = 0; i < KEYFRAMES.length; i++) {
    if (KEYFRAMES[i].hour <= h) i0 = i;
    else break;
  }
  const i1 = (i0 + 1) % KEYFRAMES.length;
  const k0 = KEYFRAMES[i0];
  const k1 = KEYFRAMES[i1];
  const span = i1 === 0 ? 24 - k0.hour + k1.hour : k1.hour - k0.hour;
  const rawT = span > 0 ? Math.max(0, Math.min(1, (h - k0.hour) / span)) : 0;
  // Blend linear + smoothstep for silky transitions without flat plateaus at keyframes
  const t = 0.5 * (rawT + rawT * rawT * (3 - 2 * rawT));

  lerpColor(out.zenith, k0.zenith, k1.zenith, t);
  lerpColor(out.skyMid, k0.skyMid, k1.skyMid, t);
  lerpColor(out.horizon, k0.horizon, k1.horizon, t);
  lerpColor(out.horizonSun, k0.horizonSun, k1.horizonSun, t);
  lerpColor(out.glow, k0.glow, k1.glow, t);
  lerpColor(out.sunTint, k0.sunTint, k1.sunTint, t);
  lerpColor(out.shadeMul, k0.shadeMul, k1.shadeMul, t);
  lerpColor(out.bounce, k0.bounce, k1.bounce, t);
  lerpColor(out.hemiSky, k0.hemiSky, k1.hemiSky, t);
  lerpColor(out.hemiGround, k0.hemiGround, k1.hemiGround, t);
  lerpColor(_sunColorTmp, k0.sunColor, k1.sunColor, t);
  out.hemiIntensity = k0.hemiIntensity + (k1.hemiIntensity - k0.hemiIntensity) * t;

  // Unpatched materials (<fogExp2>) fog to the horizon so distant edges melt into the sky dome
  out.fog.copy(out.horizon).lerp(out.horizonSun, 0.12);

  // Directional key light switches smoothly between sun (day/twilight) and moon (night)
  if (sunElev > -0.02) {
    out.isMoonKey = false;
    out.keyDir.copy(out.sunDir);
    out.keyDir.y = Math.max(0.08, out.keyDir.y); // avoid razor-flat shadow-map stretching
    out.keyDir.normalize();
    out.keyColor.copy(_sunColorTmp);
    out.keyIntensity = smoothstep(-0.02, 0.22, sunElev) * 2.4;
  } else {
    out.isMoonKey = true;
    out.keyDir.copy(out.moonDir);
    if (out.keyDir.y < 0.12) {
      out.keyDir.set(0.25, 0.55, 0.78).normalize();
    }
    out.keyColor.copy(C_MOON_LIGHT);
    out.keyIntensity = 0.24 + smoothstep(-0.05, 0.35, moonElev) * 0.44;
  }

  return out;
}
