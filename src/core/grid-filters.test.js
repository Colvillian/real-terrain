import test from 'node:test';
import assert from 'node:assert/strict';
import { boxMean, slidingMinMax } from './grid-filters.js';

// Deterministic pseudo-random grid (LCG), values around 2,000 m to stress
// summed-area precision.
function randGrid(width, height, offset = 2000) {
  const out = new Float32Array(width * height);
  let s = 12345;
  for (let i = 0; i < out.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = offset + (s / 0xffffffff) * 500;
  }
  return out;
}

// Brute force with the same semantics as boxMean: the window is clamped to
// the grid and the mean runs over the distinct valid cells only.
function bruteBoxMean(src, width, height, r) {
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(width - 1, x + r);
      const y0 = Math.max(0, y - r), y1 = Math.min(height - 1, y + r);
      let sum = 0;
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) sum += src[cy * width + cx];
      }
      out[y * width + x] = sum / ((x1 - x0 + 1) * (y1 - y0 + 1));
    }
  }
  return out;
}

function bruteSlidingMinMax(src, width, height, r) {
  const min = new Float32Array(width * height);
  const max = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let lo = Infinity, hi = -Infinity;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const cx = Math.min(width - 1, Math.max(0, x + dx));
          const cy = Math.min(height - 1, Math.max(0, y + dy));
          const v = src[cy * width + cx];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      min[y * width + x] = lo;
      max[y * width + x] = hi;
    }
  }
  return { min, max };
}

test('boxMean matches brute force incl. corners, edges, and radius > grid', () => {
  const w = 7, h = 5;
  const src = randGrid(w, h);
  for (const r of [0, 1, 2, 5, 9]) {
    const got = boxMean(src, w, h, r);
    const want = bruteBoxMean(src, w, h, r);
    for (let i = 0; i < w * h; i++) {
      assert.ok(
        Math.abs(got[i] - want[i]) < 5e-3,
        `r=${r} i=${i}: got ${got[i]} want ${want[i]}`,
      );
    }
  }
});

test('boxMean has zero precision drift at 2,000+ m elevations', () => {
  // Constant field: every window mean must be exactly the constant.
  const w = 16, h = 12;
  const flat = new Float32Array(w * h).fill(2000);
  const got = boxMean(flat, w, h, 3);
  for (let i = 0; i < w * h; i++) assert.equal(got[i], 2000);

  // Mixed high-elevation field: SAT sums stay exact in float64.
  const src = randGrid(w, h, 2400);
  const want = bruteBoxMean(src, w, h, 2);
  const out = boxMean(src, w, h, 2);
  for (let i = 0; i < w * h; i++) {
    assert.ok(Math.abs(out[i] - want[i]) < 5e-3, `i=${i}`);
  }
});

test('slidingMinMax matches brute force min/max on every pixel', () => {
  const w = 9, h = 6;
  const src = randGrid(w, h);
  for (const r of [0, 1, 3, 8]) {
    const { min, max } = slidingMinMax(src, w, h, r);
    const want = bruteSlidingMinMax(src, w, h, r);
    for (let i = 0; i < w * h; i++) {
      assert.equal(min[i], want.min[i], `min r=${r} i=${i}`);
      assert.equal(max[i], want.max[i], `max r=${r} i=${i}`);
    }
  }
});

test('slidingMinMax handles tall grids (vertical pass deque)', () => {
  // height > width exercises the shared deque sizing.
  const w = 3, h = 11;
  const src = randGrid(w, h);
  const { min, max } = slidingMinMax(src, w, h, 2);
  const want = bruteSlidingMinMax(src, w, h, 2);
  assert.deepEqual(min, want.min);
  assert.deepEqual(max, want.max);
});