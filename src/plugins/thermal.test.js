import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch, synthElevation } from '../core/terrain.js';
import { thermalPlugin } from './thermal.js';

const patch = makeTerrainPatch({
  bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
  width: 16, height: 16, metersPerPixel: 30,
  elevation: synthElevation(16, 16, 11),
});

test('thermalPlugin returns the documented shape', () => {
  const out = thermalPlugin(patch, { date: new Date(), weather: {} });
  assert.equal(out.id, 'thermal');
  assert.ok(out.overlayRGBA instanceof Uint8ClampedArray);
  assert.equal(out.overlayRGBA.length, patch.width * patch.height * 4);
});

test('thermalPlugin is deterministic for the same inputs', () => {
  const args = { date: new Date('2026-01-01'), weather: { sunAzimuth: 200, sunAltitude: 50, cloudCover: 0.2 } };
  const a = thermalPlugin(patch, args);
  const b = thermalPlugin(patch, args);
  assert.deepEqual(a.overlayRGBA, b.overlayRGBA);
});

test('alpha stays within 0..255 everywhere', () => {
  const out = thermalPlugin(patch, { date: new Date(), weather: { cloudCover: 1 } });
  for (let i = 3; i < out.overlayRGBA.length; i += 4) {
    assert.ok(out.overlayRGBA[i] >= 0 && out.overlayRGBA[i] <= 255);
  }
});