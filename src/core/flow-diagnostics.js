// src/core/flow-diagnostics.js — turbulence & split-zone diagnostics over a
// computeWindField() result. Pure math only: no DOM, no MapLibre, no window.
// Node-testable. O(W·H).
//
// Reads the component split the solver exposes (thermVx/thermVy thermal flow,
// synVx/synVy synoptic+swirl flow) plus vx/vy/speed, and returns seven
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
//   rotor        collision stall: sumMag = |vT| + |vS|, netMag = |vNet|;
//                stall = (sumMag − netMag)/sumMag where sumMag > 0.35, else 0.
//                Fires on opposing collision stall (stall × clash), on
//                warm-meets-cold convergence (conv × drive-seam contrast),
//                on seam opposition (warm meets cool across a seam whose two
//                sides run opposing net flows), or on a pure convergence
//                funnel — strong convergence alone piles air up and rolls it,
//                as over a saddle col with no warm/cool seam. The seam and
//                funnel paths are pure thermal collisions: they fire at 0 mph
//                whenever sunlit heating (drive > 0) is present, scaled by
//                real thermal momentum (|vT|) and capped at CALM_CAP
//                (0.78) in calm air — solid fronts, with headroom for
//                wind amplification toward 1.0. Night (all drive ≤ 0) reads
//                exactly 0: drainage never collides with itself.
//   parting      split seams: positive divergence weighted by
//                1 − clamp01(netMag / 1.8) — fast coherent flow does not
//                split — times the local thermal-split energy (sunlit warm
//                drive nearby), so 0 mph thermal splits read solid while
//                clear night (all drive ≤ 0) reads exactly zero.
// Plus summary stats for the HUD and diag scripts.

import { boxMean } from './grid-filters.js';

const CLASH_GATE_LO = 0.4;   // m/s: geometric-mean magnitude where the gate opens
const CLASH_GATE_HI = 1.4;   // m/s: gate fully open above this
const SHEAR_FULL = 0.10;     // 1/s: shear magnitude at full intensity
const DIV_FULL = 0.08;       // 1/s: divergence magnitude at full intensity
const SPEED_GATE = 0.5;      // m/s: local speed that fully unlocks conv/sep
const ROTOR_SUM_MIN = 0.35;  // m/s: |vT| + |vS| below which stall reads 0
const PARTING_NET = 1.8;     // m/s: net speed where the split weight dies
const CONV_ROTOR_LO = 0.20;  // convergence where the pure-funnel rotor opens
const CONV_ROTOR_HI = 0.40;  // convergence at which that rotor is full strength
const THERM_LO = 0.03;       // m/s: thermal stream magnitude where the pure
const THERM_HI = 0.18;       // m/s: thermal collision opens / opens fully
const CALM_CAP = 0.78;       // 0 mph thermal-collision ceiling (solid calm
                             // fronts; 0.80–1.00 left for wind in Phase 2)
const CONTRAST_FULL = 0.16;  // warm+cool drive sum where contrast saturates
const THERM_PART_FULL = 0.40; // warm drive sum where the thermal split fires
const WIND_REF = 2.5;        // m/s: |vSyn| where the wind gain saturates
export const TURB_SMOOTH_RADIUS = 1; // px: boxMean radius for the turbulence map
export const TURB_WOBBLE = 0.35;     // turbulence level where particle wobble starts

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (k) => {
  const c = clamp01(k);
  return c * c * (3 - 2 * c);
};

// boxMean's four-corner Float64 SAT cancels to a tiny residual on an
// all-zero window beside a strong region, so a smoothed map can read
// -1e-13 where the contract says 0..1. Snap the smoothed intermediates
// back into range; products of [0,1] values stay in [0,1].
const clampMap = (m) => {
  for (let i = 0; i < m.length; i++) m[i] = clamp01(m[i]);
  return m;
};

