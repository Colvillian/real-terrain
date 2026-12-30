import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch } from '../core/terrain.js';
import { synthElevation } from '../core/terrain.js';
import { analyzeLandforms, LANDFORM } from '../core/landforms.js';
import { computeShadowMask } from '../core/shadow-cast.js';
import { computeWindField, DEFAULT_WEATHER } from './wind-field.js';

// A plane rising to the NORTH: uphill = north, surface faces the southern sun.
// Elevation 2 m per pixel row (y grows south), mpp = 10.
const plane = makeTerrainPatch({
  bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
  width: 32, height: 32, metersPerPixel: 10,
  elevation: (() => {
    const e = new Float32Array(32 * 32);
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) e[y * 32 + x] = 100 + (31 - y) * 2;
    return e;
  })(),
});

// Sun high in the South (az 180, alt 60): lights the north-rising plane.
const SOUTH_SUN = {
  altitudeDeg: 60, azimuthDeg: 180,
  vector: [0, -Math.cos(Math.PI / 3), Math.sin(Math.PI / 3)],
};
const NIGHT_SUN = { altitudeDeg: -10, azimuthDeg: 0, vector: [0, -1, 0] };

function meanDrive(field) {
  let s = 0;
  for (let i = 0; i < field.thermalDrive.length; i++) s += field.thermalDrive[i];
  return s / field.thermalDrive.length;
}

// Radial component of flow along the uphill direction (north = grid (0,-1)).
function meanRadial(field) {
  let s = 0;
  for (let i = 0; i < field.vx.length; i++) s += -field.vy[i];
  return s / field.vx.length;
}

test('output shape, lengths, and stats are documented and finite', () => {
  const f = computeWindField(plane, { sun: SOUTH_SUN, weather: {} });
  assert.equal(f.width, 32);
  assert.equal(f.height, 32);
  assert.equal(f.metersPerPixel, 10);
  for (const k of ['vx', 'vy', 'speed', 'thermalDrive']) {
    assert.ok(f[k] instanceof Float32Array, k);
    assert.equal(f[k].length, 32 * 32, k);
  }
  const { meanSpeedMs, maxSpeedMs, upslopePct, downslopePct, computeMs } = f.stats;
  assert.ok(meanSpeedMs >= 0 && maxSpeedMs >= meanSpeedMs);
  assert.ok(upslopePct >= 0 && upslopePct <= 100);
  assert.ok(downslopePct >= 0 && downslopePct <= 100);
  assert.ok(computeMs >= 0);
  assert.ok(Number.isFinite(meanSpeedMs) && Number.isFinite(maxSpeedMs));
});

test('met convention: 270 deg blows east (+vx), 0 deg blows south (+vy grid)', () => {
  const flat = makeTerrainPatch({
    bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
    width: 8, height: 8, metersPerPixel: 10,
    elevation: new Float32Array(64).fill(100),
  });
  const west = computeWindField(flat, { sun: NIGHT_SUN, weather: { windFromDeg: 270, windSpeedMs: 5 } });
  assert.ok(west.vx[0] > 4.9 && Math.abs(west.vy[0]) < 1e-6, '270 -> +vx');
  const north = computeWindField(flat, { sun: NIGHT_SUN, weather: { windFromDeg: 0, windSpeedMs: 5 } });
  assert.ok(north.vy[0] > 4.9 && Math.abs(north.vx[0]) < 1e-6, '0 -> southward (+vy grid)');
});

test('daytime sunlit slopes drive upslope; clear nights drain downslope', () => {
  const day = computeWindField(plane, { sun: SOUTH_SUN, weather: { cloudCover: 0.05, windSpeedMs: 0 } });
  assert.ok(meanDrive(day) > 0.3, `day drive ${meanDrive(day)}`);
  assert.ok(meanRadial(day) > 0, 'daytime flow has an upslope component');

  const night = computeWindField(plane, { sun: NIGHT_SUN, weather: { cloudCover: 0.05, windSpeedMs: 0 } });
  assert.ok(meanDrive(night) < -0.5, `night drive ${meanDrive(night)}`);
  assert.ok(meanRadial(night) < 0, 'clear-night flow drains downslope');
});

test('overcast traps night IR (weaker katabatic) and suppresses daytime heating', () => {
  const nightClear = computeWindField(plane, { sun: NIGHT_SUN, weather: { cloudCover: 0, windSpeedMs: 0 } });
  const nightOver = computeWindField(plane, { sun: NIGHT_SUN, weather: { cloudCover: 1, windSpeedMs: 0 } });
  assert.ok(meanDrive(nightOver) > meanDrive(nightClear), 'overcast night drainage weaker');

  const dayClear = computeWindField(plane, { sun: SOUTH_SUN, weather: { cloudCover: 0, windSpeedMs: 0 } });
  const dayOver = computeWindField(plane, { sun: SOUTH_SUN, weather: { cloudCover: 1, windSpeedMs: 0 } });
  assert.ok(meanDrive(dayOver) < meanDrive(dayClear), 'overcast daytime heating suppressed');
});

