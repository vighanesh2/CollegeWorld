#!/usr/bin/env node
/**
 * Extract the Spring set from the Gravel Rally tree pack (CC-BY-4.0, deni_spa) into one compact
 * GLB. The source pack ships all three seasons in a 33 MB buffer; the game needs only Spring.
 *
 *   node scripts/prepare_trees.mjs
 *
 * In:  public/gravel_rally_tree_pack_27_trees_3_seasons/scene.gltf  (left untouched)
 * Out: public/models/trees-spring.glb
 */
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, prune, quantize, weld } from "@gltf-transform/functions";
import { mkdirSync, statSync } from "node:fs";

const SRC = "public/gravel_rally_tree_pack_27_trees_3_seasons/scene.gltf";
const OUT = "public/models/trees-spring.glb";

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(SRC);
const root = doc.getRoot();

let removed = 0;
for (const node of root.listNodes()) {
  const name = node.getName();
  if (/^(Summer|Autumn)/i.test(name)) {
    // dispose the whole subtree
    const stack = [node];
    while (stack.length) {
      const n = stack.pop();
      stack.push(...n.listChildren());
      n.dispose();
      removed++;
    }
  }
}

await doc.transform(prune(), dedup(), weld(), quantize());
mkdirSync("public/models", { recursive: true });
await io.write(OUT, doc);

const kept = root.listNodes().filter((n) => /\(spring\)/i.test(n.getName())).length;
console.log(`removed ${removed} nodes; ${kept} spring species nodes kept`);
console.log(`${OUT}: ${(statSync(OUT).size / 1e6).toFixed(1)} MB`);
