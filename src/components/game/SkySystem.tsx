"use client";

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { mulberry32 } from "@/lib/game/rng";
import {
  createSkyState,
  effectiveHour,
  shortestHourDelta,
  updateSkyState,
  wrapHour,
} from "@/lib/game/time-of-day";
import { live, useGame } from "@/lib/store/game-store";

const SKY_RADIUS = 1800;
const BODY_DIST = 1400;
const STAR_COUNT = 1600;

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uGlow;
  uniform vec3 uSunDir;
  uniform vec3 uMoonDir;
  uniform float uTwilight;
  uniform float uDaylight;
  varying vec3 vDir;

  void main() {
    vec3 d = normalize(vDir);
    float h = clamp(d.y, 0.0, 1.0);
    // Smooth atmospheric zenith-to-horizon ramp
    float curve = pow(h, 0.48);
    vec3 col = mix(uHorizon, uZenith, curve);

    // Warm horizon band near sunrise/sunset, strongest toward the sun
    float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
    float horizonBand = pow(1.0 - h, 4.5);
    col += uGlow * horizonBand * (0.25 + 0.55 * pow(sunDot, 2.5)) * uTwilight;

    // Soft daytime Mie-like solar haze
    col += vec3(1.0, 0.96, 0.86) * pow(sunDot, 16.0) * 0.28 * uDaylight;

    // Subtle cool moonlit halo in the sky dome
    float moonDot = max(dot(d, normalize(uMoonDir)), 0.0);
    float moonVis = smoothstep(-0.08, 0.12, uMoonDir.y) * (1.0 - uDaylight * 0.85);
    col += vec3(0.45, 0.62, 0.92) * pow(moonDot, 48.0) * 0.35 * moonVis;

    // Darken slightly below the horizon so distant edges never glow
    if (d.y < 0.0) {
      col = mix(uHorizon, uHorizon * 0.45, clamp(-d.y * 4.0, 0.0, 1.0));
    }
    gl_FragColor = vec4(col, 1.0);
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
 * Dynamic sky dome, sun, cratered moon, starfield, fog, and sun/moon directional lighting.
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
  const fogRef = useRef<THREE.Fog>(null);
  const domeRef = useRef<THREE.Mesh>(null);
  const starsRef = useRef<THREE.Points>(null);
  const sunGroupRef = useRef<THREE.Group>(null);
  const moonGroupRef = useRef<THREE.Group>(null);
  const sunGlowMatRef = useRef<THREE.SpriteMaterial>(null);
  const sunDiscMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const moonDiscMatRef = useRef<THREE.SpriteMaterial>(null);
  const moonGlowMatRef = useRef<THREE.SpriteMaterial>(null);
  const starMatRef = useRef<THREE.PointsMaterial>(null);
  const hemiRef = useRef<THREE.HemisphereLight>(null);
  const keyRef = useRef<THREE.DirectionalLight>(null);

  const hourRef = useRef<number | null>(null);
  const stateRef = useRef(createSkyState());

  const resources = useMemo(() => {
    const uniforms = {
      uZenith: { value: new THREE.Color("#3b80d4") },
      uHorizon: { value: new THREE.Color("#c7e0f7") },
      uGlow: { value: new THREE.Color("#fff3d4") },
      uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.4) },
      uMoonDir: { value: new THREE.Vector3(-0.4, -0.8, -0.4) },
      uTwilight: { value: 0 },
      uDaylight: { value: 1 },
    };
    const skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      uniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    const sunGlowTex = makeRadialGlowTexture(
      "rgba(255, 252, 232, 0.95)",
      "rgba(255, 224, 150, 0.36)",
      "rgba(255, 180, 90, 0)",
    );
    const moonGlowTex = makeRadialGlowTexture(
      "rgba(210, 228, 255, 0.55)",
      "rgba(130, 172, 240, 0.16)",
      "rgba(70, 110, 190, 0)",
    );
    const moonTex = makeMoonTexture();
    const starGeom = makeStarGeometry();
    return { uniforms, skyMat, sunGlowTex, moonGlowTex, moonTex, starGeom };
  }, []);

  useEffect(() => {
    return () => {
      resources.skyMat.dispose();
      resources.sunGlowTex.dispose();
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
    live.hour = hour;
    live.nightFactor = st.night;

    // Keep sky dome and stars centered on the camera so they stay infinitely distant.
    const cx = camera.position.x;
    const cy = camera.position.y;
    const cz = camera.position.z;
    if (domeRef.current) domeRef.current.position.set(cx, cy, cz);
    if (starsRef.current) {
      starsRef.current.position.set(cx, cy, cz);
      // Gentle diurnal star rotation tied to hour
      starsRef.current.rotation.y = (hour / 24) * Math.PI * 2;
      starsRef.current.visible = st.starOpacity > 0.01;
    }

    // Update sky shader uniforms via the mesh ref (satisfies React Compiler immutability)
    const mat = domeRef.current?.material as THREE.ShaderMaterial | undefined;
    if (mat) {
      const u = mat.uniforms;
      (u.uZenith.value as THREE.Color).copy(st.zenith);
      (u.uHorizon.value as THREE.Color).copy(st.horizon);
      (u.uGlow.value as THREE.Color).copy(st.glow);
      (u.uSunDir.value as THREE.Vector3).copy(st.sunDir);
      (u.uMoonDir.value as THREE.Vector3).copy(st.moonDir);
      u.uTwilight.value = st.twilight;
      u.uDaylight.value = st.daylight;
    }

    // Sun disc + corona halo
    const sunVis = st.sunElev > -0.09;
    if (sunGroupRef.current) {
      sunGroupRef.current.visible = sunVis;
      if (sunVis) {
        sunGroupRef.current.position.set(
          cx + st.sunDir.x * BODY_DIST,
          cy + st.sunDir.y * BODY_DIST,
          cz + st.sunDir.z * BODY_DIST,
        );
      }
    }
    if (sunDiscMatRef.current) {
      sunDiscMatRef.current.color.set("#fff8dc").lerp(st.keyColor, st.twilight * 0.55);
      sunDiscMatRef.current.opacity = Math.max(0, Math.min(1, (st.sunElev + 0.06) / 0.12));
    }
    if (sunGlowMatRef.current) {
      sunGlowMatRef.current.color.copy(st.glow);
      sunGlowMatRef.current.opacity = Math.max(0, Math.min(1, (st.sunElev + 0.08) / 0.16)) * (0.78 + st.twilight * 0.22);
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
      starMatRef.current.opacity = st.starOpacity * (0.88 + Math.sin(clock.getElapsedTime() * 1.3) * 0.08);
    }

    // Scene background & fog
    if (bgRef.current) {
      bgRef.current.copy(st.fog);
    }
    if (fogRef.current) {
      fogRef.current.color.copy(st.fog);
      fogRef.current.near = 210 + st.daylight * 50;
      fogRef.current.far = 1100 + st.daylight * 350;
    }

    // Hemisphere fill light
    if (hemiRef.current) {
      hemiRef.current.color.copy(st.hemiSky);
      hemiRef.current.groundColor.copy(st.hemiGround);
      hemiRef.current.intensity = st.hemiIntensity;
    }

    // Directional key light (sun by day, moon by night) following the camera for crisp shadows
    if (keyRef.current) {
      keyRef.current.position.set(
        cx + st.keyDir.x * 95,
        cy + st.keyDir.y * 95,
        cz + st.keyDir.z * 95,
      );
      keyRef.current.target.position.set(cx, cy - 10, cz);
      keyRef.current.target.updateMatrixWorld();
      keyRef.current.color.copy(st.keyColor);
      keyRef.current.intensity = st.keyIntensity;
    }
  });

  return (
    <>
      <color ref={bgRef} attach="background" args={["#b9d4ef"]} />
      <fog ref={fogRef} attach="fog" args={["#c7dcef", 250, 1400]} />

      {/* Atmospheric gradient sky dome */}
      <mesh ref={domeRef} material={resources.skyMat} frustumCulled={false} renderOrder={-10}>
        <sphereGeometry args={[SKY_RADIUS, 32, 20]} />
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

      {/* Visible sun disc + glow halo */}
      <group ref={sunGroupRef}>
        <sprite scale={[360, 360, 1]} frustumCulled={false} renderOrder={-8}>
          <spriteMaterial
            ref={sunGlowMatRef}
            map={resources.sunGlowTex}
            transparent
            blending={THREE.AdditiveBlending}
            depthWrite={false}
            toneMapped={false}
            fog={false}
          />
        </sprite>
        <mesh frustumCulled={false} renderOrder={-7}>
          <sphereGeometry args={[48, 24, 24]} />
          <meshBasicMaterial ref={sunDiscMatRef} color="#fff8dc" transparent depthWrite={false} toneMapped={false} fog={false} />
        </mesh>
      </group>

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

      {/* Dynamic hemisphere + sun/moon directional light */}
      <hemisphereLight ref={hemiRef} args={["#dbeaff", "#8a9278", 1.15]} />
      <directionalLight
        ref={keyRef}
        intensity={2.4}
        color="#fff4e0"
        castShadow={shadows}
        shadow-mapSize={[shadowMapSize, shadowMapSize]}
        shadow-camera-left={-80}
        shadow-camera-right={80}
        shadow-camera-top={80}
        shadow-camera-bottom={-80}
        shadow-camera-near={1}
        shadow-camera-far={300}
        shadow-bias={-0.0004}
        shadow-normalBias={0.04}
      />
    </>
  );
}
