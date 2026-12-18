# Raw source data (not served)

| File | Source | Retrieved | License |
|---|---|---|---|
| `osm/campus-bbox.osm.json` | OpenStreetMap API 0.6 `map.json?bbox=-73.6185,40.7980,-73.5935,40.8180` | 2026-12-13 | ODbL 1.0, © OpenStreetMap contributors |
| `dem/3dep-utm18n-257.tif` | USGS 3DEP ImageServer `exportImage`, 257×257 float32, EPSG:32618, bbox = campus way 595698508 + 60 m | 2026-12-13 | Public domain (USGS) |
| `osm/manhattan-bbox.osm.json` | OpenStreetMap API 0.6 `map.json` (4×3 tiled, merged), bbox `-73.9900,40.7652,-73.9748,40.7740` (NYIT Manhattan / Columbus Circle / Lincoln Center / Central Park SW) | 2026-12-18 | ODbL 1.0, © OpenStreetMap contributors |
| `dem/manhattan-3dep-257.tif` | USGS 3DEP ImageServer `exportImage`, 257×257 float32, EPSG:32618, matching Manhattan bbox | 2026-12-18 | Public domain (USGS) |

Regenerate `public/world/campus.json` with `python3 scripts/prepare_geodata.py`, and `public/world/manhattan.json` with `python3 scripts/prepare_manhattan.py`.
The derived file is an adapted OSM database extract: keep the ODbL attribution in the game credits.
