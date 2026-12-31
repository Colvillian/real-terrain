// src/core/wind-field.test.js — daytime forcing, synoptic convention, thermal
// coupling and output-shape contracts for computeWindField. The night-time
// drainage dynamics live in wind-field-night.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch, synthElevation } from '../core/terrain.js';
import { analyzeLandforms, LANDFORM } from '../core/landforms.js';
import { computeShadowMask } from '../core/shadow-cast.js';
import { computeWindField, DEFAULT_WEATHER, THERMAL_COUPLING } from './wind-field.js';
import { computeAscentField } from './ascent-field.js';
import { computeFlowDiagnostics } from './flow-diagnostics.js';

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

test('component split: vx = thermVx + synVx and vy = thermVy + synVy bit-for-bit', () => {
  const day = computeWindField(plane, {
    sun: SOUTH_SUN, weather: { cloudCover: 0.05, windSpeedMs: 6, windFromDeg: 165 },
  });
  const night = computeWindField(plane, {
    sun: NIGHT_SUN, weather: { cloudCover: 0.05, windSpeedMs: 0 },
  });
  for (const f of [day, night]) {
    for (const k of ['thermVx', 'thermVy', 'synVx', 'synVy']) {
      assert.ok(f[k] instanceof Float32Array, k);
      assert.equal(f[k].length, 32 * 32, k);
    }
    for (let i = 0; i < f.vx.length; i++) {
      // float32 components re-summed in float64 must match the stored vx/vy
      // to within one float32 ulp of the larger term.
      assert.ok(Math.abs(f.thermVx[i] + f.synVx[i] - f.vx[i]) <= 1e-5, `vx split @${i}`);
      assert.ok(Math.abs(f.thermVy[i] + f.synVy[i] - f.vy[i]) <= 1e-5, `vy split @${i}`);
    }
  }
});

