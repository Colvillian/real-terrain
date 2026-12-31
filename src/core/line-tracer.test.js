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
  assert.ok(pts.length >= H - 2, `spine too short: ${pts.length}`);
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
