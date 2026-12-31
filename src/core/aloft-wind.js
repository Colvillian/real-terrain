// src/core/aloft-wind.js — ridge-to-ridge aloft wind field. Pure math only:
// no DOM, no MapLibre, no window. Node-testable.
//
// The wind rides a ridge-line envelope that hugs the rock and bridges
// valley-to-ridge:
//  1. envelopeZ (m ASL): the ridge-line surface the streamers ride. Crests,
//     plateaus and flanks rise to the rock within a few metres. The bridge
//     lifts only where a point is the low of its neighbourhood (both 400 m
//     one-sided means above it) AND higher ground exists on BOTH sides within
//     the 350 m one-sided windows — the signature of a crossed valley — and
//     the lift is capped at 50 m so a bridged valley never projects into the
//     sky above the near ridge. Light smoothing keeps it continuous.
//  2. avx/avy (m/s): the ambient wind in the met [-sin(from), +cos(from)]
//     convention, ~1.12x aloft exposure, faded to exactly 0 below 0.4 m/s.
//     Where the smoothed macro gradient rises into the flow a tangential wrap
//     bends the streamline around massifs instead of ploughing into the slope;
//     the lee side of a crest slows and separates (outward push); and a local
//     high (ridge top) squeezes the flow faster. Together these make the wind
//     read as flow — wrap around walls, peel off the lee, accelerate over tops.
//
// The terrain-derived layer is WeakMap-cached per patch; velocity is rebuilt
// per call because the weather scrubs. uphillX/uphillY feed impact detection.

import { slidingMinMax, boxMean } from './grid-filters.js';
import { resolveWeather } from './wind-field.js';

const DEG = Math.PI / 180;
const ENVELOPE_RADIUS_M = 400;  // rim window: bounding ridge tops to bridge to
const ENVELOPE_BOTH_M = 350;    // one-sided window: higher ground on both sides
const ENVELOPE_LOW_M = 400;     // one-sided mean window: point must be the neighbourhood low
const LOW_RAMP_M = 8;           // m of low-point slack before the bridge gate opens
const LIFT_CAP_M = 220;         // m the bridge may lift: true ridge-to-ridge span
const CREST_SPEEDUP = 0.35;     // +35% wind over a ridge top (venturi squeeze)
const LEE_SLOW = 0.30;          // -30% wind and outward push on the lee slope
const CREST_GATE_M = 14;        // rim depth below which the crest squeeze fires
const CREST_K_M = 10;           // m of depth ramp for the crest mask
const CREST_TOP_M = 30;         // ring radius for the local-convexity test
const ENVELOPE_SMOOTH_M = 30;   // light smoothing keeps the ridge line continuous
const VALLEY_MASK_M = 90;       // valley-mask smoothing: spreads the bridge edge
const DEPTH_GATE_M = 30;        // rim depth before a bridge lift starts
const BOTH_GATE_M = 15;         // one-sided rise that marks a valley floor
const DEPTH_K_M = 20;           // depression depth for a full bridge lift
const MIN_CLEAR_AGL = 3;        // m the envelope never sinks below the rock
const HOVER_AGL = 4;            // m the wind rides above the ridge-line surface
const MACRO_RADIUS_M = 220;     // macro-gradient smoothing radius
const ALOFT_GAIN = 1.12;        // aloft exposure over the ambient wind
const CALM_MS = 0.4;            // ambient wind below which aloft wind is 0
const WRAP_FULL = 0.30;         // m/s of uphill component -> full wrap
const WRAP_MAX = 0.55;          // tangential wrap as a fraction of flow speed

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (k) => { const c = clamp01(k); return c * c * (3 - 2 * c); };

// One-sided sliding max along each row: west[i] = max over [i-r, i],
// east[i] = max over [i, i+r]. Monotonic deque per row, O(n).
function sideMax(elevation, width, height, r) {
  const west = new Float32Array(width * height);
  const east = new Float32Array(width * height);
  const dq = new Int32Array(width);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let head = 0, tail = 0;
    for (let x = 0; x < width; x++) {
      while (tail > head && elevation[row + dq[tail - 1]] <= elevation[row + x]) tail--;
      dq[tail++] = x;
      while (dq[head] < x - r) head++;
      west[row + x] = elevation[row + dq[head]];
    }
    head = 0; tail = 0;
    for (let x = width - 1; x >= 0; x--) {
      while (tail > head && elevation[row + dq[tail - 1]] <= elevation[row + x]) tail--;
      dq[tail++] = x;
      while (dq[head] > x + r) head++;
      east[row + x] = elevation[row + dq[head]];
    }
  }
  return { west, east };
}

