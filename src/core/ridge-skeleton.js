// src/core/ridge-skeleton.js — always-cached multi-scale ridge skeleton for a
// TerrainPatch, extracted by D8 flow accumulation on the inverted smoothed
// DEM. Each tier walks the D8 downstream pointers as a tree — headwaters
// follow dir[i] to the peak — so every polyline is 1-px wide and
// tree-structured by construction (no lawnmower blobs on wide domes). Three
// accumulation tiers plus valley draws, plus smoothed continuous masks for
// physics: spineMask, drawMask, drainageArea. WeakMap-cached per (patch,
// opts). Pure math: no DOM, no MapLibre, no window. Node-testable.

import { boxMean } from './grid-filters.js';
import { d8FlowAccumulation } from './flow-accum.js';
import { bridgeSaddles } from './saddle-bridge.js';
import { traceTierChains } from './ridge-trace.js';

const CACHE = new WeakMap();

// Tier ladder. areaM2: accumulation threshold in m² (divided by mpp², so the
// same physical catchment selects the same pixels at any resolution);
// minLengthM: stray-fragment prune. relief: gate headwaters on tpiBroad > 0
// (positive broad-scale relief) so flat valley floors never light up.
// fine: minimum fine-scale TPI (m) for active headwaters — planar hillsides
// (tpiFine ≈ 0) can never hatch parallel D8 zebra stripes. gain: minimum
// lateral convergence (accumulation px gained per step) — unbranched lanes
// on broad convex faces gain ≈ 1 px/step and die; true spurs collect both
// flanks and pass. Primary stays ungated so divides stay continuous.
const TIERS = [
  { key: 'primary', areaM2: 60000, minLengthM: 220 },
  { key: 'secondary', areaM2: 12000, minLengthM: 120, fine: 1.0, gain: 2.2 },
  { key: 'tertiary', areaM2: 4500, minLengthM: 55, relief: true, fine: 1.5, gain: 2.2 },
];
const DRAW_AREA_M2 = 15000;   // valley/draw bottoms: creek & side-draw axes
const PRE_SMOOTH_M = 30;      // per-pass boxMean radius (metres), applied twice
const SPINE_SMOOTH_M = 45;    // light ~45 m smoothing of the spine mask
const DRAW_SMOOTH_M = 45;     // ~45 m smoothing of the draw-bottom mask
const DRAIN_SMOOTH_M = 30;    // light ~30 m smoothing of the watershed field
const SUPPRESS_RAD = 2;       // px dilation: lower tiers never re-trace on top
const LATERAL_RAD = 2;        // px dilation: same-tier parallel siblings excluded
const TPI_BROAD_M = 280;      // broad TPI radius (metres) for the relief gate
const TPI_FINE_M = 70;        // fine TPI radius (metres) for the convexity gate

