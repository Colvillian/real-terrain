import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ASPECTS, aspectLabel, beamStrength, beamSpread, beamReach,
  beamWarmth, beamColor, beamPath, readoutText,
} from './compass-aspect.js';

test('aspectLabel maps the 8-point compass sectors', () => {
  assert.equal(aspectLabel(0), 'N');
  assert.equal(aspectLabel(22), 'N');
  assert.equal(aspectLabel(23), 'NE');
  assert.equal(aspectLabel(130), 'SE');
  assert.equal(aspectLabel(180), 'S');
  assert.equal(aspectLabel(269), 'W');
  assert.equal(aspectLabel(316), 'NW');
});

test('aspectLabel wraps negative and over-360 azimuths', () => {
  assert.equal(aspectLabel(-10), 'N');
  assert.equal(aspectLabel(370), 'N');
  assert.equal(aspectLabel(-130), 'SW'); // -130 ≡ 230°
});

test('beamStrength is 0 at/below horizon and ramps to 0.85 at noon', () => {
  assert.equal(beamStrength(-5), 0);
  assert.equal(beamStrength(0), 0);
  assert.ok(beamStrength(10) > beamStrength(1));
  assert.ok(beamStrength(30) < beamStrength(60));
  assert.ok(Math.abs(beamStrength(60) - 0.85) < 1e-9);
  assert.ok(Math.abs(beamStrength(120) - 0.85) < 1e-9); // clamped
});

test('beam spread widens and reach deepens as the sun climbs', () => {
  assert.equal(beamSpread(0), 24);
  assert.equal(beamSpread(60), 40);
  assert.ok(beamSpread(30) > beamSpread(5) && beamSpread(30) < beamSpread(60));
  assert.equal(beamReach(0), 12);
  assert.equal(beamReach(60), 7);
  assert.ok(beamReach(10) > beamReach(50));
});

test('beamWarmth is amber at the horizon and gold at noon', () => {
  assert.equal(beamWarmth(0), 1);
  assert.equal(beamWarmth(45), 0);
  assert.equal(beamWarmth(90), 0);
  assert.equal(beamColor(0), 'rgb(255, 209, 102)');
  assert.equal(beamColor(1), 'rgb(255, 141, 42)');
  const mid = beamColor(0.5);
  assert.ok(mid.startsWith('rgb(255, 175,'));
});

test('beamPath is a closed upward wedge whose inner width grows with spread', () => {
  const narrow = beamPath(24, 12);
  const wide = beamPath(40, 12);
  for (const d of [narrow, wide]) {
    assert.ok(d.startsWith('M ') && d.includes(' L ') && d.includes(' Q ') && d.endsWith(' Z'));
  }
  const innerX = (d) => Math.abs(d.match(/-?[\d.]+/g).map(Number)[4]);
  assert.ok(innerX(wide) > innerX(narrow)); // same reach, wider cone
  assert.ok(narrow.startsWith('M -6.57 -41.48')); // sun-end corners at r0=42, ±9°
});

test('readoutText formats day rows and the night row', () => {
  assert.equal(readoutText(130, 19), 'SE 130° · 19°↑');
  assert.equal(readoutText(359.6, 0.4), 'N 0° · 0°↑');
  assert.equal(readoutText(210, -3), 'Night');
  assert.equal(readoutText(210, 0), 'Night');
});

test('ASPECTS is the canonical 8-point list', () => {
  assert.deepEqual(ASPECTS, ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']);
});
