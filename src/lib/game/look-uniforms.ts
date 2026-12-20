import * as THREE from "three";

/**
 * Shared atmospheric & shading uniforms synced once per frame by `SkySystem`.
 * Color multipliers (`uSunTint`, `uShadeMul`, `uBounce`) are stored in linear working space;
 * sky/horizon colors (`uHorizon`, `uHorizonSun`) are `THREE.Color` instances (linear working space).
 */
export const lookUniforms = {
  uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.4).normalize() },
  uSunTint: { value: new THREE.Color(1.0, 0.97, 0.92) },
  uShadeMul: { value: new THREE.Color(0.42, 0.52, 0.66) },
  uBounce: { value: new THREE.Color(0.14, 0.095, 0.055) },
  uHorizon: { value: new THREE.Color("#c4dff6") },
  uHorizonSun: { value: new THREE.Color("#f6e7d0") },
  /** x: distance density (1/m), y: height density (1/m), z: height falloff (1/m), w: max fog. */
  uFog: { value: new THREE.Vector4(0.00022, 0.00008, 1 / 35, 0.88) },
  uFogDesat: { value: 0.18 },
  uNight: { value: 0 },
};

export type LookMaterialOptions = {
  /** Strength of warm ground bounce on vertical walls (default 0.0). */
  bounce?: number;
  /** Enables sky-reflection tint and warm amber night window glow (default false). */
  isGlass?: boolean;
  /** When `isGlass` is true, also emit procedural night window glow (default true; disable if using a custom `emissiveMap`). */
  glassGlow?: boolean;
  /** World-Y where the vertical grounding gradient starts (default 0). */
  gradMinY?: number;
  /** World-Y where the vertical grounding gradient ends (default 12). */
  gradMaxY?: number;
  /** Fraction darkened at `gradMinY` (0 disables gradient; default 0). */
  gradDark?: number;
  /** Replace stock fog with directional exponential + analytic height fog (default true). */
  fog?: boolean;
};

const patched = new WeakSet<THREE.Material>();

const glslFloat = (n: number) => (Number.isInteger(n) ? `${n}.0` : `${n}`);

const HORIZON_AND_FOG_GLSL = /* glsl */ `
vec3 lookHorizonColor( vec3 dir ) {
  vec2 dXZ = dir.xz;
  vec2 sXZ = uSunDir.xz;
  float dLen = length( dXZ );
  float sLen = length( sXZ );
  float toSun = ( dLen > 1e-4 && sLen > 1e-4 )
    ? pow( max( dot( dXZ / dLen, sXZ / sLen ), 0.0 ), 4.0 )
    : 0.0;
  return mix( uHorizon, uHorizonSun, toSun );
}

vec3 lookApplyFog( vec3 col, vec3 worldPos, float fogScale ) {
  vec3 v = worldPos - cameraPosition;
  float d = length( v );
  vec3 dir = d > 1e-4 ? v / d : vec3( 0.0, 0.0, 1.0 );
  float fd = 1.0 - exp( -uFog.x * d );
  float k = uFog.z;
  float y0 = clamp( cameraPosition.y, -40.0, 400.0 );
  float y1 = clamp( worldPos.y, -40.0, 400.0 );
  float dy = y1 - y0;
  float hInt = abs( dy ) > 0.01
    ? ( exp( -k * y0 ) - exp( -k * y1 ) ) / ( k * dy ) * d
    : exp( -k * y0 ) * d;
  float fh = 1.0 - exp( -uFog.y * max( hInt, 0.0 ) );
  float f = min( 1.0 - ( 1.0 - fd ) * ( 1.0 - fh ), uFog.w ) * fogScale;
  vec3 grey = vec3( dot( col, vec3( 0.299, 0.587, 0.114 ) ) );
  col = mix( col, grey, uFogDesat * f );
  vec3 hor = linearToOutputTexel( vec4( lookHorizonColor( dir ), 1.0 ) ).rgb;
  return mix( col, hor, f );
}
`;

