import test from 'node:test';
import assert from 'node:assert/strict';
import { getAloftField } from './aloft-wind.js';
import { makeTerrainPatch } from './terrain.js';

// Synthetic two-ridge canyon: ridge ΓÇö deep valley ΓÇö opposing ridge wall.
// 121x121 at mpp 10 (1.2 km box). Ridge 1 at x=30 (broad, sigma 8 px),
// opposing wall ridge 2 at x=100 (narrow + steep, sigma 6 px) so the smoothed
// canopy dips close to the wall and collisions register strongly. A narrow
// 20 m draw at x=60 and the wide floor between the ridges test the bridge.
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

test('envelopeZ rides the ridge line and stays up over holes', () => {
  const patch = canyonPatch();
  const aloft = getAloftField(patch, EAST);
  const mid = (y) => y * W;
  const clear = (x) => aloft.envelopeZ[mid(60) + x] - patch.elevation[mid(60) + x];
  // Crest of ridge 1 at x=30: the wind rides the ~4 m hover above the rock
  // (within ~50 ft of the ridge line, the user contract).
  const crestClear = clear(30);
  assert.ok(crestClear >= 2 && crestClear <= 5, `crest ride ${crestClear} m`);
  // Narrow draw at x=60 (20 m wide): the bridge lifts it clear of the rock —
  // the wind never falls into the draw.
  const drawClear = clear(60);
  assert.ok(drawClear > 15, `draw bridged: ${drawClear} m`);
  // Wide valley floor (x 63-69): ridge-to-ridge bridging — the envelope
  // stays UP across the whole span instead of following the floor down
  // between the ridges, lifting toward the bounding rim height.
  let floorMin = Infinity;
  for (let x = 63; x <= 69; x++) floorMin = Math.min(floorMin, clear(x));
  // The 90 m mask smoothing ramps the bridge on at the valley entrance, so
  // the span edges sit below the lifted core; the core rides near rim height.
  assert.ok(floorMin > 100, `wide valley bridged to rim: ${floorMin} m`);
  // No dive-and-pop: the ridge-line surface is continuous — no adjacent
  // column jumps more than 50 m (the old HUG pull-down snapped ~100 m).
  let maxDelta = 0;
  for (let x = 1; x < W; x++) {
    maxDelta = Math.max(maxDelta,
      Math.abs(aloft.envelopeZ[mid(60) + x] - aloft.envelopeZ[mid(60) + x - 1]));
  }
  assert.ok(maxDelta < 50, `envelope continuous: max step ${maxDelta} m`);
});

test('synoptic aloft velocity follows the met convention with the 1.12x gain', () => {
  // On flat ground (no crest, no lee) the field is pure synoptic flow.
  const elev = new Float32Array(W * H).fill(300);
  const flat = makeTerrainPatch({
    bounds: [[-118.4, 48.6], [-118.3, 48.6], [-118.3, 48.7], [-118.4, 48.7]],
    width: W, height: H, metersPerPixel: MPP, elevation: elev,
  });
  const aloft = getAloftField(flat, EAST);
  const i = 60 * W + 60;
  assert.ok(Math.abs(aloft.avx[i] - 4 * 1.12) < 0.05, `avx ${aloft.avx[i]}`);
  assert.ok(Math.abs(aloft.avy[i]) < 0.05, `avy ${aloft.avy[i]}`);
  // North wind (from 0 deg) blows south (+vy).
  const south = getAloftField(flat, { windSpeedMs: 3, windFromDeg: 0 });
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

test('sub-calm wind is exactly zero: the fade starts at CALM_MS, not at 0', () => {
  const patch = canyonPatch();
  const aloft = getAloftField(patch, { windSpeedMs: 0.3 * 0.44704, windFromDeg: 165 });
  for (let i = 0; i < aloft.avx.length; i++) {
    assert.equal(aloft.avx[i], 0);
    assert.equal(aloft.avy[i], 0);
  }
});

test('wrapped angles give identical aloft velocity (360≡0, −90≡270)', () => {
  const elev = new Float32Array(W * H).fill(300);
  const flat = makeTerrainPatch({
    bounds: [[-118.4, 48.6], [-118.3, 48.6], [-118.3, 48.7], [-118.4, 48.7]],
    width: W, height: H, metersPerPixel: MPP, elevation: elev,
  });
  const a = getAloftField(flat, { windSpeedMs: 3, windFromDeg: 0 });
  const b = getAloftField(flat, { windSpeedMs: 3, windFromDeg: 360 });
  assert.deepEqual(a.avx, b.avx);
  assert.deepEqual(a.avy, b.avy);
  const c = getAloftField(flat, { windSpeedMs: 3, windFromDeg: -90 });
  const d = getAloftField(flat, { windSpeedMs: 3, windFromDeg: 270 });
  assert.deepEqual(c.avx, d.avx);
  assert.deepEqual(c.avy, d.avy);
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
