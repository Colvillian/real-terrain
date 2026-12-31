// src/core/ridge-skeleton.test.js — pure-math checks for getRidgeSkeleton.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch } from './terrain.js';
import { getRidgeSkeleton } from './ridge-skeleton.js';

// Wide enough that the crest column accumulates real drainage area (each row
// drains into the spine), so the flow-accumulation tiers have something to bit
// on. A 64-wide patch only accumulates ~45 px per crest pixel — too little for
// the primary threshold.
const W = 512, H = 128, MPP = 15;
const CREST = 256;
const BOUNDS = [[-118.5, 48.6], [-118.4, 48.6], [-118.4, 48.62], [-118.5, 48.62]];

// Gaussian N–S ridge through the centre column rising 140 m off a 400 m plain.
function ridgePatch() {
  const elev = new Float32Array(W * H).fill(400);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = x - CREST;
      elev[y * W + x] += 140 * Math.exp(-(d * d) / (2 * 6 * 6));
    }
  }
  return makeTerrainPatch({
    bounds: BOUNDS, width: W, height: H, metersPerPixel: MPP, elevation: elev,
  });
}

test('N–S ridge yields primary spines and a live spineMask over the crest', () => {
  const sk = getRidgeSkeleton(ridgePatch());
  assert.ok(sk.primary.length >= 1, 'no primary spine traced');
  // spineMask: hot along the crest column, dead in the valley.
  const crest = sk.spineMask[64 * W + CREST];
  const valley = sk.spineMask[64 * W + 4];
  assert.ok(crest > 0.5, `crest spineMask too low: ${crest}`);
  assert.equal(valley, 0);
});

test('flat plain yields zero polylines in all tiers and an all-zero spineMask', () => {
  const elev = new Float32Array(W * H).fill(777);
  const patch = makeTerrainPatch({
    bounds: BOUNDS, width: W, height: H, metersPerPixel: MPP, elevation: elev,
  });
  const sk = getRidgeSkeleton(patch);
  assert.equal(sk.primary.length, 0);
  assert.equal(sk.secondary.length, 0);
  assert.equal(sk.tertiary.length, 0);
  assert.equal(sk.draws.length, 0);
  for (const v of sk.spineMask) assert.equal(v, 0);
});

test('WeakMap cache returns the identical object for the same patch', () => {
  const a = ridgePatch();
  const b = ridgePatch();
  assert.notEqual(a, b); // two distinct patches, identical content
  assert.equal(getRidgeSkeleton(a), getRidgeSkeleton(a));
  assert.notEqual(getRidgeSkeleton(a), getRidgeSkeleton(b));
});