"use client";

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { lookUniforms } from "@/lib/game/look-uniforms";
import { mulberry32 } from "@/lib/game/rng";
import {
  createSkyState,
  effectiveHour,
  shortestHourDelta,
  updateSkyState,
  wrapHour,
} from "@/lib/game/time-of-day";
import { live, useGame } from "@/lib/store/game-store";

const SKY_RADIUS = 2400;
const BODY_DIST = 1900;
const STAR_COUNT = 1600;
const SHADOW_HALF = 110;
const CITY_NIGHT_FILL = new THREE.Color("#c9a46a");
const SHADOW_DIST = 220;

// Pre-allocated scratch vectors for texel-snapping the directional shadow camera (zero per-frame allocs).
const _worldUp = new THREE.Vector3(0, 1, 0);
const _snapRight = new THREE.Vector3();
const _snapUp = new THREE.Vector3();
const _snapTarget = new THREE.Vector3();

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uSkyTop;
  uniform vec3 uSkyMid;
  uniform vec3 uHorizon;
  uniform vec3 uHorizonSun;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform vec3 uMoonDir;
  uniform sampler2D uCloudMap;
  uniform float uCloudOffset;
  uniform float uTwilight;
  uniform float uDaylight;
  uniform float uNight;
  varying vec3 vDir;

  const float TAU = 6.28318530718;

  vec3 horizonColor(vec3 dir, vec3 sunDir) {
    vec2 dXZ = dir.xz;
    vec2 sXZ = sunDir.xz;
    float dLen = length(dXZ);
    float sLen = length(sXZ);
    float toSun = (dLen > 1e-4 && sLen > 1e-4)
      ? pow(max(dot(dXZ / dLen, sXZ / sLen), 0.0), 4.0)
      : 0.0;
    return mix(uHorizon, uHorizonSun, toSun);
  }

  void main() {
    vec3 d = normalize(vDir);
    vec3 sDir = normalize(uSunDir);
    float h = clamp(d.y, -0.2, 1.0);

    // 3-stop painted gradient: directional horizon -> mid sky -> zenith
    vec3 hor = horizonColor(d, sDir);
    vec3 sky = h < 0.18
      ? mix(hor, uSkyMid, smoothstep(0.0, 0.18, max(h, 0.0)))
      : mix(uSkyMid, uSkyTop, smoothstep(0.18, 0.85, h));

    // Darker and deeper opposite the sun
    float dLen = length(d.xz);
    float sLen = length(sDir.xz);
    float away = (dLen > 1e-4 && sLen > 1e-4)
      ? 0.5 - 0.5 * dot(d.xz / dLen, sDir.xz / sLen)
      : 0.5;
    sky *= 1.0 - 0.12 * away * smoothstep(0.0, 0.5, max(h, 0.0));

    // Soft Mie solar halo behind the clouds
    float sunDot = max(dot(d, sDir), 0.0);
    float sunVis = smoothstep(-0.08, 0.06, sDir.y);
    sky += uSunColor * (0.22 * pow(sunDot, 8.0) + 0.30 * pow(sunDot, 64.0)) * sunVis;

    // Subtle cool moonlit halo
    float moonDot = max(dot(d, normalize(uMoonDir)), 0.0);
    float moonVis = smoothstep(-0.08, 0.12, uMoonDir.y) * (1.0 - uDaylight * 0.85);
    sky += vec3(0.32, 0.48, 0.82) * pow(moonDot, 48.0) * 0.28 * moonVis;

    // Painted procedural cumulus panorama (R = density, G = premultiplied sunlit-crown height)
    float cloudMask = 0.0;
    if (d.y > 0.01) {
      float cu = atan(d.z, d.x) / TAU + 0.5 + uCloudOffset;
      float cv = clamp(pow(d.y, 0.72), 0.0, 1.0);
      vec4 cl = texture2D(uCloudMap, vec2(cu, cv));
      float cDens = cl.r;
      float cLit = clamp(cl.g / max(cDens, 0.02), 0.0, 1.0);
      cloudMask = cDens * smoothstep(0.03, 0.20, d.y) * smoothstep(0.99, 0.78, d.y);

      // Lit from the sky palette: warm-cream lit tops, lightened-sky shade (never grey or purple)
      float dayLift = 1.0 - uNight;
      vec3 cloudLit = mix(uHorizonSun, vec3(1.0, 0.98, 0.93), 0.52 * uDaylight) * (0.20 + 0.84 * dayLift);
      vec3 cloudShade = mix(sky, vec3(1.0), 0.30 * (1.0 - uNight * 0.85)) * (0.34 + 0.66 * dayLift);
      cloudShade = mix(cloudShade, uHorizonSun * 0.78, 0.26 * uTwilight * sunDot);
      float litMix = clamp(cLit + 0.20 * pow(sunDot, 3.0) * dayLift, 0.0, 1.0);
      vec3 cloudCol = mix(cloudShade, cloudLit, litMix);
      sky = mix(sky, cloudCol, cloudMask * mix(0.88, 0.42, uNight));
    }

    // Crisp HDR sun disc softly veiled by passing clouds
    sky += uSunColor * smoothstep(0.9992, 0.99958, sunDot) * 4.0 * sunVis * (1.0 - cloudMask * 0.65);

    // Darken gently below the horizon so distant seams never glow
    if (d.y < 0.0) {
      sky = mix(hor, hor * 0.52, clamp(-d.y * 4.0, 0.0, 1.0));
    }

    // Soft shoulder rolloff above 0.95 so the HDR sun disc pales cleanly to warm white
    // without shifting the horizon color used by <fogExp2> and directional fog.
    vec3 excess = max(sky - vec3(0.95), vec3(0.0));
    sky = min(sky, vec3(0.95)) + 0.05 * (1.0 - exp(-excess * 1.6));

    gl_FragColor = vec4(sky, 1.0);
    #include <colorspace_fragment>
  }
