import assert from "node:assert/strict";
import test from "node:test";
import { createSkyState, DAY_HOUR, effectiveHour, formatClock, NIGHT_HOUR, shortestHourDelta, updateSkyState } from "./time-of-day.ts";

test("sun rises east, peaks south at noon, sets west", () => {
  const st = createSkyState();

  updateSkyState(6, st);
  assert.ok(st.sunDir.x > 0.7, `expected sun east at 6 AM, got x=${st.sunDir.x}`);

  updateSkyState(12, st);
  assert.ok(st.sunDir.y > 0.7, `expected sun high at noon, got y=${st.sunDir.y}`);
  assert.ok(st.sunDir.z > 0.3, `expected sun south (+Z) at noon, got z=${st.sunDir.z}`);
  assert.equal(st.isMoonKey, false);

  updateSkyState(18, st);
  assert.ok(st.sunDir.x < -0.7, `expected sun west at 6 PM, got x=${st.sunDir.x}`);
});

test("moon rises at night and takes over directional light", () => {
  const st = createSkyState();
  updateSkyState(NIGHT_HOUR, st);
  assert.ok(st.sunElev < 0, "sun should be below horizon at night");
  assert.ok(st.moonElev > 0.2, `moon should be above horizon at night, got y=${st.moonElev}`);
  assert.ok(st.night > 0.9, "night factor should be near 1");
  assert.equal(st.isMoonKey, true);
});

test("effectiveHour respects auto, day, and night modes", () => {
  const d = new Date(2026, 4, 1, 9, 30, 0);
  assert.ok(Math.abs(effectiveHour("auto", d) - 9.5) < 1e-6);
  assert.equal(effectiveHour("day", d), DAY_HOUR);
  assert.equal(effectiveHour("night", d), NIGHT_HOUR);
});

test("shortestHourDelta wraps cleanly across midnight", () => {
  assert.equal(shortestHourDelta(23, 1), 2);
  assert.equal(shortestHourDelta(1, 23), -2);
  assert.equal(shortestHourDelta(14, 22), 8);
});

test("formatClock produces readable 12-hour labels", () => {
  assert.equal(formatClock(0), "12:00 AM");
  assert.equal(formatClock(12.5), "12:30 PM");
  assert.equal(formatClock(16.4834), "4:29 PM");
  assert.equal(formatClock(22.5), "10:30 PM");
});
