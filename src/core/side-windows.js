// src/core/side-windows.js — one-sided sliding windows along each grid row.
// Pure math only: no DOM, no MapLibre, no window. Node-testable.
//
// Extracted from aloft-wind.js to keep the solver inside the 250-line budget.
// Both helpers scan a row once (deque for the max, running sum for the mean)
// and return west/east arrays over the full patch.

// One-sided sliding max along each row: west[i] = max over [i-r, i],
// east[i] = max over [i, i+r]. Monotonic deque per row, O(n).
export function sideMax(elevation, width, height, r) {
  const west = new Float32Array(width * height);
  const east = new Float32Array(width * height);
  const dq = new Int32Array(width);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let head = 0, tail = 0;
    for (let x = 0; x < width; x++) {
      while (tail > head && elevation[row + dq[tail - 1]] <= elevation[row + x]) tail--;
      dq[tail++] = x;
      while (dq[head] < x - r) head++;
      west[row + x] = elevation[row + dq[head]];
    }
    head = 0; tail = 0;
    for (let x = width - 1; x >= 0; x--) {
      while (tail > head && elevation[row + dq[tail - 1]] <= elevation[row + x]) tail--;
      dq[tail++] = x;
      while (dq[head] > x + r) head++;
      east[row + x] = elevation[row + dq[head]];
    }
  }
  return { west, east };
}

// One-sided sliding mean along each row: west[i] = mean over [i-r, i],
// east[i] = mean over [i, i+r]. Running sum per row, O(n).
export function sideMean(elevation, width, height, r) {
  const west = new Float32Array(width * height);
  const east = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let acc = 0;
    for (let x = 0; x < width; x++) {
      acc += elevation[row + x];
      if (x >= r) acc -= elevation[row + x - r];
      west[row + x] = acc / Math.min(x + 1, r + 1);
    }
    acc = 0;
    for (let x = width - 1; x >= 0; x--) {
      acc += elevation[row + x];
      if (width - 1 - x >= r) acc -= elevation[row + x + r];
      east[row + x] = acc / Math.min(width - x, r + 1);
    }
  }
  return { west, east };
}
