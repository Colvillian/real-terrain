// src/core/turbulence-puffs.js — 3D turbulence eddies spawned strictly where
// the flow diagnostics say the air collides or splits. Pure math only: no DOM,
// no MapLibre, no window. Node-testable.
//
// Spawn is a CDF over pixels with rotor > 0.10 (type 'rotor') or parting >
// 0.10 (type 'parting'); zero weight anywhere → zero puffs. Nothing spawns
// on uniform slopes, aligned flow, or calm air — wind speed, direction and
// time move the collision/seam pattern, and the puffs follow it.
//
// Rotor puff: a tight rolling pocket over the collision — a breaking-wave
// arc, zAgl 12 → 44 m with a narrow 6.5 m horizontal swing along the roll
// axis, dz 90° out of phase. Life 5–9 s.
// Parting puff: orbits at zAgl 4–14 m on a 15–35 m radius that expands
// gently, drifting outward along the split side. Life 7–11 s.

export const PUFF_BASE = 200;          // active eddies at 1.0× density
export const PUFF_CAP = PUFF_BASE * 2; // pool allocated once at the 2.0× ceiling
export const PUFF_SPAWN_MIN = 0.10;    // map value above which a cell can spawn

const ROTOR_LIFE_LO = 5, ROTOR_LIFE_HI = 9;   // s (doubled for readability)
const PARTING_LIFE_LO = 7, PARTING_LIFE_HI = 11;
const ROTOR_Z0 = 12, ROTOR_AMP = 16;  // zAgl 12 m base, +32 m over the loop
const ROTOR_R = 6.5;                  // m: tight horizontal swing on the roll axis
const PARTING_Z0 = 4, PARTING_ZSPAN = 10;   // zAgl 4–14 m
const PARTING_ORBIT_LO = 15, PARTING_ORBIT_HI = 35; // m
const PARTING_OMEGA = 0.9;            // rad/s orbit rate
const PARTING_GROW = 0.2;             // orbit expands 20% over the life
const DRIFT_MS = 0.4;                 // m/s outward drift along the split side
const FADE = 0.2;                     // fraction of life fading in / out

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (k) => { const c = clamp01(k); return c * c * (3 - 2 * c); };

function nextRandom(pool) {
  pool._seed = (pool._seed * 1664525 + 1013904223) >>> 0;
  return pool._seed / 0x100000000;
}

export function createPuffPool(count, seed = 1) {
  return {
    count,
    x: new Float32Array(count), y: new Float32Array(count),
    spawnX: new Float32Array(count), spawnY: new Float32Array(count),
    zAgl: new Float32Array(count), ground: new Float32Array(count),
    type: new Uint8Array(count),       // 0 rotor, 1 parting
    age: new Float32Array(count), life: new Float32Array(count),
    phase: new Float32Array(count), rollAng: new Float32Array(count),
    orbitR: new Float32Array(count), driftX: new Float32Array(count),
    driftY: new Float32Array(count), zBase: new Float32Array(count),
    strength: new Float32Array(count),
    fade: new Float32Array(count), alive: new Uint8Array(count),
    _seed: seed >>> 0 || 1,
    _active: count,
    _field: null,                      // env identity that built the CDF
    _cdfW: new Float32Array(0), _cdfX: new Float32Array(0),
    _cdfY: new Float32Array(0), _cdfT: new Uint8Array(0),
    _cdfN: 0, _cdfTotal: 0,
  };
}

// Rebuild the spawn CDF: every pixel whose rotor or parting map exceeds
// PUFF_SPAWN_MIN contributes one entry weighted by sqrt of its (winning)
// value, so moderate sites keep a fair spawn share.
function rebuildCdf(pool, env) {
  const { rotor, parting, width, height } = env;
  const n = width * height;
  const wArr = new Float32Array(n), xArr = new Float32Array(n),
    yArr = new Float32Array(n), tArr = new Uint8Array(n);
  let m = 0;
  for (let i = 0; i < n; i++) {
    const r = rotor[i], p = parting[i];
    const w = r >= p ? r : p;
    if (w > PUFF_SPAWN_MIN) {
      wArr[m] = w; xArr[m] = i % width; yArr[m] = (i / width) | 0;
      tArr[m] = r >= p ? 0 : 1; m++;
    }
  }
  const cw = new Float32Array(m);
  let acc = 0;
  // Sqrt-weighted CDF: spawn share grows sub-linearly with intensity, so
  // moderate collision/seam sites keep a fair share instead of being
  // starved by the strongest cluster. Raw value still drives opacity.
  for (let k = 0; k < m; k++) { acc += Math.sqrt(wArr[k]); cw[k] = acc; }
  pool._cdfW = cw; pool._cdfX = xArr; pool._cdfY = yArr;
  pool._cdfT = tArr; pool._cdfN = m; pool._cdfTotal = acc;
  pool._field = env;
}

