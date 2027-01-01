// src/core/iso-contour.test.js — pure-math checks for the marching-squares
// zero-contour tracer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { traceZeroContours } from './iso-contour.js';

const W = 64, H = 96, MPP = 15;

// Linear field crossing zero at column `xc` (vertical zero line).
const rampField = (xc) => {
  const f = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) f[y * W + x] = x - xc;
  }
  return f;
};

test('a vertical zero line traces one continuous polyline at the crossing', () => {
  const lines = traceZeroContours(rampField(32), W, H, MPP, {});
  assert.equal(lines.length, 1, `expected one contour, got ${lines.length}`);
  const line = lines[0];
  assert.ok(line.length >= 20, `too few vertices: ${line.length}`);
  for (const [x, y, w] of line) {
    assert.ok(Math.abs(x - 32) <= 1.5, `strayed off the crossing: x=${x}`);
    assert.equal(w, 1);
    assert.ok(y >= 3 && y <= H - 4, `border margin violated: y=${y}`);
  }
  // Continuity: consecutive vertices stay within ~one pixel step.
  for (let k = 1; k < line.length; k++) {
    const step = Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]);
    assert.ok(step <= 2, `gap at vertex ${k}: ${step.toFixed(2)} px`);
  }
});

test('the 4 px border margin never draws border lines', () => {
  // Zero crossing at column 1 — inside the margin ring.
  const lines = traceZeroContours(rampField(1), W, H, MPP, {});
  assert.equal(lines.length, 0);
});

test('a saddle cell resolves by the center average into two consistent arms', () => {
  // Saddle at (32,48): positive on the TL/BR diagonal, negative center.
  const f = new Float32Array(W * H).fill(-1);
  f[48 * W + 32] = 1; f[48 * W + 33] = -1;
  f[49 * W + 32] = -1; f[49 * W + 33] = 1;
  const lines = traceZeroContours(f, W, H, MPP, { smoothPasses: 0, minLengthM: 0 });
  assert.equal(lines.length, 2, `saddle must yield two arms, got ${lines.length}`);
  for (const line of lines) assert.ok(line.length >= 2);
});

test('smoothing sweeps a stair-step contour without losing the crossing', () => {
  // Zero line steps one pixel right every 8 rows: unsmoothed it stair-steps.
  const f = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const xc = 32 + Math.floor(y / 8);
    for (let x = 0; x < W; x++) f[y * W + x] = x - xc;
  }
  const smooth = traceZeroContours(f, W, H, MPP, { smoothPasses: 2 })[0];
  const raw = traceZeroContours(f, W, H, MPP, { smoothPasses: 0 })[0];
  assert.ok(smooth.length >= 20);
  // Smoothed vertices sit between the stair corners, never on them exactly.
  let offCorners = 0;
  for (const [x] of smooth) {
    if (Math.abs(x - Math.round(x)) > 0.05) offCorners++;
  }
  assert.ok(offCorners > raw.length * 0.2, 'smoothing did not move vertices off the stair grid');
});

test('the classifier splits a contour and prunes stubs by minLengthM', () => {
  const f = rampField(32);
  // Kill the middle third of the line: two runs remain.
  const split = traceZeroContours(f, W, H, MPP, {
    classify: (x, y) => (y > 30 && y < 60 ? null : 0.5),
    minLengthM: 0,
  });
  assert.equal(split.length, 2, `expected two runs, got ${split.length}`);
  // The same 500 m floor kills both runs (~390 m and ~465 m) entirely.
  const pruned = traceZeroContours(f, W, H, MPP, {
    classify: (x, y) => (y > 30 && y < 60 ? null : 0.5), minLengthM: 500,
  });
  assert.equal(pruned.length, 0);
  // A 100 m floor keeps the single full-length run.
  const kept = traceZeroContours(f, W, H, MPP, { minLengthM: 100 });
  assert.equal(kept.length, 1);
});