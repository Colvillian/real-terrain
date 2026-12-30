// src/core/landforms.js — landform analysis over a TerrainPatch. Pure math:
// no DOM, no MapLibre, no window. Node-testable.
//
// Produces slope/aspect (consistent with slopeAspectAt in terrain.js),
// multi-scale TPI, relative slope position (RSP), the 15–45% band, and a
// per-pixel classification of ridges, draws, benches, and saddles.

import { boxMean, slidingMinMax } from './grid-filters.js';

export const LANDFORM = { NONE: 0, DRAW: 1, RIDGE: 2, BENCH: 3, SADDLE: 4 };

const DEFAULTS = {
  rFineMeters: 75,        // fine TPI radius (tertiary fingers, side draws)
  rBroadMeters: 280,      // broad TPI radius (ridge spines, main drainages)
  rReliefMeters: 350,     // RSP / local relief window radius
  rBenchMeters: 110,      // surrounding-slope radius for benches
  rSmoothMeters: 45,      // smoothing radius before the Hessian
  minReliefMeters: 40,    // minimum local relief for band/bench eligibility
  tpiFineThresh: 3.5,     // meters
  tpiBroadThresh: 12,     // meters
  curvThresh: 0.0008,     // 1/m eigenvalue magnitude for saddles
  benchSlopeMax: 12,      // degrees
  benchMeanSlopeMin: 16,  // degrees
  benchGapMin: 5,         // degrees
  benchRspMin: 0.12,
  benchRspMax: 0.88,
  saddleSlopeMax: 18,     // degrees, smoothed slope
  saddleRspMin: 0.35,
  bandMin: 0.15,
  bandMax: 0.45,
};

const DEG = 180 / Math.PI;

// Clamped nearest-pixel sample (same semantics as elevationAt in terrain.js).
function sampleAt(e, width, height, x, y) {
  const cx = x < 0 ? 0 : x > width - 1 ? width - 1 : x;
  const cy = y < 0 ? 0 : y > height - 1 ? height - 1 : y;
  return e[cy * width + cx];
}

// Slope (deg, [0,90]) and compass aspect (deg, [0,360), -1 when flat) from
// central differences — identical formulas to slopeAspectAt in terrain.js.
function slopeAspectGrid(e, width, height, metersPerPixel) {
  const slopeDeg = new Float32Array(width * height);
  const aspectDeg = new Float32Array(width * height);
  const invM = 1 / metersPerPixel;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const dx = (sampleAt(e, width, height, x + 1, y) -
                  sampleAt(e, width, height, x - 1, y)) * 0.5;
      const dy = (sampleAt(e, width, height, x, y + 1) -
                  sampleAt(e, width, height, x, y - 1)) * 0.5;
      const gx = dx * invM; // elevation change per meter east
      const gy = dy * invM; // elevation change per meter south
      const mag = Math.hypot(gx, gy);
      slopeDeg[i] = Math.atan(mag) * DEG;
      if (mag === 0) {
        aspectDeg[i] = -1;
      } else {
        let a = Math.atan2(-gx, gy) * DEG; // 0=N, 90=E, 180=S, 270=W
        if (a < 0) a += 360;
        aspectDeg[i] = a;
      }
    }
  }
  return { slopeDeg, aspectDeg };
}

function pct(count, total) {
  return total > 0 ? (count / total) * 100 : 0;
}

