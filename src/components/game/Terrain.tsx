"use client";

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { RigidBody, TrimeshCollider } from "@react-three/rapier";
import type { Campus } from "@/lib/game/campus-data";
import { TERRAIN_GROUPS } from "@/lib/game/collision-groups";
import { paintGround } from "@/lib/game/ground-paint";
import { applyLookToMaterial } from "@/lib/game/look-uniforms";
import { grassTexture } from "@/lib/game/textures";

/** USGS 3DEP terrain mesh draped with the painted OSM ground cover, plus a matching trimesh collider. */
export function Terrain({ campus }: { campus: Campus }) {
  const { geometry, vertices, indices, material, texture, detail } = useMemo(() => {
    const { nx, nz, d, x0, z0 } = campus.dem;
    const { xmin, xmax, zmin, zmax } = campus.bounds;
    const pos = new Float32Array(nx * nz * 3);
    const uv = new Float32Array(nx * nz * 2);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        const x = x0 + i * d;
        const z = z0 + j * d;
        pos[k * 3] = x;
        pos[k * 3 + 1] = campus.heights[k];
        pos[k * 3 + 2] = z;
        uv[k * 2] = (x - xmin) / (xmax - xmin);
        uv[k * 2 + 1] = 1 - (z - zmin) / (zmax - zmin);
      }
    }
    const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
    let o = 0;
    for (let j = 0; j < nz - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const a = j * nx + i;
        const b = a + 1;
        const c = a + nx;
        const e = c + 1;
        idx[o++] = a;
        idx[o++] = c;
        idx[o++] = b;
        idx[o++] = b;
        idx[o++] = c;
        idx[o++] = e;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeVertexNormals();

    const tex = new THREE.CanvasTexture(paintGround(campus));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 16;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;

    // Fine world-space detail so close-up ground is not just the 0.5 m/px paint layer.
    const isUrban = campus.theme === "urban";
    const detailBias = isUrban ? "0.88" : "0.72";
    const detailScale = isUrban ? "0.22" : "0.5";
    const detail = grassTexture().clone();
    detail.colorSpace = THREE.NoColorSpace;
    detail.needsUpdate = true;
    const material = new THREE.MeshStandardMaterial({ map: tex, roughness: 1 });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.detailMap = { value: detail };
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vWorldXZ;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWorldXZ = position.xz;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform sampler2D detailMap;\nvarying vec2 vWorldXZ;")
        .replace(
          "#include <map_fragment>",
          `#include <map_fragment>
          float dA = texture2D(detailMap, vWorldXZ * 0.31).g;
          float dB = texture2D(detailMap, vWorldXZ * 0.047 + 0.37).g;
          diffuseColor.rgb *= ${detailBias} + ${detailScale} * (0.6 * dA + 0.4 * dB);`,
        );
    };
    material.customProgramCacheKey = () => (isUrban ? "terrain-detail-urban" : "terrain-detail");
    applyLookToMaterial(material, { bounce: 0.25 });

    return { geometry: g, vertices: pos, indices: idx, material, texture: tex, detail };
  }, [campus]);

  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
      texture.dispose();
      detail.dispose();
    },
    [geometry, material, texture, detail],
  );

  return (
    <group>
      <mesh geometry={geometry} material={material} receiveShadow />
      <RigidBody type="fixed" colliders={false}>
        <TrimeshCollider args={[vertices, indices]} friction={1} collisionGroups={TERRAIN_GROUPS} />
      </RigidBody>
    </group>
  );
}
