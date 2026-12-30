import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch } from '../core/terrain.js';
import { synthElevation } from '../core/terrain.js';
import { analyzeLandforms, LANDFORM } from '../core/landforms.js';
import { computeShadowMask } from '../core/shadow-cast.js';
import { computeWindField, DEFAULT_WEATHER, THERMAL_COUPLING } from './wind-field.js';
import { resetColdPool } from './cold-pool.js';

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

test('night has two distinct shades: drainage bottoms darkest', () => {
  const f = computeWindField(plane, { sun: NIGHT_SUN, weather: { cloudCover: 0.05, windSpeedMs: 0 } });
  const lf = analyzeLandforms(plane);
  let loSum = 0, loN = 0, hiSum = 0, hiN = 0;
  for (let i = 0; i < lf.rsp.length; i++) {
    if (lf.rsp[i] < 0.25) { loSum += f.thermalDrive[i]; loN++; }
    else if (lf.rsp[i] >= 0.75) { hiSum += f.thermalDrive[i]; hiN++; }
  }
  assert.ok(loN > 0 && hiN > 0, 'patch spans bottom and upper slopes');
  const lo = loSum / loN, hi = hiSum / hiN;
  assert.ok(lo < -0.75, `drainage bottoms reach the darkest shade (got ${lo})`);
  assert.ok(lo < hi - 0.25, `bottoms ${lo} clearly darker than slopes ${hi}`);
});

test('night drains gradually into dawn across the twilight band', () => {
  const atAlt = (alt) => computeWindField(plane, {
    sun: {
      altitudeDeg: alt, azimuthDeg: 180,
      vector: [0, -Math.cos(alt * Math.PI / 180), Math.sin(alt * Math.PI / 180)],
    },
    weather: { cloudCover: 0.05, windSpeedMs: 0 },
  });
  // Sweep in 1° steps across the ±8° twilight band. A light switch would jump
  // the full range in a single degree; a gradual dawn spreads the warming over
  // many small steps, so no one degree may carry more than half the range.
  const alts = [];
  for (let a = -8; a <= 8; a++) alts.push(a);
  const means = alts.map((alt) => meanDrive(atAlt(alt)));
  for (let s = 1; s < means.length; s++) {
    assert.ok(means[s] >= means[s - 1], `dawn step ${s} never cools: ${means[s - 1]} -> ${means[s]}`);
  }
  const range = means[means.length - 1] - means[0];
  for (let s = 1; s < means.length; s++) {
    assert.ok(means[s] - means[s - 1] < 0.5 * range, `dawn step ${s} is not a light switch`);
  }
  assert.ok(means[0] < -0.5, 'band starts in full night drainage');
  assert.ok(means[means.length - 1] > -0.3, 'band ends in dawn shade, warmer than night');
});

test('light wind keeps thermals alive; storm wind washes them to the floor', () => {
  const MPH = 0.44704;
  const C = 16 * 32 + 16; // interior pixel: NONE class, unit synoptic exposure
  // Wind from the south blows upslope the north-rising plane; at the interior
  // pixel the northward (−vy) component is exactly thermal + wind push.
  const south = (s) => computeWindField(plane, {
    sun: SOUTH_SUN, weather: { cloudCover: 0.05, windSpeedMs: s, windFromDeg: 180 },
  });
  const T = -south(0).vy[C]; // thermal alone, full strength
  assert.ok(T > 0.3, `thermals exist in calm air (${T})`);
  // A 4 mph breeze is below the calm threshold: the thermal survives intact.
  const breeze = -south(4 * MPH).vy[C];
  assert.ok(Math.abs(breeze - (T + 4 * MPH)) < 1e-3,
    `breeze keeps the full thermal (${breeze} vs ${T + 4 * MPH})`);
  // A 9 mph prevailing breeze overtakes the thermals: the drive term is
  // trimmed toward (but never below) the coupling floor.
  const gale = -south(9 * MPH).vy[C];
  assert.ok(gale < T + 9 * MPH - 0.01 && gale > THERMAL_COUPLING.floor * T + 9 * MPH,
    `prevailing wind overtakes the thermal (${gale})`);
  // A 20 mph storm keeps only the coupling floor fraction of the thermal.
  const storm = -south(20 * MPH).vy[C];
  assert.ok(Math.abs(storm - (THERMAL_COUPLING.floor * T + 20 * MPH)) < 0.01,
    `storm washes thermals to the floor (${storm})`);
  // The scalar drive field is wind-independent.
  assert.deepEqual(south(0).thermalDrive, south(20 * MPH).thermalDrive);
});

test('night drainage reads as a wind: steep clear-night slopes drain briskly', () => {
  // A 30-degree plane rising north: full-drive katabatic drainage must move
  // air at meter-per-second scale (katMs), not the old 1.6 m/s nudge.
  const steep = makeTerrainPatch({
    bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
    width: 32, height: 32, metersPerPixel: 10,
    elevation: (() => {
      const e = new Float32Array(32 * 32);
      for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) e[y * 32 + x] = 100 + (31 - y) * 5.77;
      return e;
    })(),
  });
  const f = computeWindField(steep, { sun: NIGHT_SUN, weather: { cloudCover: 0, windSpeedMs: 0 } });
  assert.ok(meanRadial(f) < -0.7, `steep night drainage is brisk (${meanRadial(f)})`);
});

