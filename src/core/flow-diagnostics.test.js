// Tests for flow-diagnostics: the clash gate/angle factor, shear seams, the
// turbulence formula + smoothing, convergence/separation with the dead-calm
// gate, and map range/shape/stats consistency. Fields are built directly as
// computeWindField() results — diagnostics only reads arrays.
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeFlowDiagnostics, TURB_WOBBLE } from './flow-diagnostics.js';

const W = 32, H = 32, MPP = 10;

// fill(x, y) -> [thermVx, thermVy, synVx, synVy]; vx/vy/speed are assembled.
// drive(x, y) fills the scalar thermalDrive map (default all-zero).
function makeField(fill, drive = () => 0) {
  const n = W * H;
  const vx = new Float32Array(n), vy = new Float32Array(n);
  const thermVx = new Float32Array(n), thermVy = new Float32Array(n);
  const synVx = new Float32Array(n), synVy = new Float32Array(n);
  const speed = new Float32Array(n);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const [tvx, tvy, svx, svy] = fill(x, y);
      thermVx[i] = tvx; thermVy[i] = tvy; synVx[i] = svx; synVy[i] = svy;
      vx[i] = tvx + svx; vy[i] = tvy + svy;
      speed[i] = Math.hypot(vx[i], vy[i]);
    }
  }
  const thermalDrive = new Float32Array(n);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    thermalDrive[y * W + x] = drive(x, y);
  }
  return {
    width: W, height: H, metersPerPixel: MPP,
    vx, vy, speed, thermVx, thermVy, synVx, synVy, thermalDrive,
  };
}

const idx = (x, y) => y * W + x;

test('clash: opposed streams saturate, aligned and sub-gate flows read zero', () => {
  // Opposed 2 m/s streams: geometric mean 2 opens the gate, dot = -1 -> 1.
  const opposed = computeFlowDiagnostics(makeField(() => [2, 0, -2, 0]));
  assert.ok(opposed.clash[idx(16, 16)] > 0.99, 'opposed clash saturates');
  // Aligned streams: dot = +1 -> angle factor 0.
  const aligned = computeFlowDiagnostics(makeField(() => [2, 0, 2, 0]));
  assert.equal(aligned.clash[idx(16, 16)], 0);
  // Orthogonal streams: dot = 0 -> angle factor exactly 0.5, gate open.
  const ortho = computeFlowDiagnostics(makeField(() => [2, 0, 0, 2]));
  assert.ok(Math.abs(ortho.clash[idx(16, 16)] - 0.5) < 1e-6, 'ortho clash 0.5');
  // Sub-gate: geometric mean 0.1 m/s stays fully closed.
  const weak = computeFlowDiagnostics(makeField(() => [0.1, 0, -0.1, 0]));
  assert.equal(weak.clash[idx(16, 16)], 0, 'sub-gate clash closed');
});

test('shear: a vy seam reads full-scale, uniform flow reads zero', () => {
  // vy flips sign across the vertical seam x=16: central differences see the
  // full 6 m/s jump over 2 px -> |dvy/dx| = 0.3 1/s, three times SHEAR_FULL.
  const seam = computeFlowDiagnostics(makeField(
    (x) => [0, 0, 0, x < W / 2 ? 3 : -3],
  ));
  assert.ok(seam.shear[idx(15, 16)] > 0.99, 'seam column 15 saturated');
  assert.ok(seam.shear[idx(16, 16)] > 0.99, 'seam column 16 saturated');
  assert.equal(seam.shear[idx(4, 16)], 0, 'far from seam: zero shear');
  // Uniform flow: no velocity gradient anywhere.
  const uniform = computeFlowDiagnostics(makeField(() => [1, 2, 0.5, -0.5]));
  for (let i = 0; i < uniform.shear.length; i++) {
    assert.ok(uniform.shear[i] < 1e-6, `uniform shear @${i}`);
  }
});

test('turbulence: 0.65·clash + 0.55·shear, smoothed but locally faithful', () => {
  // Uniform opposed streams: clash 1, shear 0 -> turbulence exactly 0.65
  // everywhere (boxMean of a constant is the constant).
  const opposed = computeFlowDiagnostics(makeField(() => [1.5, 0, -1.5, 0]));
  for (let i = 0; i < opposed.turbulence.length; i++) {
    assert.ok(Math.abs(opposed.turbulence[i] - 0.65) < 1e-6, `turb @${i}`);
  }
  // Left half opposed (clash 1), right half aligned (clash 0): the smoothed
  // map keeps 0.65 in the deep left interior and 0 in the deep right.
  const mixed = computeFlowDiagnostics(makeField(
    (x) => (x < W / 2 ? [1.5, 0, -1.5, 0] : [1.5, 0, 1.5, 0]),
  ));
  assert.ok(Math.abs(mixed.turbulence[idx(8, 16)] - 0.65) < 1e-6, 'left interior');
  assert.ok(mixed.turbulence[idx(24, 16)] < 1e-6, 'right interior');
  // Shear-only field: turbulence follows the 0.55·shear branch. The seam is
  // two columns wide, so the 3×3 boxMean dilutes the saturated 0.55 to ~0.37.
  const shearOnly = computeFlowDiagnostics(makeField(
    (x) => [0, 0, 0, x < W / 2 ? 3 : -3],
  ));
  const seamTurb = shearOnly.turbulence[idx(15, 16)];
  assert.ok(seamTurb > 0.3 && seamTurb < 0.55, `shear branch smoothed: ${seamTurb}`);
});

