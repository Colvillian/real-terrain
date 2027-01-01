// src/core/grid-filters.js — fast O(W·H) 2D terrain filters for Float32Array
// grids. Pure math: no DOM, no MapLibre, no window. Node-testable.

// Box mean over a (2r+1)² window centered on each pixel, with exact edge
// clamping: the window is intersected with the grid, so edge pixels average
// only the valid cells (no wrap-around, no zero-padding bias).
//
// A Float64Array summed-area table keeps the running sums exact, so grids at
// 2,000+ m elevations show zero precision drift (float32 accumulation would
// lose ~1e-4 m per tile row).
export function boxMean(src, width, height, radiusPx) {
  const r = Math.max(0, Math.floor(radiusPx));
  const stride = width + 1;
  const sat = new Float64Array(stride * (height + 1));

  // Summed-area table: sat[y+1][x+1] = sum of src[0..y][0..x].
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    const srcRow = y * width;
    const cur = (y + 1) * stride;
    const prev = y * stride;
    for (let x = 0; x < width; x++) {
      rowSum += src[srcRow + x];
      sat[cur + x + 1] = sat[prev + x + 1] + rowSum;
    }
  }

  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = y - r < 0 ? 0 : y - r;
    const y1 = y + r > height - 1 ? height - 1 : y + r;
    const rows = y1 - y0 + 1;
    const satTop = y0 * stride;
    const satBot = (y1 + 1) * stride;
    for (let x = 0; x < width; x++) {
      const x0 = x - r < 0 ? 0 : x - r;
      const x1 = x + r > width - 1 ? width - 1 : x + r;
      const sum =
        sat[satBot + x1 + 1] - sat[satTop + x1 + 1] -
        sat[satBot + x0] + sat[satTop + x0];
      out[y * width + x] = sum / ((x1 - x0 + 1) * rows);
    }
  }
  return out;
}

// Sliding-window min and max over a (2r+1)² window, separable: a horizontal
// pass with a monotonic deque per row, then a vertical pass over the result.
// Each deque looks ahead by r (window [x-r, x+r]), so every pixel sees its
// full window. Each pass is amortized O(1) per pixel, total O(W·H). Returns
// { min: Float32Array, max: Float32Array }.
export function slidingMinMax(src, width, height, radiusPx) {
  const r = Math.max(0, Math.floor(radiusPx));
  const n = width * height;

  // Horizontal pass: window min/max along x for every row.
  const hMin = new Float32Array(n);
  const hMax = new Float32Array(n);
  const side = width > height ? width : height; // deques serve both passes
  const minQ = new Int32Array(side);
  const maxQ = new Int32Array(side);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let mHead = 0, mTail = 0; // indices with increasing values (min deque)
    let xHead = 0, xTail = 0; // indices with decreasing values (max deque)
    let next = 0;             // next index to push (look-ahead edge)
    for (let x = 0; x < width; x++) {
      const hi = x + r;
      while (next <= hi && next < width) {
        const v = src[row + next];
        while (mTail > mHead && src[row + minQ[mTail - 1]] >= v) mTail--;
        minQ[mTail++] = next;
        while (xTail > xHead && src[row + maxQ[xTail - 1]] <= v) xTail--;
        maxQ[xTail++] = next;
        next++;
      }
      const lo = x - r;
      while (minQ[mHead] < lo) mHead++;
      while (maxQ[xHead] < lo) xHead++;
      hMin[row + x] = src[row + minQ[mHead]];
      hMax[row + x] = src[row + maxQ[xHead]];
    }
  }

  // Vertical pass: window min/max along y over the horizontal results.
  const min = new Float32Array(n);
  const max = new Float32Array(n);
  for (let x = 0; x < width; x++) {
    let mHead = 0, mTail = 0;
    let xHead = 0, xTail = 0;
    let next = 0;
    for (let y = 0; y < height; y++) {
      const hi = y + r;
      while (next <= hi && next < height) {
        const i = next * width + x;
        const vMin = hMin[i];
        const vMax = hMax[i];
        while (mTail > mHead && hMin[minQ[mTail - 1] * width + x] >= vMin) mTail--;
        minQ[mTail++] = next;
        while (xTail > xHead && hMax[maxQ[xTail - 1] * width + x] <= vMax) xTail--;
        maxQ[xTail++] = next;
        next++;
      }
      const lo = y - r;
      while (minQ[mHead] < lo) mHead++;
      while (maxQ[xHead] < lo) xHead++;
      min[y * width + x] = hMin[minQ[mHead] * width + x];
      max[y * width + x] = hMax[maxQ[xHead] * width + x];
    }
  }
  return { min, max };
}

// Box max over a (2r+1)² window: the peak-preserving complement of boxMean.
// Bridges 1–2 px gaps in thin crest lines without diluting peak strength, so
// a subsequent boxMean smooths the bridged field into one clean centerline.
export function boxMax(src, width, height, radiusPx) {
  return slidingMinMax(src, width, height, radiusPx).max;
}