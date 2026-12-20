#!/usr/bin/env node
/**
 * Bake the third-party car and bench models in public/<source>/ into small game-ready GLBs.
 *
 *   node scripts/prepare_props.mjs
 *
 * Per model: drop unwanted parts (e.g. a ground plane), convert spec/gloss materials, merge
 * parts that share a material, simplify to a triangle budget (meshoptimizer), merge flat-colour
 * materials into a palette texture, shrink textures to 512 px WebP, and quantize.
 * The source folders are left untouched. Licences: see docs/SOURCES.md.
 */
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import {
  dedup,
  flatten,
  join,
  metalRough,
  palette,
  prune,
  quantize,
  simplify,
  textureCompress,
  weld,
} from "@gltf-transform/functions";
import { MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";
import { mkdirSync, statSync } from "node:fs";

const MODELS = [
  // Street-side bench (black steel slats) and the campus picnic table.
  { src: "bench__park_-_4mb", out: "bench-street", tris: 4000 },
  { src: "bench", out: "bench-campus", tris: 1000 },
  // Rideable bicycle.
  { src: "002__gym_equipments__bicycle_with_basket 2", out: "bike", tris: 14000, smooth: true },
  // Parked cars.
  { src: "volkswagen_jetta_gli_2025", out: "car-jetta", tris: 14000 },
  // quantize corrupts this one (parts with extreme node scales), so it stays float.
  { src: "mercedes-benz_slk_55_amg_2012", out: "car-slk", tris: 14000, noQuantize: true },
  { src: "volkswagen_crafter", out: "car-crafter", tris: 14000 },
  { src: "ford_ranger_2019_blue", out: "car-ranger", tris: 4000 },
  { src: "generic_car", out: "car-generic", tris: 14000 },
  { src: "cartoon_sports_car", out: "car-cartoon", tris: 12000, drop: /^TARMAC$/ },
  // NYC Yellow Cab (CC-BY-4.0 by Nieve5677).
  { src: "ford_crown_victoria_new_york_taxi_yellow_cab", out: "car-taxi", tris: 10000, drop: /^(wood|gauge|radio)$/i },
  // Grass tuft patch (vertex-coloured brush strokes), instanced over lawns near the camera.
  { src: "grass", out: "grass", tris: 1200 },
  // "Patch of Grass" (9,437 separate blades on a soil square): drop the soil, thin the blades
  // to a fixed count (an even subset reads better than simplifying every blade), then simplify.
  { src: "patch_of_grass", out: "patch-grass", tris: 1600, drop: /^Soil$/, keep: 400 },
  { src: "patch_of_grass", out: "patch-grass-lod", tris: 240, drop: /^Soil$/, keep: 120 },
];

// Low-detail versions of every car for distant parked cars (dissolve into the full model up close).
for (const m of MODELS.filter((x) => x.out.startsWith("car-"))) MODELS.push({ ...m, out: `${m.out}-lod`, tris: 300 });

/**
 * Parts nobody sees from outside a parked car, plus badges/logos (no brand emblems in the game).
 */
const HIDDEN =
  /(^|[^a-z])(int|interior|airbag|leather|carpet|seat|display|roofliner|dashboard|screw|badge|logo|emblem|engine|undercarriage|symbols|nubs|pillars|steering|pedal|belt|speaker|i_)/i;

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

/** Average RGBA of a texture image (for baking small textures into flat colours). */
async function averageColor(texture) {
  const img = texture.getImage();
  if (!img) return [1, 1, 1, 1];
  const { data, info } = await sharp(Buffer.from(img)).ensureAlpha().resize(16, 16, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  const acc = [0, 0, 0, 0];
  const n = info.width * info.height;
  for (let i = 0; i < n; i++) for (let c = 0; c < 4; c++) acc[c] += data[i * 4 + c];
  // sRGB texel -> linear factor
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return [lin(acc[0] / n), lin(acc[1] / n), lin(acc[2] / n), acc[3] / n / 255];
}

/**
 * Game-ready materials: no normal/ORM/emissive maps or physical extensions (cheap to instance),
 * glass becomes simple alpha blending, and textures under KEEP_TEX px are baked to flat colours
 * so palette() can merge them.
 */
const KEEP_TEX = 1024;
async function simplifyMaterials(doc) {
  for (const mat of doc.getRoot().listMaterials()) {
    mat.setNormalTexture(null);
    mat.setOcclusionTexture(null);
    mat.setMetallicRoughnessTexture(null);
    mat.setEmissiveTexture(null);
    for (const ext of mat.listExtensions()) mat.setExtension(ext.extensionName, null);
    const tex = mat.getBaseColorTexture();
    if (tex) {
      const size = tex.getSize() ?? [0, 0];
      if (Math.max(...size) < KEEP_TEX) {
        const avg = await averageColor(tex);
        const f = mat.getBaseColorFactor();
        mat.setBaseColorFactor([f[0] * avg[0], f[1] * avg[1], f[2] * avg[2], f[3] * avg[3]]);
        mat.setBaseColorTexture(null);
      }
    }
    if (!/^[ro]_glass$/i.test(mat.getName()) && /glass|window|cristal|windshield/i.test(mat.getName())) {
      mat.setAlphaMode("BLEND");
      mat.setBaseColorFactor([0.08, 0.1, 0.12, 0.55]);
      mat.setBaseColorTexture(null);
      mat.setMetallicFactor(0.2);
      mat.setRoughnessFactor(0.1);
    } else if (mat.getAlphaMode() === "BLEND") {
      mat.setAlphaMode("OPAQUE");
    }
  }
}
await MeshoptSimplifier.ready;
mkdirSync("public/models", { recursive: true });

const countTris = (doc) => {
  let t = 0;
  for (const m of doc.getRoot().listMeshes())
    for (const p of m.listPrimitives()) {
      const i = p.getIndices();
      t += (i ? i.getCount() : p.getAttribute("POSITION").getCount()) / 3;
    }
  return Math.round(t);
};

const only = process.argv[2];
const SKIP = new Set((process.env.SKIP ?? '').split(','));
const step = (name, fn) => (SKIP.has(name) ? null : fn);
const steps = (...fns) => fns.filter(Boolean);
const budget = process.argv[3] ? Number(process.argv[3]) : null;
for (const m of MODELS) {
  if (only && m.out !== only) continue;
  if (budget) m.tris = budget;
  const doc = await io.read(`public/${m.src}/scene.gltf`);
  const root = doc.getRoot();

  for (const mesh of root.listMeshes())
    for (const prim of mesh.listPrimitives()) {
      const name = prim.getMaterial()?.getName() ?? "";
      if ((m.drop && m.drop.test(name)) || (m.out.startsWith("car-") && HIDDEN.test(name))) prim.dispose();
    }

  if (m.keep) {
    const blades = root.listNodes().filter((n) => n.getMesh() && n.getMesh().listPrimitives().length);
    // Deterministic, evenly spread subset.
    const step = blades.length / m.keep;
    const keep = new Set();
    for (let i = 0; i < m.keep; i++) keep.add(blades[Math.floor(i * step)]);
    for (const n of blades) if (!keep.has(n)) n.setMesh(null);
  }

  const before = countTris(doc);
  await doc.transform(metalRough(), prune());
  await simplifyMaterials(doc);
  await doc.transform(...steps(prune(), dedup(), step('flatten', flatten()), step('palette', palette({ min: 2 })), step('join', join())));
  // Hard-edged models store a separate vertex per face (normal/UV seams), which blocks edge
  // collapse. Drop normals (recomputed smooth at load) and unused UVs, then weld by position.
  if (m.out.startsWith("car-") || m.smooth) {
    for (const mesh of root.listMeshes())
      for (const prim of mesh.listPrimitives()) {
        prim.setAttribute("NORMAL", null);
        prim.setAttribute("TANGENT", null);
        if (!prim.getMaterial()?.getBaseColorTexture()) {
          prim.setAttribute("TEXCOORD_0", null);
          prim.setAttribute("TEXCOORD_1", null);
        }
      }
  }
  await doc.transform(...steps(step('weld', weld())));
  const ratio = Math.min(1, m.tris / countTris(doc));
  if (ratio < 1) {
    await doc.transform(
      simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.01, lockBorder: false }),
    );
  }
  // Fallback for models built from many disconnected flat-shaded pieces, where edge collapse
  // stalls: topology-free vertex clustering, per primitive, by triangle share.
  const mid = countTris(doc);
  if (mid > m.tris * 2.5) {
    const share = m.tris / mid;
    for (const mesh of root.listMeshes())
      for (const prim of mesh.listPrimitives()) {
        const idx = prim.getIndices();
        const pos = prim.getAttribute("POSITION");
        if (!idx || !pos) continue;
        const positions = new Float32Array(pos.getCount() * 3);
        const el = [];
        for (let i = 0; i < pos.getCount(); i++) {
          pos.getElement(i, el);
          positions.set(el, i * 3);
        }
        const indices = new Uint32Array(idx.getArray());
        const target = Math.max(3, Math.floor((indices.length * share) / 3) * 3);
        const [out] = MeshoptSimplifier.simplifySloppy(indices, positions, 3, null, target, 1);
        if (out.length === 0) prim.dispose();
        else idx.setArray(new Uint32Array(out));
      }
    await doc.transform(prune());
  }
  await doc.transform(...steps(
    step('join', join()),
    textureCompress({ encoder: sharp, targetFormat: "webp", resize: [512, 512] }),
    prune(),
    dedup(),
    m.noQuantize ? null : step('quantize', quantize()),
  ));

  const out = `public/models/${m.out}.glb`;
  await io.write(out, doc);
  console.log(
    `${m.out.padEnd(13)} ${String(before).padStart(7)} -> ${String(countTris(doc)).padStart(6)} tris, ` +
      `${root.listMaterials().length} materials, ${(statSync(out).size / 1e6).toFixed(2)} MB`,
  );
}
