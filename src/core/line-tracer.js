// src/core/line-tracer.js — pure crest/seam polyline tracer over a scalar
// Float32Array field: threshold mask → crest detection → 8-connected
// chaining → endpoint-preserving smoothing → length pruning. Shared by the
// ridge/finger skeleton and the collision & parting seams. No DOM, no
// MapLibre, no window. Node-testable.

const NB8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
const MARGIN = 4; // px border kept clear: boxMean edge-clamping can't fake lines

// Cross-ridge mode (default — ridge skeleton): a pixel is crest when it is a
// strict local peak along at least one of the 4 opposing neighbour pairs
// (E–W, N–S, NE–SW, NW–SE): a tie on one side is allowed, but the pixel must
// sit strictly above the pair's midpoint, so flat plateaus never fill the
// whole patch. Checking every axis — not just the gradient direction — keeps
// sloping mountain ridges traced end to end: their cross-ridge axis is a
// local max everywhere along the spine even though the uphill pixel along
// the spine is always higher.
function isCrestCrossRidge(field, w, h, i, v) {
  const x = i % w, y = (i - x) / w;
  const at = (px, py) => field[py * w + px];
  const peak = (a, b) =>
    ((v >= a && v > b) || (v > a && v >= b)) && v - 0.5 * (a + b) > 0;
  return peak(at(x - 1, y), at(x + 1, y))          // E–W
    || peak(at(x, y - 1), at(x, y + 1))            // N–S
    || peak(at(x + 1, y - 1), at(x - 1, y + 1))    // NE–SW
    || peak(at(x - 1, y - 1), at(x + 1, y + 1));   // NW–SE
}

// Gradient mode (collision & parting seams): a pixel is crest when it is the
// local max along the gradient direction. Symmetric peaks (zero
// central-difference gradient) and flat plateaus fall back to an 8-neighbour
// check with a scan-order tie-break, so plateaus collapse to one point
// instead of filling the whole patch. Stricter than cross-ridge: smooth
// diagnostic fields trace sparse, meaningful fronts instead of every gentle
// axis-local bump.
function isCrestGradient(field, w, h, i, v) {
  const x = i % w, y = (i - x) / w;
  const at = (px, py) => field[py * w + px];
  const gx = at(x + 1, y) - at(x - 1, y);
  const gy = at(x, y + 1) - at(x, y - 1);
  if (gx * gx + gy * gy > 1e-12) {
    const inv = 1 / Math.hypot(gx, gy);
    const sx = Math.round(gx * inv), sy = Math.round(gy * inv);
    return v >= at(x + sx, y + sy) && v >= at(x - sx, y - sy);
  }
  let geAll = true, ltAny = false, earlierEq = false;
  for (const [ox, oy] of NB8) {
    const px = x + ox, py = y + oy;
    if (px < 0 || px > w - 1 || py < 0 || py > h - 1) continue;
    const j = py * w + px, nv = field[j];
    if (nv > v) { geAll = false; break; }
    if (nv < v) ltAny = true;
    else if (j < i) earlierEq = true;
  }
  return geAll && (ltAny || !earlierEq);
}

// Threshold mode (flow-accumulation fields): every pixel at or above the
// threshold is crest — no local-max check. The accumulation field already
// encodes the crest (divide channels), so the mask alone is the skeleton.
function isCrestThreshold(field, w, h, i, v) {
  return v >= 0; // threshold already applied by the caller's skip
}

