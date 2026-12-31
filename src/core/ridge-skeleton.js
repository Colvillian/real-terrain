// src/core/ridge-skeleton.js — always-cached multi-scale ridge skeleton for a
// TerrainPatch, extracted by D8 flow accumulation on the inverted smoothed
// DEM: water runs up-slope onto the crests, so high-accumulation channels are
// the exact ridge divides — continuous, branching, zero sideways contour
// hooks. Three accumulation tiers (primary spines, secondary fingers,
// tertiary sub-fingers) plus the valley/draw bottoms from the same helper on
// the plain DEM, plus smoothed continuous masks for physics: spineMask (ridge
// continuity), drawMask (valley/draw-bottom continuity), drainageArea (log-
// scaled upstream watershed weight). WeakMap-cached per (patch, opts). Pure
// math: no DOM, no MapLibre, no window. Node-testable.

import { boxMean } from './grid-filters.js';
import { traceRidgeLines } from './line-tracer.js';
import { d8FlowAccumulation } from './flow-accum.js';

const CACHE = new WeakMap();

// Tier ladder. areaM2: accumulation threshold in square metres (divided by
// mpp² so the same physical catchment size selects the same pixels at any
// resolution); minLengthM: stray-fragment prune. Gold primary owns the main
// mountain spines; cyan secondary lights up the branching finger ridges
// (short spurs included); coral tertiary catches the smaller sub-fingers.
const TIERS = [
  { key: 'primary', areaM2: 60000, minLengthM: 220 },
  { key: 'secondary', areaM2: 12000, minLengthM: 120 },
  { key: 'tertiary', areaM2: 8000, minLengthM: 70 },
];
const DRAW_AREA_M2 = 15000;   // valley/draw bottoms: creek & side-draw axes
const PRE_SMOOTH_M = 40;      // boxMean radius (metres) killing 15 m pixel jitter
const SPINE_SMOOTH_M = 45;    // light ~45 m smoothing of the spine mask
const DRAW_SMOOTH_M = 45;     // ~45 m smoothing of the draw-bottom mask
const DRAIN_SMOOTH_M = 30;    // light ~30 m smoothing of the watershed field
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

// Log-scale a field over pixels meeting `floor`, boxMean-smooth it, and
// normalize into 0..1 (pixels below the floor read 0). Shared by the three
// continuous masks so smoothing/normalization never drifts between them.
function logSmoothNormalize(src, width, height, floor, radiusPx) {
  const raw = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) {
    if (src[i] >= floor) raw[i] = Math.log(src[i]);
  }
  const out = boxMean(raw, width, height, radiusPx);
  let max = 0;
  for (const v of out) if (v > max) max = v;
  if (max > 0) {
    for (let i = 0; i < out.length; i++) out[i] = Math.min(1, out[i] / max);
  }
  return out;
}

