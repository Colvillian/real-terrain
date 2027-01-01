import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticlePool, stepParticles, readTrail, TRAIL, WOBBLE_THRESHOLD } from './particle-advect.js';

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
    assert.ok(pool.maxAge[i] >= 5 && pool.maxAge[i] <= 12);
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

test('trail history advances and caps at TRAIL', () => {
  const field = makeField(64, 64, 10, 1); // gentle east wind, never respawns
  const pool = createParticlePool(4, 11);
  assert.equal(pool.trail, TRAIL);
  for (let s = 0; s < TRAIL + 3; s++) {
    stepParticles(pool, field, 1 / 60, { speedScale: 1, trailEvery: 1 });
  }
  for (let i = 0; i < 4; i++) assert.equal(pool.trailCount[i], TRAIL);
  const out = new Float32Array(TRAIL * 2);
  const n = readTrail(pool, 0, out);
  assert.equal(n, TRAIL);
  // Newest trail point is the live position.
  assert.ok(Math.abs(out[(n - 1) * 2] - pool.x[0]) < 1e-6);
  assert.ok(Math.abs(out[(n - 1) * 2 + 1] - pool.y[0]) < 1e-6);
});

test('trail wraps cleanly, keeping only the most recent TRAIL points', () => {
  const field = makeField(64, 64, 10, 2); // steady east wind
  const pool = createParticlePool(1, 5);
  // Step well past the ring depth so the oldest (spawn) points are overwritten.
  for (let s = 0; s < TRAIL * 2; s++) {
    stepParticles(pool, field, 1 / 60, { speedScale: 1, trailEvery: 1 });
  }
  const out = new Float32Array(TRAIL * 2);
  const n = readTrail(pool, 0, out);
  assert.equal(n, TRAIL);
  // East wind: x strictly increases oldest->newest — no gaps, no stale points.
  for (let k = 1; k < n; k++) {
    assert.ok(out[k * 2] > out[(k - 1) * 2], `x increases at ${k}`);
  }
  assert.ok(Math.abs(out[(n - 1) * 2] - pool.x[0]) < 1e-6);
});

test('trail resets to a single point on respawn', () => {
  const field = makeField(11, 11, 1, 1000); // fast gust: particles leave bounds
  const pool = createParticlePool(6, 3);
  stepParticles(pool, field, 1, { speedScale: 1 });
  for (let i = 0; i < 6; i++) {
    assert.equal(pool.trailCount[i], 1, 'trail cleared on respawn');
    const slot = i * pool.trail + pool._head;
    assert.ok(Math.abs(pool.trailX[slot] - pool.x[i]) < 1e-6);
    assert.ok(Math.abs(pool.trailY[slot] - pool.y[i]) < 1e-6);
  }
});

test('trail records on a cadence, not every step', () => {
  const field = makeField(64, 64, 10, 1);
  const pool = createParticlePool(1, 11);
  const x0 = pool.x[0];
  stepParticles(pool, field, 1 / 60, { speedScale: 1, trailEvery: 3 });
  assert.equal(pool.trailCount[0], 1, 'spawn point only after a non-recording step');
  for (let s = 0; s < 8; s++) {
    stepParticles(pool, field, 1 / 60, { speedScale: 1, trailEvery: 3 });
  }
  // Steps 3, 6 and 9 recorded; the ring caps at TRAIL = 3 points.
  assert.equal(pool.trailCount[0], TRAIL);
  const out = new Float32Array(TRAIL * 2);
  const n = readTrail(pool, 0, out);
  assert.equal(n, TRAIL);
  // Newest recorded point is the position after step 9, not the live position.
  const expected = x0 + (9 * (1 / 60) * 1) / (10 * 63);
  assert.ok(Math.abs(out[(n - 1) * 2] - expected) < 1e-6);
});

test('tail history bends along a curved path (not a straight stick)', () => {
  const w = 64, h = 64;
  const field = makeField(w, h, 10, 0); // rotational field: circular advection
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      field.vx[y * w + x] = -(y / h - 0.5) * 40;
      field.vy[y * w + x] = (x / w - 0.5) * 40;
    }
  }
  const pool = createParticlePool(1, 5);
  pool.x[0] = 0.65; pool.y[0] = 0.5; // radius 0.15 east of centre
  pool.age[0] = 0; pool.maxAge[0] = 1e3; // never recycle mid-test
  for (let s = 0; s < 40; s++) {
    stepParticles(pool, field, 1 / 60, { speedScale: 100, trailEvery: 1 });
  }
  const out = new Float32Array(TRAIL * 2);
  const n = readTrail(pool, 0, out);
  assert.equal(n, TRAIL);
  // Deviation from the head->tip chord must be clearly non-zero: the tail
  // follows the advected path, so it bends instead of reading as a rigid stick.
  const ax = out[0], ay = out[1];
  const bx = out[(n - 1) * 2], by = out[(n - 1) * 2 + 1];
  const dx = bx - ax, dy = by - ay;
  const len = Math.hypot(dx, dy) || 1e-9;
  let maxDev = 0;
  for (let k = 1; k < n - 1; k++) {
    const px = out[k * 2] - ax, py = out[k * 2 + 1] - ay;
    maxDev = Math.max(maxDev, Math.abs(px * dy - py * dx) / len);
  }
  assert.ok(maxDev > 1e-3, `tail bends along the arc: deviation ${maxDev}`);
});

