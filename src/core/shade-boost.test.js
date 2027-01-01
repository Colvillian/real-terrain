// src/core/shade-boost.test.js — ?shadeBoost knob contracts: the daytime
// shaded drive scales linearly, full night is untouched, default (1) is
// bit-identical, the field carries the value, and the proximity calm gate
// eases so slow shaded-edge particles still flare.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch } from './terrain.js';
import { computeWindField } from './wind-field.js';
import { createParticlePool } from './particle-advect.js';
import { createProximitySensor, senseProximity, MIN_SPEED } from './particle-proximity.js';

// Cliff plane: north lowland (rows 0-15) at 100 m, a 100 m cliff at row 16,
// plateau (rows 16-31) at 200 m. A 45 deg southern sun casts the cliff shadow
// north across the lowland, so rows ~6-15 sit in shade (SHADED_DAY branch)
// while rows 0-5 and the plateau stay sunlit — a clean sun-vs-shade edge.
const ridge = makeTerrainPatch({
  bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
  width: 32, height: 32, metersPerPixel: 10,
  elevation: (() => {
    const e = new Float32Array(32 * 32);
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++)
      e[y * 32 + x] = y < 16 ? 100 : 200;
    return e;
  })(),
});
const C = Math.SQRT1_2; // cos/sin 45 deg
const DAY_SUN = { altitudeDeg: 45, azimuthDeg: 180, vector: [0, -C, C] };
const NIGHT_SUN = { altitudeDeg: -10, azimuthDeg: 0, vector: [0, -1, 0] };
const WEATHER = { cloudCover: 0, windSpeedMs: 0 };

test('default (no param / shadeBoost 1) is bit-identical', () => {
  const a = computeWindField(ridge, { sun: DAY_SUN, weather: WEATHER });
  const b = computeWindField(ridge, { sun: DAY_SUN, weather: WEATHER, shadeBoost: 1 });
  assert.equal(a.shadeBoost, 1);
  assert.equal(b.shadeBoost, 1);
  assert.deepEqual(a.thermalDrive, b.thermalDrive);
});

test('daytime: shaded drive scales by shadeBoost, sunlit untouched', () => {
  const base = computeWindField(ridge, { sun: DAY_SUN, weather: WEATHER });
  const up = computeWindField(ridge, { sun: DAY_SUN, weather: WEATHER, shadeBoost: 2 });
  assert.equal(up.shadeBoost, 2);
  let shaded = 0, lit = 0;
  for (let i = 0; i < base.thermalDrive.length; i++) {
    const d0 = base.thermalDrive[i], d1 = up.thermalDrive[i];
    if (d0 < 0) { shaded++; assert.ok(Math.abs(d1 - 2 * d0) < 1e-5, `shaded @${i}: ${d0} -> ${d1}`); }
    else if (d0 > 0) { lit++; assert.equal(d1, d0, `lit @${i}`); }
  }
  assert.ok(shaded > 100 && lit > 100, `need both sides: shaded=${shaded} lit=${lit}`);
});

test('night: shadeBoost has zero impact', () => {
  const a = computeWindField(ridge, { sun: NIGHT_SUN, weather: WEATHER });
  const b = computeWindField(ridge, { sun: NIGHT_SUN, weather: WEATHER, shadeBoost: 6 });
  assert.deepEqual(a.thermalDrive, b.thermalDrive);
});

test('proximity: calm gate eases so slow shaded-edge particles still flare', () => {
  const W = 65, H = 65, SPAN = 640;
  const field = {
    width: W, height: H, metersPerPixel: 10,
    vx: new Float32Array(W * H), vy: new Float32Array(W * H),
    thermalDrive: new Float32Array(W * H),
  };
  const run = (boost) => {
    const pool = createParticlePool(2, 7);
    const sensor = createProximitySensor(2);
    field.shadeBoost = boost;
    // Head-on pair, 30 m apart, 0.12 m/s each — below the default 0.2 gate.
    for (const [i, x, vx] of [[0, 0.5, 0.12], [1, 0.5 + 30 / SPAN, -0.12]]) {
      pool.x[i] = x; pool.y[i] = 0.5;
      pool.prevX[i] = x - (vx * 0.1) / SPAN; pool.prevY[i] = 0.5;
      pool.speed[i] = 0.12; pool.trailCount[i] = 3;
    }
    for (let s = 0; s < 4; s++) senseProximity(pool, field, 0.1, sensor, { activeCount: 2, radius: 90 });
    return pool.collide[0];
  };
  assert.equal(MIN_SPEED, 0.2);
  assert.equal(run(1), 0, 'slow pair stays dark at the default gate');
  assert.ok(run(2.5) > 0.3, 'eased gate (0.2/2.5 = 0.08) flares the slow pair');
});