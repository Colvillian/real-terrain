// src/core/flow-accum.js — pure D8 flow accumulation over a scalar surface.
// Every interior pixel (4-px border skipped) drains to its steepest-descent
// 8-neighbour; pixels are processed highest-value-first, so each downstream
// holds its full upstream total before forwarding its own. Run on the
// inverted smoothed DEM the channels are the ridge divides (water runs
// up-slope onto the crests); run on the plain DEM they are the valley and
// draw bottoms. O(W·H log(W·H)) sort. No DOM, no MapLibre, no window.
// Node-testable.

const NB8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
const MARGIN = 4; // px border kept clear: crop edges never seed or swallow flow

// d8FlowAccumulation(field, width, height, dirOut?, tieBreak?) →
// Float32Array accumulation counts. field[i] is the surface water flows
// downhill on; acc[i] = number of pixels (including i itself) that drain
// through i. Border pixels stay 0. Pass dirOut (Int32Array) to also receive
// each pixel's downstream pointer (-1 at sinks and the border) for tree
// tracing. tieBreak: on strictly flat pixels (no strictly-lower neighbour)
// drain to the first tied neighbour in scan order instead of stalling —
// keeps ridge divides flowing along flat crests instead of pooling.
export function d8FlowAccumulation(field, width, height, dirOut, tieBreak) {
  const n = width * height;
  const acc = new Float32Array(n);
  const down = dirOut ?? new Int32Array(n);
  down.fill(-1);
  const order = [];
  const interior = (x, y) =>
    x >= MARGIN && x < width - MARGIN && y >= MARGIN && y < height - MARGIN;
  for (let y = MARGIN; y < height - MARGIN; y++) {
    for (let x = MARGIN; x < width - MARGIN; x++) {
      const i = y * width + x;
      order.push(i);
      let best = -1, bestV = field[i];
      for (const [ox, oy] of NB8) {
        const px = x + ox, py = y + oy;
        if (!interior(px, py)) continue;
        const v = field[py * width + px];
        if (v < bestV || (tieBreak && v === bestV && best < 0)) {
          bestV = v; best = py * width + px;
        }
      }
      down[i] = best; // -1: local sink, flow terminates here
    }
  }
  // Highest-first: a pixel's downstream is strictly lower, so every upstream
  // contribution lands before the forwarding step, regardless of ties.
  order.sort((a, b) => field[b] - field[a]);
  for (const i of order) {
    acc[i] += 1;
    const d = down[i];
    if (d >= 0) acc[d] += acc[i];
  }
  return acc;
}