// --- Turbulent wobble ------------------------------------------------------

function wobbleField(turbValue) {
  const field = makeField(32, 32, 10, 2); // uniform eastward flow, 2 m/s
  field.turbulence = new Float32Array(32 * 32).fill(turbValue);
  return field;
}

function runPool(field, seed, steps, dt = 0.05) {
  const pool = createParticlePool(64, seed);
  for (let s = 0; s < steps; s++) {
    stepParticles(pool, field, dt, { speedScale: 2, maxAgeSec: 100, trailEvery: 6 });
  }
  return pool;
}

test('wobble: above threshold particles oscillate perpendicular, zero net drift', () => {
  const field = wobbleField(1);
  const plain = makeField(32, 32, 10, 2); // same flow, no turbulence map
  const wob = runPool(field, 42, 200);
  const still = runPool(plain, 42, 200);
  let maxDev = 0, sumDev = 0, maxXDev = 0;
  for (let i = 0; i < 64; i++) {
    const dy = wob.y[i] - still.y[i];
    maxDev = Math.max(maxDev, Math.abs(dy));
    maxXDev = Math.max(maxXDev, Math.abs(wob.x[i] - still.x[i]));
    sumDev += dy;
  }
  assert.ok(maxDev > 1e-5, `wobble visible: ${maxDev}`);
  assert.equal(maxXDev, 0, 'pure eastward flow: wobble is purely perpendicular');
  assert.ok(Math.abs(sumDev / 64) < 1e-3, `zero net drift: ${sumDev / 64}`);
});

test('wobble: below threshold positions are bit-for-bit identical', () => {
  const field = wobbleField(WOBBLE_THRESHOLD - 0.15);
  const plain = makeField(32, 32, 10, 2);
  const a = runPool(field, 7, 120);
  const b = runPool(plain, 7, 120);
  assert.deepEqual(a.x, b.x);
  assert.deepEqual(a.y, b.y);
});

test('wobble: deterministic per seed and field time', () => {
  const field = wobbleField(0.8);
  const a = runPool(field, 99, 150);
  const b = runPool(field, 99, 150);
  assert.deepEqual(a.x, b.x);
  assert.deepEqual(a.y, b.y);
});

function spikeRun(vx, extra, steps, seed = 3, drive = 0, scale = 2) {
  const f = makeField(64, 64, 10, vx, 0, drive); for (const k of ['convergence', 'clash', 'separation']) if (extra[k]) f[k] = new Float32Array(4096).fill(extra[k]);
  const pool = createParticlePool(1, seed); pool.x[0] = pool.y[0] = 0.5; pool.maxAge[0] = 1e3;
  for (let s = 0; s < steps; s++) stepParticles(pool, f, 0.05, { speedScale: scale, maxAgeSec: 1e3 });
  return pool;
}

test('collide spikes on convergence and sharp turns, decays in steady flow', () => {
  const a = spikeRun(2, { convergence: 1, clash: 0.8 }, 1);
  assert.ok(a.collide[0] > 0.9, `convergence: ${a.collide[0]}`);
  for (let s = 0; s < 160; s++) stepParticles(a, makeField(64, 64, 10, 1), 0.05, { speedScale: 1, maxAgeSec: 1e3 });
  assert.ok(a.collide[0] < 0.02, `decay: ${a.collide[0]}`);
  const turn = makeField(64, 64, 10, 0); for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) { const i = y * 64 + x; turn.vx[i] = x < 32 ? 3 : 0; turn.vy[i] = x < 32 ? 0 : 3; turn.speed[i] = 3; }
  const b = createParticlePool(1, 5); b.x[0] = 0.47; b.y[0] = 0.5; b.maxAge[0] = 1e3; let max = 0;
  for (let s = 0; s < 90; s++) { stepParticles(b, turn, 0.05, { speedScale: 2, maxAgeSec: 1e3 }); max = Math.max(max, b.collide[0]); }
  assert.ok(max > 0.5, `turn: ${max}`);
});

test('part spikes on sunlit separation, decays; calm night stays 0', () => {
  const p = spikeRun(2, { separation: 1 }, 1, 3, 0.5); assert.ok(p.part[0] > 0.9, `separation: ${p.part[0]}`);
  for (let s = 0; s < 160; s++) stepParticles(p, makeField(64, 64, 10, 2), 0.05, { speedScale: 1, maxAgeSec: 1e3 });
  assert.ok(p.part[0] < 0.02, `decay: ${p.part[0]}`);
  assert.equal(spikeRun(0.1, { separation: 1 }, 20).part[0], 0, 'calm night stays pure blue');
});