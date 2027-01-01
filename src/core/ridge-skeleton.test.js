// src/core/ridge-skeleton.test.js — pure-math checks for getRidgeSkeleton:
// tier ladder on adversarial landforms, masks, resolution invariance, cache.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch } from './terrain.js';
import { getRidgeSkeleton } from './ridge-skeleton.js';

const BOUNDS = [[-118.5, 48.6], [-118.4, 48.6], [-118.4, 48.62], [-118.5, 48.62]];
const mk = (w, h, mpp, elev) =>
  makeTerrainPatch({ bounds: BOUNDS, width: w, height: h, metersPerPixel: mpp, elevation: elev });

// Gaussian N–S ridge at physical column xPhys, σ sigmaM, plus a broad
// pedestal so the crest catchment clears the spine floor at any resolution.
const ridgePatch = (w, h, mpp, xPhys = 3840, sigmaM = 90) => {
  const elev = new Float32Array(w * h).fill(400);
  const sig = sigmaM / mpp, ped = 420 / mpp, cx = xPhys / mpp;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = x - cx;
    elev[y * w + x] += 140 * Math.exp(-(d * d) / (2 * sig * sig)) +
      55 * Math.exp(-(d * d) / (2 * ped * ped));
  }
  return mk(w, h, mpp, elev);
};

// Point-segment distance (Y-fork arms).
const segDist = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
};

// Sloping Y-forked ridge: trunk up the centre, two short arms branching
// NW/NE; ramp 0.7→1.0 south. σ=88 m arms keep fork ends primary, fingers secondary.
const yForkPatch = () => {
  const W = 512, H = 128;
  const elev = new Float32Array(W * H).fill(400);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const d = Math.min(segDist(x, y, 256, 127, 256, 64),
      segDist(x, y, 256, 64, 200, 30), segDist(x, y, 256, 64, 312, 30));
    elev[y * W + x] += 140 * (0.7 + 0.3 * y / H) * Math.exp(-(d * d) / 68.9);
  }
  return mk(W, H, 15, elev);
};

// Sloping V-canyon: floor at x = W/2 dropping 280→160 m N→S, straight walls
// to the 400 m plain at |dx| = 2700 m (physical, so both scales match).
const canyonPatch = (W, H, mpp) => {
  const elev = new Float32Array(W * H).fill(400);
  const wallPx = 2700 / mpp;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const floor = 280 - 120 * y / (H - 1);
    const wall = Math.min(1, Math.abs(x - W / 2) / wallPx);
    elev[y * W + x] = floor + (400 - floor) * wall;
  }
  return mk(W, H, mpp, elev);
};

// Broad flat-topped dome: flat summit radius 50 px, cosine skirt to 90 px —
// the classic lawnmower-blob trap for mask chaining.
const domePatch = () => {
  const W = 512, H = 128;
  const elev = new Float32Array(W * H).fill(400);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const d = Math.hypot(x - 256, y - 64);
    const f = d <= 50 ? 1 : d < 90 ? 0.5 * (1 + Math.cos(Math.PI * (d - 50) / 40)) : 0;
    elev[y * W + x] += 140 * f;
  }
  return mk(W, H, 15, elev);
};

// E–W ridge band (y=64, σ 4 px, amp 140) split by a raised saddle band at
// x 197..201 (520 m). Without bridging the crest breaks in two; the saddle
// tolerance should stitch it back into one line.
const saddlePatch = () => {
  const W = 512, H = 128;
  const elev = new Float32Array(W * H).fill(400);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let e = 400;
      if (x >= 100 && x <= 300) e += 140 * Math.exp(-((y - 64) * (y - 64)) / 32);
      if (x >= 197 && x <= 201 && y >= 60 && y <= 68) e = Math.max(e, 520);
      e += 55 * Math.exp(-((x - 200) * (x - 200)) / 1568) *
        Math.exp(-((y - 64) * (y - 64)) / 1568);
      elev[y * W + x] = e;
    }
  return mk(W, H, 15, elev);
};

