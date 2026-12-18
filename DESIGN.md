# CollegeWorld — Visual Design Document

## 1. Identity & Place

**CollegeWorld** is an interactive 1:1 3D campus explorer of the **New York Institute of Technology (NYIT) — Old Westbury** campus (40.81° N, 73.60° W) on Long Island's North Shore ("Gold Coast").

Its visual identity belongs exclusively to NYIT Old Westbury:
- **Red-brick & warm-brown academic/medical halls** paired with **limestone/precast trim** and **recessed dark-slate glass**.
- **Historic Gold Coast estate houses** (stucco, half-timber, fieldstone, clapboard, slate roofs) tucked into mature rolling **woodland**.
- **Expansive mown lawns**, varsity athletic fields, and a brick-and-paver central quad framed by **NYIT Blue & Gold** accents.
- Built on real **USGS 3DEP** elevation and **OpenStreetMap** footprints.

> **Distinct from Stanford Simulator:** CollegeWorld adopts general open-world shading *techniques* (hue-keeping shade, directional horizon fog, painted sky dome, keyframed time-of-day) while keeping its own codebase, UI, geometry, and Long Island red-brick / limestone / woodland palette — never California sandstone arcades or terracotta barrel-tile roofs.

---

## 2. Art Direction

**"Luminous Long Island sunlit campus"** — crisp, readable, realistic-stylized 3D with zero photo textures.

1. **Real first, then stylise.** Massing, rooflines, heights, and facade rhythms follow the real Old Westbury buildings; surfaces stay clean and matte (`roughness` 0.90–0.95 on brick, stucco, siding, and fieldstone; `metalness` 0 except intentional bronze/silver trim).
2. **Hue-preserving shade.** Shaded walls never crush to muddy black or lerp toward flat grey/lavender. Indirect diffuse lighting is blended toward `albedo * uShadeMul` (cool sky fill by day, deep navy-blue at night, warmer amber at golden hour), with open-shade faces (turned away from the sun) slightly softer than cast shadows. Red brick stays warm terracotta-red in shade; grass stays green.
3. **Warm ground bounce.** Vertical walls (`1 - |normal.y|`) pick up subtle warm reflected light (`albedo * uBounce`) from sunlit lawns and paving.
4. **Vertical grounding.** Building walls grade smoothly darker near the base (`y = -2..14 m`, up to `-14%` at grade) so every structure sits anchored in the terrain.
5. **Alive glass.** Windows use tinted dark slate-blue-grey (`#2c3b47`, never dead black), a Fresnel sky-reflection tint plus solar glint by day, and deterministic warm amber interior glow at night (computed with a zero-`sin()` world-space hash).
6. **Painted sky & drifting clouds.** A 3-stop gradient dome (`horizonColor(dir)` → `uSkyMid` → `uSkyTop`), deepened opposite the sun, with a soft Mie solar halo, HDR sun disc (soft-shouldered so the horizon stays color-matched), and a single seamlessly tiling `1024×512` painted cumulus cloud panorama lit purely from the sky palette (warm-cream crowns, lightened-sky undersides — never grey or purple).
7. **Unified aerial perspective.** Patched buildings and terrain use exponential distance fog plus analytic height fog fading into the directional horizon color (`uHorizon` away from the sun, `uHorizonSun` toward it) with gentle desaturation. Unpatched world elements (trees, impostors, cars, grass) share `<fogExp2>` matched to the same horizon color and output color space.
8. **Stable shadows.** The directional key-light shadow frustum (`160×160 m`) is texel-snapped in light space every frame so shadows never shimmer or crawl as the player walks or drives.
9. **Zero `sin()` fragment hashes & zero per-frame allocations.** All `THREE.Color` / `THREE.Vector3` state in `time-of-day.ts`, `look-uniforms.ts`, and `SkySystem.tsx` is pre-allocated and mutated in place.

---

## 3. Color Palette

### Architecture & Surfaces

| Role | Hex(es) | Usage |
|---|---|---|
| Red brick (core east & estates) | `#8B4226`, `#8C4735`, `#783B30`, `#7C3D32` | Ferentinos, SAC, Recreation Hall, Education Hall, Stables Cottage |
| Warm brown / tan brick (quads) | `#8C684C`, `#8F6E54`, `#906C4E`, `#7D5B49` | Anna Rubin, Theobald, Schure, Riland, Rockefeller, BRIIC |
| Deep oxblood & charcoal brick | `#5E352F`, `#262B32` | Serota Hall, Salten Hall |
| Limestone / precast / stucco | `#DDD4BC`, `#D8C6AB`, `#D2C29E`, `#C5B9A3` | Fascia bands, spandrels, Serota pavilion, Education Hall stucco |
| Slate & hipped roofs | `#4A525B`, `#363A40`, `#545B63` | Estate houses, gabled/hipped campus roofs |
| Flat membrane roofs | `#4A4E54`, `#62605C`, `#34383E` | Academic & medical quad roof decks |
| Glass (default) | `#2c3b47` | Curtain walls, punched windows, skylights (`roughness: 0.22`, `metalness: 0.35`) |
| Night window glow | `#f58a29` → `#ffc761` | Warm amber interior emission ramping in with `uNight²` |
| Bronze / dark trim | `#2E2A27`, `#4E3B28`, `#262422` | Window mullions, copings, estate timber |
| Concrete / stone trim | `#C0B8AC`, `#B8B2A8`, `#C9C2B4` | Walkways, steps, plazas, plinths |

