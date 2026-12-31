// src/core/barrier-swirl.js — divergence-free eddies shed where the wind
// crosses a thermal barrier (ridge crests, draw walls). Pure math only: no
// DOM, no MapLibre, no window. Node-testable. O(1)/pixel given the potential.
//
// Extracted from wind-field.js to keep the solver inside the 250-line budget.
// The potential is the band-pass fine(60 m) - broad(120 m) boxMean of the
// DEM; the shed eddy is its curl, so the added flow has no sources/sinks and
// flat ground (zero gradient) stays perfectly smooth.
//
// Handedness is wind-direction-aware: it comes from the signed barrier
// crossing of the synoptic wind across the potential gradient, so reversing
// the wind 180 deg reverses the eddy rotation. Shedding is leeward-biased —
// full strength on faces turned away from the wind (dotUp <= -0.35), fading
// out across cross-ridge faces, and zero on windward noses (dotUp >= 0.20).

import { boxMean } from './grid-filters.js';

export const SWIRL = {
  k: 0.40,            // shed rate: wind speed x barrier-crossing fraction
  max: 1.2,           // m/s cap on the shed eddy speed
  windCap: 0.45,      // shed never exceeds this fraction of the free wind
  radiusM: 60,        // band-pass potential radius (fine side)
  broadRadiusM: 120,  // band-pass potential radius (broad side)
  gain: 14,           // potential-gradient -> eddy-speed gain
  minCross: 0.05,     // head-on wind fraction that sheds eddies at all
  leeDot: 0.20,       // shed only where dot(wind, uphill) is below this
  leeSpan: 0.55,      // dot range over which the leeward weight ramps in
  handEps: 0.05,      // ±(m/s · m/m) band where handedness ramps through zero
};

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (k) => { const c = clamp01(k); return c * c * (3 - 2 * c); };

// Band-pass potential: fine relief minus the broad terrain trend. Its curl
// is divergence-free, so shed eddies swirl without sources/sinks.
export function buildSwirlPotential(elevation, width, height, mpp) {
  const rFine = Math.max(1, Math.round(SWIRL.radiusM / mpp));
  const rBroad = Math.max(1, Math.round(SWIRL.broadRadiusM / mpp));
  const fine = boxMean(elevation, width, height, rFine);
  const broad = boxMean(elevation, width, height, rBroad);
  const psi = new Float32Array(width * height);
  for (let i = 0; i < psi.length; i++) psi[i] = fine[i] - broad[i];
  return psi;
}

// Sheds the eddy at pixel (x, y) into ctx.swirlX/swirlY; returns false when
// the pixel sheds nothing (flat ground, grazing flow, windward nose). ctx
// carries { psi, mpp, width, height, sx, sy, mag, dotUp, ux, uy, windSpeedMs }.
export function barrierSwirl(x, y, i, ctx) {
  const { psi, mpp, width, height, sx, sy, mag, dotUp, ux, uy } = ctx;
  const synMag = Math.hypot(sx, sy);
  if (synMag < 1e-6 || (ux === 0 && uy === 0)) return false; // flat ground
  // Head-on fraction across the uphill axis gates shedding at all.
  const cross = Math.abs(sx * ux + sy * uy) / synMag;
  if (cross <= SWIRL.minCross) return false;
  // Leeward bias: full shed on faces turned away from the wind, none on
  // windward noses — a crest sheds downwind, not identically on both sides.
  const leeW = clamp01((SWIRL.leeDot - dotUp) / SWIRL.leeSpan);
  if (leeW <= 0) return false;
  // Shed cap scales with the free wind: light air sheds light eddies.
  const cap = Math.min(SWIRL.max, SWIRL.windCap * ctx.windSpeedMs);
  const shed = Math.min(cap, SWIRL.k * mag * cross * leeW);

  const xl = x > 0 ? x - 1 : x, xr = x < width - 1 ? x + 1 : x;
  const yu = y > 0 ? y - 1 : y, yd = y < height - 1 ? y + 1 : y;
  const dpx = (psi[y * width + xr] - psi[y * width + xl]) * 0.5 / mpp;
  const dpy = (psi[yd * width + x] - psi[yu * width + x]) * 0.5 / mpp;
  // Handedness: signed barrier crossing — the wind component along the
  // potential gradient (its sign flips when the wind reverses 180 deg).
  // Ramped smoothly through zero over ±handEps: the eddy fades out and
  // rebuilds with opposite rotation instead of jumping 2x across the zero
  // contour. sign() x smoothstep(|.|) keeps hand exactly odd, so the
  // reversal contract stays bit-for-bit.
  const gcross = sx * dpx + sy * dpy;
  const hand = Math.sign(gcross) * smoothstep(clamp01(Math.abs(gcross) / SWIRL.handEps));
  // Curl of the potential, rotated by the handedness: (dψ/dy, -dψ/dx).
  let swirlX = hand * shed * dpy * SWIRL.gain;
  let swirlY = -hand * shed * dpx * SWIRL.gain;
  const sm = Math.hypot(swirlX, swirlY);
  if (sm > cap) { swirlX *= cap / sm; swirlY *= cap / sm; }
  ctx.swirlX = swirlX; ctx.swirlY = swirlY;
  return true;
}