test('convergence/separation: inward seam converges, outward separates, calm is zero', () => {
  // Flow toward the seam (left +1, right -1): negative divergence there.
  const conv = computeFlowDiagnostics(makeField(
    (x) => [x < W / 2 ? 1 : -1, 0, 0, 0],
  ));
  assert.ok(conv.convergence[idx(15, 16)] > 0.3, 'convergence at seam');
  assert.equal(conv.separation[idx(15, 16)], 0, 'no separation at seam');
  assert.equal(conv.convergence[idx(2, 16)], 0, 'calm interior converges nothing');
  // Flow away from the seam: the mirror image.
  const sep = computeFlowDiagnostics(makeField(
    (x) => [x < W / 2 ? -1 : 1, 0, 0, 0],
  ));
  assert.ok(sep.separation[idx(15, 16)] > 0.3, 'separation at seam');
  assert.equal(sep.convergence[idx(15, 16)], 0, 'no convergence at seam');
  // Dead calm: the speed gate forces both maps to exactly zero.
  const calm = computeFlowDiagnostics(makeField(() => [0, 0, 0, 0]));
  for (let i = 0; i < calm.convergence.length; i++) {
    assert.equal(calm.convergence[i], 0, `calm conv @${i}`);
    assert.equal(calm.separation[i], 0, `calm sep @${i}`);
  }
});

test('rotor fires on warm-meets-cold convergence; the calm funnel reads capped', () => {
  // Converging flow into a seam where warm (+0.8) meets cool (-0.4) drive:
  // the sign contrast unlocks the convergence term — wind-free, still fires.
  const seam = computeFlowDiagnostics(makeField(
    (x) => [x < W / 2 ? 1 : -1, 0, 0, 0],
    (x) => (x < W / 2 ? 0.8 : -0.4),
  ));
  assert.ok(seam.rotor[idx(15, 16)] > 0.2,
    `convergence at the warm/cool seam stalls into a rotor (${seam.rotor[idx(15, 16)]})`);
  // Pure warm drive, zero synoptic wind: the funnel now fires thermally —
  // converging sunlit currents roll, capped at CALM_CAP (0.78) in calm air.
  const warmOnly = computeFlowDiagnostics(makeField(
    (x) => [x < W / 2 ? 1 : -1, 0, 0, 0],
    () => 0.8,
  ));
  assert.ok(warmOnly.rotor[idx(15, 16)] > 0.3 && warmOnly.rotor[idx(15, 16)] <= 0.78,
    `calm funnel reads capped solid (${warmOnly.rotor[idx(15, 16)]})`);
  // Same funnel under real synoptic momentum: the cap lifts and it rolls.
  const windy = computeFlowDiagnostics(makeField(
    (x) => [x < W / 2 ? 1 : -1, 0, 0.9, 0],
    () => 0.8,
  ));
  assert.ok(windy.rotor[idx(15, 16)] > 0.3,
    `synoptic funnel rolls (${windy.rotor[idx(15, 16)]})`);
  // Below the funnel gate the same convergence reads no rotor: gentle
  // piling-up never spawns.
  const gentle = computeFlowDiagnostics(makeField(
    (x) => [x < W / 2 ? 0.2 : -0.2, 0, 0, 0],
    () => 0.8,
  ));
  assert.equal(gentle.rotor[idx(15, 16)], 0, 'sub-gate convergence reads no rotor');
});

test('sunlit 0 mph warm-vs-shaded collision reads solid rotor', () => {
  // The 08:30 shadow terminator: warm anabatic (+0.6, north) beside cool
  // shaded drainage (-0.6, south), zero synoptic wind. A real thermal
  // collision — capped at CALM_CAP (0.78) in calm air, with headroom for
  // wind amplification.
  const calm = computeFlowDiagnostics(makeField(
    (x) => [0, x < W / 2 ? -0.6 : 0.6, 0, 0],
    (x) => (x < W / 2 ? 0.6 : -0.6),
  ));
  let max = 0;
  for (let i = 0; i < calm.rotor.length; i++) if (calm.rotor[i] > max) max = calm.rotor[i];
  assert.ok(max > 0.4 && max < 0.85, `calm clash solid (${max})`);
});

test('00:00 / 0 mph clear night: drainage never collides — rotor reads zero', () => {
  // All-negative drives (night drainage spreading off the divide) with zero
  // synoptic wind: no sunlit heating, so every thermal collision path stays
  // shut and the rotor map reads exactly zero.
  const night = computeFlowDiagnostics(makeField(
    (x) => [x < W / 2 ? -0.7 : 0.7, 0, 0, 0],
    () => -0.6,
  ));
  let max = 0;
  for (let i = 0; i < night.rotor.length; i++) if (night.rotor[i] > max) max = night.rotor[i];
  assert.equal(max, 0, `night reads no collisions (max ${max})`);
});

