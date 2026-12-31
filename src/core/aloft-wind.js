// src/core/aloft-wind.js — ridge-to-ridge aloft wind field. Pure math only:
// no DOM, no MapLibre, no window. Node-testable.
//
// The wind rides a ridge-line envelope that hugs the rock and bridges holes:
//  1. envelopeZ (m ASL): the ridge-line surface the streamers ride. Over a
//     crest or a broad plateau the ground sits at (or above) the local mean,
//     so the envelope is a few metres above the rock. Over a depression the
//     ground falls below the local mean and the envelope lifts to the bridging
//     rim height, so a streamer arcs hole-to-hole and never plunges into a
//     basin and pops back out. Light smoothing keeps the surface continuous.
//  2. avx/avy (m/s): the ambient wind in the met [-sin(from), +cos(from)]
//     convention, ~1.12x aloft exposure, faded to exactly 0 below 0.4 m/s.
//     Where the smoothed macro gradient rises into the flow a tangential wrap
//     bends the streamline around massifs instead of ploughing into the slope.
//
// The terrain-derived layer is WeakMap-cached per patch; velocity is rebuilt
// per call because the weather scrubs. uphillX/uphillY feed impact detection.

import { slidingMinMax, boxMean } from './grid-filters.js';
import { resolveWeather } from './wind-field.js';

const DEG = Math.PI / 180;
const ENVELOPE_RADIUS_M = 220;  // rim window: bridges holes up to ~440 m
const ENVELOPE_MEAN_M = 120;    // local-mean window that marks depressions
const ENVELOPE_SMOOTH_M = 40;   // light smoothing keeps the ridge line continuous
const DEPTH_K_M = 30;           // depression depth for a full bridge lift
const MIN_CLEAR_AGL = 3;        // m the envelope never sinks below the rock
const HOVER_AGL = 4;            // m the wind rides above the ridge-line surface
const MACRO_RADIUS_M = 220;     // macro-gradient smoothing radius
const ALOFT_GAIN = 1.12;        // aloft exposure over the ambient wind
const CALM_MS = 0.4;            // ambient wind below which aloft wind is 0
const WRAP_FULL = 0.30;         // m/s of uphill component -> full wrap
const WRAP_MAX = 0.55;          // tangential wrap as a fraction of flow speed

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (k) => { const c = clamp01(k); return c * c * (3 - 2 * c); };

// Terrain-derived layer, built once per patch: the ridge-line envelope, the
// macro gradients, and the smoothed uphill unit vectors for impact detection.
function buildTerrainLayer(patch) {
  const { width, height, metersPerPixel: mpp, elevation } = patch;
  const n = width * height;
  const rEnv = Math.max(1, Math.round(ENVELOPE_RADIUS_M / mpp));
  const { max: rim } = slidingMinMax(elevation, width, height, rEnv);
  const rMean = Math.max(1, Math.round(ENVELOPE_MEAN_M / mpp));
  const mean = boxMean(elevation, width, height, rMean);
  const rSm = Math.max(1, Math.round(ENVELOPE_SMOOTH_M / mpp));
  // Ridge-line surface that hugs the rock everywhere except over real
  // depressions. The local mean marks a depression (ground below the local
  // mean); there the envelope lifts to the bridging rim so a streamer arcs
  // hole-to-hole instead of diving. Over crests and broad plateaus the
  // depression is ~0, the lift is ~0, and the wind rides a few metres above
  // the rock instead of floating on the local max.
  const lift = new Float32Array(n);
  const surface = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const depression = mean[i] - elevation[i];
    const k = smoothstep(depression / DEPTH_K_M);
    lift[i] = k * Math.max(0, rim[i] - elevation[i]);
    surface[i] = elevation[i] + HOVER_AGL + lift[i];
  }
  const envelopeZ = boxMean(surface, width, height, rSm);
  // Smoothing can pull the surface below the rock at a sharp crest; clamp it
  // back to a minimum clearance so streamers never clip the ridge they ride.
  for (let i = 0; i < n; i++) {
    const floor = elevation[i] + MIN_CLEAR_AGL;
    if (envelopeZ[i] < floor) envelopeZ[i] = floor;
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