// One-sided sliding mean along each row: west[i] = mean over [i-r, i],
// east[i] = mean over [i, i+r]. Running sum per row, O(n).
function sideMean(elevation, width, height, r) {
  const west = new Float32Array(width * height);
  const east = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let acc = 0;
    for (let x = 0; x < width; x++) {
      acc += elevation[row + x];
      if (x >= r) acc -= elevation[row + x - r];
      west[row + x] = acc / Math.min(x + 1, r + 1);
    }
    acc = 0;
    for (let x = width - 1; x >= 0; x--) {
      acc += elevation[row + x];
      if (width - 1 - x >= r) acc -= elevation[row + x + r];
      east[row + x] = acc / Math.min(width - x, r + 1);
    }
  }
  return { west, east };
}

// Terrain-derived layer, built once per patch: the ridge-line envelope, the
// macro gradients, and the smoothed uphill unit vectors for impact detection.
function buildTerrainLayer(patch) {
  const { width, height, metersPerPixel: mpp, elevation } = patch;
  const n = width * height;
  const rEnv = Math.max(1, Math.round(ENVELOPE_RADIUS_M / mpp));
  const { max: rim } = slidingMinMax(elevation, width, height, rEnv);
  const rBoth = Math.max(1, Math.round(ENVELOPE_BOTH_M / mpp));
  const { west: rimW, east: rimE } = sideMax(elevation, width, height, rBoth);
  const rLow = Math.max(1, Math.round(ENVELOPE_LOW_M / mpp));
  const { west: meanW, east: meanE } = sideMean(elevation, width, height, rLow);
  const rSm = Math.max(1, Math.round(ENVELOPE_SMOOTH_M / mpp));
  const rVm = Math.max(1, Math.round(VALLEY_MASK_M / mpp));
  // Rim depth and crest mask: depth feeds the bridge lift below; crest (rock
  // near the bounding rim) marks where the wind squeezes over the top and
  // accelerates, and whose lee side slows and separates.
  const depth = new Float32Array(n);
  const crest = new Float32Array(n);
  const rTop = Math.max(1, Math.round(CREST_TOP_M / mpp));
  const ring = boxMean(elevation, width, height, rTop);
  for (let i = 0; i < n; i++) {
    const d = Math.max(0, rim[i] - elevation[i]);
    depth[i] = d;
    // A crest is a LOCAL high: shallow rim depth AND convex over the ring.
    // Flat ground has depth 0 but zero convexity, so it never accelerates.
    const convex = elevation[i] - ring[i];
    crest[i] = smoothstep((CREST_GATE_M - d) / CREST_K_M)
      * smoothstep((convex - 0.5) / 1.5);
  }
  // Ridge-line surface that hugs the rock and bridges valley-to-ridge. The
  // bridge fires only where higher ground exists on BOTH sides within the
  // 350 m one-sided windows — the physical signature of a valley the wind
  // crosses: a crest has no rise on either side and hugs, a flank has the
  // rise on one side only and hugs (the wind climbs the wall and strikes
  // it), a valley floor or draw has it on both. On top of that the point must
  // be the low of its neighbourhood: both 400 m one-sided means above it, so
  // a flank overlooking a narrow draw (whose floor sits below the mean) hugs
  // instead of floating. HOW HIGH it bridges is the rim depth (capped at 220 m
  // so a very deep basin stays under the skyline): the wind arcs ridge-to-ridge
  // across the span. The valley mask is smoothed over 90 m before it lifts, so
  // the bridge ramps on and off gradually instead of stepping: a fast
  // streamer chases the rising envelope without dipping into the valley
  // entrance. Crests, plateaus and flanks ride a few metres above the rock;
  // valley floors and draws lift under the cap, so streamers arc across the
  // span and still strike the opposite wall.
  const mask = new Float32Array(n);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const elev = elevation[i];
      const riseW = rimW[i] - elev;
      const riseE = rimE[i] - elev;
      const depth = Math.max(0, rim[i] - elev);
      const low = Math.min(meanW[i], meanE[i]) - elev;
      mask[i] = smoothstep(low / LOW_RAMP_M)
        * smoothstep((Math.min(riseW, riseE) - BOTH_GATE_M) / 10)
        * smoothstep((depth - DEPTH_GATE_M) / DEPTH_K_M);
    }
  }
  const maskS = boxMean(mask, width, height, rVm);
  const lift = new Float32Array(n);
  const surface = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    lift[i] = maskS[i] * Math.min(depth[i], LIFT_CAP_M);
    surface[i] = elevation[i] + HOVER_AGL + lift[i];
  }
  const envelopeZ = boxMean(surface, width, height, rSm);
  // Smoothing can pull the surface below the rock at a sharp crest; clamp it
  // back to a minimum clearance so streamers never clip the ridge they ride.
  for (let i = 0; i < n; i++) {
    const floor = elevation[i] + MIN_CLEAR_AGL;
    if (envelopeZ[i] < floor) envelopeZ[i] = floor;
  }

  const rMac = Math.max(1, Math.round(MACRO_RADIUS_M / mpp));
  const macro = boxMean(elevation, width, height, rMac);
  const gx = new Float32Array(n), gy = new Float32Array(n);
  const inv2 = 1 / (2 * mpp);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const xm = x > 0 ? i - 1 : i, xp = x < width - 1 ? i + 1 : i;
      const ym = y > 0 ? i - width : i, yp = y < height - 1 ? i + width : i;
      gx[i] = (macro[xp] - macro[xm]) * inv2;  // dZ/dx, east-positive
      gy[i] = (macro[yp] - macro[ym]) * inv2;  // dZ/dy, south-positive
    }
  }
  const uphillX = new Float32Array(n), uphillY = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const g = Math.hypot(gx[i], gy[i]);
    if (g > 1e-6) { uphillX[i] = gx[i] / g; uphillY[i] = gy[i] / g; }
  }
  return { envelopeZ, gx, gy, uphillX, uphillY, depth, crest };
}

