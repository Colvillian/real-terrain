// src/core/flow-seams.test.js — pure-math checks for extractFlowSeams.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch } from './terrain.js';
import { getRidgeSkeleton } from './ridge-skeleton.js';
import { extractFlowSeams } from './flow-seams.js';

const W = 64, H = 96, MPP = 15;
const BOUNDS = [[-118.4, 48.6], [-118.3, 48.6], [-118.3, 48.7], [-118.4, 48.7]];

// Gaussian N–S ridge through column 32 rising 140 m off a 400 m plain.
function ridgePatch() {
  const elev = new Float32Array(W * H).fill(400);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = x - 32;
      elev[y * W + x] += 140 * Math.exp(-(d * d) / (2 * 3.5 * 3.5));
    }
  }
  return makeTerrainPatch({
    bounds: BOUNDS, width: W, height: H, metersPerPixel: MPP, elevation: elev,
  });
}

// Triangular band peaking at column `peak`: clean gradient for the tracer's
// NMS, zero outside the band.
function band(peak, halfWidth, top) {
  const f = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = Math.abs(x - peak);
      if (d <= halfWidth) f[y * W + x] = top * (1 - d / (halfWidth + 1));
    }
  }
  return f;
}

const zeroDiag = () => ({
  rotor: new Float32Array(W * H), parting: new Float32Array(W * H),
});

test('all-zero diagnostics never fake seams, even over a live spineMask', () => {
  const patch = ridgePatch();
  const sk = getRidgeSkeleton(patch);
  assert.ok([...sk.spineMask].some((v) => v > 0), 'test needs a live crest mask');
  const seams = extractFlowSeams(patch, zeroDiag(), sk);
  assert.equal(seams.rotorSeams.length, 0);
  assert.equal(seams.partingSeams.length, 0);
});

test('calm 0 mph field (max rotor 0.35) traces zero rotor seams', () => {
  // The gated calm morning: rotor peaks below the 0.38 threshold and under
  // the 0.36 skeleton-boost gate, so even on the live spine nothing traces.
  const patch = ridgePatch();
  const sk = getRidgeSkeleton(patch);
  const diag = zeroDiag();
  diag.rotor.set(band(32, 4, 0.35));
  const seams = extractFlowSeams(patch, diag, sk);
  assert.equal(seams.rotorSeams.length, 0, 'calm air invents no rotor seams');
});

test('synthetic collision band along the ridge traces continuous rotorSeams', () => {
  const patch = ridgePatch();
  const sk = getRidgeSkeleton(patch);
  const diag = zeroDiag();
  diag.rotor.set(band(32, 4, 0.9));
  const seams = extractFlowSeams(patch, diag, sk);
  assert.ok(seams.rotorSeams.length >= 1, 'no rotor seam traced');
  const line = seams.rotorSeams[0];
  assert.ok(line.length >= 20, `seam too short to be continuous: ${line.length}`);
  // Continuity: consecutive vertices stay within ~one pixel step.
  for (let k = 1; k < line.length; k++) {
    const step = Math.hypot((line[k].u - line[k - 1].u) * W,
      (line[k].v - line[k - 1].v) * H);
    assert.ok(step <= 2, `gap at vertex ${k}: ${step.toFixed(2)} px`);
  }
});

test('the rotor seam physically migrates when the collision band shifts', () => {
  // Changing wind (3 → 8 mph) moves the collision band; the seam must follow
  // the energy, not snap to a fixed polyline.
  const patch = ridgePatch();
  const sk = getRidgeSkeleton(patch);
  const diag = zeroDiag();
  const meanCol = (line) =>
    line.reduce((s, p) => s + p.u * W, 0) / line.length;
  diag.rotor.set(band(32, 4, 0.9));
  const a = extractFlowSeams(patch, diag, sk).rotorSeams[0];
  diag.rotor.fill(0);
  diag.rotor.set(band(44, 4, 0.9));
  const b = extractFlowSeams(patch, diag, sk).rotorSeams[0];
  assert.ok(meanCol(b) - meanCol(a) > 8,
    `seam did not migrate: ${meanCol(a).toFixed(1)} -> ${meanCol(b).toFixed(1)}`);
});

test('synthetic parting band traces continuous partingSeams', () => {
  const patch = ridgePatch();
  const sk = getRidgeSkeleton(patch);
  const diag = zeroDiag();
  diag.parting.set(band(48, 5, 0.5));
  const seams = extractFlowSeams(patch, diag, sk);
  assert.ok(seams.partingSeams.length >= 1, 'no parting seam traced');
  const line = seams.partingSeams[0];
  assert.ok(line.length >= 20, `seam too short to be continuous: ${line.length}`);
});

test('every vertex stays in [0,1] with zero NaNs', () => {
  const patch = ridgePatch();
  const sk = getRidgeSkeleton(patch);
  const diag = zeroDiag();
  diag.rotor.set(band(32, 4, 0.9));
  diag.parting.set(band(48, 5, 0.6));
  const seams = extractFlowSeams(patch, diag, sk);
  for (const line of [...seams.rotorSeams, ...seams.partingSeams]) {
    for (const p of line) {
      assert.ok(p.u >= 0 && p.u <= 1, `u out of range: ${p.u}`);
      assert.ok(p.v >= 0 && p.v <= 1, `v out of range: ${p.v}`);
      assert.ok(Number.isFinite(p.strength), `NaN strength at ${p.u},${p.v}`);
    }
  }
});