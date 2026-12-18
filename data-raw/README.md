# Raw source data (not served)

| File | Source | Retrieved | License |
|---|---|---|---|
| `osm/campus-bbox.osm.json` | OpenStreetMap API 0.6 `map.json?bbox=-73.6185,40.7980,-73.5935,40.8180` | 2026-12-13 | ODbL 1.0, © OpenStreetMap contributors |
| `dem/3dep-utm18n-257.tif` | USGS 3DEP ImageServer `exportImage`, 257×257 float32, EPSG:32618, bbox = campus way 595698508 + 60 m | 2026-12-13 | Public domain (USGS) |

Regenerate `public/world/campus.json` with `python3 scripts/prepare_geodata.py`.
The derived file is an adapted OSM database extract: keep the ODbL attribution in the game credits.
