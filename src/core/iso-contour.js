// src/core/iso-contour.js — pure marching-squares zero-contour tracer for
// physical front fields: standard MS with linear edge interpolation, saddle
// ambiguity resolved by the cell-center average, edge segments chained into
// continuous polylines, light moving-average smoothing, then split/filter by
// a per-vertex classifier and minLengthM. A 4 px border margin keeps edge
// clamping from ever drawing border lines. Returns pixel polylines of
// [x, y, strength]. Pure math: no DOM, no MapLibre, no window. Node-testable.

const EDGES = {
  1: 'LT', 14: 'LT', 2: 'TR', 13: 'TR', 3: 'LR', 12: 'LR', 4: 'RB', 11: 'RB',
  6: 'TB', 9: 'TB', 7: 'LB', 8: 'LB',
};

export function traceZeroContours(field, width, height, mpp, opts = {}) {
  const { classify = () => 1, minLengthM = 0, smoothPasses = 2, margin = 4 } = opts;
  const segs = [], byKey = new Map();
  const add = (ax, ay, bx, by, ka, kb) => {
    const s = { ax, ay, bx, by, ka, kb };
    segs.push(s);
    for (const k of [ka, kb]) {
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(s);
    }
  };
  const cross = (x0, y0, v0, x1, y1, v1) => {
    const t = v0 / (v0 - v1);
    return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t];
  };
  for (let y = margin; y < height - 1 - margin; y++) {
    for (let x = margin; x < width - 1 - margin; x++) {
      const i = y * width + x;
      const a = field[i], b = field[i + 1], c = field[i + width + 1], d = field[i + width];
      const idx = (a > 0 ? 1 : 0) | (b > 0 ? 2 : 0) | (c > 0 ? 4 : 0) | (d > 0 ? 8 : 0);
      if (idx === 0 || idx === 15) continue;
      const pts = {
        T: cross(x, y, a, x + 1, y, b), R: cross(x + 1, y, b, x + 1, y + 1, c),
        B: cross(x, y + 1, d, x + 1, y + 1, c), L: cross(x, y, a, x, y + 1, d),
      };
      const keys = {
        T: `h${x},${y}`, R: `v${x + 1},${y}`, B: `h${x},${y + 1}`, L: `v${x},${y}`,
      };
      const seg = (p, q) => add(pts[p][0], pts[p][1], pts[q][0], pts[q][1], keys[p], keys[q]);
      let pair = EDGES[idx];
      if (idx === 5 || idx === 10) {
        const up = (a + b + c + d) / 4 > 0;
        pair = idx === 5
          ? (up ? 'TR' : 'LT') + (up ? 'LB' : 'RB')
          : (up ? 'LT' : 'TR') + (up ? 'RB' : 'LB');
      }
      seg(pair[0], pair[1]);
      if (pair[2]) seg(pair[2], pair[3]);
    }
  }
  // Chain segments into polylines over shared edge keys, both directions.
  const used = new Set();
  const lines = [];
  for (const s0 of segs) {
    if (used.has(s0)) continue;
    used.add(s0);
    const pts = [[s0.ax, s0.ay], [s0.bx, s0.by]];
    const keys = [s0.ka, s0.kb];
    for (const dir of [1, -1]) {
      for (;;) {
        const key = dir === 1 ? keys[keys.length - 1] : keys[0];
        const next = (byKey.get(key) || []).find((s) => !used.has(s));
        if (!next) break;
        used.add(next);
        const flip = next.ka === key;
        const pt = flip ? [next.bx, next.by] : [next.ax, next.ay];
        const nk = flip ? next.kb : next.ka;
        if (dir === 1) { pts.push(pt); keys.push(nk); } else { pts.unshift(pt); keys.unshift(nk); }
      }
    }
    lines.push(pts);
  }
  // Light moving-average smoothing (endpoints pinned), then classifier split.
  const runs = [];
  for (const pts of lines) {
    let cur = pts;
    for (let pass = 0; pass < smoothPasses; pass++) {
      const nxt = [cur[0]];
      for (let k = 1; k < cur.length - 1; k++) {
        nxt.push([(cur[k - 1][0] + 2 * cur[k][0] + cur[k + 1][0]) / 4,
          (cur[k - 1][1] + 2 * cur[k][1] + cur[k + 1][1]) / 4]);
      }
      nxt.push(cur[cur.length - 1]);
      cur = nxt;
    }
    let run = [];
    for (const [x, y] of cur) {
      const w = classify(x, y);
      if (w == null) { if (run.length > 1) runs.push(run); run = []; }
      else run.push([x, y, w]);
    }
    if (run.length > 1) runs.push(run);
  }
  return runs.filter((run) => {
    let len = 0;
    for (let k = 1; k < run.length; k++) {
      len += Math.hypot(run[k][0] - run[k - 1][0], run[k][1] - run[k - 1][1]);
    }
    return len * mpp >= minLengthM;
  });
}