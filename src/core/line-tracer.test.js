// src/core/line-tracer.test.js — pure-math checks for traceRidgeLines.
import test from 'node:test';
import assert from 'node:assert/strict';
import { traceRidgeLines } from './line-tracer.js';

const W = 24, H = 40, MPP = 15;

// Gaussian ridge running north–south through column 12, uniform along y.
function nsRidge() {
  const f = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = x - 12;
      f[y * W + x] = 100 * Math.exp(-(d * d) / (2 * 2.5 * 2.5));
    }
  }
  return f;
}

test('N–S ridge traces one continuous polyline straight down the crest', () => {
  const lines = traceRidgeLines(nsRidge(), W, H, MPP);
  assert.equal(lines.length, 1);
  const pts = lines[0];
  // 4 px border margin trims top and bottom rows; the spine must still run
  // essentially the full height.
  assert.ok(pts.length >= H - 12, `spine too short: ${pts.length}`);
  // straight down the crest: every point shares one u column, no drift.
  const u0 = pts[0].u;
  for (const p of pts) {
    assert.ok(Math.abs(p.u - u0) < 1e-6, `u drift at v=${p.v}: ${p.u}`);
  }
  // v runs the full height in order; strengths are the ridge values.
  assert.ok(pts[0].v < pts[pts.length - 1].v);
  for (const p of pts) assert.ok(Number.isFinite(p.strength) && p.strength > 0);
});

test('flat zero field yields no polylines', () => {
  const f = new Float32Array(W * H);
  assert.deepEqual(traceRidgeLines(f, W, H, MPP), []);
});

test('isolated 1–2 pixel noise spikes below minLengthM are pruned', () => {
  const f = new Float32Array(W * H);
  f[5 * W + 5] = 50; f[6 * W + 5] = 50; // 2 px bump: 30 m < 90 m default
  f[20 * W + 10] = 40;                  // single pixel
  assert.deepEqual(traceRidgeLines(f, W, H, MPP), []);
});

test('coords stay strictly inside [0,1] with zero NaNs', () => {
  const lines = traceRidgeLines(nsRidge(), W, H, MPP, { smoothPasses: 3 });
  assert.ok(lines.length >= 1);
  for (const pts of lines) {
    for (const p of pts) {
      assert.ok(p.u > 0 && p.u < 1, `u out of bounds: ${p.u}`);
      assert.ok(p.v > 0 && p.v < 1, `v out of bounds: ${p.v}`);
      assert.ok(Number.isFinite(p.u) && Number.isFinite(p.v) &&
        Number.isFinite(p.strength), `NaN in point ${JSON.stringify(p)}`);
    }
  }
});

// Sloping ridge: Gaussian cross-section through column 12 whose amplitude
// drops linearly from north (100 m) to south (30 m). The uphill pixel along
// the spine is always higher — the exact case gradient-direction NMS
// rejected, leaving only the summit peak traced.
function slopingRidge() {
  const f = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const amp = 100 - 1.8 * y;
    for (let x = 0; x < W; x++) {
      const d = x - 12;
      f[y * W + x] = amp * Math.exp(-(d * d) / (2 * 2.5 * 2.5));
    }
  }
  return f;
}

test('sloping ridge traces the whole spine, not just the top peak', () => {
  const lines = traceRidgeLines(slopingRidge(), W, H, MPP);
  assert.ok(lines.length >= 1, 'no spine traced on a sloping ridge');
  const pts = lines[0];
  // 4 px border margin trims top and bottom; the spine must still span the
  // whole patch north→south instead of collapsing to the summit.
  assert.ok(pts.length >= H - 12, `spine truncated: ${pts.length} pts`);
  assert.ok(pts[0].v < 0.2 && pts[pts.length - 1].v > 0.8,
    `spine does not span north→south: ${pts[0].v}..${pts[pts.length - 1].v}`);
  // Stays on the crest column (cross-ridge E–W detection) and follows the
  // descent: strength falls from the high north end to the low south end.
  const u0 = pts[0].u;
  for (const p of pts) assert.ok(Math.abs(p.u - u0) < 1e-6, `u drift: ${p.u}`);
  assert.ok(pts[0].strength > pts[pts.length - 1].strength,
    'strength did not fall along the descending ridge');
  assert.ok(pts[0].strength > 90, `summit amplitude wrong: ${pts[0].strength}`);
});

test('wide 5×12 plateau never chains into a lawnmower polyline', () => {
  const PW = 32, PH = 32;
  const f = new Float32Array(PW * PH);
  for (let y = 14; y < 19; y++)
    for (let x = 10; x < 22; x++) f[y * PW + x] = 1; // 12×5 active plateau
  const lines = traceRidgeLines(f, PW, PH, MPP,
    { threshold: 0.5, crestMode: 'threshold', minLengthM: 1 });
  let total = 0, hairpins = 0;
  for (const pts of lines) {
    total += pts.length;
    const xs = pts.map((p) => p.u * PW), ys = pts.map((p) => p.v * PH);
    for (let k = 2; k < pts.length; k++) {
      const ax = xs[k - 1] - xs[k - 2], ay = ys[k - 1] - ys[k - 2];
      const bx = xs[k] - xs[k - 1], by = ys[k] - ys[k - 1];
      const dot = (ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by));
      if (dot < -0.35) hairpins++;
    }
  }
  assert.equal(total, 60, 'plateau pixels not all consumed');
  assert.equal(hairpins, 0, `${hairpins} hairpin reversals — lawnmower fold-back`);
});
