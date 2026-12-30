import test from 'node:test';
import assert from 'node:assert/strict';
import { computeShadowMask } from './shadow-cast.js';

const DEG = Math.PI / 180;

function makePatch(width, height, metersPerPixel, fn) {
  const elevation = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) elevation[y * width + x] = fn(x, y);
  }
  return { bounds: [], width, height, metersPerPixel, elevation };
}

// Low Eastern sun: altitude 15°, azimuth 90° (due East).
const EAST_SUN = [Math.cos(15 * DEG), 0, Math.sin(15 * DEG)];
// Low Southern sun: altitude 15°, azimuth 180° (due South).
const SOUTH_SUN = [0, -Math.cos(15 * DEG), Math.sin(15 * DEG)];

test('N–S ridge: a low Eastern sun shadows strictly to the West', () => {
  // Ridge runs North–South at x = 32, 300 m above the 500 m plain.
  const patch = makePatch(64, 64, 10, (x) =>
    500 + 300 * Math.exp(-((x - 32) ** 2) / 18));
  const { lit } = computeShadowMask(patch, EAST_SUN);
  // West of the ridge (x = 16): the ray toward the sun crosses the ridge.
  assert.equal(lit[32 * 64 + 16], 0, 'west side must be shadowed');
  // East of the ridge (x = 48): open sky.
  assert.equal(lit[32 * 64 + 48], 1, 'east side must be lit');
});

test('E–W ridge: a low Southern sun shadows strictly to the North', () => {
  // Ridge runs East–West at y = 32, 300 m above the 500 m plain.
  const patch = makePatch(64, 64, 10, (_x, y) =>
    500 + 300 * Math.exp(-((y - 32) ** 2) / 18));
  const { lit, insolation } = computeShadowMask(patch, SOUTH_SUN);
  // North of the ridge (y = 16): shadowed.
  assert.equal(lit[16 * 64 + 32], 0, 'north side must be shadowed');
  // South of the ridge (y = 48): lit.
  assert.equal(lit[48 * 64 + 32], 1, 'south side must be lit');
  // South-facing slope (south flank, y = 40) beats the north-facing slope
  // (north flank, y = 24) on insolation.
  assert.ok(insolation[40 * 64 + 32] > insolation[24 * 64 + 32],
    `south ${insolation[40 * 64 + 32]} vs north ${insolation[24 * 64 + 32]}`);
});

test('South-facing slope normal points south: dot(normal, south sun) > 0', () => {
  // Higher to the North, lower to the South => dy < 0 => normal -north.
  const patch = makePatch(16, 16, 10, (_x, y) => 600 - 10 * y);
  const { insolation } = computeShadowMask(patch, SOUTH_SUN);
  assert.ok(insolation[8 * 16 + 8] > 0.5, `insolation ${insolation[8 * 16 + 8]}`);
});

test('sun at or below the horizon yields all zeros', () => {
  const patch = makePatch(16, 16, 10, () => 500);
  for (const vec of [[0.6, 0.6, -0.2], [0.7071, 0.7071, 0]]) {
    const { lit, insolation } = computeShadowMask(patch, vec);
    assert.equal(lit.length, 256);
    assert.equal(insolation.length, 256);
    for (let i = 0; i < 256; i++) {
      assert.equal(lit[i], 0);
      assert.equal(insolation[i], 0);
    }
  }
});

test('high noon sun lights a flat plain and insolation ~ sin(altitude)', () => {
  const patch = makePatch(16, 16, 10, () => 500);
  const alt = 60 * DEG;
  const { lit, insolation } = computeShadowMask(patch, [0, 0, Math.sin(alt)]);
  for (let i = 0; i < 256; i++) {
    assert.equal(lit[i], 1);
    assert.ok(Math.abs(insolation[i] - Math.sin(alt)) < 1e-6,
      `insolation ${insolation[i]}`);
  }
});