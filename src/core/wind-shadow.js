// src/core/wind-shadow.js — per-pixel upwind barrier wake (wind shadow).
// Pure math only: no DOM, no MapLibre, no window. Node-testable.
//
// For every pixel, march UPPWIND (into the prevailing wind) out to ~800 m
// and track the peak horizon tangent
//     tanMax = max over samples of (elev(upwind) - elev(here)) / dist.
// A pixel whose upwind skyline rises steeply sits in the barrier's wake:
// windShadow -> 1. An exposed pixel (crest, windward face, flat ground)
// sees no higher ground upwind: windShadow -> 0. The ramp smoothsteps
// between tanMax 0.06 (~3.5 deg) and 0.28 (~16 deg). No depth, altitude or
// "upper third" hardcode — the terrain itself decides who is sheltered.
//
// The raymarch mirrors shadow-cast.js: progressive stepping (1 px near
// field for crispness, 2 px mid, 4 px far), breaking when the ray leaves
// the patch (exposed sky beyond). Result cached per (patch, rounded
// windFromDeg) in a WeakMap, so slider scrubs at a fixed wind direction
// never re-march.

const MAX_DIST_M = 800;   // upwind horizon search range
const TAN_LO = 0.06;      // ~3.5 deg horizon tangent: wake begins
const TAN_HI = 0.28;      // ~16 deg horizon tangent: deep wake

const cache = new WeakMap(); // patch -> Map<rounded windFromDeg, Float32Array>

// Compass angles wrap: 360 ≡ 0, −90 ≡ 270. Normalize before the cache key so
// equivalent directions share one march, and before sin/cos so an axis angle
// (0/90/180/270) is exact — sin(2π) ≈ −2.4e−16 would otherwise drift the
// march west and truncate every sample one column left.
const normDeg = (d) => ((d % 360) + 360) % 360;

// patch: TerrainPatch. windFromDeg: met convention (direction wind blows
// FROM). Returns a Float32Array of windShadow in [0, 1]: 0 = fully exposed,
// 1 = deep in the barrier wake.
export function computeWindShadow(patch, windFromDeg) {
  const key = Math.round(normDeg(windFromDeg));
  let byDir = cache.get(patch);
  if (!byDir) { byDir = new Map(); cache.set(patch, byDir); }
  const hit = byDir.get(key);
  if (hit) return hit;

  const { width, height, metersPerPixel: mpp, elevation } = patch;
  const n = width * height;
  const out = new Float32Array(n);
  const rad = key * Math.PI / 180;
  // Wind blows toward [-sin, +cos] in grid space (x east, y south), so the
  // upwind direction is [+sin, -cos].
  const ux = Math.sin(rad), uy = -Math.cos(rad);
  const maxSteps = Math.ceil(MAX_DIST_M / mpp);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const z0 = elevation[i];
      let px = x, py = y, t = 0, step = 1, tanMax = 0;
      while (t < maxSteps) {
        if (step === 1 && t >= 20) step = 2;
        else if (step === 2 && t >= 80) step = 4;
        px += ux * step;
        py += uy * step;
        t += step;
        if (px < 0 || px >= width || py < 0 || py >= height) break;
        const tan = (elevation[(py | 0) * width + (px | 0)] - z0) / (t * mpp);
        if (tan > tanMax) tanMax = tan;
      }
      const k = (tanMax - TAN_LO) / (TAN_HI - TAN_LO);
      out[i] = k <= 0 ? 0 : k >= 1 ? 1 : k * k * (3 - 2 * k);
    }
  }
  byDir.set(key, out);
  return out;
}