### Grounds & Landscape

| Role | Hex(es) | Usage |
|---|---|---|
| Mown campus lawn | `#79a548`, `#6f9443`, `#6e9a3e` | Quads, rolling hills, grass base texture |
| Woodland understory | `#5f7f3a` | Forested campus perimeter & estate groves |
| Athletic pitch / track | `#5f9d48`, `#3b73b9`, `#3f6b8f` | President's Stadium field, track, courts |
| Quad pavers | `#7c7269` (grout `#524a44`) | Variegated square architectural concrete pavers |
| Asphalt | `#3d3f42`, `#55585c` | Campus loop roads and parking lots |
| Water / ponds | `#4d7894` | Campus ponds & fountain basins |

### School Accents (sparingly on props, signage, banners — never full walls)

| Role | Hex | Usage |
|---|---|---|
| NYIT Blue | `#2E5B9A` (deep `#1B3A63`, cobalt `#1D3C8F`) | Quad fountain, banners, Riland accent tile, avatar/UI |
| NYIT Gold | `#D4A838` | Plaques, emblems, highlight trim |

### Sky & Atmosphere (Selected Keyframes)

| Keyframe (Hour) | Zenith | Mid Sky | Horizon | Horizon (Sun) | Hemi Intensity |
|---|---|---|---|---|---|
| Night (`0.0`) | `#081329` | `#102142` | `#1a3159` | `#203a66` | `0.62` |
| Blue Hour (`4.8`) | `#13264f` | `#254378` | `#4e6d9c` | `#8f7884` | `0.74` |
| Sunrise (`6.2`) | `#2e5fa0` | `#6b96c4` | `#e6b694` | `#ffbf7a` | `0.96` |
| Morning (`9.0`) | `#2b72cc` | `#6ca9e6` | `#c7e1f7` | `#f5ead6` | `1.28` |
| Noon (`12.5`) | `#2268c7` | `#5fa1e6` | `#c2dff7` | `#eef0ea` | `1.35` |
| Afternoon (`15.5`) | `#296dc4` | `#69a4e0` | `#c9e0f4` | `#f8e6c8` | `1.30` |
| Golden Hour (`18.0`) | `#275394` | `#6f8eb5` | `#e3ba92` | `#ffc373` | `1.12` |
| Sunset (`19.3`) | `#1c3266` | `#4e5a87` | `#cf836b` | `#ff944d` | `0.90` |
| Dusk (`20.8`) | `#0e1c3d` | `#1c325e` | `#374f7a` | `#6b5968` | `0.70` |

Default override presets: **Day = 2:30 PM (`14.5`)**, **Night = 10:30 PM (`22.5`)**.

---

## 4. Campus Landmarks

- **Academic Quad:** Anna Rubin Hall, Theobald Science Center, Harry Schure Hall, Salten Hall (library), plus the central quad fountain & plaza.
- **Core East:** Ferentinos Building, Student Activity Center (SAC), Recreation Hall.
- **Medical Quad (NYITCOM):** Riland Health Care Center, Serota Academic Center, Rockefeller Building, BRIIC (Biomedical Research, Innovation & Imaging Center).
- **Historic Estates & South:** de Seversky Mansion, Education Hall, Foley Hall, Gerry House, Sculpture Studio, Stables Cottage, and styled Gold Coast estate houses.
- **Athletics & Grounds:** President's Stadium, campus ponds, and surrounding North Shore woodlands.

---

## 5. Performance Budgets

Adaptive tiers defined in `src/lib/game/perf.ts`:

| Metric | Low | Medium | High |
|---|---|---|---|
| Max DPR | `0.75` | `1.0` | `1.75` |
| Real-time Shadows | Off | On (`1024×1024`) | On (`2048×2048`) |
| Grass Blade Ratio | `28%` | `62%` | `100%` |
| Car GLB Detail Dist | `38 m` | `55 m` | `75 m` |
| Tree Model Detail Dist | `75 m` | `100 m` | `125 m` |
| Pooled Night Lamp Lights | `1` | `2` | `3` |

### Rendering & GPU Rules
- **Single directional shadow caster** (sun by day, moon by night) + one hemisphere light + small pooled local lamp lights at night.
- **Shared material & texture caches** (`building-geom.ts`, `textures.ts`) so repeated finishes compile once and share GPU textures; `applyLookToMaterial` assigns deterministic `customProgramCacheKey` values to preserve program caching.
- **One procedural cloud texture** (`1024×512`, `NoColorSpace`, mipmaps disabled, linear filtering) sampled once per sky-dome pixel and disposed cleanly on unmount.
- **Single-pass ACES Filmic tone mapping** (`exposure: 1.05`) with no heavy post-processing stack (no bloom/chromatic aberration/screen-space paint overlays).