// traceRidgeLines(field, width, height, mpp, opts) → Array<[{u, v, strength}]>
// opts: { threshold = 0, minLengthM = 90, smoothPasses = 2, maxLines = 256,
// crestMode = 'cross-ridge' | 'gradient' | 'threshold' }.
// u/v are pixel-centre patch coords in (0,1); strength is the raw field value.
// Polylines come back sorted longest-first, capped at maxLines.
export function traceRidgeLines(field, width, height, mpp, opts = {}) {
  if (field.length < width * height) {
    throw new RangeError('field shorter than width*height');
  }
  const threshold = opts.threshold ?? 0;
  const minLengthM = opts.minLengthM ?? 90;
  const smoothPasses = opts.smoothPasses ?? 2;
  const maxLines = opts.maxLines ?? 256;
  const isCrest = opts.crestMode === 'gradient' ? isCrestGradient
    : opts.crestMode === 'threshold' ? isCrestThreshold
    : isCrestCrossRidge;
  const n = width * height;

  const crest = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = field[i];
    if (v < threshold) continue;
    const x = i % width, y = (i - x) / width;
    if (x < MARGIN || x >= width - MARGIN || y < MARGIN || y >= height - MARGIN) continue;
    if (isCrest(field, width, height, i, v)) crest[i] = 1;
  }

  // Chain 8-connected crest pixels into ordered polylines. Endpoints
  // (degree ≤ 1) first, start-to-end. Hairpin guard: steps turning more
  // than ~110° against the previous step are rejected — no hatched folds.
  const seen = new Uint8Array(n);
  const chains = [];
  const walk = (start) => {
    const pts = [start];
    seen[start] = 1;
    let pdx = 0, pdy = 0; // last step direction, for the hairpin guard
    for (;;) {
      const cur = pts[pts.length - 1];
      const x = cur % width, y = (cur - x) / width;
      let nxt = -1;
      for (const [ox, oy] of NB8) {
        const px = x + ox, py = y + oy;
        if (px < 0 || px > width - 1 || py < 0 || py > height - 1) continue;
        const j = py * width + px;
        if (!crest[j] || seen[j]) continue;
        if ((pdx || pdy) && ox * pdx + oy * pdy <
            -0.35 * Math.hypot(ox, oy) * Math.hypot(pdx, pdy)) continue;
        nxt = j; break;
      }
      if (nxt < 0) break;
      pdx = nxt % width - x; pdy = (nxt - (nxt % width)) / width - y;
      seen[nxt] = 1;
      pts.push(nxt);
    }
    chains.push(pts);
  };
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n; i++) {
      if (!crest[i] || seen[i]) continue;
      if (pass === 0) {
        const x = i % width, y = (i - x) / width;
        let deg = 0;
        for (const [ox, oy] of NB8) {
          const px = x + ox, py = y + oy;
          if (px >= 0 && px < width && py >= 0 && py < height &&
              crest[py * width + px]) deg++;
        }
        if (deg > 1) continue;
      }
      walk(i);
    }
  }

  const out = [];
  for (const pts of chains) {
    if (pts.length < 2) continue; // isolated speck, never a line
    let px = pts.map((i) => i % width);
    let py = pts.map((i) => (i - (i % width)) / width);
    // smoothPasses × 3-point moving average; endpoints never move.
    for (let pass = 0; pass < smoothPasses; pass++) {
      const nu = px.slice(), nv = py.slice();
      for (let k = 1; k < pts.length - 1; k++) {
        nu[k] = (px[k - 1] + px[k] + px[k + 1]) / 3;
        nv[k] = (py[k - 1] + py[k] + py[k + 1]) / 3;
      }
      px = nu; py = nv;
    }
    let lenPx = 0;
    for (let k = 1; k < pts.length; k++) {
      lenPx += Math.hypot(px[k] - px[k - 1], py[k] - py[k - 1]);
    }
    if (lenPx * mpp < minLengthM) continue; // DEM-pixel noise never speckles
    out.push({
      lengthM: lenPx * mpp,
      points: pts.map((i, k) => ({
        u: (px[k] + 0.5) / width,
        v: (py[k] + 0.5) / height,
        strength: field[i],
      })),
    });
  }
  out.sort((a, b) => b.lengthM - a.lengthM);
  return out.slice(0, maxLines).map((l) => l.points);
}
