// src/core/thermal-plumes.js — pure 3D thermal plume advector. No DOM, no
// MapLibre, no window: Node-testable.
//
// A plume is a rising column seeded over sunlit heated ground (positive
// thermalDrive). It climbs at a rate proportional to its strength and drifts
// with the ground wind low down. As its top crosses the ridge-line envelope
// the drift blends into the aloft canopy wind over a shear band: the column
// bends downwind — that bend is the collision with the wind layer. Under calm
// canopy air the blend is suppressed and the column stands vertical: the
// layers separate. When the base drive dies (shade passes, night falls) or the
// top shears away above the envelope, strength decays and the plume respawns
// elsewhere. Ground, drive and canopy wind all come from the two fields the
// viewport already holds, so nothing here recomputes terrain.

import { sampleBilinear } from './particle-advect.js';

export const PLUME_TRAIL = 14;  // ring depth: base-to-head ribbon history
export const PLUME_BASE = 90;   // ~16% of the 550 ground baseline at 1.0x
export const PLUME_CAP = PLUME_BASE * 2; // pool allocated once at the 2.0x ceiling

const SEED_DRIVE = 0.18;   // thermalDrive above which a cell can seed a plume
const RISE_MS = 1.2;       // m/s climb at strength 1 (scaled by speedScale)
const SHEAR_M = 45;        // m below the envelope where canopy shear begins
const CAP_M = 15;          // m above the envelope the top may still climb
const MAX_CLIMB_M = 100;   // m above its own ground: columns stay a few hundred ft
const CANOPY_CALM = 0.4;   // m/s: below this the column stands vertical
const MAX_AGE = 26;        // s: plume lifetime before it respawns
const DECAY_RATE = 0.5;    // 1/s strength decay once the base drive dies
const SHEAR_DECAY = 0.8;   // 1/s strength decay once the top shears away
const TRAIL_EVERY = 18;    // record cadence in steps (~4 s of climb at 60 fps)

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (k) => { const c = clamp01(k); return c * c * (3 - 2 * c); };

function nextRandom(pool) {
  pool._seed = (pool._seed * 1664525 + 1013904223) >>> 0;
  return pool._seed / 0x100000000;
}

// Seed over heated ground: sample random cells until one carries enough drive.
function respawn(pool, i, env) {
  const { wind } = env;
  let x = 0, y = 0, drive = 0;
  for (let t = 0; t < 20; t++) {
    x = nextRandom(pool); y = nextRandom(pool);
    const px = x * (wind.width - 1), py = y * (wind.height - 1);
    drive = sampleBilinear(wind.thermalDrive, wind.width, wind.height, px, py);
    if (drive >= SEED_DRIVE) break;
  }
  pool.x[i] = x; pool.y[i] = y;
  pool.seedX[i] = x; pool.seedY[i] = y;
  const px = x * (wind.width - 1), py = y * (wind.height - 1);
  pool.ground[i] = sampleBilinear(env.aloft.elevation, wind.width, wind.height, px, py);
  pool.z[i] = pool.ground[i] + 2;
  pool.strength[i] = drive >= SEED_DRIVE ? clamp01(drive) : 0;
  pool.age[i] = 0;
  pool.trailCount[i] = 0;
}

export function createPlumePool(count, seed = 1) {
  const pool = {
    count,
    trail: PLUME_TRAIL,
    x: new Float32Array(count),
    y: new Float32Array(count),
    z: new Float32Array(count),
    seedX: new Float32Array(count),
    seedY: new Float32Array(count),
    ground: new Float32Array(count),
    strength: new Float32Array(count),
    age: new Float32Array(count),
    trailX: new Float32Array(count * PLUME_TRAIL),
    trailY: new Float32Array(count * PLUME_TRAIL),
    trailZ: new Float32Array(count * PLUME_TRAIL),
    trailCount: new Uint8Array(count),
    _head: 0,
    _sample: 0,
    _active: count,
    _seed: seed >>> 0 || 1,
    _time: 0,
  };
  return pool;
}