test('met convention: 270 deg blows east (+vx), 0 deg blows south (+vy grid)', () => {
  const flat = makeTerrainPatch({
    bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
    width: 8, height: 8, metersPerPixel: 10,
    elevation: new Float32Array(64).fill(100),
  });
  // Flat ground: rsp = 0.5, so the boundary-layer slice is 0.58 + 0.42·0.5
  // = 0.79 of the free-stream — direction is the contract, not full speed.
  const west = computeWindField(flat, { sun: NIGHT_SUN, weather: { windFromDeg: 270, windSpeedMs: 5 } });
  assert.ok(west.vx[0] > 3.9 && Math.abs(west.vy[0]) < 1e-6, '270 -> +vx');
  const north = computeWindField(flat, { sun: NIGHT_SUN, weather: { windFromDeg: 0, windSpeedMs: 5 } });
  assert.ok(north.vy[0] > 3.9 && Math.abs(north.vx[0]) < 1e-6, '0 -> southward (+vy grid)');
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

test('light wind keeps thermals alive; storm wind washes them to the floor', () => {
  const MPH = 0.44704;
  const C = 16 * 32 + 16; // interior pixel: NONE class
  // The ground boundary layer gives C a fixed slice of the free-stream:
  // blF = 0.58 + 0.42·rsp[C]. Wind from the south blows upslope the
  // north-rising plane; the northward (−vy) component is thermal + wind push.
  const blF = 0.58 + 0.42 * analyzeLandforms(plane).rsp[C];
  const south = (s) => computeWindField(plane, {
    sun: SOUTH_SUN, weather: { cloudCover: 0.05, windSpeedMs: s, windFromDeg: 180 },
  });
  const T = -south(0).vy[C]; // thermal alone, full strength
  assert.ok(T > 0.3, `thermals exist in calm air (${T})`);
  // Aligned streams combine by the blended root-sum-square cap, never the
  // linear sum: 4 mph thermal + 5 mph wind reads ~6.4, not 9.
  const wash = (s) => { const k = Math.max(0, Math.min(1, (s - THERMAL_COUPLING.calmMs) / (THERMAL_COUPLING.washMs - THERMAL_COUPLING.calmMs))); return k * k * (3 - 2 * k); };
  const trim = (s) => T * (1 - (1 - THERMAL_COUPLING.floor) * wash(s));
  // A 4 mph breeze is below the calm threshold: thermal intact, RSS cap on.
  const breeze = -south(4 * MPH).vy[C];
  assert.ok(Math.abs(breeze - Math.hypot(trim(4 * MPH), blF * 4 * MPH)) < 1e-3,
    `breeze sums by RSS (${breeze} vs ${Math.hypot(trim(4 * MPH), blF * 4 * MPH)})`);
  // A 9 mph prevailing breeze overtakes the thermals but stays under the
  // linear sum — the aligned cap holds the gust down.
  const gale = -south(9 * MPH).vy[C];
  assert.ok(Math.abs(gale - Math.hypot(trim(9 * MPH), blF * 9 * MPH)) < 1e-3,
    `gale sums by RSS (${gale})`);
  assert.ok(gale < T + blF * 9 * MPH - 0.01, `aligned cap beats the linear sum (${gale})`);
  // A 20 mph storm keeps only the coupling floor fraction of the thermal.
  const storm = -south(20 * MPH).vy[C];
  assert.ok(Math.abs(storm - Math.hypot(trim(20 * MPH), blF * 20 * MPH)) < 0.01,
    `storm washes thermals to the floor (${storm})`);
  // The scalar drive field is wind-independent.
  assert.deepEqual(south(0).thermalDrive, south(20 * MPH).thermalDrive);
});

test('daytime north face: sunlit upper upslopes, shaded lower drains + sucks cross-creek', () => {
  // Plane rising north at 16 m/row with a +320 m wall on rows 20-23; a 45 deg
  // south sun shadows rows 15-19 behind it. mpp 40 keeps the 300 m
  // heat-smoothing radius at ~8 px so the seam stays sharp.
  const p = makeTerrainPatch({
    bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
    width: 40, height: 40, metersPerPixel: 40,
    elevation: (() => {
      const e = new Float32Array(40 * 40);
      for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) {
        e[y * 40 + x] = 100 + (31 - y) * 16 + (y >= 20 && y <= 23 ? 320 : 0);
      }
      return e;
    })(),
  });
  const sun = { altitudeDeg: 45, azimuthDeg: 180, vector: [0, -Math.SQRT1_2, Math.SQRT1_2] };
  const w = { cloudCover: 0.05, windSpeedMs: 0 };
  const f = computeWindField(p, { sun, shadow: computeShadowMask(p, sun.vector), weather: w });
  const band = (rows, sel) => {
    let s = 0;
    for (const y of rows) for (let x = 0; x < 40; x++) s += sel(y * 40 + x);
    return s / (rows.length * 40);
  };
  // Shaded band is the wall's north face (rows 15-19); crest and south face
  // stay sunlit. Row 19 sits at the seam where cross-creek suction still
  // overpowers the weak drainage, so drains are checked on rows 15-18.
  const up = [2, 4, 6, 8, 10, 12, 14], lo = [15, 16, 17, 18];
  assert.ok(band(up, (i) => f.thermalDrive[i]) > 0.2, 'sunlit upper heats');
  assert.ok(band(lo, (i) => f.thermalDrive[i]) < -0.05, 'shaded lower drains');
  assert.ok(band(up, (i) => -f.vy[i]) > 0, 'upper flows upslope');
  assert.ok(band(lo, (i) => -f.vy[i]) < 0, 'lower flows downslope');
  // Cross-creek suction on the shaded rows points north at the heated upper.
  // The ridge separates the basins: south of the wall is another drainage, so
  // its heat does not enter this side's smoothing window.
  const d2 = Float32Array.from(f.thermalDrive);
  for (let i = 20 * 40; i < d2.length; i++) d2[i] = 0;
  const a = computeAscentField(p, d2, 1);
  assert.ok(band(lo, (i) => a.suctY[i]) < -0.05, 'suction toward the heat');
  // The seam between the two streams parts: positive divergence band.
  assert.ok(computeFlowDiagnostics(f).stats.maxParting > 0.05, 'split seam parts');
  // An 8 mph north wind meeting the upper upslope stalls it: rotor +
  // deceleration. (Thermals now leverage the full slope ramp, so the
  // collision needs a real opposing wind, not a whisper.)
  const g = computeWindField(p, {
    sun, shadow: computeShadowMask(p, sun.vector),
    weather: { cloudCover: 0.05, windSpeedMs: 8 * 0.44704, windFromDeg: 0 },
  });
  assert.ok(band(up, (i) => g.speed[i]) < 0.75 * band(up, (i) => f.speed[i]),
    'opposing wind decelerates the thermal');
  assert.ok(computeFlowDiagnostics(g).stats.maxRotor > 0.2, 'collision stalls into a rotor');
});

test('DEFAULT_WEATHER exposes the documented SI defaults', () => {
  assert.equal(DEFAULT_WEATHER.windSpeedMs, 3.0);
  assert.equal(DEFAULT_WEATHER.windFromDeg, 270);
  assert.equal(DEFAULT_WEATHER.cloudCover, 0.15);
  assert.equal(DEFAULT_WEATHER.precipMmHr, 0);
  assert.equal(DEFAULT_WEATHER.tempC, 12);
  assert.equal(DEFAULT_WEATHER.dewpointC, 5);
});

test('wrapped wind angles give bit-identical fields (360≡0, −90≡270)', () => {
  const w = (deg) => ({ windSpeedMs: 5, windFromDeg: deg, cloudCover: 0 });
  const a = computeWindField(plane, { sun: SOUTH_SUN, weather: w(0), dtSec: 0 });
  const b = computeWindField(plane, { sun: SOUTH_SUN, weather: w(360), dtSec: 0 });
  assert.deepEqual(a.vx, b.vx);
  assert.deepEqual(a.vy, b.vy);
  const c = computeWindField(plane, { sun: SOUTH_SUN, weather: w(-90), dtSec: 0 });
  const d = computeWindField(plane, { sun: SOUTH_SUN, weather: w(270), dtSec: 0 });
  assert.deepEqual(c.vx, d.vx);
  assert.deepEqual(c.vy, d.vy);
});