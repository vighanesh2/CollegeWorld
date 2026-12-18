import { test } from "node:test";
import assert from "node:assert/strict";
import { enuToScene, sceneToEnu, utmToScene } from "./coordinates.ts";

test("east maps to +X, north maps to -Z, up maps to +Y", () => {
  assert.deepEqual(enuToScene(10, 0, 0), [10, 0, 0]);
  assert.deepEqual(enuToScene(0, 10, 0), [0, 0, -10]);
  assert.deepEqual(enuToScene(0, 0, 5), [0, 5, 0]);
});

test("scene and ENU conversions round-trip", () => {
  const enu = sceneToEnu(enuToScene(12.5, -40, 3));
  assert.deepEqual(enu, { east: 12.5, north: -40, up: 3 });
});

test("UTM coordinates are relative to the origin", () => {
  const origin = { easting: 620000, northing: 4515000 };
  assert.deepEqual(utmToScene(620100, 4515050, origin, 2), [100, 2, -50]);
});
