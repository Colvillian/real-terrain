// src/core/ridge-skeleton.js — always-cached multi-scale ridge skeleton for a
// TerrainPatch, extracted by D8 flow accumulation on the inverted smoothed
// DEM: water runs up-slope onto the crests, so high-accumulation channels are
// the exact ridge divides — continuous, branching, zero sideways contour
// hooks. Three accumulation tiers (primary spines, secondary fingers,
// tertiary sub-fingers) plus the valley/draw bottoms from the same helper on
// the plain DEM, plus a log-scaled smoothed spine mask that downstream seam
// math reads instead of hardcoding turbulence locations. WeakMap-cached per
// patch. Pure math: no DOM, no MapLibre, no window. Node-testable.

import { boxMean } from './grid-filters.js';
import { traceRidgeLines } from './line-tracer.js';
import { d8FlowAccumulation } from './flow-accum.js';

const CACHE = new WeakMap();

// Tier ladder. areaM2: accumulation threshold in square metres (divided by
// mpp² so the same physical catchment size selects the same pixels at any
// resolution); minLengthM: stray-fragment prune.
const TIERS = [
  { key: 'primary', areaM2: 60000, minLengthM: 220 },
  { key: 'secondary', areaM2: 20000, minLengthM: 130 },
  { key: 'tertiary', areaM2: 8000, minLengthM: 80 },
];
const DRAW_AREA_M2 = 15000;   // valley/draw bottoms: creek & side-draw axes
const PRE_SMOOTH_M = 40;      // boxMean radius (metres) killing 15 m pixel jitter
const SPINE_SMOOTH_M = 45;    // light ~45 m smoothing of the spine mask
const SUPPRESS_RAD = 2;       // px dilation: lower tiers never re-trace on top

// Rasterize traced polylines back to crest pixels (for tier suppression).
function linesToMask(lines, width, height) {
  const mask = new Uint8Array(width * height);
  for (const line of lines) {
    for (const p of line) {
      const x = Math.min(width - 1, Math.max(0, Math.round(p.u * width - 0.5)));
      const y = Math.min(height - 1, Math.max(0, Math.round(p.v * height - 0.5)));
      mask[y * width + x] = 1;
    }
  }
  return mask;
}

// Square dilation by `rad` px: every pixel within the square of a crest pixel
// becomes suppressed, so the next tier stays visually distinct on top.
function dilate(mask, width, height, rad) {
  const out = new Uint8Array(mask);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      for (let dy = -rad; dy <= rad; dy++) {
        const py = y + dy;
        if (py < 0 || py >= height) continue;
        for (let dx = -rad; dx <= rad; dx++) {
          const px = x + dx;
          if (px >= 0 && px < width) out[py * width + px] = 1;
        }
      }
    }
  }
  return out;
}

// getRidgeSkeleton(patch) → { primary, secondary, tertiary, draws,
// spineMask, stats }. Runs once per TerrainPatch (WeakMap cache) and returns
// the identical object on every later call, so seam math and the renderer
// share one solve.
export function getRidgeSkeleton(patch) {
  const hit = CACHE.get(patch);
  if (hit) return hit;
  const { elevation: elev, width, height, metersPerPixel: mpp } = patch;
  const n = width * height;

  // 1. Pre-smooth the DEM (~40 m boxMean) so 15 m pixel jitter and road cuts
  //    can't seed spurious drainage paths.
  const smooth = boxMean(elev, width, height,
    Math.max(1, Math.round(PRE_SMOOTH_M / mpp)));

  // 2. D8 flow accumulation on the inverted DEM: channels are the ridge
  //    divides. Pixels above an area threshold chain into polylines; each
  //    lower tier knocks out the higher tiers' pixels first.
  const inv = new Float32Array(n);
  for (let i = 0; i < n; i++) inv[i] = -smooth[i];
  const acc = d8FlowAccumulation(inv, width, height);
  const cellM2 = mpp * mpp;

  const tiers = {};
  const stats = {};
  let suppress = new Uint8Array(n);
  for (const tier of TIERS) {
    const th = tier.areaM2 / cellM2;
    const work = new Float32Array(acc);
    for (let i = 0; i < n; i++) {
      if (suppress[i]) work[i] = -1e9; // knocked out by a higher tier
    }
    const lines = traceRidgeLines(work, width, height, mpp, {
      threshold: th, minLengthM: tier.minLengthM, smoothPasses: 2,
      crestMode: 'threshold',
    });
    tiers[tier.key] = lines;
    stats[tier.key] = lines.length;
    const fresh = linesToMask(lines, width, height);
    for (let i = 0; i < n; i++) fresh[i] |= suppress[i];
    suppress = dilate(fresh, width, height, SUPPRESS_RAD);
  }

  // 3. Valley/draw bottoms: the same D8 helper on the plain DEM.
  const accDraw = d8FlowAccumulation(smooth, width, height);
  const draws = traceRidgeLines(accDraw, width, height, mpp, {
    threshold: DRAW_AREA_M2 / cellM2, minLengthM: 120, smoothPasses: 2,
    crestMode: 'threshold',
  });
  stats.draws = draws.length;

  // 4. spineMask: log-scaled ridge accumulation over the tertiary divide
  //    threshold (only genuine ridge channels contribute), smoothed ~45 m,
  //    normalized into 0..1. Off-ridge pixels read 0, so the seam boost stays
  //    a ridge ribbon rather than a whole-patch wash.
  const spineFloor = TIERS[TIERS.length - 1].areaM2 / cellM2;
  const spine = new Float32Array(n);
  let max = 0;
  for (let i = 0; i < n; i++) {
    if (acc[i] >= spineFloor) {
      spine[i] = Math.log(acc[i]);
      if (spine[i] > max) max = spine[i];
    }
  }
  const spineSmooth = boxMean(spine, width, height,
    Math.max(1, Math.round(SPINE_SMOOTH_M / mpp)));
  let smoothMax = 0;
  for (const v of spineSmooth) if (v > smoothMax) smoothMax = v;
  if (smoothMax > 0) {
    for (let i = 0; i < n; i++) {
      spineSmooth[i] = Math.min(1, spineSmooth[i] / smoothMax);
    }
  }
  stats.spineMax = max;

  const out = {
    primary: tiers.primary, secondary: tiers.secondary,
    tertiary: tiers.tertiary, draws, spineMask: spineSmooth, stats,
  };
  CACHE.set(patch, out);
  return out;
}