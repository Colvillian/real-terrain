import test from 'node:test';
import assert from 'node:assert/strict';
import {
  makeTerrainPatch, elevationAt, gradientAt, slopeAspectAt, synthElevation,
} from './terrain.js';

const patch = makeTerrainPatch({
  bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
  width: 8, height: 8, metersPerPixel: 30,
  elevation: synthElevation(8, 8, 7),
});

test('makeTerrainPatch rejects mismatched elevation length', () => {
  assert.throws(() => makeTerrainPatch({
    bounds: [], width: 4, height: 4, metersPerPixel: 10,
    elevation: new Float32Array(8),
  }), /width\*height/);
});

test('elevationAt clamps to bounds and samples correctly', () => {
  assert.equal(elevationAt(patch, -5, -5), patch.elevation[0]);
  assert.equal(elevationAt(patch, 99, 99), patch.elevation[63]);
  assert.equal(elevationAt(patch, 3, 4), patch.elevation[4 * 8 + 3]);
});

test('gradientAt is zero on a flat field', () => {
  const flat = makeTerrainPatch({
    bounds: [], width: 5, height: 5, metersPerPixel: 10,
    elevation: new Float32Array(25).fill(100),
  });
  const g = gradientAt(flat, 2, 2);
  assert.equal(g.dx, 0);
  assert.equal(g.dy, 0);
});

test('slopeAspectAt returns finite slope and aspect', () => {
  const { slope, aspect } = slopeAspectAt(patch, 4, 4);
  assert.ok(Number.isFinite(slope) && slope >= 0);
  assert.ok(Number.isFinite(aspect));
});

test('synthElevation is deterministic and correctly sized', () => {
  const a = synthElevation(16, 16, 3);
  const b = synthElevation(16, 16, 3);
  assert.equal(a.length, 256);
  assert.deepEqual(a, b);
});