test('opposing head-on wind strictly amplifies the calm thermal collision', () => {
  // Same warm-vs-shaded split, but the wind now blows head-on into the
  // warm upslope: the stall path cancels the thermal stream and the calm
  // cap lifts — the collision must read strictly stronger than the 0 mph
  // base (which sits at the CALM_CAP ceiling).
  const drive = (x) => (x < W / 2 ? 0.6 : -0.6);
  const base = computeFlowDiagnostics(makeField(
    (x) => [0, x < W / 2 ? -1.2 : 1.2, 0, 0], drive));
  const windy = computeFlowDiagnostics(makeField(
    (x) => [0, x < W / 2 ? -1.2 : 1.2, 0, x < W / 2 ? 1.8 : 0], drive));
  const maxOf = (d) => { let m = 0; for (const v of d.rotor) if (v > m) m = v; return m; };
  assert.ok(maxOf(windy) > maxOf(base),
    `wind amplifies (${maxOf(base).toFixed(3)} -> ${maxOf(windy).toFixed(3)})`);
});

test('active 5 mph head-on collision still produces a strong rotor', () => {
  // 2.24 m/s west wind meeting a 1 m/s east upslope thermal head-on: the
  // stall × clash path stays strong and bounded.
  const field = computeFlowDiagnostics(makeField(() => [1, 0, -2.24, 0], () => 0.8));
  assert.ok(field.rotor[idx(16, 16)] > 0.4,
    `head-on collision stays strong (${field.rotor[idx(16, 16)]})`);
  assert.ok(field.rotor[idx(16, 16)] <= 1, 'rotor bounded by 1');
});

test('maps are 0..1 Float32Arrays and stats agree with the maps', () => {
  const d = computeFlowDiagnostics(makeField(
    (x, y) => (x < W / 2 ? [1.5, 0, -1.5, 0] : [0, x < W / 2 + 4 ? 3 : -3, 0, 0]),
  ));
  for (const k of ['clash', 'shear', 'turbulence', 'convergence', 'separation']) {
    assert.ok(d[k] instanceof Float32Array, k);
    assert.equal(d[k].length, W * H, k);
    for (let i = 0; i < d[k].length; i++) {
      assert.ok(d[k][i] >= 0 && d[k][i] <= 1, `${k} range @${i}`);
    }
  }
  let tSum = 0, tMax = 0, above = 0;
  for (let i = 0; i < d.turbulence.length; i++) {
    tSum += d.turbulence[i];
    if (d.turbulence[i] > tMax) tMax = d.turbulence[i];
    if (d.turbulence[i] > TURB_WOBBLE) above++;
  }
  assert.ok(Math.abs(d.stats.meanTurbulence - tSum / (W * H)) < 1e-6);
  assert.ok(Math.abs(d.stats.maxTurbulence - tMax) < 1e-6);
  assert.ok(Math.abs(d.stats.turbulentPct - (above / (W * H)) * 100) < 1e-6);
  assert.ok(d.stats.meanClash >= 0 && d.stats.maxClash <= 1);
  assert.ok(d.stats.meanSeparation >= 0 && d.stats.maxSeparation <= 1);
});

test('smoothed maps stay in 0..1 beside strong regions (SAT residual clamped)', () => {
  // 128x128 converging flow into a central seam with inexact seam values
  // (0.53 -> convRaw 0.6625): the Float64 SAT corners run to ~10^2, and
  // empty windows beside the seam cancel to tiny residuals. The smoothed
  // maps must snap back into the 0..1 contract everywhere.
  const W2 = 128, H2 = 128, n2 = W2 * H2;
  const vx = new Float32Array(n2), vy = new Float32Array(n2);
  const thermVx = new Float32Array(n2), thermVy = new Float32Array(n2);
  const synVx = new Float32Array(n2), synVy = new Float32Array(n2);
  const speed = new Float32Array(n2);
  for (let y = 0; y < H2; y++) {
    for (let x = 0; x < W2; x++) {
      const i = y * W2 + x;
      vx[i] = x < W2 / 2 ? 0.53 : -0.53;
      thermVx[i] = vx[i];
      speed[i] = 2;
    }
  }
  const d = computeFlowDiagnostics({
    width: W2, height: H2, metersPerPixel: 10,
    vx, vy, speed, thermVx, thermVy, synVx, synVy,
    thermalDrive: new Float32Array(n2),
  });
  for (const k of ['turbulence', 'convergence', 'separation', 'rotor', 'parting']) {
    for (let i = 0; i < n2; i++) {
      assert.ok(d[k][i] >= 0, `${k} negative @${i}: ${d[k][i]}`);
      assert.ok(d[k][i] <= 1, `${k} above 1 @${i}: ${d[k][i]}`);
    }
  }
});