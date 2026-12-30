// src/core/cold-pool.js — stateful night cold-air pool for the wind solver.
// Pure math only: no DOM, no MapLibre, no window. Node-testable. O(W·H).
//
// The steady-state field can't express the transient the user sees at dusk:
// a light wind pulls cold air out of the bottom for a short time, then the
// denser pool re-holds it down. This module keeps a per-pixel pool depth
// (0..1, 0 = no cold air held) that:
//   - starts at each pixel's enclosure on first sight of a patch — how far
//     below the smoothed surroundings it sits — so night, clear air has
//     already pooled in the lows and open ground starts empty;
//   - erodes where the synoptic wind shears the bottom (strong wind +
//     negative thermal drive), toward a local equilibrium;
//   - rebuilds from the drainage supply of the surrounding slopes when the
//     wind dies, so the pool re-holds the bottom down;
//   - clears entirely on sunlit / anabatic pixels (the pool has lifted away).
//
// The wind solver scales the drainage wind magnitude by the pool depth and
// damps the synoptic wind over pooled pixels, so "wind lifts the cold air"
// is a brief entrainment phase, not a permanent state.

import { boxMean } from './grid-filters.js';

export const POOL = {
  erodeMs: 4.0,      // m/s of synoptic wind that fully erodes the pool
  rebuildMs: 1.2,    // m/s of calm that fully rebuilds it
  supplyRadiusM: 150, // metres: radius of the enclosure smoothing
  supplyGain: 28,    // metres of enclosure -> full supply depth
};

// How strongly a pooled bottom holds the synoptic wind down (0..1 damping).
export const POOL_HOLD = 0.55;

let poolCache = { key: '', pool: null, supply: null };

export function resetColdPool() {
  poolCache = { key: '', pool: null, supply: null };
}

// Enclosure of each pixel: how far below the smoothed surroundings it sits,
// normalized by supplyGain metres — a 2 m dip stays shallow (2/28 ≈ 0.07),
// deep draws approach 1.0 smoothly, no hard binary clipping. The valley
// floor is the most enclosed spot; ridges and open slopes hold nothing.
function enclosure(elevation, width, height, mpp) {
  const n = width * height;
  const r = Math.max(1, Math.round(POOL.supplyRadiusM / mpp));
  const relief = boxMean(elevation, width, height, r);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const enc = (relief[i] - elevation[i]) / POOL.supplyGain;
    out[i] = enc < 0 ? 0 : enc > 1 ? 1 : enc;
  }
  return out;
}

// Step the pool one dt-second frame. drive[i] < 0 marks draining (night)
// pixels; windMs is the prevailing synoptic speed. Returns the pool (shared
// buffer across calls for the same patch — the solver mutates it in place).
export function stepColdPool(elevation, width, height, mpp, drive, windMs, dtSec) {
  const n = width * height;
  // Key on geometry plus an elevation fingerprint: two different patches of
  // the same size must not share a pool.
  const key = `${width}x${height}@${mpp.toFixed(3)}@${elevation[0]},${elevation[n >> 1]},${elevation[n - 1]}`;
  if (poolCache.key !== key || !poolCache.pool) {
    // First sight: compute the enclosure supply once and cache it with the
    // pool — the steady field never re-runs the boxMean per frame. Night,
    // clear air has already pooled: seed each pixel at its enclosure depth;
    // open ground and sunlit pixels start empty.
    const supply = enclosure(elevation, width, height, mpp);
    const pool = new Float32Array(n);
    for (let i = 0; i < n; i++) pool[i] = drive[i] < 0 ? supply[i] : 0;
    poolCache = { key, pool, supply };
  }
  const { pool, supply } = poolCache;
  if (!(dtSec > 0)) return pool;

  const erodeRate = Math.min(1, windMs / POOL.erodeMs);
  const rebuildRate = Math.min(1, Math.max(0, (POOL.rebuildMs - windMs) / POOL.rebuildMs));
  for (let i = 0; i < n; i++) {
    const d = drive[i];
    if (d >= 0) {
      // Sunlit / anabatic pixel: the pool has lifted away entirely.
      pool[i] = 0;
      continue;
    }
    // Draining pixel: wind shear erodes toward a local equilibrium bounded
    // by the supply — stronger radiative cooling (larger -d) raises the
    // equilibrium, so a clear night resists shear better than an overcast
    // one. Supply 0 (ridges, open slopes) means equilibrium 0: shear can
    // only reduce an existing pool, never invent one on a crest.
    const stability = Math.min(1, -d);
    const eq = supply[i] * (0.15 + 0.35 * stability);
    if (erodeRate > 0 && pool[i] > eq) {
      pool[i] += (eq - pool[i]) * Math.min(1, erodeRate * dtSec);
    }
    // Calm rebuilds toward the enclosure depth (the surrounding slopes feed
    // the pool).
    if (rebuildRate > 0) {
      pool[i] += (supply[i] - pool[i]) * Math.min(1, rebuildRate * dtSec * 2);
    }
  }
  return pool;
}