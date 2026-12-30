// src/core/particle-advect.js — pure particle advection over a wind field.
// No DOM, no Canvas, no MapLibre: fully Node-testable.
//
// Particles live in normalized [0..1] patch coordinates (x: west->east,
// y: north->south). stepParticles() bilinearly samples (vx, vy, thermalDrive)
// from a computeWindField() result, advances positions by v·dt scaled through
// metersPerPixel plus a visual speed multiplier, and respawns particles that
// leave bounds, stall (speed < stallSpeed), or exceed maxAge.

function nextRandom(pool) {
  // LCG identical in spirit to synthElevation: deterministic per seed.
  pool._seed = (pool._seed * 1664525 + 1013904223) >>> 0;
  return pool._seed / 0x100000000;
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
}

export function createParticlePool(count, seed = 1) {
  const pool = {
    count,
    x: new Float32Array(count),
    y: new Float32Array(count),
    prevX: new Float32Array(count),
    prevY: new Float32Array(count),
    age: new Float32Array(count),
    maxAge: new Float32Array(count),
    thermal: new Float32Array(count),
    speed: new Float32Array(count),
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
  const bot = grid[r1 + x0] * (1 - fx) + grid[r1 + x1] * fx;
  return top * (1 - fy) + bot * fy;
}

// Advance the pool by dtSec over `field` (a computeWindField() result).
// opts: { speedScale = 2, stallSpeed = 0.05, maxAgeSec = 8 }.
export function stepParticles(pool, field, dtSec, opts = {}) {
  const { speedScale = 2, stallSpeed = 0.05, maxAgeSec = 8 } = opts;
  const { width, height, metersPerPixel: mpp, vx, vy, thermalDrive } = field;
  const invX = 1 / ((width - 1) * mpp);   // (m/s)·s -> normalized x
  const invY = 1 / ((height - 1) * mpp);  // (m/s)·s -> normalized y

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
      respawn(pool, i);
    }
  }
}