const CACHE = new WeakMap();

// The aloft field for `patch` under `weather`:
// { width, height, metersPerPixel, envelopeZ, avx, avy, uphillX, uphillY,
//   elevation, windSpeedMs }. Terrain layer is cached per patch; velocities
// are rebuilt every call (the weather sliders scrub them live).
export function getAloftField(patch, weather) {
  let t = CACHE.get(patch);
  if (!t) { t = buildTerrainLayer(patch); CACHE.set(patch, t); }
  const { width, height, metersPerPixel: mpp, elevation } = patch;
  const n = width * height;
  const w = resolveWeather(weather);

  // Synoptic ambient, met convention, aloft gain, calm fade to exactly 0.
  const fromRad = w.windFromDeg * DEG;
  const gate = smoothstep(w.windSpeedMs / CALM_MS);
  const base = w.windSpeedMs * ALOFT_GAIN * gate;
  const synX = -Math.sin(fromRad) * base;
  const synY = Math.cos(fromRad) * base;

  const avx = new Float32Array(n), avy = new Float32Array(n);
  if (base > 0) {
    for (let i = 0; i < n; i++) {
      let vx = synX, vy = synY;
      // Tangential wrap where the macro terrain rises into the flow: the
      // smoothed gradient bends the streamline around the massif instead of
      // letting it plough into the slope. Smoothed gradients -> organic curves.
      const rise = t.gx[i] * vx + t.gy[i] * vy;
      const g = Math.hypot(t.gx[i], t.gy[i]);
      if (rise > 0) {
        if (g > 1e-6) {
          const wrap = Math.min(WRAP_MAX, (rise / WRAP_FULL) * WRAP_MAX);
          let tx = -t.gy[i] / g, ty = t.gx[i] / g; // perpendicular to gradient
          if (tx * vx + ty * vy < 0) { tx = -tx; ty = -ty; } // keep forward
          vx += tx * wrap * base;
          vy += ty * wrap * base;
        }
      } else if (g > 1e-6) {
        // Lee side of a crest: the flow descends, slows and separates — an
        // outward push along the downhill gradient so streamers peel off the
        // wall instead of sticking to it.
        const lee = Math.min(1, -rise / WRAP_FULL);
        vx *= 1 - LEE_SLOW * lee;
        vy *= 1 - LEE_SLOW * lee;
        vx += (t.gx[i] / g) * lee * base * 0.25;
        vy += (t.gy[i] / g) * lee * base * 0.25;
      }
      // Ridge-top squeeze: wind accelerates over the crest.
      const squeeze = 1 + CREST_SPEEDUP * t.crest[i];
      vx *= squeeze; vy *= squeeze;
      avx[i] = vx; avy[i] = vy;
    }
  }
  return {
    width, height, metersPerPixel: mpp,
    envelopeZ: t.envelopeZ, avx, avy,
    uphillX: t.uphillX, uphillY: t.uphillY,
    elevation, windSpeedMs: w.windSpeedMs,
  };
}