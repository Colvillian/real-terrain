// src/core/flow-seams.js — true physical front contours: the vSlope = 0
// zero-crossing of the along-slope velocity, split by the sign of the local
// divergence into magenta collision fronts (air flowing INTO the boundary from
// both sides, div < 0) and cyan parting lines (air pulling AWAY on both sides,
// div > 0). Uphill unit vectors come from a ~36 m boxMean'd DEM (ground flatter
// than 1.5° has no uphill direction and zeroes out), vSlope/div are lightly
// smoothed so fronts sweep at mountain scale instead of pixel jitter, and a
// smoothed local-speed deadband keeps dead-calm flat ground from firing.
// Vertex strength scales monotonically with real convergence/divergence plus
// colliding/separating momentum — the smoothed synoptic wind magnitude, the
// momentum actually driving the clash: 0 mph sunlit fronts sit ~0.30–0.65 and
// wind lifts them cleanly toward 0.85–1.00. Night (vSlope <= 0 everywhere)
// traces strictly nothing. Pure math: no DOM, no MapLibre, no window.
// Node-testable.

import { boxMean } from './grid-filters.js';
import { traceZeroContours } from './iso-contour.js';

const UP_M = 36;          // DEM smoothing for the uphill vectors (metres)
const VSLOPE_M = 28;      // vSlope smoothing (metres)
const DIV_M = 25;         // divergence smoothing (metres)
const ENERGY_M = 30;      // local-speed energy smoothing (metres)
const MOM_M = 30;         // synoptic-momentum smoothing (metres)
const FLAT = 0.0262;      // tan(1.5°): flatter ground has no uphill direction
const CONV_DEAD = 0.004;  // s^-1: convergence deadband
const DIV_DEAD = 0.004;   // s^-1: divergence deadband
const ENERGY_DEAD = 0.3;  // m/s: local mean speed deadband
const CONV_FULL = 0.04;   // s^-1 where the physics term saturates
const MOM_FULL = 2.5;     // m/s where the momentum term saturates
const MIN_M = 150;        // prune stubs shorter than this

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const px = (metres, mpp) => Math.max(1, Math.round(metres / mpp));

// strength = 0.22 + 0.45·convergence + 0.40·momentum — monotone in the real
// physics at the crossing (convergence of the front, momentum of the synoptic
// wind driving the clash), never re-normalized downstream.
const strength = (phys, mom) =>
  clamp01(0.22 + 0.45 * clamp01(phys / CONV_FULL) + 0.40 * clamp01(mom / MOM_FULL));

export function extractFlowSeams(patch, field) {
  const { width: W, height: H, metersPerPixel: mpp, elevation } = patch;
  const { vx, vy, speed, synVx, synVy } = field;
  const es = boxMean(elevation, W, H, px(UP_M, mpp));
  const ux = new Float32Array(W * H), uy = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const gx = (es[x < W - 1 ? i + 1 : i] - es[x > 0 ? i - 1 : i]) /
        ((Math.min(x + 1, W - 1) - Math.max(x - 1, 0)) * mpp);
      const gy = (es[y < H - 1 ? i + W : i] - es[y > 0 ? i - W : i]) /
        ((Math.min(y + 1, H - 1) - Math.max(y - 1, 0)) * mpp);
      const m = Math.hypot(gx, gy);
      if (m > FLAT) { ux[i] = gx / m; uy[i] = gy / m; }
    }
  }
  const vs = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) vs[i] = vx[i] * ux[i] + vy[i] * uy[i];
  const vsS = boxMean(vs, W, H, px(VSLOPE_M, mpp));
  const div = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      div[i] = ((vx[x < W - 1 ? i + 1 : i] - vx[x > 0 ? i - 1 : i]) +
        (vy[y < H - 1 ? i + W : i] - vy[y > 0 ? i - W : i])) / (2 * mpp);
    }
  }
  const divS = boxMean(div, W, H, px(DIV_M, mpp));
  const enS = boxMean(speed, W, H, px(ENERGY_M, mpp));
  const mom = new Float32Array(W * H);
  if (synVx) {
    for (let i = 0; i < W * H; i++) mom[i] = Math.hypot(synVx[i], synVy[i]);
  }
  const momS = boxMean(mom, W, H, px(MOM_M, mpp));
  const at = (x, y) =>
    Math.min(H - 1, Math.max(0, Math.round(y))) * W +
    Math.min(W - 1, Math.max(0, Math.round(x)));
  const rotor = (x, y) => {
    const i = at(x, y);
    const conv = -divS[i];
    return conv > CONV_DEAD && enS[i] > ENERGY_DEAD ? strength(conv, momS[i]) : null;
  };
  const parting = (x, y) => {
    const i = at(x, y);
    return divS[i] > DIV_DEAD && enS[i] > ENERGY_DEAD ? strength(divS[i], momS[i]) : null;
  };
  const toLines = (runs) => runs.map((run) => run.map(([x, y, w]) => ({
    u: x / (W - 1), v: y / (H - 1), strength: w,
  })));
  const rotorSeams = toLines(traceZeroContours(vsS, W, H, mpp,
    { classify: rotor, minLengthM: MIN_M }));
  const partingSeams = toLines(traceZeroContours(vsS, W, H, mpp,
    { classify: parting, minLengthM: MIN_M }));
  const totalM = (lines) => {
    let t = 0;
    for (const line of lines) {
      for (let k = 1; k < line.length; k++) {
        t += Math.hypot((line[k].u - line[k - 1].u) * W,
          (line[k].v - line[k - 1].v) * H) * mpp;
      }
    }
    return t;
  };
  const mean = (lines) => {
    let s = 0, n = 0;
    for (const line of lines) for (const p of line) { s += p.strength; n++; }
    return n ? s / n : 0;
  };
  return {
    rotorSeams, partingSeams,
    stats: {
      rotorSeams: rotorSeams.length, partingSeams: partingSeams.length,
      rotorLenM: totalM(rotorSeams), partingLenM: totalM(partingSeams),
      rotorMeanStrength: mean(rotorSeams), partingMeanStrength: mean(partingSeams),
    },
  };
}