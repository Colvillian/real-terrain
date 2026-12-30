// src/core/particle-density.test.js — density-slider and speed-coupling
// behaviour: the 50%-shorter tail span, activeCount clamping/advection,
// trail re-anchoring on activation, and calm-vs-stormy speed alpha.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createParticlePool, stepParticles, readTrail, speedAlpha,
  TRAIL, SPEED_SOFT, SPEED_BRIGHT, SPEED_FLOOR,
} from './particle-advect.js';

function makeField(w, h, mpp, vx, vy = 0) {
  const n = w * h;
  return {
    width: w, height: h, metersPerPixel: mpp,
    vx: new Float32Array(n).fill(vx),
    vy: new Float32Array(n).fill(vy),
    speed: new Float32Array(n).fill(Math.hypot(vx, vy)),
    thermalDrive: new Float32Array(n).fill(0),
  };
}

test('tail span is ~50% of the old 6-point tail (12 recorded steps)', () => {
  const field = makeField(64, 64, 10, 1); // steady gentle east wind
  const pool = createParticlePool(1, 11);
  assert.equal(TRAIL, 3, 'ring depth cut from 6 to 3');
  // Default cadence 6: after 36 steps the ring holds the points recorded at
  // steps 24, 30 and 36 — a 12-step span, ~half the old 25-step tail
  // (6 points × cadence 5). Tight comma wisps, still bending through turns.
  for (let s = 0; s < 36; s++) {
    stepParticles(pool, field, 1 / 60, { speedScale: 1 });
  }
  const out = new Float32Array(TRAIL * 2);
  const n = readTrail(pool, 0, out);
  assert.equal(n, TRAIL);
  const stepDx = (1 / 60) / (10 * 63); // v·dt·speedScale / (mpp·(W-1))
  const span = out[(n - 1) * 2] - out[0];
  // Float32 storage rounds the accumulated positions; 1e-6 is well inside.
  assert.ok(Math.abs(span - 12 * stepDx) < 1e-6, `span ${span} ~ 12 steps`);
});

test('activeCount advects only the first N particles and clamps to the pool', () => {
  const field = makeField(64, 64, 10, 2);
  const pool = createParticlePool(100, 7);
  const xBefore = Array.from(pool.x);
  const ageBefore = Array.from(pool.age);
  stepParticles(pool, field, 0.5, { speedScale: 1, activeCount: 40 });
  for (let i = 0; i < 40; i++) {
    assert.ok(pool.x[i] !== xBefore[i], `active particle ${i} moved`);
  }
  for (let i = 40; i < 100; i++) {
    assert.equal(pool.x[i], xBefore[i], `inactive particle ${i} untouched`);
    assert.equal(pool.age[i], ageBefore[i]);
    assert.equal(pool.trailCount[i], 1, 'inactive trail not grown');
  }
  // Over-cap requests clamp to the pool size; zero freezes everything.
  stepParticles(pool, field, 0.5, { speedScale: 1, activeCount: 250 });
  assert.equal(pool._active, 100);
  stepParticles(pool, field, 0.5, { speedScale: 1, activeCount: 0 });
  const xFrozen = Array.from(pool.x);
  stepParticles(pool, field, 0.5, { speedScale: 1, activeCount: 0 });
  assert.deepEqual(Array.from(pool.x), xFrozen);
});

test('growing activeCount re-anchors freshly activated trails (no stale streaks)', () => {
  const field = makeField(64, 64, 10, 2);
  const pool = createParticlePool(100, 7);
  pool.age.fill(0);
  pool.maxAge.fill(1e3); // never recycle mid-test
  // Move one tenth of the pool while the rest stay parked.
  stepParticles(pool, field, 0.5, { speedScale: 1, activeCount: 10 });
  const parkedX = Array.from(pool.x); // positions of the dormant half
  const parkedY = Array.from(pool.y);
  // Now activate the full pool: newly active particles must re-anchor their
  // trail to their parked position instead of dragging a stale line.
  stepParticles(pool, field, 0.5, { speedScale: 1, activeCount: 100 });
  for (let i = 10; i < 100; i++) {
    assert.equal(pool.trailCount[i], 1, `particle ${i} re-anchored`);
    const slot = i * pool.trail + pool._head;
    assert.ok(Math.abs(pool.trailX[slot] - parkedX[i]) < 1e-6);
    assert.ok(Math.abs(pool.trailY[slot] - parkedY[i]) < 1e-6);
  }
});

test('speedAlpha: calm air soft, stormy ridges bold, monotonic between', () => {
  assert.equal(speedAlpha(0), SPEED_FLOOR);
  assert.equal(speedAlpha(SPEED_SOFT), SPEED_FLOOR);
  assert.equal(speedAlpha(SPEED_BRIGHT), 1);
  assert.equal(speedAlpha(20), 1, 'clamped above the bright threshold');
  const calm = speedAlpha(0.5);
  const mid = speedAlpha(4);
  const stormy = speedAlpha(8);
  assert.ok(calm < mid && mid < stormy, 'monotonic in wind speed');
  assert.ok(calm <= 0.45, `calm stays soft: ${calm}`);
  assert.ok(stormy >= 0.95, `stormy reads bold: ${stormy}`);
});
