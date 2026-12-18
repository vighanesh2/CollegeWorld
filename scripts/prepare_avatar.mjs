#!/usr/bin/env node
/**
 * Pack the rigged "Aesthetic boy." avatar (CC-BY-4.0, leusPlay) into a single GLB with WebP
 * textures (1 HTTP request instead of 18, and avoids the trailing-dot source directory name).
 *
 *   node scripts/prepare_avatar.mjs
 *
 * In:  public/aesthetic_boy./scene.gltf  (left untouched)
 * Out: public/models/avatar.glb
 */
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, prune, textureCompress } from "@gltf-transform/functions";
import sharp from "sharp";
import { mkdirSync, statSync } from "node:fs";

const SRC = "public/aesthetic_boy./scene.gltf";
const OUT = "public/models/avatar.glb";

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(SRC);

// Preserve the full skeleton and vertex weights (no flatten/join/quantize).
await doc.transform(
  prune(),
  dedup(),
  textureCompress({ encoder: sharp, targetFormat: "webp", resize: [512, 512], quality: 82 }),
  prune(),
  dedup(),
);

mkdirSync("public/models", { recursive: true });
await io.write(OUT, doc);

const root = doc.getRoot();
const joints = root.listSkins().reduce((n, s) => n + s.listJoints().length, 0);
console.log(`avatar: ${root.listMeshes().length} meshes, ${joints} joints, ${root.listTextures().length} textures`);
console.log(`${OUT}: ${(statSync(OUT).size / 1e6).toFixed(2)} MB`);
