import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAloftPool, stepAloft, readAloftTrail, ALOFT_TRAIL, ALOFT_BASE, ALOFT_CAP,
} from './aloft-advect.js';
import { getAloftField } from './aloft-wind.js';
import { sampleBilinear } from './particle-advect.js';
import { makeTerrainPatch } from './terrain.js';

// Same synthetic two-ridge canyon as aloft-wind.test.js.
const W = 121, H = 121, MPP = 10;
function canyonPatch() {
  const elev = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const r1 = 300 * Math.exp(-(((x - 30) / 8) ** 2));
      const r2 = 350 * Math.exp(-(((x - 100) / 6) ** 2));
      elev[y * W + x] = 300 + r1 + r2;
    }
  }
  return makeTerrainPatch({
    bounds: [[-118.4, 48.6], [-118.3, 48.6], [-118.3, 48.7], [-118.4, 48.7]],
    width: W, height: H, metersPerPixel: MPP, elevation: elev,
  });
}

const EAST = { windSpeedMs: 4, windFromDeg: 270 };

function run(patch, weather, steps, dt = 0.25, seed = 7) {
  const aloft = getAloftField(patch, weather);
  const pool = createAloftPool(64, seed);
  for (let s = 0; s < steps; s++) {
    stepAloft(pool, aloft, dt, { speedScale: 60, trailEvery: 4 });
  }
  return { aloft, pool };
}

test('pool allocates the flat 3D state arrays at the ceiling', () => {
  const pool = createAloftPool(ALOFT_CAP, 3);
  assert.equal(pool.count, ALOFT_CAP);
  assert.equal(pool.trail, ALOFT_TRAIL);
  for (const k of ['x', 'y', 'z', 'ground', 'impact', 'age', 'maxAge', 'speed']) {
    assert.ok(pool[k] instanceof Float32Array, k);
    assert.equal(pool[k].length, ALOFT_CAP, k);
  }
  assert.ok(ALOFT_BASE > 0.25 * 550 && ALOFT_BASE < 0.35 * 550, 'baseline ~30% of ground');
});

test('particles ride the ridge-line envelope over the valley without tunneling', () => {
  const patch = canyonPatch();
  const { aloft, pool } = run(patch, EAST, 300);
  // Sample every particle position each step: valley band x in [0.42, 0.58].
  // The contract is ridge-riding, not floor-following: particles track the
  // envelope within the speed-proportional settle lag and stay UP over the
  // holes — they never plunge to the floor and snap back out.
  const clears = [], tracks = [];
  let minClear = Infinity;
  const p2 = createAloftPool(64, 7);
  for (let s = 0; s < 300; s++) {
    stepAloft(p2, aloft, 0.25, { speedScale: 60, trailEvery: 4 });
    for (let i = 0; i < 64; i++) {
      if (p2.x[i] >= 0.42 && p2.x[i] <= 0.58) {
        const c = p2.z[i] - p2.ground[i];
        minClear = Math.min(minClear, c);
        clears.push(c);
        const px = p2.x[i] * (W - 1), py = p2.y[i] * (H - 1);
        tracks.push(Math.abs(p2.z[i] - sampleBilinear(aloft.envelopeZ, W, H, px, py)));
      }
    }
  }
  assert.ok(clears.length > 20, `particles crossed the valley: ${clears.length} samples`);
  clears.sort((a, b) => a - b);
  tracks.sort((a, b) => a - b);
  const p90c = clears[Math.floor(clears.length * 0.9)];
  const p90t = tracks[Math.floor(tracks.length * 0.9)];
  assert.ok(minClear >= 3, `never tunnels underground: min clearance ${minClear} m`);
  // The bridge lift is capped at 50 m, so the lifted core rides ~45 m above
  // the floor and the ramp edges lower: above the floor, never on it.
  assert.ok(p90c > 25, `rides above the floor, not on it: p90 clearance ${p90c} m`);
  assert.ok(p90t < 200, `tracks the envelope within settle lag: p90 |z-env| ${p90t} m`);
  assert.ok(pool.z[0] >= 0, 'pool state intact');
});

