// src/core/aloft-wind.js — ridge-bridging aloft canopy field for prevailing
// wind. Pure math only: no DOM, no MapLibre, no window. Node-testable.
//
// Two layers over a TerrainPatch:
//  1. envelopeZ (meters ASL): the ridge-bridging canopy. A broad local-max
//     terrain envelope (slidingMinMax upper envelope over a ~400 m radius)
//     smoothed with a ~250 m boxMean, floored at the rock, plus a 50 ft
//     (15 m) ridge-hug offset scaled to a quarter — the ceiling rides 75% of
//     the way down to the rock. Over crests it hugs ~4 m (13 ft) above the
//     rock; across deep valleys and draws it bridges ~20 m above the creek
//     floor instead of dropping into the hole — the max window never sees
//     the valley bottom.
//  2. avx/avy (m/s): the organic curved aloft velocity. Synoptic ambient wind
//     in the exact [-sin(from), +cos(from)] met convention, scaled ~1.12x for
//     aloft exposure and faded smoothly to exactly 0 below 0.4 m/s so calm
//     nights have zero phantom aloft wind. Where the smoothed (~220 m boxMean)
//     macro terrain gradient rises into the flow, a tangential wrap deflection
//     bends the streamlines around massifs — never rigid straight lines.
//
// The terrain-derived layer (envelope, macro gradients, uphill unit vectors)
// is WeakMap-cached per patch; the velocity is rebuilt per call because the
// weather scrubs. uphillX/uphillY let the advector detect head-on wall impact.

import { slidingMinMax, boxMean } from './grid-filters.js';
import { resolveWeather } from './wind-field.js';

const DEG = Math.PI / 180;
const ENVELOPE_RADIUS_M = 400;  // upper-envelope window radius
const ENVELOPE_SMOOTH_M = 250;  // boxMean smoothing of the envelope
const HOVER_AGL = 15.24;        // base ridge hug (50 ft) before the descent scale
const HUG_SCALE = 0.25;         // canopy rides 75% of the way down to the rock
const MACRO_RADIUS_M = 220;     // macro-gradient smoothing radius
const ALOFT_GAIN = 1.12;        // aloft exposure over the ambient wind
const CALM_MS = 0.4;            // ambient wind below which aloft wind is 0
const WRAP_FULL = 0.30;         // m/s of uphill component -> full wrap
const WRAP_MAX = 0.55;          // tangential wrap as a fraction of flow speed

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (k) => { const c = clamp01(k); return c * c * (3 - 2 * c); };

// Terrain-derived layer, built once per patch: bridging envelope, macro
// gradients, and the smoothed uphill unit vectors for impact detection.
function buildTerrainLayer(patch) {
  const { width, height, metersPerPixel: mpp, elevation } = patch;
  const n = width * height;
  const rEnv = Math.max(1, Math.round(ENVELOPE_RADIUS_M / mpp));
  const { max } = slidingMinMax(elevation, width, height, rEnv);
  const rSm = Math.max(1, Math.round(ENVELOPE_SMOOTH_M / mpp));
  const envelopeZ = boxMean(max, width, height, rSm);
  // Clearance above the rock scaled to a quarter: the ceiling rides 75% of
  // the way down — crest hug ~4 m (13 ft), valley bridges ~20 m over the floor.
  for (let i = 0; i < n; i++) {
    const clear = Math.max(envelopeZ[i], elevation[i]) - elevation[i] + HOVER_AGL;
    envelopeZ[i] = elevation[i] + clear * HUG_SCALE;
  }

  const rMac = Math.max(1, Math.round(MACRO_RADIUS_M / mpp));
  const macro = boxMean(elevation, width, height, rMac);
  const gx = new Float32Array(n), gy = new Float32Array(n);
  const inv2 = 1 / (2 * mpp);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const xm = x > 0 ? i - 1 : i, xp = x < width - 1 ? i + 1 : i;
      const ym = y > 0 ? i - width : i, yp = y < height - 1 ? i + width : i;
      gx[i] = (macro[xp] - macro[xm]) * inv2;  // dZ/dx, east-positive
      gy[i] = (macro[yp] - macro[ym]) * inv2;  // dZ/dy, south-positive
    }
  }
  const uphillX = new Float32Array(n), uphillY = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const g = Math.hypot(gx[i], gy[i]);
    if (g > 1e-6) { uphillX[i] = gx[i] / g; uphillY[i] = gy[i] / g; }
  }
  return { envelopeZ, gx, gy, uphillX, uphillY };
}

const CACHE = new WeakMap();

// The aloft field for `patch` under `weather`:
// { width, height, metersPerPixel, envelopeZ, avx, avy, uphillX, uphillY,
//   elevation, windSpeedMs }. Terrain layer is cached per patch; velocities
// are rebuilt every call (the weather sliders scrub them live).
export function getAloftField(patch, weather) {
  let t = CACHE.get(patch);
  if (!t) { t = buildTerrainLayer(patch); CACHE.set(patch, t); }
  const { width, height, metersPerPixel: mpp, elevation } = patch;
  const n = width * height;
  const w = resolveWeather(weather);

  // Synoptic ambient, met convention, aloft gain, calm fade to exactly 0.
  const fromRad = w.windFromDeg * DEG;
  const gate = smoothstep(w.windSpeedMs / CALM_MS);
  const base = w.windSpeedMs * ALOFT_GAIN * gate;
  const synX = -Math.sin(fromRad) * base;
  const synY = Math.cos(fromRad) * base;

  const avx = new Float32Array(n), avy = new Float32Array(n);
  if (base > 0) {
    for (let i = 0; i < n; i++) {
      let vx = synX, vy = synY;
      // Tangential wrap where the macro terrain rises into the flow: the
      // smoothed gradient bends the streamline around the massif instead of
      // letting it plough into the slope. Smoothed gradients -> organic curves.
      const rise = t.gx[i] * vx + t.gy[i] * vy;
      if (rise > 0) {
        const g = Math.hypot(t.gx[i], t.gy[i]);
        if (g > 1e-6) {
          const wrap = Math.min(WRAP_MAX, (rise / WRAP_FULL) * WRAP_MAX);
          let tx = -t.gy[i] / g, ty = t.gx[i] / g; // perpendicular to gradient
          if (tx * vx + ty * vy < 0) { tx = -tx; ty = -ty; } // keep forward
          vx += tx * wrap * base;
          vy += ty * wrap * base;
        }
      }
      avx[i] = vx; avy[i] = vy;
    }
  }
  return {
    width, height, metersPerPixel: mpp,
    envelopeZ: t.envelopeZ, avx, avy,
    uphillX: t.uphillX, uphillY: t.uphillY,
    elevation, windSpeedMs: w.windSpeedMs,
  };
}