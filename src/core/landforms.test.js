import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeLandforms, LANDFORM } from './landforms.js';
import { makeTerrainPatch, synthElevation, slopeAspectAt } from './terrain.js';

const DEG = 180 / Math.PI;

function patchFrom(width, height, metersPerPixel, fn) {
  const elevation = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      elevation[y * width + x] = fn(x, y);
    }
  }
  return { bounds: [], width, height, metersPerPixel, elevation };
}

const idx = (w, x, y) => y * w + x;

test('LANDFORM constants are the documented numeric classes', () => {
  assert.deepEqual(LANDFORM, { NONE: 0, DRAW: 1, RIDGE: 2, BENCH: 3, SADDLE: 4 });
});

test('ridge crest classifies RIDGE with positive fine TPI; V-valley trough classifies DRAW', () => {
  // Gaussian ridge crest at x=15, narrow V-valley trough at x=45, flat 1000 m plain.
  const w = 61, h = 61;
  const patch = patchFrom(w, h, 30, (x) =>
    1000 + 220 * Math.exp(-(((x - 15) / 5) ** 2)) - 180 * Math.exp(-(((x - 45) / 5) ** 2)));
  const a = analyzeLandforms(patch);

  const crest = idx(w, 15, 30);
  const trough = idx(w, 45, 30);
  assert.equal(a.classes[crest], LANDFORM.RIDGE);
  assert.ok(a.tpiFine[crest] > 0, `crest tpiFine ${a.tpiFine[crest]}`);
  assert.ok(a.tpiFine[crest] > 3.5);
  assert.equal(a.classes[trough], LANDFORM.DRAW);
  assert.ok(a.tpiFine[trough] < 0, `trough tpiFine ${a.tpiFine[trough]}`);
  assert.ok(a.tpiFine[trough] < -3.5);
  assert.ok(a.stats.ridge.count > 0 && a.stats.draw.count > 0);
});

test('analytic saddle center classifies SADDLE; plain and ramp yield zero saddles', () => {
  // z = 1500 + 0.6*dx^2 - 0.7*dy^2 plus a parabolic surrounding rim for relief.
  const w = 81, h = 81;
  const saddlePatch = patchFrom(w, h, 30, (x, y) => {
    const dx = x - 40, dy = y - 40;
    return 1500 + 0.6 * dx * dx - 0.7 * dy * dy + 0.1875 * (dx * dx + dy * dy);
  });
  const a = analyzeLandforms(saddlePatch);
  const center = idx(w, 40, 40);
  assert.equal(a.classes[center], LANDFORM.SADDLE);
  assert.ok(a.stats.saddle.count > 0);
  // Saddle sits mid-to-upper terrain and gentle smoothed slope.
  assert.ok(a.rsp[center] >= 0.35);
  assert.ok(a.slopeDeg[center] <= 18);

  const flat = analyzeLandforms(patchFrom(w, h, 30, () => 1500));
  assert.equal(flat.stats.saddle.count, 0);

  const ramp = analyzeLandforms(patchFrom(w, h, 30, (x) => 1500 + 0.02 * x));
  assert.equal(ramp.stats.saddle.count, 0);
});

test('mid-slope bench: shelf classifies BENCH, ramp faces and flat plain do not', () => {
  // Steep ramp (48 m/px ≈ 58°) with a flat 10 m shelf at x∈[25,34], plus a
  // flat plain at rows 36..47 — far enough that the r=12 px relief windows
  // around the shelf stay uncontaminated.
  const w = 64, h = 48;
  const patch = patchFrom(w, h, 30, (x, y) => {
    if (y >= 36) return 800; // flat plain
    if (x < 25) return 800 + 48 * x;
    if (x <= 34) return 2000; // shelf
    return 2000 + 48 * (x - 35);
  });
  const a = analyzeLandforms(patch);

  // Shelf-edge cells whose central-difference slope is still flat classify
  // as BENCH. (x=25 itself samples the ramp on one side — 38.7° — so it is
  // not a bench; the bench ring sits one cell inside each shelf edge.)
  for (const [x, y] of [[26, 16], [33, 16], [34, 16]]) {
    assert.equal(a.classes[idx(w, x, y)], LANDFORM.BENCH, `bench at (${x},${y})`);
  }
  // Shelf interior (window fully inside shelf) is not a bench.
  assert.notEqual(a.classes[idx(w, 29, 16)], LANDFORM.BENCH);
  // Steep ramp faces are not benches.
  assert.notEqual(a.classes[idx(w, 10, 16)], LANDFORM.BENCH);
  assert.notEqual(a.classes[idx(w, 50, 16)], LANDFORM.BENCH);
  // Flat plain is not a bench (no local relief).
  assert.notEqual(a.classes[idx(w, 10, 40)], LANDFORM.BENCH);
  assert.ok(a.stats.bench.count > 0);
});

