import type * as THREE from "three";

/**
 * Seamless level-of-detail handover. A near (detailed) and a far (cheap) version of the same
 * objects dissolve into each other across a distance band [a, b] with a screen-door dither:
 * every pixel is drawn by exactly one of the two, chosen by the same per-pixel noise, so there
 * is no instant swap, no batch "pop" and no double-drawn overlap.
 *
 * The fade is computed on the GPU from each instance's distance to the camera every frame, so
 * it is continuous however rarely the CPU refreshes which instances exist.
 */
export type FadeBand = { uFadeA: { value: number }; uFadeB: { value: number } };

export const fadeBand = (a: number, b: number): FadeBand => ({ uFadeA: { value: a }, uFadeB: { value: b } });

const patched = new WeakMap<THREE.Material, string>();

/**
 * `near`: drawn up to the band, dissolving out across it. `far`: the exact complement.
 * `extraVertex` is optional GLSL appended at the end of the vertex shader's main (after the
 * distance is known), for materials that also patch their own geometry (impostor billboards).
 */
export function applyDistanceFade(material: THREE.Material, band: FadeBand, mode: "near" | "far") {
  if (patched.has(material)) return;
  patched.set(material, mode);
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.uniforms.uFadeA = band.uFadeA;
    shader.uniforms.uFadeB = band.uFadeB;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying float vLodDist;")
      .replace(
        "#include <fog_vertex>",
        `#include <fog_vertex>
        #ifdef USE_INSTANCING
          vec3 lodOrigin = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        #else
          vec3 lodOrigin = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        #endif
        vLodDist = distance(lodOrigin.xz, cameraPosition.xz);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vLodDist;\nuniform float uFadeA;\nuniform float uFadeB;")
      .replace(
        "void main() {",
        `void main() {
        {
          float lodS = smoothstep(uFadeA, uFadeB, vLodDist);
          // Interleaved gradient noise: a stable, even per-pixel threshold.
          float lodN = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          ${mode === "near" ? "if (lodN >= 1.0 - lodS) discard;" : "if (lodN < 1.0 - lodS) discard;"}
        }`,
      );
  };
  const key = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${key()}|lod-${mode}`;
  material.needsUpdate = true;
}
