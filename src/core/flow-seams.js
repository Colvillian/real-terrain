// src/core/flow-seams.js — pure vector seam extractor for the collision &
// parting read. Lightly smooths the rotor map (~45 m) and the diffuse
// parting map (~15 m) so DEM pixel noise doesn't shatter a continuous front,
// then traces both into continuous polylines with the shared tracer in
// strict gradient mode. Both maps get the same light ~15 m smoothing so
// DEM pixel noise can't shatter a continuous front. Rotor seams trace PURE
// smoothed rotor with hysteresis — the mask opens at 0.12, but a polyline
// only survives when its peak vertex reaches 0.18 — so subtle 0 mph fronts
// read as slim continuous lines while speckle never does. The light radius
// matters: the 0 mph warm-vs-shaded collision is a narrow shadow-terminator
// band that heavy smoothing would dilute below the trace mask. No skeleton
// pull: seams follow the energy and shift/expand freely when wind is tuned.
// Per-vertex strength carries the raw physical magnitude (0..1) straight to
// the renderer, which maps it to tapered opacity and width — never
// re-normalized. Pure math: no DOM, no MapLibre, no window. Node-testable.

import { boxMean } from './grid-filters.js';
import { traceRidgeLines } from './line-tracer.js';

const SMOOTH_M = 15;           // light smoothing radius for rotor (metres)
const PARTING_SMOOTH_M = 15;   // parting is diffuse divergence: same radius
const ROTOR_TRACE = 0.12;      // hysteresis: the rotor mask opens here
const ROTOR_KEEP = 0.18;       // a polyline survives only if its peak >= this
const ROTOR_MIN_M = 90;
const PARTING_THRESHOLD = 0.28;
const PARTING_MIN_M = 75;

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// Smooth a diagnostic map and snap it back into 0..1: boxMean's summed-area
// table can leave tiny negative residuals beside strong regions.
function smoothClamped(map, width, height, mpp, radiusM) {
  const out = boxMean(map, width, height, Math.max(1, Math.round(radiusM / mpp)));
  for (let i = 0; i < out.length; i++) out[i] = clamp01(out[i]);
  return out;
}

// Total polyline length in metres over the traced point arrays.
function totalLengthM(lines, width, height, mpp) {
  let total = 0;
  for (const line of lines) {
    for (let k = 1; k < line.length; k++) {
      total += Math.hypot((line[k].u - line[k - 1].u) * width,
        (line[k].v - line[k - 1].v) * height) * mpp;
    }
  }
  return total;
}

// Mean raw vertex strength across all polylines (0..1) — the HUD/diag read
// of how hard the traced seams are actually firing.
function meanStrength(lines) {
  let sum = 0, count = 0;
  for (const line of lines) {
    for (const p of line) { sum += p.strength; count++; }
  }
  return count ? sum / count : 0;
}

// extractFlowSeams(patch, diagnostics) →
// { rotorSeams, partingSeams, stats }. diagnostics carries the rotor/parting
// Float32Arrays from computeFlowDiagnostics. Rotor seams trace pure smoothed
// rotor (hysteresis 0.12 → keep 0.18, min 90 m); parting seams trace the
// smoothed parting map (0.28, min 75 m). Vertex strength is the raw
// physical magnitude, never re-normalized.
export function extractFlowSeams(patch, diagnostics) {
  const { width, height, metersPerPixel: mpp } = patch;
  const rotorSmooth = smoothClamped(diagnostics.rotor, width, height, mpp, SMOOTH_M);
  const partingSmooth = smoothClamped(diagnostics.parting, width, height, mpp, PARTING_SMOOTH_M);
  const rotorSeams = traceRidgeLines(rotorSmooth, width, height, mpp, {
    threshold: ROTOR_TRACE, minLengthM: ROTOR_MIN_M, smoothPasses: 2,
    crestMode: 'gradient',
  }).filter((line) => line.some((p) => p.strength >= ROTOR_KEEP));
  const partingSeams = traceRidgeLines(partingSmooth, width, height, mpp, {
    threshold: PARTING_THRESHOLD, minLengthM: PARTING_MIN_M, smoothPasses: 2,
    crestMode: 'gradient',
  });
  return {
    rotorSeams, partingSeams,
    stats: {
      rotorSeams: rotorSeams.length,
      partingSeams: partingSeams.length,
      rotorLenM: totalLengthM(rotorSeams, width, height, mpp),
      partingLenM: totalLengthM(partingSeams, width, height, mpp),
      rotorMeanStrength: meanStrength(rotorSeams),
    },
  };
}
