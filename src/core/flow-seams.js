// src/core/flow-seams.js — true physical front contours, two honest sources.
// (1) vSlope = 0 zero-crossings of the along-slope velocity, split by the sign
// of local divergence into magenta collision fronts (div < 0) and cyan parting
// lines (div > 0) — wind-driven leeward fronts and shadow-edge splits. (2) On
// the ridge skeleton: sunlit head-on crest collisions on the primary +
// secondary spines, where warm thermals climb UP both flanks (vSlope > 0
// either side, never crossing zero) while div < 0 piles air onto the crest,
// plus canyon-bottom partings in major draws that are genuinely sunlit and
// diverging (tertiary micro-spurs and shaded cold pools stay dark). Uphill
// unit vectors come from a
// ~36 m boxMean'd DEM (ground flatter than 1.5° zeroes out); vSlope/div/
// thermal fields are lightly smoothed so fronts sweep at mountain scale.
// Strength scales monotonically with the real convergence/divergence and the
// colliding thermal or synoptic momentum — never re-normalized downstream.
// Night (thermalDrive <= 0 everywhere) traces strictly nothing. Pure math:
// no DOM, no MapLibre, no window. Node-testable.

import { boxMean } from './grid-filters.js';
import { traceZeroContours } from './iso-contour.js';

const UP_M = 36;          // DEM smoothing for the uphill vectors (metres)
const VSLOPE_M = 22;      // vSlope smoothing (metres)
const DIV_M = 25;         // divergence smoothing (metres)
const ENERGY_M = 30;      // local-speed energy smoothing (metres)
const MOM_M = 30;         // synoptic-momentum smoothing (metres)
const THERM_M = 30;       // thermal-drive / thermal-speed smoothing (metres)
const FLAT = 0.0262;      // tan(1.5°): flatter ground has no uphill direction
const CONV_DEAD = 0.004;  // s^-1: convergence deadband
const DIV_DEAD = 0.004;   // s^-1: divergence deadband
const ENERGY_DEAD = 0.3;  // m/s: local mean speed deadband (collision fronts)
const PART_ENERGY_DEAD = 0.15; // m/s: parting energy deadband (hillside splits)
const TD_MIN = 0.05;      // sunlit-heating gate on smoothed thermal drive
const TS_MIN = 0.25;      // m/s: local opposing-thermal speed floor
const TS_FULL = 1.8;      // m/s where the thermal-speed term saturates
const CREST_FULL = 0.035; // s^-1 where the crest-convergence term saturates
const CONV_FULL = 0.04;   // s^-1 where the convergence term saturates
const MOM_FULL = 2.5;     // m/s where the momentum term saturates
const MIN_M = 150;        // prune stubs shorter than this
const PART_MIN_M = 110;   // m: hillside parting contour minimum length
const DIV_DRAW = 0.012;   // s^-1: divergence gate for sunlit draw partings
const TD_DRAW = 0.14;     // smoothed thermal drive gate for draw partings
const DRAW_MIN_M = 220;   // m: prune minor draw twigs shorter than this

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const px = (metres, mpp) => Math.max(1, Math.round(metres / mpp));

// strength = 0.22 + 0.45·convergence + 0.40·momentum — monotone in the real
// physics at the crossing (convergence of the front, momentum of the synoptic
// wind driving the clash), never re-normalized downstream.
const strength = (phys, mom) =>
  clamp01(0.22 + 0.45 * clamp01(phys / CONV_FULL) + 0.40 * clamp01(mom / MOM_FULL));

export function extractFlowSeams(patch, field, skeleton) {
  const { width: W, height: H, metersPerPixel: mpp, elevation } = patch;
  const { vx, vy, speed, synVx, synVy, thermalDrive, thermVx, thermVy } = field;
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
  // Sunlit-neighborhood fields for the skeleton walk: smoothed thermal drive
  // (the heating gate) and smoothed thermal-component speed (the opposing
  // momentum the head-on collision actually carries).
  const tdS = thermalDrive ? boxMean(thermalDrive, W, H, px(THERM_M, mpp)) : null;
  let tsS = null;
  if (tdS && thermVx) {
    const ts = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) ts[i] = Math.hypot(thermVx[i], thermVy[i]);
    tsS = boxMean(ts, W, H, px(THERM_M, mpp));
  }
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
    return divS[i] > DIV_DEAD && enS[i] > PART_ENERGY_DEAD
      ? strength(divS[i], momS[i]) : null;
  };
  const toLines = (runs) => runs.map((run) => run.map(([x, y, w]) => ({
    u: x / (W - 1), v: y / (H - 1), strength: w,
  })));
  const rotorSeams = toLines(traceZeroContours(vsS, W, H, mpp,
    { classify: rotor, minLengthM: MIN_M }));
  const partingSeams = toLines(traceZeroContours(vsS, W, H, mpp,
    { classify: parting, minLengthM: PART_MIN_M }));
  // Skeleton walk: contiguous runs of crest vertices where the real field
  // confirms a head-on collision (convergence, sunlit heating, opposing
  // thermal speed) — and draw vertices where divergence pulls air apart.
  // Strong uniform wind flattens crest convergence to zero, so the walk hands
  // off cleanly to the downwind vSlope = 0 contour.
  const idx = (u, v) => at(u * W - 0.5, v * H - 0.5);
  const walk = (lines, ok, wOf, minM = MIN_M) => {
    const out = [];
    for (const line of lines ?? []) {
      let run = [];
      const flush = () => {
        let m = 0;
        for (let k = 1; k < run.length; k++) {
          m += Math.hypot((run[k].u - run[k - 1].u) * W,
            (run[k].v - run[k - 1].v) * H) * mpp;
        }
        if (run.length >= 2 && m >= minM) out.push(run);
        run = [];
      };
      for (const p of line) {
        const i = idx(p.u, p.v);
        const w = ok(i) ? wOf(i) : null;
        if (w == null) flush(); else run.push({ u: p.u, v: p.v, strength: w });
      }
      flush();
    }
    return out;
  };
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
  // Cyan provenance split: everything traced by the vSlope = 0 contour is a
  // hillside split; anything the skeleton draw walk adds is a draw parting.
  const hillsideN = partingSeams.length;
  const hillsideLenM = totalM(partingSeams);
  if (skeleton && tdS && tsS) {
    const crest = (i) => -divS[i] > CONV_DEAD && tdS[i] > TD_MIN && tsS[i] >= TS_MIN;
    const crestW = (i) => clamp01(0.20 + 0.30 * clamp01(-divS[i] / CREST_FULL) +
      0.25 * clamp01(tsS[i] / TS_FULL));
    // Draws part only when genuinely sunlit and diverging: cold pools (no
    // heating) and faint twigs stay dark.
    const draw = (i) => divS[i] > DIV_DRAW && tdS[i] > TD_DRAW;
    const drawW = (i) => clamp01(0.22 + 0.45 * clamp01(divS[i] / CONV_FULL));
    for (const tier of [skeleton.primary, skeleton.secondary]) {
      rotorSeams.push(...walk(tier, crest, crestW));
    }
    partingSeams.push(...walk(skeleton.draws, draw, drawW, DRAW_MIN_M));
  }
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
      partingHillside: hillsideN, partingDraw: partingSeams.length - hillsideN,
      partingHillsideLenM: hillsideLenM,
      partingDrawLenM: totalM(partingSeams) - hillsideLenM,
    },
  };
}