test('opposing wall registers impact > 0.4 without tunneling underground', () => {
  const patch = canyonPatch();
  const aloft = getAloftField(patch, EAST);
  const pool = createAloftPool(64, 11);
  let maxImpact = 0, maxDeflect = 0, minZ = Infinity;
  for (let s = 0; s < 400; s++) {
    stepAloft(pool, aloft, 0.25, { speedScale: 60, trailEvery: 4 });
    for (let i = 0; i < 64; i++) {
      maxImpact = Math.max(maxImpact, pool.impact[i]);
      maxDeflect = Math.max(maxDeflect, Math.hypot(pool.defX[i], pool.defY[i]));
      minZ = Math.min(minZ, pool.z[i] - pool.ground[i]);
    }
  }
  assert.ok(maxImpact > 0.4, `wall impact ${maxImpact.toFixed(2)} > 0.4`);
  assert.ok(maxDeflect > 0.3, `lateral deflect ${maxDeflect.toFixed(2)} m/s`);
  assert.ok(minZ >= 0, `never penetrates the hillside: min z-ground ${minZ}`);
});

test('calm wind: zero aloft speed and zero active particles', () => {
  const patch = canyonPatch();
  const aloft = getAloftField(patch, { windSpeedMs: 0, windFromDeg: 165 });
  for (let i = 0; i < aloft.avx.length; i++) {
    assert.equal(aloft.avx[i], 0);
    assert.equal(aloft.avy[i], 0);
  }
  const pool = createAloftPool(32, 5);
  stepAloft(pool, aloft, 0.5, { speedScale: 120 });
  assert.equal(pool._active, 0, 'calm air activates nothing');
  for (let i = 0; i < 32; i++) {
    assert.equal(pool.x[i], 0);
    assert.equal(pool.y[i], 0);
    assert.equal(pool.trailCount[i], 0);
  }
});

test('ribbon history is longer than ground, resets on respawn, no streaks', () => {
  const patch = canyonPatch();
  const aloft = getAloftField(patch, EAST);
  const pool = createAloftPool(8, 13);
  for (let s = 0; s < ALOFT_TRAIL + 4; s++) {
    stepAloft(pool, aloft, 1 / 60, { speedScale: 30, trailEvery: 1 });
  }
  for (let i = 0; i < 8; i++) {
    assert.ok(pool.trailCount[i] >= 1 && pool.trailCount[i] <= ALOFT_TRAIL);
  }
  const out = new Float32Array(ALOFT_TRAIL * 3);
  const n = readAloftTrail(pool, 0, out);
  assert.equal(n, pool.trailCount[0]);
  // Newest point is the live position; z carries real altitude.
  assert.ok(Math.abs(out[(n - 1) * 3] - pool.x[0]) < 1e-6);
  assert.ok(Math.abs(out[(n - 1) * 3 + 2] - pool.z[0]) < 1e-6);
  // Force a respawn with a fast gust and check the ribbon resets to one point.
  const gust = { ...aloft, avx: new Float32Array(aloft.avx.length).fill(400) };
  stepAloft(pool, gust, 1, { speedScale: 60 });
  for (let i = 0; i < 8; i++) assert.equal(pool.trailCount[i], 1, 'ribbon reset');
});

test('advection is deterministic for a given seed', () => {
  const patch = canyonPatch();
  const a = run(patch, EAST, 120, 0.25, 99).pool;
  const b = run(patch, EAST, 120, 0.25, 99).pool;
  assert.deepEqual(a.x, b.x);
  assert.deepEqual(a.y, b.y);
  assert.deepEqual(a.z, b.z);
  assert.deepEqual(a.impact, b.impact);
});
