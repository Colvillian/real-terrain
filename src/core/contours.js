// src/core/contours.js — pure marching-squares contour extraction over a
// regular elevation grid. No DOM, no MapLibre.

// Corner bits: 1=top-left, 2=top-right, 4=bottom-right, 8=bottom-left.
// Each case maps to pairs of edge endpoints ('T','R','B','L').
const CASES = {
  1: [['L', 'T']], 2: [['T', 'R']], 3: [['L', 'R']], 4: [['R', 'B']],
  5: [['L', 'T'], ['R', 'B']], 6: [['T', 'B']], 7: [['L', 'B']],
  8: [['B', 'L']], 9: [['T', 'B']], 10: [['T', 'R'], ['B', 'L']],
  11: [['R', 'B']], 12: [['L', 'R']], 13: [['T', 'R']], 14: [['L', 'B']],
};

const lerp = (v0, v1, level) => {
  const t = (level - v0) / (v1 - v0);
  return t < 0 ? 0 : t > 1 ? 1 : t;
};

// Returns one array of 2-point segments per contour level, in grid
// coordinates. Segments sharing an endpoint are not chained — the vector
// renderer joins them visually.
export function contourLines(grid, width, height, interval) {
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < grid.length; i++) {
    const v = grid[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const out = [];
  for (let level = Math.ceil(min / interval) * interval; level <= max; level += interval) {
    const segs = [];
    for (let y = 0; y < height - 1; y++) {
      for (let x = 0; x < width - 1; x++) {
        const a = grid[y * width + x], b = grid[y * width + x + 1],
              c = grid[(y + 1) * width + x + 1], d = grid[(y + 1) * width + x];
        let code = 0;
        if (a >= level) code |= 1;
        if (b >= level) code |= 2;
        if (c >= level) code |= 4;
        if (d >= level) code |= 8;
        const pairs = CASES[code];
        if (!pairs) continue;
        const pt = (edge) => {
          if (edge === 'T') return [x + lerp(a, b, level), y];
          if (edge === 'R') return [x + 1, y + lerp(b, c, level)];
          if (edge === 'B') return [x + lerp(d, c, level), y + 1];
          return [x, y + lerp(a, d, level)];
        };
        for (const [e1, e2] of pairs) segs.push([pt(e1), pt(e2)]);
      }
    }
    if (segs.length) out.push(segs);
  }
  return out;
}