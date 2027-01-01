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
// The tail span is (TRAIL-1)·trailEvery steps — 12 steps at the default
// cadence, ~50% of the old 6-point/25-step tail: tight, punchy comma wisps
// that still bend around terrain turns instead of reading as a rigid stick.
// The trail resets on respawn so a relocated particle never stretches a line
// across the map, and freshly density-activated particles re-anchor theirs.
//
// Front spikes: collide (0..1) spikes on sharp heading turns or strong
// convergence/clash; part (0..1) spikes on strong separation in living air
// (sunlit heating or active wind, so calm night stays pure blue). Both decay
// exponentially (tau 1.4 s) in steady flow, so a tadpole tints bright pink /
// bright cyan at the front and fades back to its thermal colour after
// stabilizing. Reset to 0 on respawn.

import { createProximitySensor, decaySpikes, senseProximity } from './particle-proximity.js';

export const TRAIL = 3; // ring-buffer depth — tight 3-point curved tails

// Front-spike constants: speed gate, turn sharpness ramp, convergence and
// separation spike ramps. The decay constant lives in particle-proximity.js.
const SPIKE_SPEED = 0.25;   // m/s: below this the air is calm — no spikes
const TURN_LO = 0.15;       // rad: heading change per step where turns open
const TURN_HI = 0.60;       // rad: heading change where a turn fully spikes
const CONV_SPIKE = 0.55;    // convergence/clash (0..1) where collide spikes
const SEP_SPIKE = 0.50;     // separation (0..1) where part spikes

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
  pool.maxAge[i] = 5 + nextRandom(pool) * 7; // 5–12 s lifetime
  pool.collide[i] = 0;
  pool.part[i] = 0;
  pool.heading[i] = Number.NaN; // no turn reference until the next fast step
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
    collide: new Float32Array(count),
    part: new Float32Array(count),
    heading: new Float32Array(count),
    trailX: new Float32Array(count * TRAIL),
    trailY: new Float32Array(count * TRAIL),
    trailCount: new Uint8Array(count),
    _head: 0,
    _sample: 0,
    _active: count, // density slider scales this; the pool itself never moves
    _seed: seed >>> 0 || 1,
  };
  for (let i = 0; i < count; i++) {
    respawn(pool, i);
    pool.age[i] = nextRandom(pool) * pool.maxAge[i]; // stagger lifetimes
  }
  return pool;
}