// Walk one tier's D8 parent tree via traceTierChains (descending-accumulation
// headwaters + lateral exclusion), optionally bridge short saddle gaps between
// chain endpoints, then smooth and prune by length.
function traceTree(acc, dir, width, height, mpp, th, minLengthM,
  tierOf, tierIdx, suppress, field, bridge, claimed, reliefGate, dilateRad, gainMin) {
  let chains = traceTierChains(acc, dir, width, height, th,
    tierOf, suppress, claimed, reliefGate, dilateRad);
  if (gainMin != null) chains = chains.filter((pts) => {
    let end = pts.length - 1, steps = end;
    if (tierOf && tierOf[pts[end]] > 0) { end--; steps--; } // junction snap px
    return steps >= 1 && (acc[pts[end]] - acc[pts[0]]) / steps >= gainMin;
  });
  if (bridge) chains = bridgeSaddles(chains, field, width, height, bridge);
  const out = [];
  for (const pts of chains) {
    let px = pts.map((i) => i % width);
    let py = pts.map((i) => (i - (i % width)) / width);
    for (let pass = 0; pass < 2; pass++) { // 3-point moving average, ends fixed
      const nu = px.slice(), nv = py.slice();
      for (let k = 1; k < pts.length - 1; k++) {
        nu[k] = (px[k - 1] + px[k] + px[k + 1]) / 3;
        nv[k] = (py[k - 1] + py[k] + py[k + 1]) / 3;
      }
      px = nu; py = nv;
    }
    let lenPx = 0;
    for (let k = 1; k < pts.length; k++)
      lenPx += Math.hypot(px[k] - px[k - 1], py[k] - py[k - 1]);
    if (lenPx * mpp < minLengthM) continue;
    out.push({ lengthM: lenPx * mpp, points: pts.map((i, k) => ({
      u: (px[k] + 0.5) / width, v: (py[k] + 0.5) / height, strength: acc[i] })) });
  }
  out.sort((a, b) => b.lengthM - a.lengthM);
  return out.map((l) => l.points);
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

// Square dilation by `rad` px: pixels near a crest pixel become suppressed.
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
// normalize into 0..1. Shared by the continuous masks so they never drift.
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
// spineMask, drawMask, drainageArea, stats }. WeakMap-cached per (patch,
// opts); opts overrides the tuned defaults — every field optional:
// preSmoothM, spineSmoothM, drawSmoothM, drainSmoothM,
// tiers [{areaM2, minLengthM}], drawAreaM2, drawMinLengthM, spineFloorM2.
// Saddle bridging (on by default; saddleBridge:false disables): merges chain
// endpoints across short gaps when the smoothed elevation stays within
// saddleTolM and both chains head into the bridge (saddleCos). Knobs:
// saddleMaxGapPx (7), saddleSteps (8), saddleTolM (25), saddleCos (0.5).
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
  const saddle = opts.saddleBridge === false ? null : {
    maxGap: opts.saddleMaxGapPx ?? 7,
    steps: opts.saddleSteps ?? 8,
    tolM: opts.saddleTolM ?? 25,
    cos: opts.saddleCos ?? 0.5,
  };

  // 1. Pre-smooth: two light ~30 m boxMean passes kill pixel jitter and let
  //    broad rounded noses converge onto a single crest.
  const preR = Math.max(1, Math.round(preSmoothM / mpp));
  const smooth = boxMean(boxMean(elev, width, height, preR), width, height, preR);

  // 2. D8 accumulation on the inverted DEM: channels are the ridge divides.
  //    Strict accumulation sets thresholds/masks; a second tie-broken pass
  //    supplies the downstream pointers. Each lower tier knocks out the
  //    higher tiers' pixels first.
  const inv = new Float32Array(n);
  for (let i = 0; i < n; i++) inv[i] = -smooth[i];
  const acc = d8FlowAccumulation(inv, width, height);
  const dir = new Int32Array(n);
  d8FlowAccumulation(inv, width, height, dir, true);
  const cellM2 = mpp * mpp;

  // Broad-scale TPI for the tertiary relief gate: positive = on a ridge, so
  // flat valley floors never light up the lowest tier.
  const tpiBroad = new Float32Array(n);
  {
    const meanBroad = boxMean(smooth, width, height,
      Math.max(1, Math.round(TPI_BROAD_M / mpp)));
    for (let i = 0; i < n; i++) tpiBroad[i] = smooth[i] - meanBroad[i];
  }
  // Fine-scale TPI for the convexity gate: planar hillsides read ≈ 0, true
  // finger ridges and spur noses read positive.
  const tpiFine = new Float32Array(n);
  {
    const meanFine = boxMean(smooth, width, height,
      Math.max(1, Math.round(TPI_FINE_M / mpp)));
    for (let i = 0; i < n; i++) tpiFine[i] = smooth[i] - meanFine[i];
  }

  const tiersOut = {};
  const stats = {};
  const tierOf = new Int8Array(n); // 0 = untraced; tier index once traced
  let suppress = new Uint8Array(n);
  let tierIdx = 0;
  for (const tier of tiers) {
    tierIdx++;
    const claimed = new Uint8Array(n); // fresh lateral buffer per tier
    let gate = null;
    if (tier.fine != null) {
      gate = new Float32Array(n);
      for (let i = 0; i < n; i++)
        gate[i] = tier.relief ? Math.min(tpiFine[i] - tier.fine, tpiBroad[i])
          : tpiFine[i] - tier.fine;
    }
    const lines = traceTree(acc, dir, width, height, mpp,
      tier.areaM2 / cellM2, tier.minLengthM, tierOf, tierIdx, suppress,
      smooth, saddle, claimed, gate, LATERAL_RAD, tier.gain ?? null);
    tiersOut[tier.key] = lines;
    stats[tier.key] = lines.length;
    const fresh = linesToMask(lines, width, height);
    for (let i = 0; i < n; i++) if (fresh[i]) tierOf[i] = tierIdx;
    for (let i = 0; i < n; i++) fresh[i] |= suppress[i];
    suppress = dilate(fresh, width, height, SUPPRESS_RAD);
  }

  // 3. Valley/draw bottoms: the same D8 walk on the plain DEM.
  const dirDraw = new Int32Array(n);
  const accDraw = d8FlowAccumulation(smooth, width, height, dirDraw);
  const draws = traceTree(accDraw, dirDraw, width, height, mpp,
    drawAreaM2 / cellM2, drawMinLengthM, null, 0, null, null, null, null, 0, null);
  stats.draws = draws.length;

  // 4. Continuous masks for physics — smoothed, 0..1, never 1-px rails.
  //    spineMask: log-scaled ridge accumulation over the spine floor;
  //    drawMask: the same over the plain-DEM accumulation.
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

  // 5. drainageArea: log1p-scaled upstream watershed area in m², smoothed,
  //    normalized 0..1. Pixels that collect no flow read 0.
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
