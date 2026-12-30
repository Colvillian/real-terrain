import test from 'node:test';
import assert from 'node:assert/strict';
import { contourLines } from './contours.js';

test('flat grid yields no contour lines', () => {
  const grid = new Float32Array(16).fill(123.5);
  const out = contourLines(grid, 4, 4, 30.48);
  assert.deepEqual(out, []);
});

test('linear ramp yields one vertical line per level at the right x', () => {
  const w = 6, h = 3;
  const grid = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) grid[y * w + x] = x * 10;
  const out = contourLines(grid, w, h, 10);
  assert.equal(out.length, 5); // levels 10..50
  out.forEach((segs, i) => {
    const level = (i + 1) * 10;   // elevation value
    const x = level / 10;         // grid column where that elevation lives
    assert.equal(segs.length, h - 1);
    for (const [p, q] of segs) {
      assert.ok(Math.abs(p[0] - x) < 1e-9 && Math.abs(q[0] - x) < 1e-9,
        `level ${level} crossed at x=${p[0]}, expected ${x}`);
    }
  });
});

test('crossings interpolate between corners', () => {
  // single cell, left edge 0, right edge 20, interval 10 -> level 10 crosses
  // at x=0.5; level 20 degenerates at the right corner and is also emitted.
  const grid = new Float32Array([0, 20, 0, 20]);
  const out = contourLines(grid, 2, 2, 10);
  assert.equal(out.length, 2);
  const [p, q] = out[0][0];
  assert.ok(Math.abs(p[0] - 0.5) < 1e-9, `expected x=0.5, got ${p[0]}`);
  assert.ok(Math.abs(q[0] - 0.5) < 1e-9);
});