// Binary-search the CDF for a random uniform draw; returns the entry index.
function cdfPick(pool, u) {
  const cw = pool._cdfW;
  let lo = 0, hi = pool._cdfN - 1;
  const target = u * pool._cdfTotal;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cw[mid] < target) lo = mid + 1; else hi = mid;
  }
  return lo;
}

function respawn(pool, i, env) {
  if (pool._cdfN === 0) { pool.alive[i] = 0; return; }
  const k = cdfPick(pool, nextRandom(pool));
  const { width, height, elevation } = env;
  const cx = pool._cdfX[k], cy = pool._cdfY[k];
  pool.alive[i] = 1;
  pool.type[i] = pool._cdfT[k];
  pool.spawnX[i] = (cx + 0.5) / width;
  pool.spawnY[i] = (cy + 0.5) / height;
  pool.x[i] = pool.spawnX[i]; pool.y[i] = pool.spawnY[i];
  pool.ground[i] = elevation[cy * width + cx];
  pool.strength[i] = clamp01(pool._cdfW[k]);
  pool.age[i] = 0;
  pool.phase[i] = nextRandom(pool) * 6.2832;
  if (pool.type[i] === 0) {
    pool.life[i] = ROTOR_LIFE_LO + nextRandom(pool) * (ROTOR_LIFE_HI - ROTOR_LIFE_LO);
    pool.rollAng[i] = nextRandom(pool) * 6.2832;
    pool.zAgl[i] = ROTOR_Z0;
    pool.orbitR[i] = 0; pool.driftX[i] = 0; pool.driftY[i] = 0;
  } else {
    pool.life[i] = PARTING_LIFE_LO + nextRandom(pool) * (PARTING_LIFE_HI - PARTING_LIFE_LO);
    pool.orbitR[i] = PARTING_ORBIT_LO + nextRandom(pool) * (PARTING_ORBIT_HI - PARTING_ORBIT_LO);
    pool.zBase[i] = PARTING_Z0 + nextRandom(pool) * PARTING_ZSPAN;
    pool.zAgl[i] = pool.zBase[i];
    // Drift outward along the split side: the local net flow direction.
    const vx = env.vx[cy * width + cx], vy = env.vy[cy * width + cx];
    const vm = Math.hypot(vx, vy) || 1;
    pool.driftX[i] = vx / vm; pool.driftY[i] = vy / vm;
    pool.rollAng[i] = 0;
  }
}

export function stepPuffs(pool, env, dt, opts = {}) {
  pool._active = Math.min(opts.activeCount ?? pool.count, pool.count);
  if (env.rotor !== pool._field) rebuildCdf(pool, env);
  const { width, height, metersPerPixel: mpp } = env;
  const invW = 1 / (width * mpp), invH = 1 / (height * mpp);
  for (let i = 0; i < pool._active; i++) {
    if (!pool.alive[i] || pool.age[i] >= pool.life[i]) { respawn(pool, i, env); continue; }
    pool.age[i] += dt;
    const t = clamp01(pool.age[i] / pool.life[i]);
    pool.fade[i] = smoothstep(Math.min(pool.age[i], pool.life[i] - pool.age[i])
      / (FADE * pool.life[i]));
    if (pool.type[i] === 0) {
      // Circular 3D loop: horizontal sin(θ) along the roll axis, vertical
      // 1−cos(θ) — 90° out of phase. Climb, pitch over the top, curl down.
      const th = 6.2832 * t;
      const along = ROTOR_R * Math.sin(th);
      const ca = Math.cos(pool.rollAng[i]), sa = Math.sin(pool.rollAng[i]);
      pool.x[i] = pool.spawnX[i] + along * ca * invW;
      pool.y[i] = pool.spawnY[i] + along * sa * invH;
      pool.zAgl[i] = ROTOR_Z0 + ROTOR_AMP * (1 - Math.cos(th));
    } else {
      // Orbit on an expanding radius, drifting outward along the split side.
      const ang = pool.phase[i] + PARTING_OMEGA * pool.age[i];
      const r = pool.orbitR[i] * (1 + PARTING_GROW * t);
      pool.spawnX[i] += pool.driftX[i] * DRIFT_MS * dt * invW;
      pool.spawnY[i] += pool.driftY[i] * DRIFT_MS * dt * invH;
      pool.x[i] = pool.spawnX[i] + r * Math.cos(ang) * invW;
      pool.y[i] = pool.spawnY[i] + r * Math.sin(ang) * invH;
      pool.zAgl[i] = Math.min(PARTING_Z0 + PARTING_ZSPAN,
        Math.max(PARTING_Z0, pool.zBase[i] + 1.5 * Math.sin(pool.age[i] * 0.7)));
    }
  }
}