`;

function makeRadialGlowTexture(inner: string, mid: string, outer: string): THREE.CanvasTexture {
  const s = 128;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, inner);
  g.addColorStop(0.28, mid);
  g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * Paint a seamlessly tiling 1024x512 procedural cumulus cloud panorama once.
 * Encodes density in `R` and premultiplied sunlit-crown height in `G` (un-premultiplied in GLSL
 * so soft cloud edges have zero dark fringes).
 */
function makeCloudPanorama(): THREE.CanvasTexture {
  const W = 1024;
  const H = 512;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "rgb(0,0,0)";
  ctx.fillRect(0, 0, W, H);

  const rand = mulberry32(40811955);

  const drawPuff = (cx: number, cy: number, rx: number, ry: number, lit: number, alpha: number) => {
    const gVal = Math.max(0, Math.min(255, Math.round(lit * 255)));
    for (const ox of [-W, 0, W]) {
      const px = cx + ox;
      if (px + rx < 0 || px - rx > W) continue;
      ctx.save();
      ctx.translate(px, cy);
      ctx.scale(rx, ry);
      const grad = ctx.createRadialGradient(0, -0.1, 0.08, 0, 0, 1);
      grad.addColorStop(0, `rgba(255,${gVal},0,${alpha.toFixed(3)})`);
      grad.addColorStop(0.55, `rgba(255,${gVal},0,${(alpha * 0.58).toFixed(3)})`);
      grad.addColorStop(1, `rgba(255,${gVal},0,0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  };

  // High wispy cirrus streaks (upper band, canvas y near 0 = zenith)
  for (let i = 0; i < 26; i++) {
    const x = rand() * W;
    const y = (0.08 + rand() * 0.34) * H;
    const rx = 48 + rand() * 92;
    const ry = 5 + rand() * 11;
    drawPuff(x, y, rx, ry, 0.84 + rand() * 0.14, 0.12 + rand() * 0.12);
  }

  // Soft layered cumulus banks (mid-to-low sky; flat shaded base, billowing sunlit crowns)
  const banks = 34;
  for (let i = 0; i < banks; i++) {
    const bx = rand() * W;
    // Keep clear of the very bottom horizon seam and zenith pole
    const by = (0.28 + rand() * 0.54) * H;
    const scale = (0.65 + rand() * 0.85) * (0.75 + 0.45 * (by / H));
    const span = (46 + rand() * 68) * scale;
    const baseRy = (14 + rand() * 16) * scale;

    // 1. Soft shaded underside belt
    const underCount = 4 + Math.floor(rand() * 3);
    for (let j = 0; j < underCount; j++) {
      const t = underCount > 1 ? j / (underCount - 1) - 0.5 : 0;
      const px = bx + t * span * 1.4 + (rand() - 0.5) * 14 * scale;
      const py = by + (rand() - 0.3) * 5 * scale;
      drawPuff(px, py, (26 + rand() * 22) * scale, baseRy, 0.24 + rand() * 0.18, 0.42 + rand() * 0.22);
    }

    // 2. Mid-body puffs building outward
    const midCount = 5 + Math.floor(rand() * 4);
    for (let j = 0; j < midCount; j++) {
      const t = (rand() - 0.5) * 1.5;
      const arch = Math.max(0.15, 1 - t * t);
      const px = bx + t * span;
      const py = by - (6 + rand() * 14 * arch) * scale;
      drawPuff(
        px,
        py,
        (22 + rand() * 24) * scale * (0.75 + 0.3 * arch),
        (16 + rand() * 16) * scale * (0.75 + 0.35 * arch),
        0.54 + rand() * 0.24,
        0.48 + rand() * 0.24,
      );
    }

    // 3. Bright sunlit cumulus domes near the crown
    const topCount = 3 + Math.floor(rand() * 4);
    for (let j = 0; j < topCount; j++) {
      const t = (rand() - 0.5) * 1.1;
      const arch = Math.max(0.25, 1 - t * t * 1.1);
      const px = bx + t * span * 0.85;
      const py = by - (16 + rand() * 20 * arch) * scale;
      drawPuff(
        px,
        py,
        (18 + rand() * 22) * scale * arch,
        (14 + rand() * 18) * scale * arch,
        0.84 + rand() * 0.16,
        0.52 + rand() * 0.28,
      );
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

/** Procedural cratered full-moon disc texture (no external image needed). */
function makeMoonTexture(): THREE.CanvasTexture {
  const s = 256;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  const r = s / 2;
  ctx.clearRect(0, 0, s, s);
  ctx.save();
  ctx.beginPath();
  ctx.arc(r, r, r - 2, 0, Math.PI * 2);
  ctx.clip();

  // Base silvery-ivory disc with subtle limb darkening
  const grad = ctx.createRadialGradient(r - 18, r - 18, 10, r, r, r);
  grad.addColorStop(0, "#ffffff");
  grad.addColorStop(0.72, "#e8edf5");
  grad.addColorStop(1, "#bcc6d6");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, s, s);

  // Broad lunar maria
  const rand = mulberry32(4081);
  for (let i = 0; i < 18; i++) {
    const cx = r * 0.35 + rand() * r * 1.3;
    const cy = r * 0.35 + rand() * r * 1.3;
    const cr = 10 + rand() * 28;
    const mg = ctx.createRadialGradient(cx, cy, 0, cx, cy, cr);
    mg.addColorStop(0, "rgba(110, 122, 142, 0.32)");
    mg.addColorStop(1, "rgba(110, 122, 142, 0)");
    ctx.fillStyle = mg;
    ctx.beginPath();
    ctx.arc(cx, cy, cr, 0, Math.PI * 2);
    ctx.fill();
  }
  // Crisp smaller craters
  for (let i = 0; i < 42; i++) {
    const cx = rand() * s;
    const cy = rand() * s;
    const cr = 2 + rand() * 7;
    ctx.fillStyle = "rgba(95, 106, 124, 0.22)";
    ctx.beginPath();
    ctx.arc(cx, cy, cr, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeStarGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(1955);
  const pos = new Float32Array(STAR_COUNT * 3);
  const col = new Float32Array(STAR_COUNT * 3);
  for (let i = 0; i < STAR_COUNT; i++) {
    // Upper hemisphere biased slightly above horizon
    const u = rand();
    const v = rand();
    const theta = u * Math.PI * 2;
    const y = 0.04 + Math.pow(v, 0.65) * 0.96;
    const horiz = Math.sqrt(Math.max(0, 1 - y * y));
    pos[i * 3] = Math.cos(theta) * horiz * (SKY_RADIUS - 120);
    pos[i * 3 + 1] = y * (SKY_RADIUS - 120);
    pos[i * 3 + 2] = Math.sin(theta) * horiz * (SKY_RADIUS - 120);

    // Subtle warm/cool star color variation
    const tint = rand();
    const bright = 0.55 + rand() * 0.45;
    col[i * 3] = bright * (tint < 0.2 ? 1.0 : tint > 0.75 ? 0.78 : 0.94);
    col[i * 3 + 1] = bright * (tint < 0.2 ? 0.9 : tint > 0.75 ? 0.88 : 0.96);
    col[i * 3 + 2] = bright * (tint < 0.2 ? 0.72 : 1.0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return g;
}

/**
 * Dynamic painted sky dome with drifting procedural cumulus clouds, cratered moon, starfield,
 * exponential aerial fog, shared `lookUniforms` sync, and texel-snapped sun/moon shadows.
 * Automatically tracks the user's local clock in "auto" mode and transitions smoothly when
 * switching between Auto, Day, and Night.
 */
export function SkySystem({
  shadows,
  shadowMapSize = 2048,
}: {
  shadows: boolean;
  shadowMapSize?: 1024 | 2048;
}) {
  const bgRef = useRef<THREE.Color>(null);
  const fogRef = useRef<THREE.FogExp2>(null);
  const domeRef = useRef<THREE.Mesh>(null);
  const starsRef = useRef<THREE.Points>(null);
  const moonGroupRef = useRef<THREE.Group>(null);
  const moonDiscMatRef = useRef<THREE.SpriteMaterial>(null);
  const moonGlowMatRef = useRef<THREE.SpriteMaterial>(null);
  const starMatRef = useRef<THREE.PointsMaterial>(null);
  const hemiRef = useRef<THREE.HemisphereLight>(null);
  const keyRef = useRef<THREE.DirectionalLight>(null);

  const hourRef = useRef<number | null>(null);
  const stateRef = useRef(createSkyState());

  const resources = useMemo(() => {
    const cloudTex = makeCloudPanorama();
    const uniforms = {
      uSkyTop: { value: new THREE.Color("#296dc4") },
      uSkyMid: { value: new THREE.Color("#69a4e0") },
      uHorizon: { value: new THREE.Color("#c9e0f4") },
      uHorizonSun: { value: new THREE.Color("#f8e6c8") },
      uSunColor: { value: new THREE.Color("#fff0d4") },
      uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.4) },
      uMoonDir: { value: new THREE.Vector3(-0.4, -0.8, -0.4) },
      uCloudMap: { value: cloudTex },
      uCloudOffset: { value: 0 },
      uTwilight: { value: 0 },
      uDaylight: { value: 1 },
      uNight: { value: 0 },
    };
    const skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      uniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    const moonGlowTex = makeRadialGlowTexture(
      "rgba(210, 228, 255, 0.55)",
      "rgba(130, 172, 240, 0.16)",
      "rgba(70, 110, 190, 0)",
    );
    const moonTex = makeMoonTexture();
    const starGeom = makeStarGeometry();
    return { skyMat, cloudTex, moonGlowTex, moonTex, starGeom };
  }, []);

  useEffect(() => {
    return () => {
      resources.skyMat.dispose();
      resources.cloudTex.dispose();
      resources.moonGlowTex.dispose();
      resources.moonTex.dispose();
      resources.starGeom.dispose();
    };
  }, [resources]);

  useEffect(() => {
    const light = keyRef.current;
    if (!light) return;
    const { shadow } = light;
    shadow.mapSize.set(shadowMapSize, shadowMapSize);
    if (shadow.map && (shadow.map.width !== shadowMapSize || shadow.map.height !== shadowMapSize)) {
      shadow.map.dispose();
      shadow.map = null;
      shadow.needsUpdate = true;
    }
    if (shadow.mapPass && (shadow.mapPass.width !== shadowMapSize || shadow.mapPass.height !== shadowMapSize)) {
      shadow.mapPass.dispose();
      shadow.mapPass = null;
      shadow.needsUpdate = true;
    }
  }, [shadowMapSize]);

  useFrame(({ camera, clock }, delta) => {
    const mode = useGame.getState().timeMode;
    const target = effectiveHour(mode);

    // Snap immediately on the first frame so the scene opens in the user's actual local time.
    if (hourRef.current === null) {
      hourRef.current = target;
    } else {
      const diff = shortestHourDelta(hourRef.current, target);
      if (Math.abs(diff) < 0.002) {
        hourRef.current = target;
      } else {
        const dt = Math.min(delta, 0.1);
        const step = diff * (1 - Math.exp(-dt * 3.4));
        hourRef.current = wrapHour(hourRef.current + step);
      }
    }

    const hour = hourRef.current;
    const st = updateSkyState(hour, stateRef.current);
    const elapsed = clock.getElapsedTime();
    live.hour = hour;
    live.nightFactor = st.night;

    // Sync shared look uniforms for all patched building & terrain materials (zero allocations)
    lookUniforms.uSunDir.value.copy(st.sunDir);
    lookUniforms.uSunTint.value.copy(st.sunTint);
    lookUniforms.uShadeMul.value.copy(st.shadeMul);
    lookUniforms.uBounce.value.copy(st.bounce);
    lookUniforms.uHorizon.value.copy(st.horizon);
    lookUniforms.uHorizonSun.value.copy(st.horizonSun);
    lookUniforms.uFog.value.set(
      0.00022 + st.night * 0.00016,
      0.00008 + st.night * 0.00004,
      1 / 35,
      0.88 + st.night * 0.02,
    );
    lookUniforms.uFogDesat.value = 0.18 * (1 - st.night * 0.35);
    lookUniforms.uNight.value = st.night;

    // Keep sky dome and stars centered on the camera so they stay infinitely distant.
    const cx = camera.position.x;
    const cy = camera.position.y;
    const cz = camera.position.z;
    if (domeRef.current) domeRef.current.position.set(cx, cy, cz);
    if (starsRef.current) {
      starsRef.current.position.set(cx, cy, cz);
      starsRef.current.rotation.y = (hour / 24) * Math.PI * 2;
      starsRef.current.visible = st.starOpacity > 0.01;
    }

    // Update sky shader uniforms via the mesh ref (satisfies React Compiler immutability)
    const mat = domeRef.current?.material as THREE.ShaderMaterial | undefined;
    if (mat) {
      const u = mat.uniforms;
      (u.uSkyTop.value as THREE.Color).copy(st.zenith);
      (u.uSkyMid.value as THREE.Color).copy(st.skyMid);
      (u.uHorizon.value as THREE.Color).copy(st.horizon);
      (u.uHorizonSun.value as THREE.Color).copy(st.horizonSun);
      (u.uSunColor.value as THREE.Color).copy(st.glow);
      (u.uSunDir.value as THREE.Vector3).copy(st.sunDir);
      (u.uMoonDir.value as THREE.Vector3).copy(st.moonDir);
      u.uCloudOffset.value = (elapsed * 0.0018) % 1;
      u.uTwilight.value = st.twilight;
      u.uDaylight.value = st.daylight;
      u.uNight.value = st.night;
    }

    // Moon disc + cool silvery halo
    const moonAbove = Math.max(0, Math.min(1, (st.moonElev + 0.06) / 0.14));
    const moonAlpha = moonAbove * (0.18 + st.night * 0.82); // faint ghostly moon if still up in morning
    if (moonGroupRef.current) {
      moonGroupRef.current.visible = moonAbove > 0.01;
      if (moonAbove > 0.01) {
        moonGroupRef.current.position.set(
          cx + st.moonDir.x * BODY_DIST,
          cy + st.moonDir.y * BODY_DIST,
          cz + st.moonDir.z * BODY_DIST,
        );
      }
    }
    if (moonDiscMatRef.current) moonDiscMatRef.current.opacity = moonAlpha;
    if (moonGlowMatRef.current) moonGlowMatRef.current.opacity = moonAbove * st.night * 0.85;

    // Stars (subtle gentle shimmer)
    if (starMatRef.current) {
      starMatRef.current.opacity = st.starOpacity * (0.88 + Math.sin(elapsed * 1.3) * 0.08);
    }

    // Scene background & exponential fog (for unpatched trees, impostors, cars, grass)
    if (bgRef.current) {
      bgRef.current.copy(st.fog);
    }
    if (fogRef.current) {
      fogRef.current.color.copy(st.fog);
      fogRef.current.density = 0.00055 + st.night * 0.00028;
    }

    // Hemisphere fill light
    if (hemiRef.current) {
      hemiRef.current.color.copy(st.hemiSky);
      hemiRef.current.groundColor.copy(st.hemiGround);
      const urbanNight = useGame.getState().campusId === "manhattan" ? st.night : 0;
      if (urbanNight > 0.02) hemiRef.current.groundColor.lerp(CITY_NIGHT_FILL, urbanNight * 0.42);
      hemiRef.current.intensity = st.hemiIntensity + urbanNight * 0.72;
    }

    // Directional key light (sun by day, moon by night), texel-snapped in light space
    // so shadows never shimmer or crawl while the player moves.
    if (keyRef.current) {
      const dir = st.keyDir;
      const texelSize = (SHADOW_HALF * 2) / shadowMapSize;
      if (Math.abs(dir.y) > 0.99) _worldUp.set(0, 0, 1);
      else _worldUp.set(0, 1, 0);

      _snapRight.crossVectors(_worldUp, dir).normalize();
      _snapUp.crossVectors(dir, _snapRight).normalize();

      const tx = cx;
      const ty = cy - 10;
      const tz = cz;
      const uCoord = Math.round((tx * _snapRight.x + ty * _snapRight.y + tz * _snapRight.z) / texelSize) * texelSize;
      const vCoord = Math.round((tx * _snapUp.x + ty * _snapUp.y + tz * _snapUp.z) / texelSize) * texelSize;
      const wCoord = tx * dir.x + ty * dir.y + tz * dir.z;

      _snapTarget.set(
        _snapRight.x * uCoord + _snapUp.x * vCoord + dir.x * wCoord,
        _snapRight.y * uCoord + _snapUp.y * vCoord + dir.y * wCoord,
        _snapRight.z * uCoord + _snapUp.z * vCoord + dir.z * wCoord,
      );

      keyRef.current.target.position.copy(_snapTarget);
      keyRef.current.position.copy(_snapTarget).addScaledVector(dir, SHADOW_DIST);
      keyRef.current.target.updateMatrixWorld();
      keyRef.current.color.copy(st.keyColor);
      keyRef.current.intensity = st.keyIntensity;
    }
  });

  return (
    <>
      <color ref={bgRef} attach="background" args={["#c7dff5"]} />
      <fogExp2 ref={fogRef} attach="fog" args={["#c7dff5", 0.00055]} />

      {/* Painted 3-stop atmospheric sky dome with procedural cumulus clouds */}
      <mesh ref={domeRef} material={resources.skyMat} frustumCulled={false} renderOrder={-10}>
        <sphereGeometry args={[SKY_RADIUS, 48, 28]} />
      </mesh>

      {/* Starfield */}
      <points ref={starsRef} geometry={resources.starGeom} frustumCulled={false} renderOrder={-9}>
        <pointsMaterial
          ref={starMatRef}
          size={4.6}
          sizeAttenuation
          vertexColors
          transparent
          opacity={0}
          depthWrite={false}
          fog={false}
        />
      </points>

      {/* Visible cratered moon disc + cool halo */}
      <group ref={moonGroupRef}>
        <sprite scale={[380, 380, 1]} frustumCulled={false} renderOrder={-8}>
          <spriteMaterial
            ref={moonGlowMatRef}
            map={resources.moonGlowTex}
            transparent
            blending={THREE.AdditiveBlending}
            depthWrite={false}
            toneMapped={false}
            fog={false}
          />
        </sprite>
        <sprite scale={[130, 130, 1]} frustumCulled={false} renderOrder={-7}>
          <spriteMaterial
            ref={moonDiscMatRef}
            map={resources.moonTex}
            transparent
            depthWrite={false}
            toneMapped={false}
            fog={false}
          />
        </sprite>
      </group>

      {/* Dynamic hemisphere + texel-snapped sun/moon directional light */}
      <hemisphereLight ref={hemiRef} args={["#dce9fa", "#8d9470", 1.32]} />
      <directionalLight
        ref={keyRef}
        intensity={2.4}
        color="#fff0d4"
        castShadow={shadows}
        shadow-mapSize={[shadowMapSize, shadowMapSize]}
        shadow-camera-left={-SHADOW_HALF}
        shadow-camera-right={SHADOW_HALF}
        shadow-camera-top={SHADOW_HALF}
        shadow-camera-bottom={-SHADOW_HALF}
        shadow-camera-near={1}
        shadow-camera-far={600}
        shadow-bias={-0.0004}
        shadow-normalBias={0.04}
      />
    </>
  );
}
