# Build notes

```bash
npm install
npm run dev                          # http://localhost:3000
npm test                             # coordinate conversion tests
npm run lint && npm run build
python3 scripts/prepare_geodata.py   # rebuild public/world/campus.json (needs numpy, pyproj, Pillow)
node scripts/prepare_trees.mjs       # rebuild public/models/trees-spring.glb from the tree pack
node scripts/prepare_props.mjs       # rebuild public/models/{car-*,bench-*}.glb (optional args: <name> <triangle budget>)
```

## Data pipeline (spec, section 5.1)

`data-raw/` holds the cached OSM extract and the 3DEP GeoTIFF; see `data-raw/README.md` for the exact queries. `scripts/prepare_geodata.py`:

1. Projects everything to UTM 18N, with the origin at the campus boundary's centroid. East is +X, north is −Z and up is +Y. Heights are relative to the lowest DEM value.
2. Clips buildings to the campus boundary and estimates heights.
3. Exports roads and paths, area polygons, deterministic tree and parked-car placements, landmarks, the shuttle stop and the spawn point.
4. Embeds the DEM as 16-bit values at 5 cm steps.

The output is about 0.8 MB of JSON, loaded at runtime with real progress reporting.

## Runtime layout (`src/components/game/`)

| File | What it does |
|---|---|
| `Terrain` | DEM mesh with the painted OSM ground cover, a detail shader and a trimesh collider |
| `Roads` | Road and footpath strips draped on the terrain |
| `Surfaces` | Plaza, parking, courts and track as subdivided draped polygons |
| `Buildings` | Extruded OSM footprints, window instances, gable roofs, and the detailed Ferentinos model fitted to its footprint |
| `Vegetation` | Tree-pack models within 120 m (instanced per species, refreshed every 8 m of camera movement), low-poly stand-ins beyond, shrubs along walls |
| `Cars` | Parked-car models near the camera (nearest 160 within 70 m), box stand-ins beyond |
| `Props` | Lamp posts, street benches and picnic tables, the shuttle stop, chairs and court fences |
| `Player` | Capsule controller, follow and chase camera, entering and leaving vehicles, landmark detection |
| `Vehicles` | Bicycle and driven cars: rigid bodies with arcade handling, riding the analytic terrain height, kinematic when parked |
| `Avatar` | glTF character with a procedural walk, run and jump cycle on its bones |

Static colliders for thousands of objects are baked into one trimesh per group (`lib/game/static-colliders.tsx`).

`campus.heightAt()` uses the same two-triangles-per-cell split as the terrain mesh, so anything placed with it sits exactly on the rendered and collided ground.

## Maps

`lib/game/map-art.ts` turns the campus data into cached `Path2D` shapes, in metres. The radar (`ui/Minimap.tsx`, rotating, scales with speed) and the full-screen map (`ui/BigMap.tsx`, pan, zoom and waypoint) set a canvas transform and fill them. The GPS route is an A* search over a graph built from the OSM roads and footpaths.

## Debugging

In development, `window.__campus` exposes `teleport(x, z)`, `setYaw(yaw, pitch)`, `live`, `campus`, `vehicles`, `parked` and `state()`.