test('relative slope position flags the 15–45% band strictly inside the range', () => {
  // Ramp rising off a plateau: cells whose relief window straddles both get
  // rsp sweeping through the band.
  const w = 64, h = 16;
  const patch = patchFrom(w, h, 30, (x) => (x < 20 ? 1000 : 1000 + 8 * (x - 20)));
  const a = analyzeLandforms(patch);

  let bandCells = 0;
  for (let i = 0; i < w * h; i++) {
    const inBand = a.localRelief[i] >= 40 && a.rsp[i] >= 0.15 && a.rsp[i] <= 0.45;
    assert.equal(a.band15_45[i], inBand ? 1 : 0, `band at i=${i}`);
    if (a.band15_45[i]) {
      bandCells++;
      assert.ok(a.rsp[i] >= 0.15 && a.rsp[i] <= 0.45);
    }
  }
  assert.ok(bandCells > 0, 'expected a contiguous 15–45% band on the ramp');
  assert.equal(a.stats.band15_45.count, bandCells);

  // Flat plain: zero band coverage, rsp defaults to 0.5.
  const flat = analyzeLandforms(patchFrom(w, h, 30, () => 1000));
  assert.equal(flat.stats.band15_45.count, 0);
  for (let i = 0; i < w * h; i++) assert.equal(flat.rsp[i], 0.5);
});

test('slopeDeg/aspectDeg agree with slopeAspectAt and compass convention', () => {
  const patch = makeTerrainPatch({
    bounds: [], width: 32, height: 32, metersPerPixel: 30,
    elevation: synthElevation(32, 32, 11),
  });
  const a = analyzeLandforms(patch);
  for (const [x, y] of [[5, 7], [16, 16], [30, 3], [1, 31]]) {
    const { slope, aspect } = slopeAspectAt(patch, x, y);
    const i = idx(32, x, y);
    assert.ok(Math.abs(a.slopeDeg[i] - slope * DEG) < 1e-3, `slope at (${x},${y})`);
    const flat = Math.hypot(...Object.values(
      { dx: (patch.elevation[idx(32, x + 1, y)] - patch.elevation[idx(32, x - 1, y)]) / 2,
        dy: (patch.elevation[idx(32, x, y + 1)] - patch.elevation[idx(32, x, y - 1)]) / 2,
      })) === 0;
    if (flat) {
      assert.equal(a.aspectDeg[i], -1);
    } else {
      const want = ((aspect * DEG) % 360 + 360) % 360;
      assert.ok(
        Math.abs(a.aspectDeg[i] - want) < 1e-3 ||
        Math.abs(a.aspectDeg[i] - want - 360) < 1e-3 ||
        Math.abs(a.aspectDeg[i] - want + 360) < 1e-3,
        `aspect at (${x},${y}): ${a.aspectDeg[i]} vs ${want}`,
      );
      assert.ok(a.aspectDeg[i] >= 0 && a.aspectDeg[i] < 360);
    }
    assert.ok(a.slopeDeg[i] >= 0 && a.slopeDeg[i] <= 90);
  }
});

test('stats counts and percentages are consistent', () => {
  const patch = patchFrom(40, 40, 30, (x, y) =>
    900 + 30 * Math.sin(x * 0.4) * Math.cos(y * 0.3) + 12 * x);
  const a = analyzeLandforms(patch);
  const s = a.stats;
  assert.equal(s.total, 1600);
  assert.equal(s.ridge.count + s.draw.count + s.bench.count + s.saddle.count + s.none.count, s.total);
  const pctSum = s.ridge.pct + s.draw.pct + s.bench.pct + s.saddle.pct + s.none.pct;
  assert.ok(Math.abs(pctSum - 100) < 1e-9, `pct sum ${pctSum}`);
  assert.equal(s.band15_45.count, a.band15_45.reduce((acc, v) => acc + v, 0));
});