import test from 'node:test';
import assert from 'node:assert/strict';
import { getAloftField } from './aloft-wind.js';
import { makeTerrainPatch } from './terrain.js';

// Synthetic two-ridge canyon: ridge — deep valley — opposing ridge wall.
// 121x121 at mpp 10 (1.2 km box). Ridge 1 at x=30 (broad, sigma 8 px),
// opposing wall ridge 2 at x=100 (narrow + steep, sigma 6 px) so the smoothed
// canopy dips close to the wall and collisions register strongly. A narrow
// 20 m draw at x=60 tests the bridge; the wide floor between tests follow.
const W = 121, H = 121, MPP = 10;
function canyonPatch() {
  const elev = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const r1 = 300 * Math.exp(-(((x - 30) / 8) ** 2));
      const r2 = 350 * Math.exp(-(((x - 100) / 6) ** 2));
      const draw = 100 * Math.exp(-(((x - 60) / 2) ** 2));
      elev[y * W + x] = 300 + r1 + r2 - draw;
    }
  }
  return makeTerrainPatch({
    bounds: [[-118.4, 48.6], [-118.3, 48.6], [-118.3, 48.7], [-118.4, 48.7]],
    width: W, height: H, metersPerPixel: MPP, elevation: elev,
  });
}

const EAST = { windSpeedMs: 4, windFromDeg: 270 }; // blows east (+vx)

test('envelopeZ follows the terrain and bridges only narrow draws', () => {
  const patch = canyonPatch();
  const aloft = getAloftField(patch, EAST);
  const mid = (y) => y * W;
  const clear = (x) => aloft.envelopeZ[mid(60) + x] - patch.elevation[mid(60) + x];
  // Crest of ridge 1 at x=30: the hug must sit at the +15 m floor.
  const crestClear = clear(30);
  assert.ok(crestClear >= 3 && crestClear <= 12, `crest hug ${crestClear} m`);
  // Wide valley floor at x=70: the canopy must follow it, not float at
  // saddle height — this is what kept the streamers up in the big basins.
  const floorClear = clear(70);
  assert.ok(floorClear < 10, `valley floor followed: ${floorClear} m`);
  // Narrow draw at x=60: the window bridges it above the rim.
  const drawClear = clear(60);
  assert.ok(drawClear > 20, `narrow draw bridges: ${drawClear} m`);
  assert.ok(drawClear > 3 * floorClear, `draw ${drawClear} >> floor ${floorClear}`);
});

test('synoptic aloft velocity follows the met convention with the 1.12x gain', () => {
  const patch = canyonPatch();
  const aloft = getAloftField(patch, EAST);
  // Flat valley floor, far from both ridges: pure synoptic east flow.
  const i = 60 * W + 60;
  assert.ok(Math.abs(aloft.avx[i] - 4 * 1.12) < 0.05, `avx ${aloft.avx[i]}`);
  assert.ok(Math.abs(aloft.avy[i]) < 0.05, `avy ${aloft.avy[i]}`);
  // North wind (from 0 deg) blows south (+vy).
  const south = getAloftField(patch, { windSpeedMs: 3, windFromDeg: 0 });
  const j = 20 * W + 60;
  assert.ok(south.avy[j] > 0 && Math.abs(south.avx[j]) < 0.05);
});

test('calm wind gives exactly zero aloft speed everywhere', () => {
  const patch = canyonPatch();
  const aloft = getAloftField(patch, { windSpeedMs: 0, windFromDeg: 165 });
  for (let i = 0; i < aloft.avx.length; i++) {
    assert.equal(aloft.avx[i], 0);
    assert.equal(aloft.avy[i], 0);
  }
});

test('streamlines curve around the ridge wall (nonzero cross-wind deflection)', () => {
  const patch = canyonPatch();
  const aloft = getAloftField(patch, EAST);
  // West flank of the opposing wall (x ~ 78-86): the macro gradient rises
  // into the eastward flow, so the wrap must push flow south (cross-wind).
  let maxCross = 0;
  for (let y = 30; y < 90; y++) {
    for (let x = 76; x < 87; x++) {
      maxCross = Math.max(maxCross, Math.abs(aloft.avy[y * W + x]));
    }
  }
  assert.ok(maxCross > 0.3, `cross-wind wrap ${maxCross} m/s`);
  // Uphill vectors point into the wall on its west flank.
  assert.ok(aloft.uphillX[60 * W + 84] > 0.5, 'uphillX faces the wall');
});

test('terrain layer is WeakMap-cached per patch across weather scrubs', () => {
  const patch = canyonPatch();
  const a = getAloftField(patch, EAST);
  const b = getAloftField(patch, { windSpeedMs: 9, windFromDeg: 200 });
  assert.equal(a.envelopeZ, b.envelopeZ, 'same cached envelope');
  assert.equal(a.uphillX, b.uphillX, 'same cached uphill vectors');
  assert.notEqual(a.avx, b.avx, 'velocities rebuilt per weather');
});