// Bilinear sample of a width×height Float32Array at pixel coords (clamped).
export function sampleBilinear(grid, width, height, px, py) {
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

// Speed-coupled visibility: local wind speed softly gates head/tail alpha so
// calm air (< ~2 m/s) reads as quiet, faint wisps while brisk/stormy ridges
// (> ~6 m/s) render crisp and bold. Smoothstep between the two thresholds,
// with a floor so calm particles never fully vanish even at 2.0× density.
export const SPEED_SOFT = 1.8;   // m/s: at or below this, particles are softest
export const SPEED_BRIGHT = 6.5; // m/s: at or above this, full alpha + brightness
export const SPEED_FLOOR = 0.35; // alpha floor for calm air
export function speedAlpha(speedMs) {
  const t = (speedMs - SPEED_SOFT) / (SPEED_BRIGHT - SPEED_SOFT);
  const c = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return SPEED_FLOOR + (1 - SPEED_FLOOR) * c * c * (3 - 2 * c);
}

// Turbulent wobble: particles in flow with turbulence above this level pick
// up a subtle perpendicular oscillation. The phase is deterministic per
// particle index (golden-angle spread) and the displacement is a sinusoid in
// accumulated field time, so the wobble has zero net drift and vanishes
// entirely below the threshold.
export const WOBBLE_THRESHOLD = 0.35;
const WOBBLE_RAMP = 0.4;         // turbulence span from threshold to full amp
const GOLDEN_ANGLE = 2.39996323; // rad: deterministic per-particle phase spread

// Advance the pool by dtSec over `field` (a computeWindField() result).
// opts: { speedScale = 2, stallSpeed = 0.05, maxAgeSec = 8, trailEvery = 6,
//         activeCount = pool.count, wobbleMax = 0.30, wobbleFreq = 6.5 }.
// When field.turbulence (a 0..1 map) is present, particles above the wobble
// threshold get a deterministic perpendicular oscillation — zero net drift,
// zero effect below the threshold.
// trailEvery is the history cadence: a trail point is recorded every that
// many steps, so a full tail spans (TRAIL-1)·trailEvery steps of advected
// path and bends around terrain turns instead of reading as a rigid stick.
// activeCount (density slider) advects and records only the first N particles;
// the pool is allocated once at the 2.0× ceiling, so dragging is GC-free.
// Newly activated particles re-anchor their trail to their current position —
// a slider drag never stretches a stale streak across the map.
export function stepParticles(pool, field, dtSec, opts = {}) {
  const { speedScale = 2, stallSpeed = 0.05, maxAgeSec = 8, trailEvery = 6 } = opts;
  const { width, height, metersPerPixel: mpp, vx, vy, thermalDrive, turbulence,
    convergence, clash, separation } = field;
  const invX = 1 / ((width - 1) * mpp);   // (m/s)·s -> normalized x
  const invY = 1 / ((height - 1) * mpp);  // (m/s)·s -> normalized y
  const wobbleMax = opts.wobbleMax ?? 0.30;
  const wobbleFreq = opts.wobbleFreq ?? 6.5;
  pool._time = (pool._time || 0) + dtSec;

  const active = opts.activeCount == null
    ? pool.count
    : Math.max(0, Math.min(pool.count, opts.activeCount | 0));
  for (let i = pool._active; i < active; i++) {
    pool.trailCount[i] = 1;
    const slot = i * TRAIL + pool._head;
    pool.trailX[slot] = pool.x[i];
    pool.trailY[slot] = pool.y[i];
  }
  pool._active = active;

  // Advance the shared ring head only on cadence steps, so reading backwards
  // from it gives newest-first recorded history.
  pool._sample = (pool._sample + 1) % trailEvery;
  const record = pool._sample === 0;
  if (record) pool._head = (pool._head + 1) % TRAIL;
  decaySpikes(pool, active, dtSec);

  for (let i = 0; i < active; i++) {
    const px = pool.x[i] * (width - 1);
    const py = pool.y[i] * (height - 1);
    const fvx = sampleBilinear(vx, width, height, px, py);
    const fvy = sampleBilinear(vy, width, height, px, py);

    pool.prevX[i] = pool.x[i];
    pool.prevY[i] = pool.y[i];
    // Turbulent wobble: perpendicular sinusoid, deterministic phase per
    // particle, zero net drift, fully off below the threshold.
    let wx = 0, wy = 0;
    if (turbulence) {
      const turb = sampleBilinear(turbulence, width, height, px, py);
      if (turb > WOBBLE_THRESHOLD) {
        const sp = Math.hypot(fvx, fvy);
        if (sp > 1e-9) {
          const amp = wobbleMax * Math.min(1, (turb - WOBBLE_THRESHOLD) / WOBBLE_RAMP);
          const osc = Math.sin(wobbleFreq * pool._time + i * GOLDEN_ANGLE);
          wx = (-fvy / sp) * amp * osc;
          wy = (fvx / sp) * amp * osc;
        }
      }
    }
    pool.x[i] += (fvx + wx) * dtSec * speedScale * invX;
    pool.y[i] += (fvy + wy) * dtSec * speedScale * invY;
    pool.age[i] += dtSec;
    pool.speed[i] = Math.hypot(fvx, fvy);
    pool.thermal[i] = sampleBilinear(thermalDrive, width, height, px, py);

    // Front spikes: collide rises on sharp heading turns or strong
    // convergence/clash; part on strong separation in living air — calm night
    // stays pure blue. Both decay exponentially in steady flow (decaySpikes).
    if (pool.speed[i] > SPIKE_SPEED) {
      const h = Math.atan2(fvy, fvx);
      const prevH = pool.heading[i];
      if (prevH === prevH) { // finite: a turn reference exists
        let dh = Math.abs(h - prevH);
        if (dh > Math.PI) dh = 2 * Math.PI - dh;
        const turn = (dh - TURN_LO) / (TURN_HI - TURN_LO);
        if (turn > 0) {
          const t = turn > 1 ? 1 : turn;
          if (t > pool.collide[i]) pool.collide[i] = t;
        }
      }
      pool.heading[i] = h;
      if (convergence || clash) {
        const cv = convergence ? sampleBilinear(convergence, width, height, px, py) : 0;
        const cl = clash ? sampleBilinear(clash, width, height, px, py) : 0;
        const t = Math.max(cv, cl) / CONV_SPIKE;
        if (t > pool.collide[i]) pool.collide[i] = t > 1 ? 1 : t;
      }
      if (separation && (pool.thermal[i] > 0 || pool.speed[i] > SPIKE_SPEED)) {
        const t = sampleBilinear(separation, width, height, px, py) / SEP_SPIKE;
        if (t > pool.part[i]) pool.part[i] = t > 1 ? 1 : t;
      }
    } else {
      pool.heading[i] = Number.NaN; // slow air: no turn reference carried
    }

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
  if (!pool._prox) pool._prox = createProximitySensor(pool.count);
  senseProximity(pool, field, dtSec, pool._prox, { activeCount: active });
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