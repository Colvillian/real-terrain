// src/core/aloft-advect.js — pure 3D ring-buffer particle advector for the
// aloft canopy field. No DOM, no MapLibre, no window: fully Node-testable.
//
// Particles live in normalized [0..1] patch coordinates (x west->east, y
// north->south) plus a real altitude z in meters ASL. Each particle tracks
// (x, y, z, ground, impact, age) across a slightly longer, sleeker ribbon
// history than the ground tadpoles (ALOFT_TRAIL = 5 vs TRAIL = 3).
//
// Bridging + slow settle: particles initialize near envelopeZ(x, y) and relax
// toward it slowly, with a slight extra leeward settle when the flow moves
// away from high ground — streamers hover across the canyon instead of diving
// to the creek bottom.
//
// Opposite-ridge collision: when clearance = z - ground < COLLIDE_CLEAR and
// the particle heads into rising terrain (dot(v, uphill) > IMPACT_DOT),
// impact (0..1) rises smoothly, the flow deflects along the slope tangent,
// z skims the wall (never tunnels underground), and a deterministic
// cross-flow curl breaks the streamer into turbulent swirl at the impact
// wall. Respawn resets the ribbon history — zero streak lines across the map.

import { sampleBilinear } from './particle-advect.js';

export const ALOFT_TRAIL = 5;   // ring depth — sleeker than ground TRAIL = 3
export const ALOFT_BASE = 175;  // ~30% of the 550 ground baseline at 1.0x
export const ALOFT_CAP = ALOFT_BASE * 2; // pool allocated once at 2.0x ceiling

const SETTLE_RATE = 3.0;       // 1/s: z tracks envelopeZ so the hug follows terrain
const LEE_SETTLE = 1.5;        // extra settle rate when moving off high ground
const COLLIDE_CLEAR = 50;      // m: clearance where wall collision begins
const IMPACT_DOT = 0.12;       // head-on threshold: dot(v, uphill)
const IMPACT_RISE = 5.0;       // 1/s: impact approach rate while colliding
const IMPACT_DECAY = 1.2;      // 1/s: impact decay when clear of the wall
const SKIM_LIFT = 3;           // m: z floor above ground during a collision
const KICK = 3.0;              // 1/s: tangential deflect kick per impact unit
const CURL_AMP = 0.45;         // m/s: cross-flow curl amplitude at impact = 1
const CURL_FREQ = 7.0;         // rad/s: curl oscillation frequency
const GOLDEN_ANGLE = 2.39996323;
const WEAVE_AMP = 1.5;         // m/s: ambient cross-flow oscillation amplitude
const WEAVE_FREQ = 1.6;        // rad/s: weave frequency

function nextRandom(pool) {
  pool._seed = (pool._seed * 1664525 + 1013904223) >>> 0;
  return pool._seed / 0x100000000;
}

function respawn(pool, i, aloft) {
  const x = nextRandom(pool);
  const y = nextRandom(pool);
  pool.x[i] = x; pool.y[i] = y;
  const px = x * (aloft.width - 1), py = y * (aloft.height - 1);
  pool.z[i] = sampleBilinear(aloft.envelopeZ, aloft.width, aloft.height, px, py);
  pool.ground[i] = sampleBilinear(aloft.elevation, aloft.width, aloft.height, px, py);
  if (pool.z[i] < pool.ground[i] + SKIM_LIFT) pool.z[i] = pool.ground[i] + SKIM_LIFT;
  pool.impact[i] = 0;
  pool.defX[i] = 0; pool.defY[i] = 0;
  pool.age[i] = 0;
  pool.maxAge[i] = 4 + nextRandom(pool) * 6; // 4-10 s lifetime
  pool.trailCount[i] = 1;
  const slot = i * ALOFT_TRAIL + pool._head;
  pool.trailX[slot] = x; pool.trailY[slot] = y; pool.trailZ[slot] = pool.z[i];
}

export function createAloftPool(count, seed = 1) {
  const pool = {
    count,
    trail: ALOFT_TRAIL,
    x: new Float32Array(count),
    y: new Float32Array(count),
    z: new Float32Array(count),
    ground: new Float32Array(count),
    impact: new Float32Array(count),
    defX: new Float32Array(count),
    defY: new Float32Array(count),
    age: new Float32Array(count),
    maxAge: new Float32Array(count),
    speed: new Float32Array(count),
    trailX: new Float32Array(count * ALOFT_TRAIL),
    trailY: new Float32Array(count * ALOFT_TRAIL),
    trailZ: new Float32Array(count * ALOFT_TRAIL),
    trailCount: new Uint8Array(count),
    _head: 0,
    _sample: 0,
    _active: count,
    _seed: seed >>> 0 || 1,
    _time: 0,
  };
  return pool;
}

