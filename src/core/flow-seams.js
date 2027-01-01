// src/core/flow-seams.js — pure vector seam extractor for the collision &
// parting read. Lightly smooths the rotor map (~45 m) and the diffuse
// parting map (~15 m) so DEM pixel noise doesn't shatter a continuous front, adds a light
// (~18%) continuous weight from the cached ridge skeleton's smoothed
// spineMask to bridge shallow 15 m bumps along real collision fronts — never
// snapping seams onto 1-px polylines, so wind-speed and sun-angle changes
// still physically migrate the seams across the slope — and traces both into
// continuous polylines with the shared tracer in strict gradient mode.
// Per-vertex strength rides along so the renderer can taper seam ends
// smoothly instead of drawing blunt chopped bars. The skeleton never fakes
// collisions: the boost gate sits above the calm max, so where rotorSmooth is
// 0 (calm air, aligned flow) the guided field stays strictly 0.
// Pure math: no DOM, no MapLibre, no window. Node-testable.

import { boxMean } from './grid-filters.js';
import { traceRidgeLines } from './line-tracer.js';

const SMOOTH_M = 45;           // light smoothing radius for rotor (metres)
const PARTING_SMOOTH_M = 15;   // parting is diffuse divergence: lighter smoothing
const BOOST_GATE = 0.36;       // rotorSmooth above which the skeleton weight applies
const BOOST = 0.18;            // light continuity weight along spineMask (15–20%)
const ROTOR_THRESHOLD = 0.38;  // calm 0 mph air (max rotor ~0.35) never traces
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

// extractFlowSeams(patch, diagnostics, skeleton) →
// { rotorSeams, partingSeams, stats }. diagnostics carries the rotor/parting
// Float32Arrays from computeFlowDiagnostics; skeleton is the cached
// getRidgeSkeleton(patch) result (spineMask only).
export function extractFlowSeams(patch, diagnostics, skeleton) {
  const { width, height, metersPerPixel: mpp } = patch;
  const rotorSmooth = smoothClamped(diagnostics.rotor, width, height, mpp, SMOOTH_M);
  const partingSmooth = smoothClamped(diagnostics.parting, width, height, mpp, PARTING_SMOOTH_M);
  // Skeleton-guided rotor continuity: the boost only ever scales existing
  // collision energy above the gate — calm energy stays exactly as-is.
  const rotorGuided = new Float32Array(width * height);
  const mask = skeleton.spineMask;
  for (let i = 0; i < rotorGuided.length; i++) {
    const v = rotorSmooth[i];
    rotorGuided[i] = v >= BOOST_GATE
      ? Math.min(1, v * (1 + BOOST * mask[i]))
      : v;
  }
  const rotorSeams = traceRidgeLines(rotorGuided, width, height, mpp, {
    threshold: ROTOR_THRESHOLD, minLengthM: ROTOR_MIN_M, smoothPasses: 2,
    crestMode: 'gradient',
  });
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
    },
  };
}