// Direction opposition between pixel i and neighbour j's net flows, 0..1.
function seamOpp(i, j, vx, vy, vm) {
  const dot = (vx[i] * vx[j] + vy[i] * vy[j]) / (vm * (Math.hypot(vx[j], vy[j]) || 1));
  return dot < 0 ? -dot : 0;
}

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
    vx, vy, speed, thermVx, thermVy, synVx, synVy, thermalDrive,
  } = field;
  const n = width * height;
  const clash = new Float32Array(n);
  const shear = new Float32Array(n);
  const turbRaw = new Float32Array(n);
  const convRaw = new Float32Array(n);
  const sepRaw = new Float32Array(n);
  const stall = new Float32Array(n);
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

      // Collision stall: how much of the combined stream energy cancels in
      // the net flow. Aligned or single-stream pixels stall to exactly 0.
      const netMag = Math.hypot(vx[i], vy[i]);
      const sumMag = tMag + sMag;
      stall[i] = sumMag > ROTOR_SUM_MIN ? clamp01((sumMag - netMag) / sumMag) : 0;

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

  const turbulence = clampMap(boxMean(turbRaw, width, height, TURB_SMOOTH_RADIUS));
  const convS = clampMap(boxMean(convRaw, width, height, TURB_SMOOTH_RADIUS));
  const sepS = clampMap(boxMean(sepRaw, width, height, TURB_SMOOTH_RADIUS));
  const convergence = new Float32Array(n);
  const separation = new Float32Array(n);
  const rotor = new Float32Array(n);
  const parting = new Float32Array(n);
  let turbAbove = 0;
  for (let i = 0; i < n; i++) {
    const gate = smoothstep(speed[i] / SPEED_GATE);
    const sMag = Math.hypot(synVx[i], synVy[i]);
    convergence[i] = convS[i] * gate;
    separation[i] = sepS[i] * gate;
    // Warm-meets-cold contrast: sum of positive and negative thermal drives
    // over the 5-pixel neighborhood; both signs present means the streams
    // collide across a drive seam.
    const x = i % width, y = (i / width) | 0;
    const d0 = thermalDrive[i];
    let warm = d0 > 0 ? d0 : 0, cool = d0 < 0 ? -d0 : 0;
    const d1 = thermalDrive[x > 0 ? i - 1 : i];
    if (d1 > 0) warm += d1; else if (d1 < 0) cool -= d1;
    const d2 = thermalDrive[x < width - 1 ? i + 1 : i];
    if (d2 > 0) warm += d2; else if (d2 < 0) cool -= d2;
    const d3 = thermalDrive[y > 0 ? i - width : i];
    if (d3 > 0) warm += d3; else if (d3 < 0) cool -= d3;
    const d4 = thermalDrive[y < height - 1 ? i + width : i];
    if (d4 > 0) warm += d4; else if (d4 < 0) cool -= d4;
    const contrast = clamp01(Math.min(warm, cool) / CONTRAST_FULL);
    // Seam opposition: across a warm/cool seam the two sides run opposing
    // net flows (windward upslope meets leeward drainage).
    let opp = 0;
    const vm = Math.hypot(vx[i], vy[i]) || 1;
    if (d1 * d0 < 0) opp = Math.max(opp, seamOpp(i, x > 0 ? i - 1 : i, vx, vy, vm));
    if (d2 * d0 < 0) opp = Math.max(opp, seamOpp(i, x < width - 1 ? i + 1 : i, vx, vy, vm));
    if (d3 * d0 < 0) opp = Math.max(opp, seamOpp(i, y > 0 ? i - width : i, vx, vy, vm));
    if (d4 * d0 < 0) opp = Math.max(opp, seamOpp(i, y < height - 1 ? i + width : i, vx, vy, vm));
    // Pure-convergence funnel: strong convergence alone (no warm/cool seam)
    // is a collision — air piles up and rolls, as over a saddle col. Gates
    // open above CONV_ROTOR_LO so gentle convergence never spawns.
    const cg = smoothstep((convS[i] - CONV_ROTOR_LO) / (CONV_ROTOR_HI - CONV_ROTOR_LO));
    // Pure thermal collision: sunlit heating (warm drive nearby) powers
    // warm-vs-shaded opposition across shadow edges and converging sunlit
    // currents at 0 mph. Thermal momentum |vT| scales it; calm air caps it
    // at CALM_CAP (solid mid-range); synoptic wind amplifies it toward
    // full strength. Night (warm === 0) reads exactly zero.
    const tMag = Math.hypot(thermVx[i], thermVy[i]);
    const therm = clamp01(warm / 0.15) *
      smoothstep((tMag - THERM_LO) / (THERM_HI - THERM_LO));
    const cap = CALM_CAP + (1 - CALM_CAP) * smoothstep(sMag / WIND_REF);
    // Rotor: opposing collision stall (wind paths, intact), the three
    // thermal collision paths, and parting damped by fast flow. Both
    // calm-sunlit drivers — warm-vs-shaded opposition and converging
    // sunlit upslopes — get a soft-square response curve so partial
    // strength still reads as a solid calm front.
    const oppB = opp * (2 - opp);
    const convB = convS[i] * (2 - convS[i]);
    rotor[i] = Math.max(stall[i] * clamp01(clash[i]),
      convB * contrast * therm * cap,
      contrast * oppB * therm * cap,
      convB * cg * therm * cap);
    // Thermal separation: divergence damped by fast flow, scaled by the
    // local thermal-split energy (sunlit warm drive nearby). Strong 0 mph
    // splits read solid; night drainage (warm === 0) reads exactly zero.
    parting[i] = sepS[i] * (1 - clamp01(speed[i] / PARTING_NET)) *
      clamp01(warm / THERM_PART_FULL);
    if (turbulence[i] > TURB_WOBBLE) turbAbove++;
  }

  const c = meanMax(clash), s = meanMax(shear), t = meanMax(turbulence);
  const cv = meanMax(convergence), sp = meanMax(separation);
  const ro = meanMax(rotor), pa = meanMax(parting);
  return {
    width, height, clash, shear, turbulence, convergence, separation, rotor, parting,
    stats: {
      meanClash: c.mean, maxClash: c.max,
      meanShear: s.mean, maxShear: s.max,
      meanTurbulence: t.mean, maxTurbulence: t.max,
      turbulentPct: n ? (turbAbove / n) * 100 : 0,
      meanConvergence: cv.mean, maxConvergence: cv.max,
      meanSeparation: sp.mean, maxSeparation: sp.max,
      meanRotor: ro.mean, maxRotor: ro.max,
      meanParting: pa.mean, maxParting: pa.max,
    },
  };
}