// Advance the pool by dtSec. env: { wind, aloft } — the coupled wind solve and
// the ridge-line aloft field. opts: { speedScale = 20, activeCount, trailEvery }.
// Calm canopy air suppresses the shear blend (vertical columns); dead ground
// drive leaves the plume to decay and respawn.
export function stepPlumes(pool, env, dtSec, opts = {}) {
  const { speedScale = 20, trailEvery = TRAIL_EVERY } = opts;
  const { wind, aloft } = env;
  const { width, height, metersPerPixel: mpp } = wind;
  const calm = aloft.windSpeedMs < CANOPY_CALM;
  const active = opts.activeCount == null ? pool.count
    : Math.max(0, Math.min(pool.count, opts.activeCount | 0));
  pool._time += dtSec;
  const invX = 1 / ((width - 1) * mpp);
  const invY = 1 / ((height - 1) * mpp);

  pool._sample = (pool._sample + 1) % trailEvery;
  const record = pool._sample === 0;
  if (record) pool._head = (pool._head + 1) % PLUME_TRAIL;

  for (let i = 0; i < active; i++) {
    if (pool.strength[i] <= 0 || pool.trailCount[i] === 0) respawn(pool, i, env);
    const px = pool.x[i] * (width - 1);
    const py = pool.y[i] * (height - 1);
    const drive = sampleBilinear(wind.thermalDrive, width, height, px, py);
    // Base drive dead: the plume fades out and respawns elsewhere.
    if (drive < SEED_DRIVE * 0.5) {
      pool.strength[i] -= DECAY_RATE * dtSec;
      if (pool.strength[i] <= 0) { respawn(pool, i, env); continue; }
    } else {
      pool.strength[i] = Math.min(1, Math.max(pool.strength[i], drive));
    }

    const envZ = sampleBilinear(aloft.envelopeZ, width, height, px, py);
    pool.ground[i] = sampleBilinear(aloft.elevation, width, height, px, py);
    // Collision band: below (env - SHEAR_M) the column rides the ground wind;
    // across the band the drift blends into the canopy wind; calm air holds the
    // column vertical so the layers separate.
    const w = calm ? 0 : smoothstep((pool.z[i] - (envZ - SHEAR_M)) / (SHEAR_M + CAP_M));
    let vx = wind.vx ? sampleBilinear(wind.vx, width, height, px, py) : 0;
    let vy = wind.vy ? sampleBilinear(wind.vy, width, height, px, py) : 0;
    vx += (sampleBilinear(aloft.avx, width, height, px, py) - vx) * w;
    vy += (sampleBilinear(aloft.avy, width, height, px, py) - vy) * w;

    // Top-out: above the envelope or above its own climb cap the head shears
    // away and the column decays. The climb cap keeps thermals to a few
    // hundred feet even where the envelope bridges high over a hole.
    let vz = RISE_MS * pool.strength[i];
    if (pool.z[i] >= envZ + CAP_M || pool.z[i] - pool.ground[i] >= MAX_CLIMB_M) {
      vz = 0;
      pool.strength[i] -= SHEAR_DECAY * dtSec;
      if (pool.strength[i] <= 0) { respawn(pool, i, env); continue; }
    }

    pool.x[i] += vx * dtSec * speedScale * invX;
    pool.y[i] += vy * dtSec * speedScale * invY;
    pool.z[i] += vz * dtSec * speedScale;
    pool.age[i] += dtSec;

    if (
      pool.x[i] < 0 || pool.x[i] > 1 || pool.y[i] < 0 || pool.y[i] > 1 ||
      pool.age[i] > MAX_AGE
    ) {
      respawn(pool, i, env); // resets the ribbon — no streak across the map
    } else if (record) {
      const slot = i * PLUME_TRAIL + pool._head;
      pool.trailX[slot] = pool.x[i];
      pool.trailY[slot] = pool.y[i];
      pool.trailZ[slot] = pool.z[i];
      if (pool.trailCount[i] < PLUME_TRAIL) pool.trailCount[i]++;
    }
  }
  pool._active = active;
}

// Read a plume's ribbon oldest->newest into `out` (flat [x0,y0,z0,...]; x,y
// normalized, z metres ASL). Returns the point count.
export function readPlumeTrail(pool, i, out) {
  const n = pool.trailCount[i];
  const base = i * pool.trail;
  for (let k = 0; k < n; k++) {
    const slot = base + (((pool._head - (n - 1 - k)) % pool.trail) + pool.trail) % pool.trail;
    out[k * 3] = pool.trailX[slot];
    out[k * 3 + 1] = pool.trailY[slot];
    out[k * 3 + 2] = pool.trailZ[slot];
  }
  return n;
}