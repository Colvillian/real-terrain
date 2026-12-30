import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch, synthElevation } from '../core/terrain.js';
import { analyzeLandforms, LANDFORM } from '../core/landforms.js';
import { landformsPlugin, landformCache } from './landforms.js';
import { get, run } from './registry.js';

const patch = makeTerrainPatch({
  bounds: [[-118.42, 48.62], [-118.32, 48.62], [-118.32, 48.69], [-118.42, 48.69]],
  width: 32, height: 32, metersPerPixel: 30,
  elevation: synthElevation(32, 32, 9),
});

function assertValidOverlay(out) {
  assert.equal(out.id, 'landforms');
  assert.ok(out.overlayRGBA instanceof Uint8ClampedArray);
  assert.equal(out.overlayRGBA.length, patch.width * patch.height * 4);
  for (let j = 3; j < out.overlayRGBA.length; j += 4) {
    assert.ok(out.overlayRGBA[j] >= 0 && out.overlayRGBA[j] <= 255);
  }
  assert.ok(out.meta && typeof out.meta.mode === 'string');
  assert.ok(out.meta.stats && typeof out.meta.stats.total === 'number');
  assert.ok(Number.isFinite(out.meta.analysisMs) && out.meta.analysisMs >= 0);
}

test('composite mode: class colors crisp, NONE fully transparent', () => {
  const out = landformsPlugin(patch, { landformMode: 'composite' });
  assertValidOverlay(out);
  assert.equal(out.meta.mode, 'composite');
  const { classes } = landformCache.get(patch).analysis;
  let none = 0, colored = 0;
  for (let i = 0; i < classes.length; i++) {
    const a = out.overlayRGBA[i * 4 + 3];
    if (classes[i] === LANDFORM.NONE) {
      assert.equal(a, 0, `NONE pixel ${i} must be transparent`);
      none++;
    } else {
      assert.ok(a > 0, `class pixel ${i} must be visible`);
      colored++;
    }
  }
  assert.ok(none + colored === classes.length);
});

test('slope-band mode: only the 15–45% band is painted', () => {
  const out = landformsPlugin(patch, { landformMode: 'slope-band' });
  assertValidOverlay(out);
  assert.equal(out.meta.mode, 'slope-band');
  const { band15_45 } = landformCache.get(patch).analysis;
  let painted = 0;
  for (let i = 0; i < band15_45.length; i++) {
    const a = out.overlayRGBA[i * 4 + 3];
    if (band15_45[i]) {
      assert.ok(a > 0);
      painted++;
    } else {
      assert.equal(a, 0);
    }
  }
  assert.ok(painted > 0, 'expected some band pixels on synthetic terrain');
});

test('aspect mode: wheel shading, flat terrain transparent', () => {
  const out = landformsPlugin(patch, { landformMode: 'aspect' });
  assertValidOverlay(out);
  assert.equal(out.meta.mode, 'aspect');
  const { aspectDeg } = landformCache.get(patch).analysis;
  let painted = 0;
  for (let i = 0; i < aspectDeg.length; i++) {
    const a = out.overlayRGBA[i * 4 + 3];
    if (aspectDeg[i] < 0) assert.equal(a, 0, 'flat pixel must be transparent');
    else {
      assert.ok(a > 0);
      painted++;
    }
  }
  assert.ok(painted > 0);
});

test('unknown mode falls back to composite', () => {
  const out = landformsPlugin(patch, { landformMode: 'nope' });
  assert.equal(out.meta.mode, 'composite');
});

test('WeakMap cache: same patch reuses the analysis, mode switches are cheap', () => {
  landformCache.delete(patch);
  const first = landformsPlugin(patch, {});
  assert.ok(first.meta.analysisMs > 0, 'first run must compute the analysis');
  const entry = landformCache.get(patch);
  assert.ok(entry);
  assert.deepEqual(entry.analysis.stats, analyzeLandforms(patch).stats);

  const second = landformsPlugin(patch, { landformMode: 'aspect' });
  assert.equal(landformCache.get(patch), entry, 'cache entry must be reused');
  assert.equal(second.meta.analysisMs, 0, 'cached run must not recompute');
  assert.notDeepEqual(second.overlayRGBA, first.overlayRGBA, 'modes differ');

  // A different patch gets its own entry.
  const other = makeTerrainPatch({
    bounds: [], width: 16, height: 16, metersPerPixel: 30,
    elevation: synthElevation(16, 16, 4),
  });
  landformsPlugin(other, {});
  assert.notEqual(landformCache.get(other), entry);
});

test('registry serves the landforms plugin with env.landformMode', () => {
  const plugin = get('landforms');
  assert.ok(plugin && plugin.id === 'landforms');
  const out = run('landforms', patch, { landformMode: 'slope-band' });
  assert.equal(out.meta.mode, 'slope-band');
  assertValidOverlay(out);
});