// src/core/flow-diagnostics.js — turbulence & split-zone diagnostics over a
// computeWindField() result. Pure math only: no DOM, no MapLibre, no window.
// Node-testable. O(W·H).
//
// Reads the component split the solver exposes (thermVx/thermVy thermal flow,
// synVx/synVy synoptic+swirl flow) plus vx/vy/speed, and returns five
// normalized 0..1 Float32Array maps:
//   clash        opposing thermal vs synoptic flow: the geometric mean
//                sqrt(|vT|·|vS|) of the two component magnitudes, smooth-gated
//                above ~0.4 m/s, times the angle factor (1 − dot)/2 — 1 when
//                the two streams run exactly opposed, 0 when aligned.
//   shear        |∂vy/∂x − ∂vx/∂y| by central differences over 2·mpp,
//                normalized against SHEAR_FULL.
//   turbulence   clamp01(0.65·clash + 0.55·shear), then a 1 px boxMean so
//                seams read as bands, not single-pixel speckle.
//   convergence  negative divergence (∂vx/∂x + ∂vy/∂y), lightly smoothed and
//                soft-gated by local speed so dead calm reads exactly 0.
//   separation   positive divergence, same treatment.
// Plus summary stats for the HUD and diag scripts.

import { boxMean } from './grid-filters.js';

const CLASH_GATE_LO = 0.4;   // m/s: geometric-mean magnitude where the gate opens
const CLASH_GATE_HI = 1.4;   // m/s: gate fully open above this
const SHEAR_FULL = 0.10;     // 1/s: shear magnitude at full intensity
const DIV_FULL = 0.08;       // 1/s: divergence magnitude at full intensity
const SPEED_GATE = 0.5;      // m/s: local speed that fully unlocks conv/sep
export const TURB_SMOOTH_RADIUS = 1; // px: boxMean radius for the turbulence map
export const TURB_WOBBLE = 0.35;     // turbulence level where particle wobble starts

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (k) => {
  const c = clamp01(k);
  return c * c * (3 - 2 * c);
};

function meanMax(map) {
  let sum = 0, max = 0;
  for (let i = 0; i < map.length; i++) {
    sum += map[i];
    if (map[i] > max) max = map[i];
  }
  return { mean: map.length ? sum / map.length : 0, max };
}

export function computeFlowDiagnostics(field) {
  const {
    width, height, metersPerPixel: mpp,
    vx, vy, speed, thermVx, thermVy, synVx, synVy,
  } = field;
  const n = width * height;
  const clash = new Float32Array(n);
  const shear = new Float32Array(n);
  const turbRaw = new Float32Array(n);
  const convRaw = new Float32Array(n);
  const sepRaw = new Float32Array(n);
  const inv2mpp = 1 / (2 * mpp);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;

      // Clash: opposed thermal vs synoptic streams. Angle factor from the
      // unit-vector dot product; magnitude gate on the geometric mean.
      const tMag = Math.hypot(thermVx[i], thermVy[i]);
      const sMag = Math.hypot(synVx[i], synVy[i]);
      let angle = 0;
      if (tMag > 1e-6 && sMag > 1e-6) {
        const dot = (thermVx[i] * synVx[i] + thermVy[i] * synVy[i]) / (tMag * sMag);
        angle = (1 - dot) * 0.5;
      }
      const gm = Math.sqrt(tMag * sMag);
      clash[i] = smoothstep((gm - CLASH_GATE_LO) / (CLASH_GATE_HI - CLASH_GATE_LO)) * angle;

      // Shear & divergence: central differences, edges clamped one-sided.
      const xm = x > 0 ? i - 1 : i, xp = x < width - 1 ? i + 1 : i;
      const ym = y > 0 ? i - width : i, yp = y < height - 1 ? i + width : i;
      const dvx = (vx[xp] - vx[xm]) * inv2mpp;  // ∂vx/∂x
      const dvdy = (vy[yp] - vy[ym]) * inv2mpp; // ∂vy/∂y
      const dvydx = (vy[xp] - vy[xm]) * inv2mpp;  // ∂vy/∂x
      const dvxdy = (vx[yp] - vx[ym]) * inv2mpp;  // ∂vx/∂y
      shear[i] = clamp01(Math.abs(dvydx - dvxdy) / SHEAR_FULL);
      const div = dvx + dvdy;
      convRaw[i] = clamp01(-div / DIV_FULL);
      sepRaw[i] = clamp01(div / DIV_FULL);
      turbRaw[i] = clamp01(0.65 * clash[i] + 0.55 * shear[i]);
    }
  }

  const turbulence = boxMean(turbRaw, width, height, TURB_SMOOTH_RADIUS);
  const convS = boxMean(convRaw, width, height, TURB_SMOOTH_RADIUS);
  const sepS = boxMean(sepRaw, width, height, TURB_SMOOTH_RADIUS);
  const convergence = new Float32Array(n);
  const separation = new Float32Array(n);
  let turbAbove = 0;
  for (let i = 0; i < n; i++) {
    const gate = smoothstep(speed[i] / SPEED_GATE);
    convergence[i] = convS[i] * gate;
    separation[i] = sepS[i] * gate;
    if (turbulence[i] > TURB_WOBBLE) turbAbove++;
  }

  const c = meanMax(clash), s = meanMax(shear), t = meanMax(turbulence);
  const cv = meanMax(convergence), sp = meanMax(separation);
  return {
    width, height, clash, shear, turbulence, convergence, separation,
    stats: {
      meanClash: c.mean, maxClash: c.max,
      meanShear: s.mean, maxShear: s.max,
      meanTurbulence: t.mean, maxTurbulence: t.max,
      turbulentPct: n ? (turbAbove / n) * 100 : 0,
      meanConvergence: cv.mean, maxConvergence: cv.max,
      meanSeparation: sp.mean, maxSeparation: sp.max,
    },
  };
}