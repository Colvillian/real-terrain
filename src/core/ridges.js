// src/core/ridges.js — ridge-crest centerlines over a TerrainPatch. Pure math:
// no DOM, no MapLibre, no window. Node-testable.
//
// Thin the crest zones of positive fine-scale TPI down to 1-pixel
// centerlines (threshold + row-wise highest-point thinning with gap
// bridging), chain connected crest pixels into polylines (same adjacency-walk
// idea as the contour worker), and tier each line by its mean fine-TPI
// prominence along the spine (broad TPI stays available for options overrides):
//   PRIMARY   gold    — main ridge spines
//   SECONDARY cyan    — finger ridges
//   TERTIARY  coral   — sub-fingers
// Output points are normalized [0..1] patch coordinates so any viewport can
// scale them; no filled polygons or washes are produced.

import { boxMean } from './grid-filters.js';

export const RIDGE_TIER = { PRIMARY: 0, SECONDARY: 1, TERTIARY: 2 };

const DEFAULTS = {
  rFineMeters: 60,     // fine TPI radius: crest-zone detection
  rBroadMeters: 280,   // broad TPI radius: prominence tiering
  crestThresh: 4.0,    // meters of fine TPI above which a pixel is crest zone
  minLinePx: 30,       // drop chained lines shorter than this (pixels)
  primaryM: 6,         // mean fine TPI at or above this -> gold spine
  secondaryM: 4,       // mean fine TPI at or above this -> cyan finger
};

// Extract tiered ridge-crest polylines from a TerrainPatch. Returns
// { lines: [{ pts: Float32Array [x0,y0,x1,y1,...] normalized, tier,
//              prominence, lengthPx }], stats: { count, byTier: [n,n,n] } }.
export function extractRidgeLines(patch, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const { width, height, metersPerPixel: mpp, elevation: elev } = patch;
  const n = width * height;
  const rFine = Math.max(1, Math.round(o.rFineMeters / mpp));
  const rBroad = Math.max(1, Math.round(o.rBroadMeters / mpp));

  // Multi-scale TPI: elevation minus box mean at two radii (meters).
  const meanFine = boxMean(elev, width, height, rFine);
  const meanBroad = boxMean(elev, width, height, rBroad);
  const tpiFine = new Float32Array(n);
  const tpiBroad = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    tpiFine[i] = elev[i] - meanFine[i];
    tpiBroad[i] = elev[i] - meanBroad[i];
  }

  // Crest mask thinned to 1-px centerlines: threshold positive fine TPI,
  // then thin row-wise onto each crest run's highest point and bridge the
  // row-to-row gaps. Strict local maxima are useless here — real DEM noise
  // shatters them into isolated single pixels — and morphological thinning
  // drifts off-axis on symmetric crest zones.
  const crest = new Uint8Array(n);
  for (let i = 0; i < n; i++) crest[i] = tpiFine[i] > o.crestThresh ? 1 : 0;
  thinCrestRows(crest, tpiFine, width, height);

  // Chain crest pixels (8-connectivity) into ordered polylines. Each
  // component is walked from its endpoint; leftover branch pixels start
  // follow-on lines so junctions never merge into one tangled path.
  const seen = new Uint8Array(n);
  const comp = [];
  const lines = [];
  const pushLine = (idxs) => {
    if (idxs.length < o.minLinePx) return;
    let prom = 0;
    const pts = new Float32Array(idxs.length * 2);
    for (let k = 0; k < idxs.length; k++) {
      const i = idxs[k];
      prom += tpiFine[i];
      pts[k * 2] = (i % width) / (width - 1);
      pts[k * 2 + 1] = Math.floor(i / width) / (height - 1);
    }
    prom /= idxs.length;
    const tier = prom >= o.primaryM ? RIDGE_TIER.PRIMARY
      : prom >= o.secondaryM ? RIDGE_TIER.SECONDARY : RIDGE_TIER.TERTIARY;
    lines.push({ pts, tier, prominence: prom, lengthPx: idxs.length });
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const start = y * width + x;
      if (!crest[start] || seen[start]) continue;
      // Flood-fill the connected component, tracking 8-neighbour degree.
      comp.length = 0;
      const deg = new Map();
      const stack = [start];
      seen[start] = 1;
      while (stack.length) {
        const i = stack.pop();
        comp.push(i);
        const cx = i % width, cy = (i - cx) / width;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const xx = cx + dx, yy = cy + dy;
            if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
            const j = yy * width + xx;
            if (!crest[j]) continue;
            deg.set(j, (deg.get(j) || 0) + 1);
            if (!seen[j]) { seen[j] = 1; stack.push(j); }
          }
        }
      }
      // Walk from an endpoint (degree 1) when one exists for clean spines.
      let cur = comp[0];
      for (const i of comp) if ((deg.get(i) || 0) <= 1) { cur = i; break; }
      const inComp = new Set(comp);
      const walked = [cur];
      inComp.delete(cur);
      for (;;) {
        const cx = cur % width, cy = (cur - cx) / width;
        let next = -1;
        for (let dy = -1; dy <= 1 && next < 0; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const xx = cx + dx, yy = cy + dy;
            if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
            const j = yy * width + xx;
            if (inComp.has(j)) { next = j; break; }
          }
        }
        if (next < 0) break;
        inComp.delete(next);
        walked.push(next);
        cur = next;
      }
      pushLine(walked);
      // Branch leftovers become follow-on lines.
      while (inComp.size) {
        let first = -1;
        for (const i of inComp) { first = i; break; }
        const branch = [first];
        inComp.delete(first);
        cur = first;
        for (;;) {
          const cx = cur % width, cy = (cur - cx) / width;
          let next = -1;
          for (let dy = -1; dy <= 1 && next < 0; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const xx = cx + dx, yy = cy + dy;
              if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
              const j = yy * width + xx;
              if (inComp.has(j)) { next = j; break; }
            }
          }
          if (next < 0) break;
          inComp.delete(next);
          branch.push(next);
          cur = next;
        }
        pushLine(branch);
      }
    }
  }

  const byTier = [0, 0, 0];
  for (const l of lines) byTier[l.tier]++;
  return { lines, stats: { count: lines.length, byTier } };
}