// Nearly-horizontal crest lines (ridge band along y=64), as [minX, maxX] px.
const horizontalCrests = (sk, W, H) => sk.primary
  .filter((l) => Math.max(...l.map((p) => p.v * H)) - Math.min(...l.map((p) => p.v * H)) < 8)
  .map((l) => [Math.min(...l.map((p) => p.u * W)), Math.max(...l.map((p) => p.u * W))]);

// Physical-metre position of the hottest pixel in a mask row.
const peakX = (mask, w, h, mpp) => {
  const row = Math.floor(h / 2) * w;
  let best = -1, bestX = 0;
  for (let x = 0; x < w; x++) if (mask[row + x] > best) { best = mask[row + x]; bestX = x; }
  return { xM: bestX * mpp, v: best };
};

// Broad convex hillside face (parabolic profile, tpiFine > 2 m across it),
// laterally uniform so D8 lanes run unbranched; optional finger spur at CX.
const facePatch = (withSpur) => {
  const W = 96, H = 32, CX = 48;
  const elev = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let e = 400 + 600 * (1 - (y / (H - 1)) * (y / (H - 1)));
    if (withSpur && y >= 4 && y <= 24) e += 90 * Math.exp(-((x - CX) * (x - CX)) / 6.5);
    elev[y * W + x] = e;
  }
  return mk(W, H, 10, elev);
};

test('Y-fork: primary bisects the trunk, secondary takes the arms, border clean', () => {
  const sk = getRidgeSkeleton(yForkPatch());
  assert.ok(sk.primary.length >= 1, 'no primary spine traced');
  const trunk = sk.primary.find((l) => l.filter((p) =>
    Math.abs(p.u * 512 - 256) <= 6 && p.v * 128 > 70).length >= 20);
  assert.ok(trunk, 'no primary line bisects the main spine');
  const arm = sk.secondary.find((l) => l.filter((p) => p.v * 128 > 32 &&
    p.v * 128 < 62 && Math.abs(p.u * 512 - (256 - 1.647 * (64 - p.v * 128))) <= 9).length >= 10);
  assert.ok(arm, 'no secondary line takes the branching finger');
  for (const tier of ['primary', 'secondary', 'tertiary', 'draws'])
    for (const l of sk[tier]) for (const p of l) {
      const x = p.u * 512, y = p.v * 128;
      assert.ok(x >= 3 && x <= 509 && y >= 3 && y <= 125, `${tier} escapes border at (${x.toFixed(1)}, ${y.toFixed(1)})`);
    }
});

test('V-canyon: draws + drawMask bisect the floor, drainageArea rises downstream', () => {
  const sk = getRidgeSkeleton(canyonPatch(512, 128, 15));
  assert.ok(sk.draws.length >= 1, 'no draw traced');
  // Wall fans converge on the floor: the bisecting line covers its rows ±8 px.
  const floorLine = sk.draws.find((l) => {
    const ys = l.map((p) => p.v * 128), minY = Math.min(...ys), maxY = Math.max(...ys);
    if (maxY - minY < 76) return false;
    const rows = new Set();
    for (const p of l) if (Math.abs(p.u * 512 - 256) <= 8) rows.add(Math.round(p.v * 128));
    let cov = 0;
    for (let y = Math.ceil(minY); y <= Math.floor(maxY); y++) if (rows.has(y)) cov++;
    return cov / (maxY - minY) >= 0.7;
  });
  assert.ok(floorLine, 'no draw line bisects the canyon floor');
  const peak = peakX(sk.drawMask, 512, 128, 15);
  assert.ok(Math.abs(peak.xM - 3840) <= 60 && peak.v > 0.5,
    `drawMask peak off-floor: ${peak.xM} m, v=${peak.v}`);
  let prev = sk.drainageArea[20 * 512 + 256]; const first = prev;
  for (let y = 28; y < 116; y += 8) {
    const v = sk.drainageArea[y * 512 + 256];
    assert.ok(v >= prev - 1e-6, `drainageArea dips downstream at y=${y}: ${v} < ${prev}`);
    prev = v;
  }
  assert.ok(prev > first + 0.1 && prev > 0.5,
    `mouth watershed not dominant: ${first} → ${prev}`);
});