// Advance the pool by dtSec over an aloft field (getAloftField() result).
// opts: { speedScale = 120, activeCount = pool.count, trailEvery = 4 }.
// Calm air (field.windSpeedMs < 0.4) advects nothing: the canopy velocity is
// exactly zero there, so the pool simply holds still. activeCount (the
// Density slider) advects and records only the first N particles; the pool is
// allocated once at the 2.0x ceiling, so dragging is GC-free.
export function stepAloft(pool, aloft, dtSec, opts = {}) {
  const { speedScale = 120, trailEvery = 4 } = opts;
  const { width, height, metersPerPixel: mpp } = aloft;
  const calm = aloft.windSpeedMs < 0.4;
  const active = calm ? 0
    : opts.activeCount == null ? pool.count
      : Math.max(0, Math.min(pool.count, opts.activeCount | 0));
  pool._time += dtSec;
  const invX = 1 / ((width - 1) * mpp);
  const invY = 1 / ((height - 1) * mpp);

  pool._sample = (pool._sample + 1) % trailEvery;
  const record = pool._sample === 0;
  if (record) pool._head = (pool._head + 1) % ALOFT_TRAIL;

  const decay = Math.max(0, 1 - IMPACT_DECAY * dtSec);
  const defDecay = Math.max(0, 1 - 2.0 * dtSec);
  for (let i = 0; i < active; i++) {
    if (pool.trailCount[i] === 0) respawn(pool, i, aloft); // lazy first spawn
    const px = pool.x[i] * (width - 1);
    const py = pool.y[i] * (height - 1);
    const vx = sampleBilinear(aloft.avx, width, height, px, py) + pool.defX[i];
    const vy = sampleBilinear(aloft.avy, width, height, px, py) + pool.defY[i];
    const sp = Math.hypot(vx, vy);
    pool.speed[i] = sp;
    // Ambient cross-flow weave: needles aligned with the flow slide along
    // their own axis (invisible motion), so a gentle lateral oscillation
    // makes the drift legible.
    let weaveX = 0, weaveY = 0;
    if (sp > 1e-9) {
      const w = Math.sin(WEAVE_FREQ * pool._time + i * GOLDEN_ANGLE) * WEAVE_AMP;
      weaveX = (-vy / sp) * w;
      weaveY = (vx / sp) * w;
    }

    // Slow settle toward the bridging envelope; a touch faster on the leeward
    // side (flow moving away from high ground) for a natural hover sag.
    const env = sampleBilinear(aloft.envelopeZ, width, height, px, py);
    const upx = sampleBilinear(aloft.uphillX, width, height, px, py);
    const upy = sampleBilinear(aloft.uphillY, width, height, px, py);
    const lee = sp > 1e-9 ? Math.max(0, -(vx * upx + vy * upy) / sp) : 0;
    pool.z[i] += (env - pool.z[i]) * Math.min(1, (SETTLE_RATE + LEE_SETTLE * lee) * dtSec);

    // Head-on wall impact: clearance tight AND heading into rising terrain.
    pool.ground[i] = sampleBilinear(aloft.elevation, width, height, px, py);
    // Rock floor: settle lag must never tunnel into a hillside the streamer
    // steps into mid-wall — the 50 ft hug leaves no headroom to absorb it.
    if (pool.z[i] < pool.ground[i] + SKIM_LIFT) pool.z[i] = pool.ground[i] + SKIM_LIFT;
    const clearance = pool.z[i] - pool.ground[i];
    const headOn = sp > 1e-9 ? (vx * upx + vy * upy) / sp : 0;
    let curlX = 0, curlY = 0;
    if (clearance < COLLIDE_CLEAR && headOn > IMPACT_DOT) {
      const target = clamp01((COLLIDE_CLEAR - clearance) / COLLIDE_CLEAR)
        * clamp01((headOn - IMPACT_DOT) / (1 - IMPACT_DOT));
      pool.impact[i] += (target - pool.impact[i]) * Math.min(1, IMPACT_RISE * dtSec);
      // Deflect partially sideways along the slope tangent (perpendicular to
      // uphill, keeping the forward side) — the streamer breaks around the wall.
      const g = Math.hypot(upx, upy);
      if (g > 1e-6) {
        let tx = -upy / g, ty = upx / g;
        if (tx * vx + ty * vy < 0) { tx = -tx; ty = -ty; }
        const kick = pool.impact[i] * sp * KICK * dtSec;
        pool.defX[i] += tx * kick;
        pool.defY[i] += ty * kick;
        // Deterministic cross-flow curl proportional to impact.
        const osc = Math.sin(CURL_FREQ * pool._time + i * GOLDEN_ANGLE);
        curlX = -ty * pool.impact[i] * CURL_AMP * osc;
        curlY = tx * pool.impact[i] * CURL_AMP * osc;
      }
    } else {
      pool.impact[i] *= decay;
    }
    pool.defX[i] *= defDecay;
    pool.defY[i] *= defDecay;

    pool.x[i] += (vx + curlX + weaveX) * dtSec * speedScale * invX;
    pool.y[i] += (vy + curlY + weaveY) * dtSec * speedScale * invY;
    pool.age[i] += dtSec;

    if (
      pool.x[i] < 0 || pool.x[i] > 1 || pool.y[i] < 0 || pool.y[i] > 1 ||
      pool.age[i] > Math.min(8, pool.maxAge[i])
    ) {
      respawn(pool, i, aloft); // resets the ribbon — no streak across the map
    } else if (record) {
      const slot = i * ALOFT_TRAIL + pool._head;
      pool.trailX[slot] = pool.x[i];
      pool.trailY[slot] = pool.y[i];
      pool.trailZ[slot] = pool.z[i];
      if (pool.trailCount[i] < ALOFT_TRAIL) pool.trailCount[i]++;
    }
  }
  pool._active = active;
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// Read a particle's ribbon oldest->newest into `out` (flat [x0,y0,z0,x1,y1,
// z1,...]; x,y normalized, z meters ASL). Returns the point count.
export function readAloftTrail(pool, i, out) {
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