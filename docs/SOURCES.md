# Sources and licensing

| Source | Used for | Licence | Status |
|---|---|---|---|
| OpenStreetMap (API 0.6 extract, 2026-12-13) | Campus boundary, building footprints, roads, paths, parking, courts, woods, water | ODbL 1.0: credit "© OpenStreetMap contributors" | **Used.** Derived database: `public/world/campus.json` |
| USGS 3DEP (ImageServer exportImage, 2026-12-13) | Terrain elevation | Public domain | **Used** |
| NYIT public campus map (PDF) | Identifying which OSM building is Ferentinos, the quad buildings and shuttle stops | University copyright | Reference only. Not embedded and not stored in the project |
| Google Street View | Colours and materials by eye (red brick, yellow-painted curbs, green court windscreens, lawn chairs, flowering trees) | Google terms | Viewed only. No imagery saved, traced or embedded, and no geometry derived |
| Owner screenshots (`references/`) | Visual reference by eye | Third-party copyright | Not embedded |

## Campus map artwork

The NYIT campus map PDF was used only to identify buildings (see above). The in-game maps (the radar and the full-screen map) are drawn entirely from our own OSM-derived data, with our own colour coding and icons. No part of the university's map artwork, logo or lettering is embedded.

## ODbL obligations

`public/world/campus.json` is an adapted OSM database, so it is distributed under ODbL. Keep the OSM attribution visible: it appears in the pause menu's credits and on the overview map. If the game is published, offer the derived JSON (or the script plus the raw extract) under ODbL.

## Third-party 3D models (CC-BY-4.0)

| Model | Author | Used as | Changes |
|---|---|---|---|
| ["Aesthetic boy."](https://sketchfab.com/3d-models/aesthetic-boy-24440f2446f644e6b17858c05ec8260d) | leusPlay | Player character (`public/aesthetic_boy./`) | Scaled to 1.78 m. Walk, run and jump poses are driven in code; the file has no animations |
| ["Gravel Rally tree pack (27 trees, 3 seasons)"](https://sketchfab.com/3d-models/gravel-rally-tree-pack-27-trees-3-seasons-65da19fc1a4449a988f8dbaf2513ae59) | deni_spa | Trees and shrubs near the player | Spring set only, quantized into `public/models/trees-spring.glb` by `scripts/prepare_trees.mjs`. Fruit-tree leaves tinted pink or white for blossom |

| ["Bench"](https://sketchfab.com/3d-models/bench-48e8f27984694d3e8bbf536320d23728) (a picnic table) | Jamie McFarlane | Campus picnic tables (`models/bench-campus.glb`) | Re-pivoted |
| ["Bench_ Park - 4MB"](https://sketchfab.com/3d-models/bench--park-4mb-484c75845fb14ae4ba1ab42d18e3038b) | Mehdi Shahsavan | Street-side benches and the shuttle-stop bench (`models/bench-street.glb`) | Simplified to 4k triangles |
| ["002_ Gym Equipments_ Bicycle With Basket"](https://sketchfab.com/3d-models/002--gym-equipments--bicycle-with-basket-a2f9800d6c7a427e8425806602b9b24b) | Average3DmodelEnjoyer | The rideable bicycle (`models/bike.glb`) | Simplified to 15k triangles |
| ["Cartoon Sports Car"](https://sketchfab.com/3d-models/cartoon-sports-car-0fd87559642a41b7a7924876ad3e9399) | RCC Design | Parked car (`models/car-cartoon.glb`) | Ground plane removed |
| ["Ford Crown Victoria New York Taxi Yellow Cab"](https://sketchfab.com/3d-models/ford-crown-victoria-new-york-taxi-yellow-cab-46fe8a3fd613484f8fee73a18840dcf6) | Nieve5677 | Manhattan moving yellow cabs (`models/car-taxi.glb`) | Interior, badges/logos, wood/gauge/radio parts removed; simplified to ~10k triangles |

### Other licences

| Model | Author | Licence | Notes |
|---|---|---|---|
| ["Ford Ranger 2019 (BLUE)"](https://sketchfab.com/3d-models/ford-ranger-2019-blue-3f7e1abb70cd476e8dd6de506c2ef417) | TSB3DMODELS | **CC-BY-NC-4.0** | **Non-commercial only.** Remove before any commercial use (ads, paid release, sponsorship) |
| ["Generic Car"](https://sketchfab.com/3d-models/generic-car-7e477194e48343b7b7aa0179b1e23387) | assetfactory | Sketchfab Standard | Credit not required but given |
| ["Mercedes-Benz SLK 55 AMG (2012)"](https://sketchfab.com/3d-models/mercedes-benz-slk-55-amg-2012-03096be29f4d4e5ca3b7291207c002c8) | geyges | Sketchfab Standard | Interior and badge parts removed |
| ["Volkswagen Crafter"](https://sketchfab.com/3d-models/volkswagen-crafter-647fb3d619c645a4b8e62d80db7cab98) | geyges | Sketchfab Standard | Interior removed |
| ["Volkswagen Jetta GLI (2025)"](https://sketchfab.com/3d-models/volkswagen-jetta-gli-2025-4adbe6ffcf5246ddac95921cb39bd2bf) | geyges | Sketchfab Standard | Interior removed |
| ["Patch of Grass"](https://sketchfab.com/3d-models/patch-of-grass-74d524a8fb4246fe9aaac63bcd5dec58) | assetfactory | Sketchfab Standard | Grass patches on lawns out to the tree-model distance (`models/patch-grass.glb`, `models/patch-grass-lod.glb`). Soil removed; thinned from 9.4k to 400 / 120 blades (2.0k / 0.2k triangles) |

All cars are baked by `scripts/prepare_props.mjs`: interiors and badge/logo parts removed, simplified to roughly 4–27k triangles, textures shrunk to 512 px WebP.

The Sketchfab Standard licence allows use inside a product but not redistributing the model files on their own. The baked, simplified GLBs ship as part of the game. **The original source folders should not be served from `public/`**, where anyone can download them as is.

Vehicle makes and models are trademarks of their owners. Badge parts are stripped where the model has them as separate parts. Brand marks painted into a texture may remain.

CC-BY-4.0 requires credit wherever the game is shared. The credit is in the pause menu's Credits screen. The original `license.txt` files are kept next to each source model.

## Other in-game assets

Buildings, terrain, props and textures (canvas-generated) are generated in code. No other third-party models, textures, audio, logos or mascots are included.
