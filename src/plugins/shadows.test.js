import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch, synthElevation } from '../core/terrain.js';
import { shadowsPlugin } from './shadows.js';

const patch = makeTerrainPatch({
  bounds: [[-118.42, 48.62], [-118.32, 48.62], [-118.32, 48.69], [-118.42, 48.69]],
  width: 32, height: 32, metersPerPixel: 15,
  elevation: synthElevation(32, 32, 5),
});

test('shadowsPlugin returns the documented shape', () => {
  const out = shadowsPlugin(patch, { date: new Date('2026-10-15T15:30:00Z') });
  assert.equal(out.id, 'shadows');
  assert.ok(out.overlayRGBA instanceof Uint8ClampedArray);
  assert.equal(out.overlayRGBA.length, patch.width * patch.height * 4);
  assert.ok(out.meta?.sun);
  assert.ok(Number.isFinite(out.meta.sun.altitudeDeg));
  assert.ok(Number.isFinite(out.meta.sun.azimuthDeg));
  assert.equal(out.meta.sun.vector.length, 3);
});

test('shadowsPlugin is deterministic for the same date', () => {
  const date = new Date('2026-10-15T23:30:00Z');
  const a = shadowsPlugin(patch, { date });
  const b = shadowsPlugin(patch, { date });
  assert.deepEqual(a.overlayRGBA, b.overlayRGBA);
  assert.deepEqual(a.meta.sun, b.meta.sun);
});

test('night: every pixel is the cool indigo shadow wash', () => {
  // 2026-06-21T07:53Z is local midnight at Kettle Crest.
  const out = shadowsPlugin(patch, { date: new Date('2026-06-21T07:53:00Z') });
  for (let i = 3; i < out.overlayRGBA.length; i += 4) {
    assert.equal(out.overlayRGBA[i], 118); // shadow alpha
  }
  assert.ok(out.meta.sun.altitudeDeg < 0);
});

test('daytime: lit pixels carry at most the warm tint alpha', () => {
  // 2026-12-21T19:53Z is local solar noon at the solstice.
  const out = shadowsPlugin(patch, { date: new Date('2026-12-21T19:53:00Z') });
  let warm = 0;
  for (let i = 3; i < out.overlayRGBA.length; i += 4) {
    const a = out.overlayRGBA[i];
    assert.ok(a === 118 || (a >= 0 && a <= 46), `alpha ${a}`);
    if (a !== 118 && a > 0) warm++;
  }
  assert.ok(warm > 0, 'expected some warm-tinted lit pixels');
});