test('resolution invariance: 15 m/px and 5 m/px align crest and floor', () => {
  // Same physical ridge/canyon at both scales: physical m² thresholds must align.
  const c15 = peakX(getRidgeSkeleton(ridgePatch(512, 128, 15)).spineMask, 512, 128, 15);
  const c5 = peakX(getRidgeSkeleton(ridgePatch(1536, 384, 5)).spineMask, 1536, 384, 5);
  assert.ok(Math.abs(c15.xM - c5.xM) <= 15, `crest disagrees: ${c15.xM} vs ${c5.xM} m`);
  assert.ok(Math.abs(c15.xM - 3840) <= 60 && Math.abs(c5.xM - 3840) <= 60,
    `crest drift off the physical axis: ${c15.xM} m / ${c5.xM} m`);
  const f15 = peakX(getRidgeSkeleton(canyonPatch(512, 128, 15)).drawMask, 512, 128, 15);
  const f5 = peakX(getRidgeSkeleton(canyonPatch(1536, 384, 5)).drawMask, 1536, 384, 5);
  assert.ok(Math.abs(f15.xM - f5.xM) <= 30, `floor drift: ${f15.xM} m vs ${f5.xM} m`);
});

test('broad flat-topped dome: clean 1-px tree polylines, zero hairpins', () => {
  const sk = getRidgeSkeleton(domePatch());
  assert.ok(sk.primary.length >= 1, 'no crest traced across the dome');
  const longest = Math.max(...sk.primary.map((l) => l.length));
  assert.ok(longest >= 20, `primary crests fragmented: longest ${longest} pts`);
  let hairpins = 0, maxStep = 0;
  for (const tier of ['primary', 'secondary', 'tertiary', 'draws'])
    for (const l of sk[tier]) {
      const xs = l.map((p) => p.u * 512), ys = l.map((p) => p.v * 128);
      for (let k = 1; k < l.length; k++)
        maxStep = Math.max(maxStep, Math.hypot(xs[k] - xs[k - 1], ys[k] - ys[k - 1]));
      for (let k = 2; k < l.length; k++) {
        const ax = xs[k - 1] - xs[k - 2], ay = ys[k - 1] - ys[k - 2];
        const bx = xs[k] - xs[k - 1], by = ys[k] - ys[k - 1];
        if ((ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by)) < -0.35) hairpins++;
      }
    }
  assert.equal(hairpins, 0, `${hairpins} hairpin reversals — lawnmower fold-back`);
  assert.ok(maxStep <= 1.6, `polyline steps up to ${maxStep.toFixed(2)} px — not 1-px wide`);
});

test('lateral exclusion: dome spines stay clean, zero parallel hatching', () => {
  const sk = getRidgeSkeleton(domePatch());
  assert.ok(sk.primary.length >= 1, 'no crest traced across the dome');
  const W = 512, H = 128;
  for (const t of ['primary', 'secondary', 'tertiary']) {
    const pts = sk[t].map((l) => l.map((p) => [p.u * W, p.v * H]));
    for (let i = 0; i < pts.length; i++)
      for (let j = i + 1; j < pts.length; j++) {
        let d = Infinity;
        for (const a of pts[i]) for (const b of pts[j]) d = Math.min(d, Math.hypot(a[0] - b[0], a[1] - b[1]));
        assert.ok(d > 2, `${t}: lines ${i}/${j} packed within 2 px — hatched block`);
      }
  }
});

