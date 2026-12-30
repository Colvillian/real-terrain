import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticlePool, stepParticles } from './particle-advect.js';

function makeField(w, h, mpp, vx, vy = 0, drive = 0) {
  const n = w * h;
  return {
    width: w, height: h, metersPerPixel: mpp,
    vx: new Float32Array(n).fill(vx),
    vy: new Float32Array(n).fill(vy),
    speed: new Float32Array(n).fill(Math.hypot(vx, vy)),
    thermalDrive: new Float32Array(n).fill(drive),
  };
}

test('createParticlePool exposes flat typed arrays in normalized bounds', () => {
  const pool = createParticlePool(1500, 42);
  assert.equal(pool.count, 1500);
  for (const k of ['x', 'y', 'prevX', 'prevY', 'age', 'maxAge', 'thermal', 'speed']) {
    assert.ok(pool[k] instanceof Float32Array, k);
    assert.equal(pool[k].length, 1500, k);
  }
  for (let i = 0; i < 1500; i++) {
    assert.ok(pool.x[i] >= 0 && pool.x[i] <= 1);
    assert.ok(pool.y[i] >= 0 && pool.y[i] <= 1);
    assert.ok(pool.age[i] >= 0 && pool.age[i] < pool.maxAge[i]);
    assert.ok(pool.maxAge[i] >= 3 && pool.maxAge[i] <= 8);
  }
});

test('uniform wind advects particles east with prevX trail', () => {
  const field = makeField(101, 101, 10, 2); // 2 m/s east, mpp 10
  const pool = createParticlePool(10, 1);
  const x0 = pool.x[0];
  stepParticles(pool, field, 0.5, { speedScale: 1 });
  const expected = x0 + (2 * 0.5 * 1) / (10 * 100); // v·dt / (mpp·(W-1))
  assert.ok(Math.abs(pool.x[0] - expected) < 1e-6, `x ${pool.x[0]} ~ ${expected}`);
  assert.equal(pool.prevX[0], x0);
  assert.ok(pool.y[0] === pool.prevY[0], 'no north-south drift');
});

test('bilinear sampling reads the field at the particle position', () => {
  // Ramp field: vx equals the pixel x coordinate.
  const w = 101, h = 101;
  const field = makeField(w, h, 1, 0);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) field.vx[y * w + x] = x;
  field.thermalDrive.fill(0.7);
  const pool = createParticlePool(1, 1);
  pool.x[0] = 0.5; pool.y[0] = 0.5; // pixel (50, 50)
  stepParticles(pool, field, 0, {});
  assert.ok(Math.abs(pool.speed[0] - 50) < 1e-3, `sampled vx ${pool.speed[0]}`);
  assert.ok(Math.abs(pool.thermal[0] - 0.7) < 1e-6);
});

test('particles leaving bounds respawn inside the patch', () => {
  const field = makeField(11, 11, 1, 100); // fast eastward gust
  const pool = createParticlePool(20, 5);
  stepParticles(pool, field, 1, { speedScale: 1 });
  for (let i = 0; i < 20; i++) {
    assert.ok(pool.x[i] >= 0 && pool.x[i] <= 1, 'x in bounds after respawn');
    assert.ok(pool.y[i] >= 0 && pool.y[i] <= 1);
    assert.equal(pool.age[i], 0, 'age reset on respawn');
  }
});

test('stalled particles (speed < stallSpeed) respawn', () => {
  const field = makeField(16, 16, 10, 0); // dead calm
  const pool = createParticlePool(8, 3);
  const before = Array.from(pool.x);
  stepParticles(pool, field, 0.1, { stallSpeed: 0.05 });
  let moved = 0;
  for (let i = 0; i < 8; i++) {
    assert.equal(pool.age[i], 0);
    if (pool.x[i] !== before[i]) moved++;
  }
  assert.ok(moved >= 6, 'most stalled particles relocated');
});

test('maxAgeSec forces lifetime recycling', () => {
  const field = makeField(32, 32, 10, 1);
  const pool = createParticlePool(12, 9);
  stepParticles(pool, field, 0.5, { maxAgeSec: 0.01 });
  for (let i = 0; i < 12; i++) assert.equal(pool.age[i], 0);
});

test('advection is deterministic for a given seed', () => {
  const field = makeField(64, 64, 12, 3, 1, 0.4);
  const a = createParticlePool(200, 77);
  const b = createParticlePool(200, 77);
  for (let s = 0; s < 30; s++) {
    stepParticles(a, field, 1 / 30, {});
    stepParticles(b, field, 1 / 30, {});
  }
  assert.deepEqual(a.x, b.x);
  assert.deepEqual(a.y, b.y);
  assert.deepEqual(a.age, b.age);
  assert.deepEqual(a.thermal, b.thermal);
});