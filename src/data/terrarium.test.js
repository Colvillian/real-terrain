import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeTerrariumPixel, decodeTerrariumRGBA,
  lonLatToTile, tileToBounds, tilesForBounds, boundsToCorners,
  stitchTilesToPatch,
} from './terrarium.js';

test('decodeTerrariumPixel exact values', () => {
  assert.equal(decodeTerrariumPixel(128, 0, 0), 0);
  assert.equal(decodeTerrariumPixel(133, 220, 128), 1500.5);
  assert.equal(decodeTerrariumPixel(127, 170, 0), -86);
});

test('decodeTerrariumRGBA length and values', () => {
  const rgba = new Uint8ClampedArray([128, 0, 0, 255, 133, 220, 128, 255]);
  const out = decodeTerrariumRGBA(rgba, 2, 1);
  assert.equal(out.length, 2);
  assert.equal(out[0], 0);
  assert.equal(out[1], 1500.5);
});

test('lonLatToTile / tileToBounds round-trip', () => {
  const lon = -118.37, lat = 48.65, z = 12;
  const t = lonLatToTile(lon, lat, z);
  const tb = tileToBounds(t.x, t.y, z);
  assert.ok(lon >= tb.west && lon < tb.east);
  assert.ok(lat >= tb.south && lat < tb.north);
  const t2 = lonLatToTile(tb.west + 1e-6, tb.north - 1e-6, z);
  assert.equal(t2.x, t.x);
  assert.equal(t2.y, t.y);
});

test('tilesForBounds covers the bounds', () => {
  const bounds = { west: -118.42, south: 48.62, east: -118.32, north: 48.69 };
  const tiles = tilesForBounds(bounds, 12);
  assert.ok(tiles.length >= 1);
  let minW = Infinity, maxE = -Infinity, minS = Infinity, maxN = -Infinity;
  for (const t of tiles) {
    const tb = tileToBounds(t.x, t.y, 12);
    assert.ok(tb.east > bounds.west && tb.west < bounds.east);
    assert.ok(tb.north > bounds.south && tb.south < bounds.north);
    minW = Math.min(minW, tb.west); maxE = Math.max(maxE, tb.east);
    minS = Math.min(minS, tb.south); maxN = Math.max(maxN, tb.north);
  }
  assert.ok(minW <= bounds.west && maxE >= bounds.east);
  assert.ok(minS <= bounds.south && maxN >= bounds.north);
});

function encodeRGBA(elevFn, w, h) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const total = elevFn(x, y) + 32768;
      const r = Math.floor(total / 256);
      const rem = total - r * 256;
      const g = Math.floor(rem);
      const b = Math.round((rem - g) * 256);
      const i = (y * w + x) * 4;
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255;
    }
  }
  return rgba;
}

test('stitchTilesToPatch crops, keeps square-meter aspect, preserves range', () => {
  const bounds = { west: -118.42, south: 48.62, east: -118.32, north: 48.69 };
  const z = 12;
  const tiles = tilesForBounds(bounds, z).map(t => ({
    ...t, width: 256, height: 256,
    rgba: encodeRGBA((x, y) => 1000 + x + y, 256, 256),
  }));
  const targetWidth = 64;
  const patch = stitchTilesToPatch(tiles, bounds, targetWidth);

  assert.equal(patch.width, targetWidth);
  assert.deepEqual(patch.bounds, boundsToCorners(bounds));

  // Square-in-meters: pixel aspect matches ground aspect at ~48.6N.
  const midLat = (((bounds.north + bounds.south) / 2) * Math.PI) / 180;
  const groundW = 6378137 * (((bounds.east - bounds.west) * Math.PI) / 180) * Math.cos(midLat);
  const groundH = 6378137 * (((bounds.north - bounds.south) * Math.PI) / 180);
  const ratio = (patch.width / patch.height) / (groundW / groundH);
  assert.ok(Math.abs(ratio - 1) < 0.05, `aspect ratio off: ${ratio}`);

  // Elevation range preserved (synthetic tiles span 1000..1510).
  let lo = Infinity, hi = -Infinity;
  for (const v of patch.elevation) { if (v < lo) lo = v; if (v > hi) hi = v; }
  assert.ok(lo >= 999 && hi <= 1511, `range off: [${lo}, ${hi}]`);
});