test('prevailing wind yields in the canyon: night drainage owns the draw', () => {
  // East-west valley with steep walls either side of a flat floor at y=24.
  // Under a 4 m/s prevailing south wind the drainage must still carry the
  // draw flow downslope at a real speed — not drag it across the canyon.
  const valley = makeTerrainPatch({
    bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
    width: 48, height: 48, metersPerPixel: 10,
    elevation: (() => {
      const e = new Float32Array(48 * 48);
      for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
        const d = Math.min(1, Math.abs(y - 24) / 12);
        e[y * 48 + x] = 100 + 70 * d * d - 1.0 * (x - 24);
      }
      return e;
    })(),
  });
  const lf = analyzeLandforms(valley);
  const f = computeWindField(valley, {
    sun: NIGHT_SUN, landforms: lf,
    weather: { windSpeedMs: 4, windFromDeg: 180, cloudCover: 0 },
  });
  let n = 0, sp = 0, radialDown = 0;
  for (let i = 0; i < lf.classes.length; i++) {
    if (lf.classes[i] !== LANDFORM.DRAW) continue;
    n++; sp += f.speed[i];
    const uphill = ((i / 48) | 0) < 24 ? -1 : 1; // north wall uphill = north
    if (f.vy[i] * uphill < 0) radialDown++;
  }
  assert.ok(n > 20, 'valley patch has draw pixels');
  assert.ok(sp / n > 0.3, `canyon flow keeps a real drainage speed (${sp / n})`);
  assert.ok(radialDown / n > 0.7, `drainage carries the draw flow downslope (${radialDown / n})`);
});

test('wind crossing a thermal barrier sheds swirl; flat ground stays smooth', () => {
  // North-south ridge (Gaussian crest along y): a west wind crosses it, so
  // the curved flanks must shed divergence-free eddies — local rotation in
  // the flow. The same wind over flat ground must stay perfectly smooth.
  const ridge = makeTerrainPatch({
    bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
    width: 48, height: 48, metersPerPixel: 10,
    elevation: (() => {
      const e = new Float32Array(48 * 48);
      for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
        const d = x - 24;
        e[y * 48 + x] = 100 + 30 * Math.exp(-(d * d) / 50);
      }
      return e;
    })(),
  });
  const flat = makeTerrainPatch({
    bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
    width: 48, height: 48, metersPerPixel: 10,
    elevation: new Float32Array(48 * 48).fill(100),
  });
  const weather = { windSpeedMs: 4, windFromDeg: 270, cloudCover: 0 };
  const curlAt = (f, x, y) => {
    const R = 2, w = 48;
    return Math.abs(
      (f.vy[y * w + x + R] - f.vy[y * w + x - R])
      - (f.vx[(y + R) * w + x] - f.vx[(y - R) * w + x]));
  };
  const fr = computeWindField(ridge, { sun: NIGHT_SUN, weather });
  const ff = computeWindField(flat, { sun: NIGHT_SUN, weather });
  let ridgeMax = 0;
  for (let y = 4; y < 44; y++) for (let x = 4; x < 44; x++) {
    ridgeMax = Math.max(ridgeMax, curlAt(fr, x, y));
  }
  let flatMax = 0;
  for (let y = 4; y < 44; y++) for (let x = 4; x < 44; x++) {
    flatMax = Math.max(flatMax, curlAt(ff, x, y));
  }
  assert.ok(ridgeMax > 0.005, `ridge crossing sheds swirl (${ridgeMax})`);
  assert.ok(flatMax < 1e-6, `flat ground stays smooth (${flatMax})`);
});

test('cold pool makes the wind lift brief: shear erodes bottom drainage, calm re-holds it', () => {
  // North-south valley with a flat floor (|x-24| <= 6) and a slight
  // along-valley gradient so the floor drains south. The transient: a fresh
  // pool drains at full strength; sustained shear erodes it so the drainage
  // weakens (the wind's brief lift); calm rebuilds it and re-holds the bottom.
  const valley = makeTerrainPatch({
    bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
    width: 48, height: 48, metersPerPixel: 10,
    elevation: (() => {
      const e = new Float32Array(48 * 48);
      for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
        const d = Math.max(0, Math.abs(x - 24) - 6) / 6;
        e[y * 48 + x] = 300 - 120 * Math.exp(-(d * d)) - 0.5 * y;
      }
      return e;
    })(),
  });
  const bottom = 24 * 48 + 24; // flat canyon floor, mid-canyon
  const calm = { windSpeedMs: 0, windFromDeg: 180, cloudCover: 0 };
  const shear = { windSpeedMs: 4, windFromDeg: 180, cloudCover: 0 };
  const drain = (f) => Math.hypot(f.vx[bottom], f.vy[bottom]);

  resetColdPool();
  const dFull = drain(computeWindField(valley, { sun: NIGHT_SUN, weather: calm, dtSec: 0 }));
  assert.ok(dFull > 0.2, `fresh pool drains the floor briskly (${dFull})`);

  computeWindField(valley, { sun: NIGHT_SUN, weather: shear, dtSec: 2 });
  const dHeld = drain(computeWindField(valley, { sun: NIGHT_SUN, weather: calm, dtSec: 0 }));
  assert.ok(dHeld < dFull * 0.8, `shear erodes the bottom drainage (${dHeld} vs ${dFull})`);

  const dRebuilt = drain(computeWindField(valley, { sun: NIGHT_SUN, weather: calm, dtSec: 4 }));
  assert.ok(dRebuilt > dHeld * 1.2, `calm re-holds the bottom (${dRebuilt} vs ${dHeld})`);
});

test('DEFAULT_WEATHER exposes the documented SI defaults', () => {
  assert.equal(DEFAULT_WEATHER.windSpeedMs, 3.0);
  assert.equal(DEFAULT_WEATHER.windFromDeg, 270);
  assert.equal(DEFAULT_WEATHER.cloudCover, 0.15);
  assert.equal(DEFAULT_WEATHER.precipMmHr, 0);
  assert.equal(DEFAULT_WEATHER.tempC, 12);
  assert.equal(DEFAULT_WEATHER.dewpointC, 5);
});