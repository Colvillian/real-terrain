// src/core/flow-seams.js — pure vector seam extractor for the collision &
// parting read. The rotor map is bridge-then-smoothed before tracing: a ~28 m
// boxMax first bridges the 1–2 px DEM breaks in the thin 0 mph thermal
// collision line without diluting its peak, then a ~30 m boxMean rounds the
// bridged crest into a single clean sweeping centerline the tracer follows end
// to end — no more 0.78 peak diluted to ~0.15 and shattered into stubs.
// Hysteresis is tuned for that un-diluted field: the rotor mask opens at 0.24
// and a polyline only survives when its peak vertex reaches 0.40, so subtle
// fronts read as solid continuous lines while speckle never does. Parting
// keeps the older ~45 m boxMean (0.08 mask / 0.15 keep / 160 m min) until the
// cyan logic is re-verified visually. minLengthM prunes stubby dashes (rotor
// 200 m, parting 160 m). No skeleton pull: seams follow the energy and shift/
// expand freely when wind is tuned. Per-vertex strength carries the raw
// physical magnitude (0..1) straight to the renderer — never re-normalized.
// Pure math: no DOM, no MapLibre, no window. Node-testable.

import { boxMax, boxMean } from './grid-filters.js';
import { traceRidgeLines } from './line-tracer.js';

const BRIDGE_M = 28;          // rotor boxMax bridging radius (metres)
const SMOOTH_M = 30;          // post-bridge rotor boxMean radius (metres)
const PARTING_SMOOTH_M = 45;  // parting split lines: same coherent radius
const ROTOR_TRACE = 0.24;     // hysteresis: the rotor mask opens here
const ROTOR_KEEP = 0.40;      // a polyline survives only if its peak >= this
const ROTOR_MIN_M = 200;      // prune stubby dashes: only long fronts remain
const PARTING_TRACE = 0.08;   // parting mask opens here (same clean
const PARTING_KEEP = 0.15;    // hysteresis as rotor: speckle never traces
const PARTING_MIN_M = 160;    // long continuous thermal split lines

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// Smooth a diagnostic map and snap it back into 0..1: boxMean's summed-area
// table can leave tiny negative residuals beside strong regions.
function smoothClamped(map, width, height, radiusPx) {
  const out = boxMean(map, width, height, Math.max(1, radiusPx));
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
// Float32Arrays from computeFlowDiagnostics. Rotor seams bridge-then-smooth
// (~28 m boxMax → ~30 m boxMean; hysteresis 0.24 → keep 0.40, min 200 m);
// parting seams trace the ~45 m-smoothed parting map (0.08 → keep 0.15,
// min 160 m). Vertex strength is the raw physical magnitude, never
// re-normalized.
export function extractFlowSeams(patch, diagnostics) {
  const { width, height, metersPerPixel: mpp } = patch;
  const rotorSmooth = smoothClamped(
    boxMax(diagnostics.rotor, width, height, Math.max(1, Math.round(BRIDGE_M / mpp))),
    width, height, Math.max(1, Math.round(SMOOTH_M / mpp)));
  const partingSmooth = smoothClamped(diagnostics.parting, width, height,
    Math.max(1, Math.round(PARTING_SMOOTH_M / mpp)));
  const rotorSeams = traceRidgeLines(rotorSmooth, width, height, mpp, {
    threshold: ROTOR_TRACE, minLengthM: ROTOR_MIN_M, smoothPasses: 2,
    crestMode: 'gradient',
  }).filter((line) => line.some((p) => p.strength >= ROTOR_KEEP));
  const partingSeams = traceRidgeLines(partingSmooth, width, height, mpp, {
    threshold: PARTING_TRACE, minLengthM: PARTING_MIN_M, smoothPasses: 2,
    crestMode: 'gradient',
  }).filter((line) => line.some((p) => p.strength >= PARTING_KEEP));
  return {
    rotorSeams, partingSeams,
    stats: {
      rotorSeams: rotorSeams.length,
      partingSeams: partingSeams.length,
      rotorLenM: totalLengthM(rotorSeams, width, height, mpp),
      partingLenM: totalLengthM(partingSeams, width, height, mpp),
      rotorMeanStrength: meanStrength(rotorSeams),
      partingMeanStrength: meanStrength(partingSeams),
    },
  };
}