test('saddle bridge: stitches a split crest across a short raised saddle', () => {
  const W = 512, H = 128;
  const patch = saddlePatch();
  // Disabled: the saddle band breaks the crest into two horizontal segments.
  const off = horizontalCrests(getRidgeSkeleton(patch, { saddleBridge: false }), W, H);
  assert.ok(off.length >= 2, `expected a split crest with bridging off, got ${off.length}`);
  assert.ok(off.every(([a, b]) => !(a < 190 && b > 310)), 'no crest spans the saddle when off');
  const on = horizontalCrests(getRidgeSkeleton(patch), W, H);
  assert.equal(on.length, 1, `expected one stitched crest, got ${on.length}`);
  const [lo, hi] = on[0];
  assert.ok(lo < 190 && hi > 310, `stitched crest spans ${lo.toFixed(0)}..${hi.toFixed(0)}, expected across the saddle`);
});

test('flat plain: zero polylines in all tiers, zero masks', () => {
  const sk = getRidgeSkeleton(mk(512, 128, 15, new Float32Array(512 * 128).fill(777)));
  for (const t of ['primary', 'secondary', 'tertiary', 'draws']) assert.equal(sk[t].length, 0);
  for (const m of [sk.spineMask, sk.drawMask, sk.drainageArea]) for (const v of m) assert.equal(v, 0);
});

// Pure tilted planar hillside: constant gradient, zero convexity. Every D8
// lane runs straight uphill in parallel; the tpiFine gate must reject them all.
// 48x48 at 5 m/px: converged lanes clear secondary/tertiary but not primary.
const planarPatch = (w, h, mpp) => {
  const elev = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
    elev[y * w + x] = 300 + 8 * y / (h - 1);
  return mk(w, h, mpp, elev);
};
test('planar ramp: zero primary/secondary/tertiary, no parallel lanes', () => {
  const sk = getRidgeSkeleton(planarPatch(48, 48, 5));
  assert.equal(sk.primary.length, 0);
  assert.equal(sk.secondary.length, 0);
  assert.equal(sk.tertiary.length, 0);
});

test('broad convex face: no comb stripes; finger spur still traces', () => {
  const face = getRidgeSkeleton(facePatch(false));
  assert.equal(face.secondary.length, 0, 'convex face hatched secondary lanes');
  assert.equal(face.tertiary.length, 0, 'convex face hatched tertiary comb teeth');
  const spur = getRidgeSkeleton(facePatch(true));
  assert.ok(spur.secondary.concat(spur.tertiary).some((l) => l.length >= 8 &&
    Math.abs(l[0].u * 96 - 48) <= 4), 'finger spur not traced');
});

test('WeakMap cache returns the identical object for the same patch', () => {
  const a = ridgePatch(512, 128, 15);
  const b = ridgePatch(512, 128, 15);
  assert.notEqual(a, b); // two distinct patches, identical content
  assert.equal(getRidgeSkeleton(a), getRidgeSkeleton(a));
  assert.notEqual(getRidgeSkeleton(a), getRidgeSkeleton(b));
});

test('opts override the tuned defaults and are cached per (patch, opts)', () => {
  const patch = ridgePatch(512, 128, 15);
  const base = getRidgeSkeleton(patch);
  // A primary threshold above the crest's whole catchment empties the tier.
  const strictOpts = { tiers: [
    { key: 'primary', areaM2: 5e6, minLengthM: 220 },
    { key: 'secondary', areaM2: 2e6, minLengthM: 130 },
    { key: 'tertiary', areaM2: 8e5, minLengthM: 80 }] };
  const strict = getRidgeSkeleton(patch, strictOpts);
  assert.equal(strict.primary.length, 0);
  assert.ok(base.primary.length >= 1);
  // Identical opts return the cached object; different opts a fresh solve.
  assert.equal(getRidgeSkeleton(patch, strictOpts), strict);
  assert.notEqual(strict, base);
});

