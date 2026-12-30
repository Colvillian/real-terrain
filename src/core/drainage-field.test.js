// Tests for the continuous curved night drainage field: valley weight,
// canyon axis, trough pull, the blend's unit/zero guarantees, and the
// WeakMap cache.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch } from '../core/terrain.js';
import { drainageField, blendNightDrainage } from './drainage-field.js';

const W = 64, H = 64, MPP = 10;
const idx = (x, y) => y * W + x;

// Same synthetic V-canyon as the night-physics suite: east-west trough with
// a flat floor, near-cliff walls, symmetric finger spurs at x=16 and x=48.
function vCanyon() {
  const e = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let v = 100 - 0.05 * (x - 32);
      const d = Math.max(0, Math.abs(y - 32) - 10);
      v += 250 * Math.min(1, (d / 5) ** 1.5);
      const spur = Math.exp(-(((x - 16) / 6) ** 2)) + Math.exp(-(((x - 48) / 6) ** 2));
      v += 50 * spur * Math.min(1, d / 8);
      e[idx(x, y)] = v;
    }
  }
  return makeTerrainPatch({
    bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
    width: W, height: H, metersPerPixel: MPP, elevation: e,
  });
}

test('valleyWeight: crests empty, flanks ramp, trough bottoms near full', () => {
  const f = drainageField(vCanyon());
  assert.ok(f.valleyWeight[idx(32, 0)] < 0.05, 'wall crest stays empty');
  assert.ok(f.valleyWeight[idx(32, 32)] > 0.5, 'trough bottom reads as valley');
  let ramped = false;
  for (let y = 14; y <= 24; y++) {
    const vw = f.valleyWeight[idx(32, y)];
    if (vw >= 0.2 && vw <= 0.7) ramped = true;
  }
  assert.ok(ramped, 'mid-to-lower flanks ramp through 0.2..0.7');
});

test('canyon axis: unit downhill of the broad DEM, downstream along the trough', () => {
  const f = drainageField(vCanyon());
  const i = idx(32, 32);
  const m = Math.hypot(f.axisX[i], f.axisY[i]);
  assert.ok(Math.abs(m - 1) < 1e-6, `axis is unit (${m})`);
  assert.ok(f.axisX[i] > 0.9, `axis points downstream east (${f.axisX[i]})`);
  assert.ok(Math.abs(f.axisY[i]) < 0.1, `axis stays on the trough (${f.axisY[i]})`);
});

test('trough pull: zero on crest and centerline, inward on the flanks', () => {
  const f = drainageField(vCanyon());
  // Symmetric bump: a true crest has no enclosure gradient — pull fades out.
  const bumpElev = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    bumpElev[idx(x, y)] = 100 + 60 * Math.max(0, 1 - Math.hypot(x - 32, y - 32) / 8);
  }
  const fb = drainageField(makeTerrainPatch({
    bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
    width: W, height: H, metersPerPixel: MPP, elevation: bumpElev,
  }));
  assert.ok(Math.hypot(fb.pullX[idx(32, 32)], fb.pullY[idx(32, 32)]) < 1e-6,
    'crest pull fades out');
  assert.ok(fb.valleyWeight[idx(32, 32)] < 0.05, 'crest carries no valley weight');
  // Trough centerline: symmetric, gradient vanishes — no centerline jitter.
  assert.ok(Math.hypot(f.pullX[idx(32, 32)], f.pullY[idx(32, 32)]) < 0.05,
    'centerline pull fades out');
  // Mid-flank beside the north spur: pull points off the finger toward the
  // draw (south, away from the spur ridge at x=16).
  const i = idx(13, 20);
  assert.ok(f.pullY[i] > 0.3, `flank pull runs into the draw (y=${f.pullY[i]})`);
});

test('blend: unit vectors, zero on flat unweighted ground, pull peaks mid-flank', () => {
  const p = vCanyon();
  const f = drainageField(p);
  // Flat ground with no drainage weight: blend returns [0, 0].
  const flat = makeTerrainPatch({
    bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
    width: 8, height: 8, metersPerPixel: MPP,
    elevation: new Float32Array(64).fill(100),
  });
  const ff = drainageField(flat);
  const zero = blendNightDrainage(0, 0, 4 * 8 + 4, ff);
  assert.deepEqual(zero, [0, 0], 'flat unweighted ground yields no drainage');
  // Every blend on the canyon is a unit vector (or the documented zero).
  for (let y = 10; y <= 54; y += 3) for (let x = 6; x <= 58; x += 3) {
    const [dx, dy] = blendNightDrainage(-0.3, -0.9, idx(x, y), f);
    const m = Math.hypot(dx, dy);
    assert.ok(m < 1e-9 || Math.abs(m - 1) < 1e-6, `unit at ${x},${y} (${m})`);
  }
  // The sin-curve pull weight peaks at mid-flank valley weight (~0.5). Use a
  // local direction crossing the pull (east along the contour) so the bend is
  // visible rather than cancelling against an anti-parallel local vector.
  const midFlank = idx(13, 20);
  const crest = idx(32, 0);
  const withPull = blendNightDrainage(1, 0, midFlank, f);
  const noPull = blendNightDrainage(1, 0, midFlank, { ...f, pullX: new Float32Array(W * H), pullY: new Float32Array(W * H) });
  assert.ok(Math.hypot(withPull[0] - noPull[0], withPull[1] - noPull[1]) > 0.1,
    'mid-flank pull visibly bends the flow');
  assert.ok(f.valleyWeight[crest] < 0.05, 'crest gets no pull bend');
});

test('axis weight ramps with valleyWeight and rides the cold pool', () => {
  const f = drainageField(vCanyon());
  const i = idx(32, 32);
  // No pool attached: axis weight uses the pool=1 fallback and dominates
  // the flat, pull-free trough bottom.
  f.pool = null;
  const [dx, dy] = blendNightDrainage(0, 0, i, f);
  assert.ok(dx > 0.95 && Math.abs(dy) < 0.05, `axis dominates the bottom (${dx}, ${dy})`);
  // Deep pool keeps the axis strong; an eroded pool (0) weakens it to 0.35x.
  // Cross the axis with a local south vector so the weight change shows up
  // as a direction bend (a pure-axis blend normalizes away the magnitude).
  f.pool = new Float32Array(W * H).fill(1);
  const deep = blendNightDrainage(0, 1, i, f);
  f.pool = new Float32Array(W * H).fill(0);
  const shallow = blendNightDrainage(0, 1, i, f);
  assert.ok(deep[0] > shallow[0] + 0.15,
    `pool modulation survives the blend (deep ${deep[0]}, shallow ${shallow[0]})`);
});

test('WeakMap cache: same patch returns the same field, new patches differ', () => {
  const p = vCanyon();
  const a = drainageField(p);
  assert.equal(drainageField(p), a, 'cache hit returns the identical field');
  const b = drainageField(vCanyon());
  assert.notEqual(b, a, 'distinct patches get distinct fields');
});