// Thin the binary crest mask to 1-px centerlines: per row, keep the highest
// fine-TPI pixel of each crest run, then bridge row-to-row gaps (filling the
// intermediate columns one row up) so the skeleton stays 8-connected.
// Symmetric crest zones collapse onto their exact spine; real-terrain crests
// follow their highest points.
function thinCrestRows(mask, tpi, width, height) {
  const rows = [];
  for (let y = 0; y < height; y++) {
    const xs = [];
    let runStart = -1;
    for (let x = 0; x <= width; x++) {
      const on = x < width && mask[y * width + x];
      if (on && runStart < 0) runStart = x;
      if (!on && runStart >= 0) {
        let best = runStart;
        for (let k = runStart + 1; k < x; k++) {
          if (tpi[y * width + k] > tpi[y * width + best]) best = k;
        }
        xs.push(best);
        runStart = -1;
      }
    }
    rows.push(xs);
  }
  // Top-down bridging: rows[y-1] is final when row y is processed.
  for (let y = 1; y < height; y++) {
    const prev = rows[y - 1];
    if (!prev.length || !rows[y].length) continue;
    const adds = [];
    for (const x of rows[y]) {
      let bestD = Infinity, bestX = -1;
      for (const px of prev) {
        const d = Math.abs(px - x);
        if (d < bestD) { bestD = d; bestX = px; }
      }
      if (bestD <= 1) continue;
      const lo = Math.min(bestX, x), hi = Math.max(bestX, x);
      for (let k = lo + 1; k < hi; k++) adds.push(k);
    }
    for (const ax of adds) prev.push(ax);
  }
  const kept = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (const x of rows[y]) kept[y * width + x] = 1;
  }
  mask.set(kept);
}