// Analyze a TerrainPatch. options override any DEFAULTS entry (radii in
// meters, thresholds in meters/degrees as noted). Returns:
// { slopeDeg, aspectDeg, tpiFine, tpiBroad, rsp, localRelief, band15_45,
//   classes, stats }
export function analyzeLandforms(patch, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const { width, height, metersPerPixel, elevation: elev } = patch;
  const n = width * height;
  const px = (meters) => Math.max(0, Math.round(meters / metersPerPixel));

  const rFine = px(o.rFineMeters);
  const rBroad = px(o.rBroadMeters);
  const rRelief = px(o.rReliefMeters);
  const rBench = px(o.rBenchMeters);
  const rSmooth = px(o.rSmoothMeters);

  // Slope & aspect (Float32Array, deg).
  const { slopeDeg, aspectDeg } = slopeAspectGrid(elev, width, height, metersPerPixel);

  // Multi-scale TPI (meters): elevation minus box mean at two radii.
  const tpiFine = new Float32Array(n);
  const tpiBroad = new Float32Array(n);
  const meanFine = boxMean(elev, width, height, rFine);
  const meanBroad = boxMean(elev, width, height, rBroad);
  for (let i = 0; i < n; i++) {
    tpiFine[i] = elev[i] - meanFine[i];
    tpiBroad[i] = elev[i] - meanBroad[i];
  }

  // Relative slope position + 15–45% band.
  const { min, max } = slidingMinMax(elev, width, height, rRelief);
  const rsp = new Float32Array(n);
  const localRelief = new Float32Array(n);
  const band15_45 = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const relief = max[i] - min[i];
    localRelief[i] = relief;
    const r = relief > 1e-3 ? (elev[i] - min[i]) / relief : 0.5;
    rsp[i] = r;
    band15_45[i] =
      relief >= o.minReliefMeters && r >= o.bandMin && r <= o.bandMax ? 1 : 0;
  }

  // Benches need the surrounding mean slope; saddles need the Hessian of a
  // lightly smoothed surface.
  const meanSlope = rBench > 0 ? boxMean(slopeDeg, width, height, rBench) : slopeDeg;
  const smooth = rSmooth > 0 ? boxMean(elev, width, height, rSmooth) : elev;
  const smoothSlope = slopeAspectGrid(smooth, width, height, metersPerPixel).slopeDeg;
  const invM2 = 1 / (metersPerPixel * metersPerPixel);
  const inv4M2 = invM2 * 0.25;

  const classes = new Uint8Array(n);
  const stats = {
    total: n,
    ridge: { count: 0, pct: 0 },
    draw: { count: 0, pct: 0 },
    bench: { count: 0, pct: 0 },
    saddle: { count: 0, pct: 0 },
    none: { count: 0, pct: 0 },
    band15_45: { count: 0, pct: 0 },
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      let cls = LANDFORM.NONE;

      // Saddles (highest priority): hyperbolic curvature on the smoothed
      // surface, gentle smoothed slope, mid-to-upper terrain.
      const zxx = (sampleAt(smooth, width, height, x + 1, y) -
                   2 * smooth[i] +
                   sampleAt(smooth, width, height, x - 1, y)) * invM2;
      const zyy = (sampleAt(smooth, width, height, x, y + 1) -
                   2 * smooth[i] +
                   sampleAt(smooth, width, height, x, y - 1)) * invM2;
      const zxy = (sampleAt(smooth, width, height, x + 1, y + 1) -
                   sampleAt(smooth, width, height, x + 1, y - 1) -
                   sampleAt(smooth, width, height, x - 1, y + 1) +
                   sampleAt(smooth, width, height, x - 1, y - 1)) * inv4M2;
      const tr = zxx + zyy;
      const disc = Math.sqrt(Math.max(0, tr * tr - 4 * (zxx * zyy - zxy * zxy)));
      const k1 = (tr + disc) * 0.5;
      const k2 = (tr - disc) * 0.5;
      if (
        k1 > o.curvThresh && k2 < -o.curvThresh &&
        smoothSlope[i] <= o.saddleSlopeMax &&
        rsp[i] >= o.saddleRspMin
      ) {
        cls = LANDFORM.SADDLE;
      } else if (
        // Benches: low local slope embedded in steeper surroundings,
        // mid-slope position, enough local relief.
        slopeDeg[i] <= o.benchSlopeMax &&
        meanSlope[i] >= o.benchMeanSlopeMin &&
        meanSlope[i] - slopeDeg[i] >= o.benchGapMin &&
        rsp[i] >= o.benchRspMin && rsp[i] <= o.benchRspMax &&
        localRelief[i] >= o.minReliefMeters
      ) {
        cls = LANDFORM.BENCH;
      } else if (
        tpiFine[i] > o.tpiFineThresh || tpiBroad[i] > o.tpiBroadThresh
      ) {
        cls = LANDFORM.RIDGE;
      } else if (
        tpiFine[i] < -o.tpiFineThresh || tpiBroad[i] < -o.tpiBroadThresh
      ) {
        cls = LANDFORM.DRAW;
      }

      classes[i] = cls;
      if (cls === LANDFORM.RIDGE) stats.ridge.count++;
      else if (cls === LANDFORM.DRAW) stats.draw.count++;
      else if (cls === LANDFORM.BENCH) stats.bench.count++;
      else if (cls === LANDFORM.SADDLE) stats.saddle.count++;
      else stats.none.count++;
      if (band15_45[i]) stats.band15_45.count++;
    }
  }

  stats.ridge.pct = pct(stats.ridge.count, n);
  stats.draw.pct = pct(stats.draw.count, n);
  stats.bench.pct = pct(stats.bench.count, n);
  stats.saddle.pct = pct(stats.saddle.count, n);
  stats.none.pct = pct(stats.none.count, n);
  stats.band15_45.pct = pct(stats.band15_45.count, n);

  return { slopeDeg, aspectDeg, tpiFine, tpiBroad, rsp, localRelief, band15_45, classes, stats };
}