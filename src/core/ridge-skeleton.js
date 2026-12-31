// src/core/ridge-skeleton.js — always-cached multi-scale ridge & finger
// skeleton for a TerrainPatch: positive-TPI crest polylines at three physical
// scales (primary spines, secondary fingers, tertiary sub-fingers) plus a
// smoothed spine-continuity mask that downstream seam math reads instead of
// hardcoding turbulence locations. WeakMap-cached per patch: solved once per
// terrain load and kept hot even while the Ridges HUD layer is hidden.
// Pure math: no DOM, no MapLibre, no window. Node-testable.

import { boxMean } from './grid-filters.js';
import { traceRidgeLines } from './line-tracer.js';

const CACHE = new WeakMap();

// Tier ladder. radiusM: boxMean window (metres) for the TPI reference scale;
// threshold: minimum TPI prominence (metres) to count as crest; minLengthM:
// stray-fragment prune. stampR/weight feed the spineMask crest ribbon.
const TIERS = [
  { key: 'primary', radiusM: 360, threshold: 14, minLengthM: 260, stampR: 4, weight: 1 },
  { key: 'secondary', radiusM: 170, threshold: 7, minLengthM: 150, stampR: 3, weight: 0.55 },
  { key: 'tertiary', radiusM: 75, threshold: 3.5, minLengthM: 90, stampR: 2, weight: 0.3 },
];
const SPINE_SMOOTH_M = 45; // light ~45 m smoothing of the spine mask
const SUPPRESS_RAD = 2;    // px dilation: lower tiers never re-trace on top

// Positive topographic index: elevation minus the box mean over the tier's
// physical reference window. Crests read high, valley floors read negative.
function tierTpi(elev, width, height, mpp, radiusM) {
  const r = Math.max(1, Math.round(radiusM / mpp));
  const mean = boxMean(elev, width, height, r);
  const tpi = new Float32Array(width * height);
  for (let i = 0; i < tpi.length; i++) tpi[i] = elev[i] - mean[i];
  return tpi;
}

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

// Stamp each polyline as a linear-falloff disk ribbon into the spine field;
// overlapping stamps keep the max, so the blend stays continuous along crests.
function stampLines(field, width, height, lines, stampR, weight) {
  for (const line of lines) {
    for (const p of line) {
      const cx = p.u * width, cy = p.v * height;
      const x0 = Math.max(0, Math.floor(cx - stampR));
      const x1 = Math.min(width - 1, Math.ceil(cx + stampR));
      const y0 = Math.max(0, Math.floor(cy - stampR));
      const y1 = Math.min(height - 1, Math.ceil(cy + stampR));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
          if (d > stampR) continue;
          const i = y * width + x;
          const val = weight * (1 - d / stampR);
          if (val > field[i]) field[i] = val;
        }
      }
    }
  }
}

// getRidgeSkeleton(patch) → { primary, secondary, tertiary, spineMask, stats }
// Runs once per TerrainPatch (WeakMap cache) and returns the identical object
// on every later call, so seam math and the renderer share one solve.
export function getRidgeSkeleton(patch) {
  const hit = CACHE.get(patch);
  if (hit) return hit;
  const { elevation: elev, width, height, metersPerPixel: mpp } = patch;
  const tiers = {};
  const stats = {};
  let suppress = new Uint8Array(width * height);
  const spine = new Float32Array(width * height);
  for (const tier of TIERS) {
    const tpi = tierTpi(elev, width, height, mpp, tier.radiusM);
    const work = new Float32Array(tpi);
    for (let i = 0; i < work.length; i++) {
      if (suppress[i]) work[i] = -1e9; // knocked out by a higher tier
    }
    const lines = traceRidgeLines(work, width, height, mpp, {
      threshold: tier.threshold, minLengthM: tier.minLengthM, smoothPasses: 2,
    });
    tiers[tier.key] = lines;
    stats[tier.key] = lines.length;
    const fresh = linesToMask(lines, width, height);
    for (let i = 0; i < fresh.length; i++) fresh[i] |= suppress[i];
    suppress = dilate(fresh, width, height, SUPPRESS_RAD);
    stampLines(spine, width, height, lines, tier.stampR, tier.weight);
  }
  // Light ~45 m smoothing, then normalize the weighted blend into 0..1.
  const smooth = boxMean(spine, width, height,
    Math.max(1, Math.round(SPINE_SMOOTH_M / mpp)));
  let max = 0;
  for (const v of smooth) if (v > max) max = v;
  if (max > 0) {
    for (let i = 0; i < smooth.length; i++) smooth[i] = Math.min(1, smooth[i] / max);
  }
  stats.spineMax = max;
  const out = {
    primary: tiers.primary, secondary: tiers.secondary, tertiary: tiers.tertiary,
    spineMask: smooth, stats,
  };
  CACHE.set(patch, out);
  return out;
}
