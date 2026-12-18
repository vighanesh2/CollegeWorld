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
  horizon: THREE.Color;
  glow: THREE.Color;
  fog: THREE.Color;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  keyDir: THREE.Vector3;
  keyColor: THREE.Color;
  keyIntensity: number;
  isMoonKey: boolean;
};

// Reusable palette constants (no per-frame allocations in updateSkyState)
const C_ZENITH_DAY = new THREE.Color("#3b80d4");
const C_ZENITH_TWILIGHT = new THREE.Color("#22325e");
const C_ZENITH_NIGHT = new THREE.Color("#050b1a");

const C_HORIZON_DAY = new THREE.Color("#c7e0f7");
const C_HORIZON_TWILIGHT = new THREE.Color("#e8824d");
const C_HORIZON_NIGHT = new THREE.Color("#0f1c36");

const C_GLOW_DAY = new THREE.Color("#fff3d4");
const C_GLOW_TWILIGHT = new THREE.Color("#ff9b54");
const C_GLOW_NIGHT = new THREE.Color("#1f355c");

const C_HEMI_SKY_DAY = new THREE.Color("#dbeaff");
const C_HEMI_SKY_TWILIGHT = new THREE.Color("#f3b084");
const C_HEMI_SKY_NIGHT = new THREE.Color("#283c63");

const C_HEMI_GND_DAY = new THREE.Color("#8a9278");
const C_HEMI_GND_TWILIGHT = new THREE.Color("#5a4a42");
const C_HEMI_GND_NIGHT = new THREE.Color("#111927");

const C_SUN_DAY = new THREE.Color("#fff4e0");
const C_SUN_TWILIGHT = new THREE.Color("#ff964f");
const C_MOON_LIGHT = new THREE.Color("#9ec2ff");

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
    horizon: new THREE.Color(),
    glow: new THREE.Color(),
    fog: new THREE.Color(),
    hemiSky: new THREE.Color(),
    hemiGround: new THREE.Color(),
    hemiIntensity: 1.15,
    keyDir: new THREE.Vector3(0.4, 0.8, 0.4).normalize(),
    keyColor: new THREE.Color(),
    keyIntensity: 2.4,
    isMoonKey: false,
  };
}

/** Update `out` in place for a fractional hour (0..24) — zero heap allocations. */
export function updateSkyState(hour: number, out: SkyState): SkyState {
  // Scenic solar arc (mild +4° declination) and lower southern moon arc (-18° declination)
  // so both the sun and full moon stay framed comfortably in the third-person sky (peaking ~31° at midnight)
  // rather than sitting straight overhead out of view.
  bodyDirection(hour, (4 * Math.PI) / 180, out.sunDir);
  bodyDirection(wrapHour(hour + 12.2), (-18 * Math.PI) / 180, out.moonDir);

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

  // Sky gradient colors: night -> day, then blend warm twilight near sunrise/sunset
  out.zenith.copy(C_ZENITH_NIGHT).lerp(C_ZENITH_DAY, daylight).lerp(C_ZENITH_TWILIGHT, twilight * 0.65);
  out.horizon.copy(C_HORIZON_NIGHT).lerp(C_HORIZON_DAY, daylight).lerp(C_HORIZON_TWILIGHT, twilight * 0.85);
  out.glow.copy(C_GLOW_NIGHT).lerp(C_GLOW_DAY, daylight).lerp(C_GLOW_TWILIGHT, twilight * 0.9);
  out.fog.copy(out.horizon).lerp(out.zenith, 0.16);

  // Hemisphere fill (kept bright enough at night that campus silhouettes & walkways stay legible)
  out.hemiSky.copy(C_HEMI_SKY_NIGHT).lerp(C_HEMI_SKY_DAY, daylight).lerp(C_HEMI_SKY_TWILIGHT, twilight * 0.6);
  out.hemiGround.copy(C_HEMI_GND_NIGHT).lerp(C_HEMI_GND_DAY, daylight).lerp(C_HEMI_GND_TWILIGHT, twilight * 0.55);
  out.hemiIntensity = 0.52 + daylight * 0.63 + twilight * 0.08;

  // Directional key light switches smoothly between sun (day/twilight) and moon (night)
  if (sunElev > -0.02) {
    out.isMoonKey = false;
    out.keyDir.copy(out.sunDir);
    out.keyDir.y = Math.max(0.08, out.keyDir.y); // avoid razor-flat shadow-map stretching
    out.keyDir.normalize();
    out.keyColor.copy(C_SUN_TWILIGHT).lerp(C_SUN_DAY, smoothstep(0.0, 0.32, sunElev));
    out.keyIntensity = smoothstep(-0.02, 0.22, sunElev) * 2.4;
  } else {
    out.isMoonKey = true;
    out.keyDir.copy(out.moonDir);
    if (out.keyDir.y < 0.12) {
      out.keyDir.set(0.25, 0.55, 0.78).normalize();
    }
    out.keyColor.copy(C_MOON_LIGHT);
    out.keyIntensity = 0.22 + smoothstep(-0.05, 0.35, moonElev) * 0.42;
  }

  return out;
}
