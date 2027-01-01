// src/core/wind-shadow.test.js — barrier-wake geometry: a steep ridge walls
// off its lee, crests and windward faces stay exposed, and a 180 deg wind
// reversal flips which side is sheltered. Also the synoptic-shield chain:
// deep-wake lee air keeps under a quarter of the prevailing speed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch } from './terrain.js';
import { computeWindShadow } from './wind-shadow.js';
import { computeWindField } from './wind-field.js';

// 40x40 plane at 100 m with a +80 m ridge wall on rows 18-21. Wind from the
// south (180 deg) blows north: the wall's lee is everything north of it.
const patch = makeTerrainPatch({
  bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
  width: 40, height: 40, metersPerPixel: 10,
  elevation: (() => {
    const e = new Float32Array(40 * 40);
    for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) {
      e[y * 40 + x] = y >= 18 && y <= 21 ? 180 : 100;
    }
    return e;
  })(),
});
const mean = (a, rows) => {
  let s = 0;
  for (const y of rows) for (let x = 0; x < 40; x++) s += a[y * 40 + x];
  return s / (rows.length * 40);
};
const NIGHT = { altitudeDeg: -10, azimuthDeg: 0, vector: [0, -1, 0] };

test('ridge walls off its lee; crest and windward face stay exposed', () => {
  const ws = computeWindShadow(patch, 180);
  assert.ok(mean(ws, [2, 6, 10, 14, 16]) > 0.9, 'lee fully in the wake');
  assert.equal(mean(ws, [18, 19, 20, 21]), 0, 'crest band exempt');
  assert.equal(mean(ws, [24, 30, 36]), 0, 'windward face sees open sky');
});

test('deep-wake lee keeps under 25% of the synoptic speed', () => {
  const w = { windSpeedMs: 10, windFromDeg: 180, cloudCover: 0 };
  // Flat synthetic landforms: no class shelter, so the only attenuation is
  // the barrier wake itself.
  const n = 40 * 40;
  const lf = {
    slopeDeg: new Float32Array(n), aspectDeg: new Float32Array(n).fill(-1),
    rsp: new Float32Array(n).fill(1), tpiBroad: new Float32Array(n),
    classes: new Uint8Array(n),
  };
  const f = computeWindField(patch, { sun: NIGHT, weather: w, landforms: lf });
  const lee = mean(f.speed, [4, 8, 12, 16]);
  const wind = mean(f.speed, [28, 32, 36]);
  assert.ok(wind > 7, `windward face keeps most of the wind (${wind})`);
  assert.ok(lee < 0.25 * wind, `lee ${lee} vs windward ${wind}`);
});

test('180 deg reversal flips the sheltered side', () => {
  const ws = computeWindShadow(patch, 0); // from the north: lee is south now
  assert.ok(mean(ws, [24, 30, 36]) > 0.9, 'south side sheltered');
  assert.equal(mean(ws, [4, 10, 16]), 0, 'north side exposed');
  assert.equal(mean(ws, [18, 20, 21]), 0, 'crest still exempt');
});

test('shadow map is cached per rounded direction', () => {
  const a = computeWindShadow(patch, 180);
  assert.equal(computeWindShadow(patch, 180.2), a, 'same bucket reuses the map');
  assert.notEqual(computeWindShadow(patch, 181), a, 'new direction re-marches');
});

// A north–south barrier wall at x=20, rows 0-25: wind from 360 (= 0, due
// north) marches due north, so the pixel at (20, 30) must see the wall — not
// the flat column beside it (the old raw-angle march drifted one column west).
const colPatch = makeTerrainPatch({
  bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
  width: 40, height: 40, metersPerPixel: 10,
  elevation: (() => {
    const e = new Float32Array(40 * 40);
    for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) e[y * 40 + x] = x === 20 && y <= 25 ? 180 : 100;
    return e;
  })(),
});

test('wrapped angles share one cached march (360≡0, −90≡270)', () => {
  const a = computeWindShadow(patch, 0);
  assert.equal(computeWindShadow(patch, 360), a, '360 reuses the 0 map');
  assert.equal(computeWindShadow(patch, -90), computeWindShadow(patch, 270), '−90 reuses the 270 map');
});

test('axis wind marches straight: 360 does not drift a column west', () => {
  const ws = computeWindShadow(colPatch, 360);
  assert.ok(ws[30 * 40 + 20] > 0.9, 'pixel in front of the column sees the barrier');
  assert.equal(ws[30 * 40 + 19], 0, 'neighbouring flat column stays exposed');
});