// getRidgeSkeleton(patch, opts?) → { primary, secondary, tertiary, draws,
// spineMask, drawMask, drainageArea, stats }. Runs once per (patch, opts)
// pair (WeakMap cache) and returns the identical object on every later call,
// so seam math and the renderer share one solve. opts overrides the tuned
// defaults — every field optional: preSmoothM, spineSmoothM,
// drawSmoothM, drainSmoothM, tiers [{areaM2, minLengthM}], drawAreaM2,
// drawMinLengthM, spineFloorM2. Used by the viewer with no opts; the
// playground page sweeps them live.
export function getRidgeSkeleton(patch, opts = {}) {
  const sig = JSON.stringify(opts);
  let byOpts = CACHE.get(patch);
  if (!byOpts) { byOpts = new Map(); CACHE.set(patch, byOpts); }
  const hit = byOpts.get(sig);
  if (hit) return hit;
  const { elevation: elev, width, height, metersPerPixel: mpp } = patch;
  const n = width * height;
  const preSmoothM = opts.preSmoothM ?? PRE_SMOOTH_M;
  const tiers = opts.tiers ?? TIERS;
  const drawAreaM2 = opts.drawAreaM2 ?? DRAW_AREA_M2;
  const drawMinLengthM = opts.drawMinLengthM ?? 120;
  const spineFloorM2 = opts.spineFloorM2 ?? tiers[tiers.length - 1].areaM2;

  // 1. Pre-smooth the DEM (~40 m boxMean) so 15 m pixel jitter and road cuts
  //    can't seed spurious drainage paths.
  const smooth = boxMean(elev, width, height,
    Math.max(1, Math.round(preSmoothM / mpp)));

  // 2. D8 flow accumulation on the inverted DEM: channels are the ridge
  //    divides. Pixels above an area threshold chain into polylines; each
  //    lower tier knocks out the higher tiers' pixels first.
  const inv = new Float32Array(n);
  for (let i = 0; i < n; i++) inv[i] = -smooth[i];
  const acc = d8FlowAccumulation(inv, width, height);
  const cellM2 = mpp * mpp;

  const tiersOut = {};
  const stats = {};
  let suppress = new Uint8Array(n);
  for (const tier of tiers) {
    const th = tier.areaM2 / cellM2;
    const work = new Float32Array(acc);
    for (let i = 0; i < n; i++) {
      if (suppress[i]) work[i] = -1e9; // knocked out by a higher tier
    }
    const lines = traceRidgeLines(work, width, height, mpp, {
      threshold: th, minLengthM: tier.minLengthM, smoothPasses: 2,
      crestMode: 'threshold',
    });
    tiersOut[tier.key] = lines;
    stats[tier.key] = lines.length;
    const fresh = linesToMask(lines, width, height);
    for (let i = 0; i < n; i++) fresh[i] |= suppress[i];
    suppress = dilate(fresh, width, height, SUPPRESS_RAD);
  }

  // 3. Valley/draw bottoms: the same D8 helper on the plain DEM.
  const accDraw = d8FlowAccumulation(smooth, width, height);
  const draws = traceRidgeLines(accDraw, width, height, mpp, {
    threshold: drawAreaM2 / cellM2, minLengthM: drawMinLengthM,
    smoothPasses: 2, crestMode: 'threshold',
  });
  stats.draws = draws.length;

  // 4. Continuous masks for physics solvers — smoothed, 0..1, never 1-px
  //    rails. spineMask: log-scaled ridge accumulation over the spine floor
  //    (off-ridge pixels read 0, so the seam boost stays a ridge ribbon).
  //    drawMask: the same over the plain-DEM accumulation — valley/draw-
  //    bottom continuity for drainage and cold-air math.
  const spineFloor = spineFloorM2 / cellM2;
  let spineRawMax = 0;
  for (let i = 0; i < n; i++) {
    if (acc[i] >= spineFloor) {
      const v = Math.log(acc[i]);
      if (v > spineRawMax) spineRawMax = v;
    }
  }
  stats.spineMax = spineRawMax;
  const spineMask = logSmoothNormalize(acc, width, height, spineFloor,
    Math.max(1, Math.round((opts.spineSmoothM ?? SPINE_SMOOTH_M) / mpp)));
  const drawMask = logSmoothNormalize(accDraw, width, height, 2,
    Math.max(1, Math.round((opts.drawSmoothM ?? DRAW_SMOOTH_M) / mpp)));

  // 5. drainageArea: log1p-scaled upstream watershed area in m², lightly
  //    smoothed, normalized 0..1 — major creeks carry more watershed weight
  //    than tiny side dimples. Pixels that collect no flow read 0.
  const drain = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (accDraw[i] >= 2) drain[i] = Math.log1p(accDraw[i] * cellM2);
  }
  const drainageArea = boxMean(drain, width, height,
    Math.max(1, Math.round((opts.drainSmoothM ?? DRAIN_SMOOTH_M) / mpp)));
  let drainSmoothMax = 0;
  for (const v of drainageArea) if (v > drainSmoothMax) drainSmoothMax = v;
  if (drainSmoothMax > 0) {
    for (let i = 0; i < n; i++) {
      drainageArea[i] = Math.min(1, drainageArea[i] / drainSmoothMax);
    }
  }

  const out = {
    primary: tiersOut.primary, secondary: tiersOut.secondary,
    tertiary: tiersOut.tertiary, draws, spineMask, drawMask, drainageArea,
    stats,
  };
  byOpts.set(sig, out);
  return out;
}
