// src/core/flow-seams.test.js — pure-math checks for the physical-front
// extractor: vSlope = 0 zero-crossings split by divergence sign into magenta
// collision fronts and cyan parting lines.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch } from './terrain.js';
import { extractFlowSeams } from './flow-seams.js';

const W = 64, H = 96, MPP = 15;
const BOUNDS = [[-118.4, 48.6], [-118.3, 48.6], [-118.3, 48.7], [-118.4, 48.7]];

// East-rising ramp: 0.9 m per pixel ≈ 3.4° — above the 1.5° flat floor, so the
// uphill unit vector points +x everywhere and vSlope reduces to vx.
function rampPatch() {
  const elev = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) elev[y * W + x] = 400 + 0.9 * x;
  }
  return makeTerrainPatch({
    bounds: BOUNDS, width: W, height: H, metersPerPixel: MPP, elevation: elev,
  });
}

const field = (vxOf, syn = 0) => {
  const vx = new Float32Array(W * H);
  const vy = new Float32Array(W * H);
  const speed = new Float32Array(W * H);
  const synVx = new Float32Array(W * H).fill(syn);
  const synVy = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      vx[i] = vxOf(x);
      speed[i] = Math.abs(vx[i]);
    }
  }
  return { vx, vy, speed, synVx, synVy };
};

const opposing = (a) => field((x) => (x < 32 ? a : -a));   // upslope meets downslope
const diverging = (a) => field((x) => (x < 32 ? -a : a));  // pulls away both sides

test('opposing upslope vs downslope traces one clean magenta front, zero cyan', () => {
  const seams = extractFlowSeams(rampPatch(), opposing(2));
  assert.ok(seams.rotorSeams.length >= 1, 'no collision front traced');
  assert.equal(seams.partingSeams.length, 0, 'divergence sign must not fire cyan');
  const line = seams.rotorSeams[0];
  assert.ok(line.length >= 20, `front too short: ${line.length}`);
  for (let k = 1; k < line.length; k++) {
    const step = Math.hypot((line[k].u - line[k - 1].u) * W,
      (line[k].v - line[k - 1].v) * H);
    assert.ok(step <= 2, `gap at vertex ${k}: ${step.toFixed(2)} px`);
  }
  const meanU = line.reduce((s, p) => s + p.u, 0) / line.length;
  assert.ok(Math.abs(meanU * W - 32) <= 3, `front not at the boundary: ${meanU * W}`);
});

test('diverging split traces one clean cyan parting line, zero magenta', () => {
  const seams = extractFlowSeams(rampPatch(), diverging(2));
  assert.ok(seams.partingSeams.length >= 1, 'no parting line traced');
  assert.equal(seams.rotorSeams.length, 0, 'convergence sign must not fire magenta');
  assert.ok(seams.partingSeams[0].length >= 20);
});

test('uniform downslope drainage traces zero magenta and zero cyan', () => {
  const seams = extractFlowSeams(rampPatch(), field(() => -2));
  assert.equal(seams.rotorSeams.length, 0);
  assert.equal(seams.partingSeams.length, 0);
});

test('dead calm traces nothing', () => {
  const seams = extractFlowSeams(rampPatch(), field(() => 0));
  assert.equal(seams.rotorSeams.length, 0);
  assert.equal(seams.partingSeams.length, 0);
});

test('opposing wind shifts the front downwind and strengthens it', () => {
  // vx = 2.5·tanh((32−x)/6) + w: the zero crossing sits at 32 + 6·atanh(w/2.5),
  // east (downwind) of the calm boundary, with more momentum behind it. The
  // amplitude keeps the smoothed energy above the deadband even at w = 0.
  const front = (w) => {
    const f = field((x) => 2.5 * Math.tanh((32 - x) / 6) + w, w);
    const seams = extractFlowSeams(rampPatch(), f);
    assert.ok(seams.rotorSeams.length >= 1, `w=${w}: front dropped out`);
    const line = seams.rotorSeams[0];
    const meanU = line.reduce((s, p) => s + p.u, 0) / line.length;
    const mean = line.reduce((s, p) => s + p.strength, 0) / line.length;
    return { x: meanU * W, mean, len: seams.stats.rotorLenM };
  };
  const a = front(0), b = front(0.75), c = front(1.2);
  assert.ok(b.x > a.x + 1 && c.x > b.x + 1, `front did not shift downwind: ${a.x} ${b.x} ${c.x}`);
  assert.ok(b.mean > a.mean && c.mean > b.mean, `strength did not rise: ${a.mean} ${b.mean} ${c.mean}`);
  assert.ok(c.len >= a.len * 0.9, `length dropped under wind: ${a.len} -> ${c.len}`);
});

