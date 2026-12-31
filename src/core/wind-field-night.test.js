// src/core/wind-field-night.test.js — night-time drainage dynamics for
// computeWindField: cold-pool pooling, shade contrast, the dawn twilight
// band, steep-slope drainage speed, canyon shelter, barrier swirl and the
// cold-pool transient (shear erosion / calm rebuild). The daytime forcing and
// synoptic conventions live in wind-field.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch } from '../core/terrain.js';
import { analyzeLandforms, LANDFORM } from '../core/landforms.js';
import { computeWindField } from './wind-field.js';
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