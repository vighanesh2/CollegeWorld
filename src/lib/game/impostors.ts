import * as THREE from "three";
import { applyDistanceFade, type FadeBand } from "./lod-fade";
import type { Species } from "./tree-species";

/**
 * Tree impostors: each species is rendered once, from the side, into a cell of a texture atlas
 * (albedo only, so the billboards are lit by the scene like the real models). Distant trees are
 * drawn as camera-facing cards showing that picture, so they keep their real silhouette and
 * colours instead of turning into generic blobs.
 */
export type ImpostorCell = { u0: number; v0: number; du: number; dv: number; size: number };
export type ImpostorAtlas = { texture: THREE.Texture; cells: Map<string, ImpostorCell>; dispose: () => void };

const CELL = 256;
const COLS = 8;

export function bakeImpostors(gl: THREE.WebGLRenderer, library: Map<string, Species>, keys: string[]): ImpostorAtlas {
  const list = keys.filter((k) => library.has(k));
  const rows = Math.max(1, Math.ceil(list.length / COLS));
  const rt = new THREE.WebGLRenderTarget(COLS * CELL, rows * CELL, { generateMipmaps: false });
  rt.texture.colorSpace = THREE.SRGBColorSpace;

  const prevTarget = gl.getRenderTarget();
  const prevClear = gl.getClearColor(new THREE.Color());
  const prevAlpha = gl.getClearAlpha();
  const prevAuto = gl.autoClear;
  gl.autoClear = false;

  // Clear to transparent foliage green so mip-mapped edges fade to green, not a dark halo.
  gl.setRenderTarget(rt);
  gl.setClearColor(new THREE.Color("#4f6b35"), 0);
  gl.clear(true, true, true);

  const cells = new Map<string, ImpostorCell>();
  const scene = new THREE.Scene();
  const temp: THREE.Material[] = [];
  list.forEach((key, i) => {
    const sp = library.get(key)!;
    const group = new THREE.Group();
    const box = new THREE.Box3();
    for (const p of sp.parts) {
      const m = p.material as THREE.MeshStandardMaterial;
      const basic = new THREE.MeshBasicMaterial({
        map: m.map ?? null,
        color: m.color ?? new THREE.Color("#ffffff"),
        alphaTest: m.alphaTest,
        side: THREE.DoubleSide,
        vertexColors: m.vertexColors,
      });
      temp.push(basic);
      group.add(new THREE.Mesh(p.geometry, basic));
      p.geometry.computeBoundingBox();
      box.union(p.geometry.boundingBox!);
    }
    const size = Math.max(box.max.x - box.min.x, box.max.z - box.min.z, box.max.y - box.min.y) * 1.02;
    const cam = new THREE.OrthographicCamera(-size / 2, size / 2, size, 0, 0.1, size * 4 + 10);
    cam.position.set(0, 0, size * 2 + 5);
    cam.lookAt(0, 0, 0);
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    rt.viewport.set(col * CELL, row * CELL, CELL, CELL);
    rt.scissor.set(col * CELL, row * CELL, CELL, CELL);
    rt.scissorTest = true;
    gl.setRenderTarget(rt);
    scene.add(group);
    gl.render(scene, cam);
    scene.remove(group);
    cells.set(key, { u0: col / COLS, v0: row / rows, du: 1 / COLS, dv: 1 / rows, size });
  });
  rt.scissorTest = false;
  rt.viewport.set(0, 0, rt.width, rt.height);
  // Copy into an ordinary texture: render-target mip levels are not reliably regenerated after
  // viewport-by-viewport rendering, and distant cards sample exactly those levels. Bytes come
  // back sRGB-encoded and bottom row first, matching the cell coordinates above.
  const pixels = new Uint8Array(rt.width * rt.height * 4);
  gl.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, pixels);
  gl.setRenderTarget(prevTarget);
  gl.setClearColor(prevClear, prevAlpha);
  gl.autoClear = prevAuto;
  for (const m of temp) m.dispose();
  const width = rt.width;
  const height = rt.height;
  rt.dispose();
  const texture = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return { texture, cells, dispose: () => texture.dispose() };
}

/** Unit card, origin at the bottom centre, facing +Z. */
export function impostorGeometry(count: number) {
  const g = new THREE.PlaneGeometry(1, 1);
  g.translate(0, 0.5, 0);
  g.setAttribute("aCell", new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4));
  return g;
}

/**
 * Lit, alpha-tested material for impostor cards. Cards turn about Y to face the camera
 * (cylindrical billboards); size and position come from each instance matrix (uniform scale),
 * the atlas cell from the `aCell` instance attribute. Fades in where the near models fade out.
 */
export function impostorMaterial(atlas: ImpostorAtlas, band: FadeBand) {
  // Albedo is baked unshaded; 0.6 matches the self-shadowed, leaf-shaded look of the real models.
  const mat = new THREE.MeshStandardMaterial({ map: atlas.texture, color: new THREE.Color(0.6, 0.6, 0.6), alphaTest: 0.42, roughness: 1, metalness: 0 });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 aCell;")
      .replace("#include <uv_vertex>", "#include <uv_vertex>\nvMapUv = aCell.xy + uv * aCell.zw;")
      .replace(
        "#include <project_vertex>",
        `vec3 cardOrigin = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float cardScale = length(instanceMatrix[0].xyz);
        vec3 toCam = cameraPosition - cardOrigin;
        toCam.y = 0.0;
        toCam = length(toCam) > 0.001 ? normalize(toCam) : vec3(0.0, 0.0, 1.0);
        vec3 cardRight = vec3(toCam.z, 0.0, -toCam.x);
        vec3 cardWorld = cardOrigin + (cardRight * position.x + vec3(0.0, position.y, 0.0)) * cardScale;
        // Mostly-up normal: the card is lit like a canopy rather than a flat wall.
        vNormal = normalize((viewMatrix * vec4(normalize(toCam * 0.45 + vec3(0.0, 1.0, 0.0)), 0.0)).xyz);
        vec4 mvPosition = viewMatrix * vec4(cardWorld, 1.0);
        gl_Position = projectionMatrix * mvPosition;`,
      );
  };
  mat.customProgramCacheKey = () => "impostor-card";
  applyDistanceFade(mat, band, "far");
  return mat;
}