test('rain downdraft flips midday upslope to negative drive', () => {
  const dry = computeWindField(plane, { sun: SOUTH_SUN, weather: { cloudCover: 0.05, windSpeedMs: 0 } });
  const wet = computeWindField(plane, { sun: SOUTH_SUN, weather: { cloudCover: 0.05, windSpeedMs: 0, precipMmHr: 5 } });
  assert.ok(meanDrive(dry) > 0.3);
  assert.ok(meanDrive(wet) < -0.3, `rain drive ${meanDrive(wet)}`);
  assert.ok(meanRadial(wet) < 0, 'rain flow drains downslope');
});

test('valley fog lid damps bottom-quarter (rsp < 0.25) upslope, ridges stay active', () => {
  const fog = { tempC: 12, dewpointC: 10.5, windSpeedMs: 2, cloudCover: 0.05 };
  const clear = { tempC: 12, dewpointC: 5, windSpeedMs: 2, cloudCover: 0.05 };
  const fFog = computeWindField(plane, { sun: SOUTH_SUN, weather: fog });
  const fClear = computeWindField(plane, { sun: SOUTH_SUN, weather: clear });
  const lf = analyzeLandforms(plane);
  let lowFog = 0, lowClear = 0, lowN = 0, hiFog = 0, hiClear = 0, hiN = 0;
  for (let i = 0; i < lf.rsp.length; i++) {
    if (lf.rsp[i] < 0.25) { lowFog += fFog.thermalDrive[i]; lowClear += fClear.thermalDrive[i]; lowN++; }
    else { hiFog += fFog.thermalDrive[i]; hiClear += fClear.thermalDrive[i]; hiN++; }
  }
  assert.ok(lowN > 0 && hiN > 0, 'patch spans both rsp regimes');
  assert.ok(lowFog / lowN < 0.5 * (lowClear / lowN), 'valley bottom damped');
  assert.ok(Math.abs(hiFog / hiN - hiClear / hiN) < 1e-6, 'upper slopes heat normally');
});

test('ridge exposure beats draw shelter under synoptic wind', () => {
  const patch = makeTerrainPatch({
    bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
    width: 48, height: 48, metersPerPixel: 10,
    elevation: synthElevation(48, 48, 7),
  });
  const lf = analyzeLandforms(patch);
  const field = computeWindField(patch, {
    sun: NIGHT_SUN, // isolate the synoptic term from thermal drive
    landforms: lf,
    weather: { windSpeedMs: 10, windFromDeg: 270, cloudCover: 0 },
  });
  let ridge = 0, ridgeN = 0, draw = 0, drawN = 0;
  for (let i = 0; i < lf.classes.length; i++) {
    if (lf.classes[i] === LANDFORM.RIDGE) { ridge += field.speed[i]; ridgeN++; }
    else if (lf.classes[i] === LANDFORM.DRAW) { draw += field.speed[i]; drawN++; }
  }
  assert.ok(ridgeN > 0 && drawN > 0, 'patch has both ridges and draws');
  assert.ok(ridge / ridgeN > draw / drawN, 'exposed ridges faster than sheltered draws');
});

test('precomputed shadow/landforms are reused and match lazy computation', () => {
  const sun = SOUTH_SUN;
  const shadow = computeShadowMask(plane, sun.vector);
  const lf = analyzeLandforms(plane);
  const a = computeWindField(plane, { sun, shadow, landforms: lf, weather: { cloudCover: 0.3 } });
  const b = computeWindField(plane, { sun, weather: { cloudCover: 0.3 } });
  assert.deepEqual(a.vx, b.vx);
  assert.deepEqual(a.vy, b.vy);
  assert.deepEqual(a.thermalDrive, b.thermalDrive);
});

test('night drainage pools in valley bottoms instead of flat-plating', () => {
  const f = computeWindField(plane, { sun: NIGHT_SUN, weather: { cloudCover: 0.05, windSpeedMs: 0 } });
  const lf = analyzeLandforms(plane);
  let lowSum = 0, lowN = 0, hiSum = 0, hiN = 0;
  const distinct = new Set();
  for (let i = 0; i < lf.rsp.length; i++) {
    distinct.add(f.thermalDrive[i].toFixed(3));
    if (lf.rsp[i] < 0.5) { lowSum += f.thermalDrive[i]; lowN++; }
    else { hiSum += f.thermalDrive[i]; hiN++; }
  }
  assert.ok(lowN > 0 && hiN > 0, 'patch spans both pooling regimes');
  assert.ok(lowSum / lowN < hiSum / hiN, 'valley bottoms drain harder than ridges');
  assert.ok(distinct.size > 8, `night field gradients (got ${distinct.size} distinct drives)`);
});

test('DEFAULT_WEATHER exposes the documented SI defaults', () => {
  assert.equal(DEFAULT_WEATHER.windSpeedMs, 3.0);
  assert.equal(DEFAULT_WEATHER.windFromDeg, 270);
  assert.equal(DEFAULT_WEATHER.cloudCover, 0.15);
  assert.equal(DEFAULT_WEATHER.precipMmHr, 0);
  assert.equal(DEFAULT_WEATHER.tempC, 12);
  assert.equal(DEFAULT_WEATHER.dewpointC, 5);
});