test('every vertex stays in [0,1] with zero NaNs', () => {
  const patch = rampPatch();
  const seams = extractFlowSeams(patch, opposing(2));
  const seams2 = extractFlowSeams(patch, diverging(2));
  for (const line of [...seams.rotorSeams, ...seams2.partingSeams]) {
    for (const p of line) {
      assert.ok(p.u >= 0 && p.u <= 1, `u out of range: ${p.u}`);
      assert.ok(p.v >= 0 && p.v <= 1, `v out of range: ${p.v}`);
      assert.ok(Number.isFinite(p.strength), `NaN strength at ${p.u},${p.v}`);
    }
  }
});

test('sunlit ridge with head-on thermals traces a crest collision front; night traces nothing', () => {
  // Tent ridge along x = 32. Sunlit and calm: thermals climb UP both flanks
  // (vx points at the crest either side), so vSlope > 0 everywhere and never
  // crosses zero — only the skeleton walk can find the front, confirmed by
  // div < 0 piling air onto the crest. At night drainage flows AWAY from the
  // crest with negative drive, so both gates die and nothing traces.
  const elev = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) elev[y * W + x] = 400 + 50 * Math.max(0, 1 - Math.abs(x - 32) / 24);
  }
  const patch = makeTerrainPatch({
    bounds: BOUNDS, width: W, height: H, metersPerPixel: MPP, elevation: elev,
  });
  const a = 1.2;
  const mk = (vxOf, drive) => {
    const vx = new Float32Array(W * H), vy = new Float32Array(W * H);
    const speed = new Float32Array(W * H), thermVx = new Float32Array(W * H);
    const td = new Float32Array(W * H).fill(drive);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        vx[i] = vxOf(x); thermVx[i] = vx[i]; speed[i] = Math.abs(vx[i]);
      }
    }
    return {
      vx, vy, speed, thermVx, thermVy: vy, thermalDrive: td,
      synVx: new Float32Array(W * H), synVy: new Float32Array(W * H),
    };
  };
  const crest = [];
  for (let k = 0; k < 80; k++) {
    crest.push({ u: 32.5 / W, v: 0.05 + 0.9 * (k / 79), strength: 1 });
  }
  const skeleton = { primary: [crest], secondary: [], tertiary: [], draws: [] };
  const day = extractFlowSeams(patch, mk((x) => (x < 32 ? a : -a), 0.5), skeleton);
  assert.ok(day.rotorSeams.length >= 1, 'no crest collision front traced');
  assert.equal(day.partingSeams.length, 0, 'crest convergence must not fire cyan');
  const line = day.rotorSeams[0];
  assert.ok(line.length >= 35, `front too short: ${line.length} vertices`);
  for (let k = 1; k < line.length; k++) {
    const step = Math.hypot((line[k].u - line[k - 1].u) * W,
      (line[k].v - line[k - 1].v) * H);
    assert.ok(step <= 2, `gap at vertex ${k}: ${step.toFixed(2)} px`);
  }
  const meanU = line.reduce((s, p) => s + p.u, 0) / line.length;
  assert.ok(Math.abs(meanU * W - 32.5) <= 1.5, `front off the crest: ${meanU * W}`);
  for (const p of line) {
    assert.ok(p.strength > 0.3 && p.strength <= 1, `strength out of band: ${p.strength}`);
  }
  assert.equal(day.stats.partingDraw, 0, 'empty draws must not report draw partings');
  const night = extractFlowSeams(patch, mk((x) => (x < 32 ? -a : a), -0.5), skeleton);
  assert.equal(night.rotorSeams.length, 0, 'night drainage must not fire magenta');
  assert.equal(night.partingSeams.length, 0, 'night drainage must not fire cyan');
});