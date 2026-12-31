// src/core/ascent-field.test.js — the daytime ascent field: cool pixels get
// pulled toward heated ground (cross-creek suction), heated pixels bend their
// upslope toward hot ground plus broad terrain, and night is an exact zero.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch } from './terrain.js';
import { computeAscentField } from './ascent-field.js';

// Flat patch; drive heats the left half, the right half stays cool/shaded.
// mpp 50 keeps the 300 m heat-smoothing radius at ~6 px so the seam stays sharp.
const patch = makeTerrainPatch({
  bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
  width: 32, height: 32, metersPerPixel: 50,
  elevation: new Float32Array(32 * 32).fill(100),
});
const drive = (() => {
  const d = new Float32Array(32 * 32);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) d[y * 32 + x] = x < 16 ? 0.8 : -0.3;
  return d;
})();

test('cool pixels are sucked toward the heated ground across the seam', () => {
  const a = computeAscentField(patch, drive, 1);
  // Seam pixel on the cool side: gradient of heat points left (toward heat).
  const i = 16 * 32 + 17;
  assert.ok(a.suctX[i] < -0.05, `suction points at the heat (${a.suctX[i]})`);
  assert.ok(Math.abs(a.suctY[i]) < 1e-6, 'no lateral pull on a straight seam');
  // Heated pixels carry no suction (coolWeight fades them out).
  assert.equal(a.suctX[16 * 32 + 8], 0);
  assert.equal(a.suctY[16 * 32 + 8], 0);
});

test('suction scales with the thermal coupling', () => {
  const full = computeAscentField(patch, drive, 1);
  const half = computeAscentField(patch, drive, 0.5);
  const i = 16 * 32 + 17;
  assert.ok(Math.abs(half.suctX[i] - 0.5 * full.suctX[i]) < 1e-6, 'linear in thermScale');
});

test('heated pixels bend their upslope toward hot ground', () => {
  const a = computeAscentField(patch, drive, 1);
  const i = 16 * 32 + 13; // near the seam: heat gradient still visible there
  assert.ok(a.bendW[i] > 0, 'bend weight on heated ground');
  assert.ok(a.bendX[i] < 0, 'bend points at the heat (flat terrain adds nothing)');
  assert.ok(Math.abs(Math.hypot(a.bendX[i], a.bendY[i]) - 1) < 1e-6, 'unit direction');
});

test('night drive is an exact-zero fast path', () => {
  const night = new Float32Array(32 * 32).fill(-0.4);
  const a = computeAscentField(patch, night, 1);
  for (const k of ['suctX', 'suctY', 'bendX', 'bendY', 'bendW']) {
    assert.deepEqual(a[k], new Float32Array(32 * 32), k);
  }
});