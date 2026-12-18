# CollegeWorld

An interactive 3D open-world campus built with Next.js 16, React 19, Three.js / React Three Fiber, and Rapier physics from OpenStreetMap geometry and USGS 3DEP elevation data.

## Key Features

- **Real Terrain & Building Footprints:** Built on an 8.58 m USGS 3DEP elevation grid (29.7–103.2 m relief) and OpenStreetMap extracts. All 29 named/styled buildings are custom-modeled directly on their extruded OSM footprints with matching physics colliders.
- **Live Day/Night Sky System:** Tracks local clock time by default (`Local`), with a latitude-tilted (40.81° N) sun/moon arc, starfield, glowing footpath lamp posts, and vehicle headlights at night. Press `T` to cycle between Local, Day (2:30 PM), and Night (10:30 PM).
- **Drivable Vehicles & Rapier Physics:** Walk, run, and jump on foot with a procedurally animated avatar, ride the bicycle waiting near spawn (with two-bone IK limb placement), or step into any parked car with terrain-following arcade handling and rigid-body collisions.
- **GPS Minimap & Full-Screen Map:** Canvas-rendered radar minimap and toggleable full-screen overview map drawn from the same OSM dataset, with click-to-set waypoints and A* routing along campus roads and footpaths.
- **Adaptive Graphics Scaling:** Supports `Auto`, `High`, `Medium`, and `Low` quality modes. `Auto` picks an initial tier from coarse hardware hints (`hardwareConcurrency` / `deviceMemory`) and smoothly adjusts DPR, shadows, grass density, LOD distances, and local night lamp lights to keep frame rates steady on low-power laptops.

## Controls

| Input | On Foot | In Vehicle |
| --- | --- | --- |
| `W A S D` / Arrow keys | Move | Drive / pedal (`W`/`S`), steer (`A`/`D`) |
| `Shift` | Run | Boost |
| `Space` | Jump | Brake |
| Mouse (click or drag) | Look around (pointer lock or drag) | Orbit camera |
| Scroll wheel | Zoom camera | Zoom camera |
| `F` | Ride bicycle / enter nearby car | Exit vehicle |
| `T` | Cycle sky clock (Local / Day / Night) | Cycle sky clock |
| `M` | Toggle full-screen map | Toggle full-screen map |
| `Esc` / `P` | Pause menu / close map | Pause menu / close map |

## Adaptive Performance

Tier presets are defined in `src/lib/game/perf.ts`. In `Auto` mode, the renderer starts at `Low` (`<= 2` cores or `<= 2 GB` device memory), `Medium` (`<= 4` cores or `<= 4 GB`), or `High`, then steps tiers as needed.

| Tier | Max DPR | Shadows | Shadow Map | Grass Ratio | Car LOD Dist | Tree LOD Dist | Night Lamp Lights |
| --- | --- | --- | --- | --- | --- | --- | --- |
| High | 1.75 | On | 2048 | 100% | 75 m | 125 m | 3 |
| Medium | 1.00 | On | 1024 | 62% | 55 m | 100 m | 2 |
| Low | 0.75 | Off | — | 28% | 38 m | 75 m | 1 |

## Quick Start

Requires Node.js 20+.

```bash
npm install
npm run dev      # Start dev server at http://localhost:3000
npm run build    # Production build
npm run lint     # Run ESLint
npm test         # Run unit tests (node --experimental-strip-types --test)
```

## Project Structure

```text
├── docs/                 # BUILD.md, SOURCES.md, ACCURACY.md
├── public/
│   ├── models/           # Baked, quantized GLB avatar, props, vehicles, grass, and trees
│   └── world/            # Derived OSM + USGS 3DEP world data (campus.json)
├── scripts/              # Offline pipelines (prepare_geodata.py, prepare_avatar.mjs, prepare_props.mjs, prepare_trees.mjs)
├── src/
│   ├── app/              # Next.js App Router layout, page, and global styles
│   ├── components/
│   │   ├── game/         # R3F scene, player/avatar, vehicles, sky, terrain, buildings/
│   │   └── ui/           # HUD, minimap, full-screen map, start & pause menus
│   ├── hooks/            # Client hydration helpers
│   └── lib/
│       ├── game/         # Data loaders, physics/geometry helpers, perf tiers, time-of-day, tests
│       └── store/        # Zustand game state store
├── next.config.ts        # Next.js config + immutable/SWR Cache-Control headers for 3D assets
└── package.json
```

## Deploying to GitHub / Vercel

1. **Initialize a standalone repository if needed:** Check `git rev-parse --show-toplevel` before committing. If the project sits inside a parent folder that already contains a `.git` directory, run `git init` inside this project directory first so you do not commit unrelated sibling files.
2. **Keep large raw assets out of Git:** `.gitignore` excludes raw un-baked Sketchfab download folders (including `public/aesthetic_boy./`), local reference screenshots, `references/`, and the source spec under `public/` so only the runtime assets (`public/models/` and `public/world/`, ~19 MB total) are committed and pushed. Local source files remain untouched on disk for running the scripts under `scripts/`.
3. **Deploy:** Connect the GitHub repository to Vercel (or run `vercel`) using the default Next.js build preset (`npm run build`). No environment variables or external API keys are required. `next.config.ts` serves `/models/*` with `Cache-Control: public, max-age=31536000, immutable` and `/world/*` with `Cache-Control: public, max-age=3600, stale-while-revalidate=86400`.

## Data & Model Credits

- **Map data:** © OpenStreetMap contributors, licensed under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/). `public/world/campus.json` is a derived database distributed under ODbL.
- **Elevation:** USGS 3DEP (public domain).
- **3D models (CC-BY-4.0):** *Aesthetic boy.* (leusPlay), *Gravel Rally tree pack* (deni_spa), *Bench* (Jamie McFarlane), *Bench_ Park - 4MB* (Mehdi Shahsavan), *002_ Gym Equipments_ Bicycle With Basket* (Average3DmodelEnjoyer), and *Cartoon Sports Car* (RCC Design) via Sketchfab.
- **Other 3D models:** *Ford Ranger 2019 (BLUE)* (TSB3DMODELS, **CC-BY-NC-4.0** — non-commercial only); *Generic Car* and *Patch of Grass* (assetfactory), *Mercedes-Benz SLK 55 AMG (2012)*, *Volkswagen Crafter*, and *Volkswagen Jetta GLI (2025)* (geyges) under Sketchfab Standard.

See [`docs/SOURCES.md`](docs/SOURCES.md) for full licensing links and [`docs/ACCURACY.md`](docs/ACCURACY.md) for the modeling accuracy register.
