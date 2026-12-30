import test from 'node:test';
import assert from 'node:assert/strict';
import { extractRidgeLines, RIDGE_TIER } from './ridges.js';

function makePatch(width, height, fn) {
  const elevation = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) elevation[y * width + x] = fn(x, y);
  }
  return { width, height, metersPerPixel: 10, elevation };
}

const bump = (x, cx, sigma, amp) =>
  amp * Math.exp(-((x - cx) * (x - cx)) / (2 * sigma * sigma));

test('single Gaussian ridge yields one gold centerline on its axis', () => {
  const patch = makePatch(129, 129, (x) => 1000 + bump(x, 64, 9, 80));
  const { lines, stats } = extractRidgeLines(patch);
  assert.ok(stats.count >= 1, `expected crest line, got ${stats.count}`);
  const line = lines.reduce((a, b) => (b.lengthPx > a.lengthPx ? b : a));
  assert.equal(line.tier, RIDGE_TIER.PRIMARY);
  // 1-px centerline: every point sits on the crest axis (±2 px tolerance).
  for (let k = 0; k < line.pts.length; k += 2) {
    assert.ok(Math.abs(line.pts[k] * 128 - 64) <= 2, `x off axis: ${line.pts[k] * 128}`);
  }
  assert.ok(line.lengthPx > 100, 'spine spans the grid');
});

test('main spine + finger ridge tier into gold and cyan', () => {
  const patch = makePatch(129, 129, (x) =>
    1000 + bump(x, 40, 9, 80) + bump(x, 95, 7, 35));
  const { lines } = extractRidgeLines(patch);
  assert.ok(lines.length >= 2, `expected two spines, got ${lines.length}`);
  const gold = lines.find((l) => l.tier === RIDGE_TIER.PRIMARY);
  const cyan = lines.find((l) => l.tier === RIDGE_TIER.SECONDARY);
  assert.ok(gold, 'primary gold spine present');
  assert.ok(cyan, 'secondary cyan finger present');
  const axis = (l) => {
    let s = 0;
    for (let k = 0; k < l.pts.length; k += 2) s += l.pts[k];
    return (s / (l.pts.length / 2)) * 128;
  };
  assert.ok(Math.abs(axis(gold) - 40) <= 3, `gold on main spine: ${axis(gold)}`);
  assert.ok(Math.abs(axis(cyan) - 95) <= 3, `cyan on finger: ${axis(cyan)}`);
});

test('flat plain yields zero ridge lines', () => {
  const patch = makePatch(64, 64, () => 1000);
  const { lines, stats } = extractRidgeLines(patch);
  assert.equal(stats.count, 0);
  assert.equal(lines.length, 0);
  assert.deepEqual(stats.byTier, [0, 0, 0]);
});

test('wide crest zone thins to a 1-px centerline, not a filled wash', () => {
  // σ=14 makes the positive-TPI crest zone several pixels wide; the output
  // must still be a single centerline column within ±1 px of the axis.
  // Amplitude 200 keeps the peak fine TPI above the 4 m crest threshold.
  const patch = makePatch(129, 129, (x) => 1000 + bump(x, 64, 14, 200));
  const { lines } = extractRidgeLines(patch);
  assert.ok(lines.length >= 1);
  const line = lines.reduce((a, b) => (b.lengthPx > a.lengthPx ? b : a));
  let maxOff = 0;
  for (let k = 0; k < line.pts.length; k += 2) {
    maxOff = Math.max(maxOff, Math.abs(line.pts[k] * 128 - 64));
  }
  assert.ok(maxOff <= 1, `centerline off axis by ${maxOff} px`);
});

test('extraction is deterministic for a given patch', () => {
  const patch = makePatch(97, 83, (x, y) =>
    1000 + bump(x, 30, 8, 70) + bump(x, 70, 6, 30) + 0.1 * y);
  const a = extractRidgeLines(patch);
  const b = extractRidgeLines(patch);
  assert.equal(a.lines.length, b.lines.length);
  for (let i = 0; i < a.lines.length; i++) {
    assert.equal(a.lines[i].tier, b.lines[i].tier);
    assert.deepEqual(Array.from(a.lines[i].pts), Array.from(b.lines[i].pts));
  }
  assert.deepEqual(a.stats, b.stats);
});