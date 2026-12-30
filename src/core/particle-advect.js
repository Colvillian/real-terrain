// src/core/particle-advect.js — pure particle advection over a wind field.
// No DOM, no Canvas, no MapLibre: fully Node-testable.
//
// Particles live in normalized [0..1] patch coordinates (x: west->east,
// y: north->south). stepParticles() bilinearly samples (vx, vy, thermalDrive)
// from a computeWindField() result, advances positions by v·dt scaled through
// metersPerPixel plus a visual speed multiplier, and respawns particles that
// leave bounds, stall (speed < stallSpeed), or exceed maxAge.
//
// Each particle also keeps a flat typed-array ring buffer of its last TRAIL
// positions so the renderer can draw smooth tapered tails that bend along the
// actual advected path. The buffer is shared-head: on every cadence step (once
// per trailEvery steps) all particles write their position into the same slot,
// so reading backwards from pool._head yields the newest recorded point first.
// The slower cadence lets a full tail span ~1.6 s of path, so it visibly bends
// around terrain turns instead of reading as a rigid stick. The trail resets
// on respawn so a relocated particle never stretches a line across the map.

export const TRAIL = 12; // ring-buffer depth — 10–14 point curved tails

function nextRandom(pool) {
  // LCG identical in spirit to synthElevation: deterministic per seed.
  pool._seed = (pool._seed * 1664525 + 1013904223) >>> 0;
  return pool._seed / 0x100000000;
}

// Write the particle's current position into the shared ring head slot and
// grow its valid-sample count up to TRAIL.
function pushTrail(pool, i) {
  const slot = i * TRAIL + pool._head;
  pool.trailX[slot] = pool.x[i];
  pool.trailY[slot] = pool.y[i];
  if (pool.trailCount[i] < TRAIL) pool.trailCount[i]++;
}

function respawn(pool, i) {
  const x = nextRandom(pool);
  const y = nextRandom(pool);
  pool.x[i] = x;
  pool.y[i] = y;
  pool.prevX[i] = x;
  pool.prevY[i] = y;
  pool.age[i] = 0;
  pool.maxAge[i] = 3 + nextRandom(pool) * 5; // 3–8 s lifetime
  // Reset the trail to just the respawn point — no streak across the map.
  pool.trailCount[i] = 1;
  const slot = i * TRAIL + pool._head;
  pool.trailX[slot] = x;
  pool.trailY[slot] = y;
}

export function createParticlePool(count, seed = 1) {
  const pool = {
    count,
    trail: TRAIL,
    x: new Float32Array(count),
    y: new Float32Array(count),
    prevX: new Float32Array(count),
    prevY: new Float32Array(count),
    age: new Float32Array(count),
    maxAge: new Float32Array(count),
    thermal: new Float32Array(count),
    speed: new Float32Array(count),
    trailX: new Float32Array(count * TRAIL),
    trailY: new Float32Array(count * TRAIL),
    trailCount: new Uint8Array(count),
    _head: 0,
    _sample: 0,
    _seed: seed >>> 0 || 1,
  };
  for (let i = 0; i < count; i++) {
    respawn(pool, i);
    pool.age[i] = nextRandom(pool) * pool.maxAge[i]; // stagger lifetimes
  }
  return pool;
}

// Bilinear sample of a width×height Float32Array at pixel coords (clamped).
function sampleBilinear(grid, width, height, px, py) {
  const cx = px < 0 ? 0 : px > width - 1 ? width - 1 : px;
  const cy = py < 0 ? 0 : py > height - 1 ? height - 1 : py;
  const x0 = Math.floor(cx), y0 = Math.floor(cy);
  const x1 = x0 < width - 1 ? x0 + 1 : x0;
  const y1 = y0 < height - 1 ? y0 + 1 : y0;
  const fx = cx - x0, fy = cy - y0;
  const r0 = y0 * width, r1 = y1 * width;
  const top = grid[r0 + x0] * (1 - fx) + grid[r0 + x1] * fx;
  const bot = grid[r1 + x0] * (1 - fy) + grid[r1 + x1] * fy;
  return top * (1 - fy) + bot * fy;
}

// Advance the pool by dtSec over `field` (a computeWindField() result).
// opts: { speedScale = 2, stallSpeed = 0.05, maxAgeSec = 8, trailEvery = 8 }.
// trailEvery is the history cadence: a trail point is recorded every that
// many steps, so a full tail spans ~1.6 s of advected path and visibly bends
// around terrain turns instead of reading as a rigid stick.
export function stepParticles(pool, field, dtSec, opts = {}) {
  const { speedScale = 2, stallSpeed = 0.05, maxAgeSec = 8, trailEvery = 8 } = opts;
  const { width, height, metersPerPixel: mpp, vx, vy, thermalDrive } = field;
  const invX = 1 / ((width - 1) * mpp);   // (m/s)·s -> normalized x
  const invY = 1 / ((height - 1) * mpp);  // (m/s)·s -> normalized y

  // Advance the shared ring head only on cadence steps, so reading backwards
  // from it gives newest-first recorded history.
  pool._sample = (pool._sample + 1) % trailEvery;
  const record = pool._sample === 0;
  if (record) pool._head = (pool._head + 1) % TRAIL;

  for (let i = 0; i < pool.count; i++) {
    const px = pool.x[i] * (width - 1);
    const py = pool.y[i] * (height - 1);
    const fvx = sampleBilinear(vx, width, height, px, py);
    const fvy = sampleBilinear(vy, width, height, px, py);

    pool.prevX[i] = pool.x[i];
    pool.prevY[i] = pool.y[i];
    pool.x[i] += fvx * dtSec * speedScale * invX;
    pool.y[i] += fvy * dtSec * speedScale * invY;
    pool.age[i] += dtSec;
    pool.speed[i] = Math.hypot(fvx, fvy);
    pool.thermal[i] = sampleBilinear(thermalDrive, width, height, px, py);

    if (
      pool.x[i] < 0 || pool.x[i] > 1 || pool.y[i] < 0 || pool.y[i] > 1 ||
      pool.speed[i] < stallSpeed ||
      pool.age[i] > Math.min(maxAgeSec, pool.maxAge[i])
    ) {
      respawn(pool, i); // resets the trail to the respawn point
    } else if (record) {
      pushTrail(pool, i);
    }
  }
}

// Read a particle's trail oldest->newest into `out` (a flat [x0,y0,x1,y1,...]
// array). Returns the number of points written. Used by the renderer and tests;
// keeps ring-buffer index math in one place.
export function readTrail(pool, i, out) {
  const n = pool.trailCount[i];
  const base = i * pool.trail;
  for (let k = 0; k < n; k++) {
    // oldest first: head - (n-1) ... head - 1, head
    const slot = base + (((pool._head - (n - 1 - k)) % pool.trail) + pool.trail) % pool.trail;
    out[k * 2] = pool.trailX[slot];
    out[k * 2 + 1] = pool.trailY[slot];
  }
  return n;
}