/**
 * Patch a `MeshStandardMaterial` with CollegeWorld's hue-preserving cool-sky shade fill,
 * warm vertical ground bounce, optional vertical grounding gradient, glass reflections /
 * night amber glow, and directional horizon fog.
 *
 * Safe to call repeatedly (guarded by `WeakSet`) and composes cleanly with any existing
 * `onBeforeCompile` hook or `customProgramCacheKey`.
 */
export function applyLookToMaterial(
  mat: THREE.MeshStandardMaterial,
  opts: LookMaterialOptions = {},
): THREE.MeshStandardMaterial {
  if (patched.has(mat)) return mat;
  patched.add(mat);

  const bounce = opts.bounce ?? 0;
  const isGlass = opts.isGlass ?? false;
  const glassGlow = opts.glassGlow !== false;
  const gradMinY = opts.gradMinY ?? 0;
  const gradMaxY = opts.gradMaxY ?? 12;
  const gradDark = opts.gradDark ?? 0;
  const fog = opts.fog !== false;
  const hasGrad = gradDark > 0 && gradMaxY > gradMinY;

  const prevCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prevCompile.call(mat, shader, renderer);

    Object.assign(shader.uniforms, lookUniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vLookWorld;
varying vec3 vLookNormal;`,
      )
      .replace(
        "#include <worldpos_vertex>",
        `#include <worldpos_vertex>
vec4 lookWp = vec4( transformed, 1.0 );
vec3 lookWn = objectNormal;
#ifdef USE_BATCHING
  lookWp = batchingMatrix * lookWp;
  mat3 lookBm = mat3( batchingMatrix );
  lookWn /= max( vec3( dot( lookBm[0], lookBm[0] ), dot( lookBm[1], lookBm[1] ), dot( lookBm[2], lookBm[2] ) ), vec3( 1e-6 ) );
  lookWn = lookBm * lookWn;
#endif
#ifdef USE_INSTANCING
  lookWp = instanceMatrix * lookWp;
  mat3 lookIm = mat3( instanceMatrix );
  lookWn /= max( vec3( dot( lookIm[0], lookIm[0] ), dot( lookIm[1], lookIm[1] ), dot( lookIm[2], lookIm[2] ) ), vec3( 1e-6 ) );
  lookWn = lookIm * lookWn;
#endif
lookWp = modelMatrix * lookWp;
mat3 lookMm = mat3( modelMatrix );
lookWn /= max( vec3( dot( lookMm[0], lookMm[0] ), dot( lookMm[1], lookMm[1] ), dot( lookMm[2], lookMm[2] ) ), vec3( 1e-6 ) );
vLookWorld = lookWp.xyz;
vLookNormal = normalize( lookMm * lookWn );`,
      );

    const fragUniforms = /* glsl */ `
#include <common>
uniform vec3 uSunDir;
uniform vec3 uSunTint;
uniform vec3 uShadeMul;
uniform vec3 uBounce;
uniform vec3 uHorizon;
uniform vec3 uHorizonSun;
uniform vec4 uFog;
uniform float uFogDesat;
uniform float uNight;
varying vec3 vLookWorld;
varying vec3 vLookNormal;
${fog ? HORIZON_AND_FOG_GLSL : ""}
`;

    const gradSnippet = hasGrad
      ? /* glsl */ `
  float lookGrad = mix( ${glslFloat(1 - gradDark)}, 1.04, smoothstep( ${glslFloat(gradMinY)}, ${glslFloat(gradMaxY)}, vLookWorld.y ) );
  reflectedLight.directDiffuse *= lookGrad;
  reflectedLight.indirectDiffuse *= lookGrad;`
      : "";

    const glassSnippet = isGlass
      ? /* glsl */ `
  vec3 lookViewDir = normalize( cameraPosition - vLookWorld );
  vec3 lookRefl = reflect( -lookViewDir, lookN );
  float lookFresnel = pow( 1.0 - max( dot( lookN, lookViewDir ), 0.0 ), 3.0 );
  vec3 lookSkyRefl = mix( uHorizon * 0.62, mix( uHorizon, uShadeMul * 1.15, 0.45 ), smoothstep( -0.1, 0.7, lookRefl.y ) );
  float lookSunSpec = pow( max( dot( lookRefl, uSunDir ), 0.0 ), 32.0 ) * lookDay;
  reflectedLight.indirectSpecular += lookSkyRefl * ( 0.08 + 0.22 * lookFresnel ) * ( 0.35 + 0.65 * lookDay );
  reflectedLight.indirectSpecular += uSunTint * lookSunSpec * 0.48;
  ${
    glassGlow
      ? `// Deterministic pane-like warm amber interior variation at night (no sin()).
  vec3 lookCell = floor( vLookWorld * vec3( 0.42, 0.32, 0.42 ) );
  vec3 lookP = fract( lookCell * vec3( 0.1031, 0.1030, 0.0973 ) );
  lookP += dot( lookP, lookP.yxz + 33.33 );
  float lookWin = fract( ( lookP.x + lookP.y ) * lookP.z );
  float lookGlowMask = smoothstep( 0.24, 0.84, lookWin ) * ( 0.30 + 0.70 * lookWall );
  vec3 lookAmber = mix( vec3( 0.96, 0.54, 0.16 ), vec3( 1.0, 0.78, 0.38 ), lookWin );
  totalEmissiveRadiance += lookAmber * uNight * uNight * ( 0.18 + 0.92 * lookGlowMask );`
      : ""
  }`
      : "";

    const bounceSnippet =
      bounce > 0
        ? `lookTargetIndirect += lookAlbedo * uBounce * lookWall * ${glslFloat(bounce)} * mix( 0.55, 1.0, lookAway );`
        : "";

    const lightsSnippet = /* glsl */ `
#include <lights_fragment_end>
{
  vec3 lookN = normalize( vLookNormal );
  #ifdef DOUBLE_SIDED
    lookN *= gl_FrontFacing ? 1.0 : -1.0;
  #endif
  vec3 lookAlbedo = material.diffuseContribution;
  float lookWall = 1.0 - abs( lookN.y );
  float lookNdl = dot( lookN, uSunDir );
  float lookDay = 1.0 - uNight;
  // Faces turned away from the sun (and cast-shadowed streets/plazas) receive luminous open-sky fill so shadows never crush black.
  float lookAway = smoothstep( 0.15, -0.25, lookNdl );
  vec3 lookSkyFill = mix( uShadeMul, vec3( 0.78, 0.83, 0.92 ), 0.36 + 0.28 * lookAway );
  float lookUpSky = ( 1.0 - lookWall ) * 0.22 * lookDay;
  vec3 lookTargetIndirect = lookAlbedo * ( lookSkyFill * 0.92 + vec3( lookUpSky * 0.85, lookUpSky * 0.92, lookUpSky ) );
  ${bounceSnippet}
  reflectedLight.indirectDiffuse = mix( reflectedLight.indirectDiffuse, lookTargetIndirect, 0.72 * lookDay + 0.35 * uNight );
  reflectedLight.directDiffuse *= mix( vec3( 1.0 ), uSunTint, 0.55 * lookDay );
  ${gradSnippet}
  ${glassSnippet}
}
`;

    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", fragUniforms)
      .replace("#include <lights_fragment_end>", lightsSnippet);

    if (fog) {
      const fogScale = isGlass ? "mix( 1.0, 0.58, uNight )" : "1.0";
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <fog_fragment>",
        /* glsl */ `
#ifdef USE_FOG
  gl_FragColor.rgb = lookApplyFog( gl_FragColor.rgb, vLookWorld, ${fogScale} );
#endif
`,
      );
    }
  };

  const prevKeyFn =
    mat.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey
      ? mat.customProgramCacheKey.bind(mat)
      : null;
  const lookKey = `look:${isGlass ? 1 : 0}:${glassGlow ? 1 : 0}:${fog ? 1 : 0}:${bounce.toFixed(2)}:${gradDark.toFixed(2)}:${gradMinY.toFixed(1)}:${gradMaxY.toFixed(1)}`;
  mat.customProgramCacheKey = () => (prevKeyFn ? `${prevKeyFn()}|${lookKey}` : lookKey);
  mat.needsUpdate = true;
  return mat;
}
