// src/core/turbulence-puffs.test.js — spawn discipline and motion geometry:
// zero weight anywhere means zero puffs; rotor puffs fly a true circular 3D
// loop with zAgl 90 deg out of phase with the horizontal roll; parting puffs
// orbit low and drift outward along the split-side flow.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPuffPool, stepPuffs, PUFF_CAP, PUFF_SPAWN_MIN } from './turbulence-puffs.js';

const W = 32, H = 32, MPP = 10;
const mk = (fn) => {
  const a = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) a[y * W + x] = fn(x, y);
  return a;
};
const env = (over = {}) => ({
  width: W, height: H, metersPerPixel: MPP,
  elevation: mk(() => 100),
  rotor: mk(() => 0), parting: mk(() => 0),
  vx: mk(() => 1), vy: mk(() => 0),
  ...over,
});
const alive = (p) => {
  let n = 0;
  for (let i = 0; i < p._active; i++) if (p.alive[i]) n++;
  return n;
};

test('uniform field spawns nothing', () => {
  const p = createPuffPool(PUFF_CAP, 7);
  stepPuffs(p, env(), 0.1, { activeCount: 200 });
  assert.equal(alive(p), 0, 'no weight, no puffs');
});

test('sub-threshold weight spawns nothing', () => {
  const p = createPuffPool(PUFF_CAP, 7);
  stepPuffs(p, env({ rotor: mk(() => PUFF_SPAWN_MIN * 0.5) }), 0.1, { activeCount: 200 });
  assert.equal(alive(p), 0, 'rotor must exceed the spawn gate');
});

test('rotor puffs fly a circular loop, zAgl 90 deg out of phase', () => {
  const p = createPuffPool(PUFF_CAP, 3);
  const e = env({ rotor: mk(() => 0.9) });
  stepPuffs(p, e, 0.01, { activeCount: 1 });
  let i = 0;
  while (!p.alive[i]) i++;
  const zs = [], hs = [];
  for (let s = 0; s < 240 && p.age[i] < p.life[i]; s++) {
    stepPuffs(p, e, 0.05, { activeCount: 1 });
    zs.push(p.zAgl[i]);
    hs.push(Math.hypot(p.x[i] - p.spawnX[i], p.y[i] - p.spawnY[i]) * W * MPP);
  }
  const zMax = Math.max(...zs), hMax = Math.max(...hs);
  assert.ok(zMax > 36, `loop climbs to ~40 m (${zMax})`);
  assert.ok(zs[0] >= 11.9 && zs[zs.length - 1] < 14, 'returns to the base height');
  assert.ok(hMax > 5.5, `tight roll radius ~6.5 m (${hMax})`);
  // 90 deg out of phase: horizontal peaks mid-climb, z peaks where roll is 0.
  const iH = hs.indexOf(hMax), iZ = zs.indexOf(zMax);
  assert.ok(zs[iH] > 18 && zs[iH] < 34, `z mid-climb when roll peaks (${zs[iH]})`);
  assert.ok(hs[iZ] < 1, `roll vanishes at loop top (${hs[iZ]})`);
});

test('parting puffs orbit low and drift along the split-side flow', () => {
  const p = createPuffPool(PUFF_CAP, 5);
  const e = env({ parting: mk(() => 0.7) });
  stepPuffs(p, e, 0.01, { activeCount: 200 });
  let n = 0;
  for (let i = 0; i < p._active; i++) {
    if (!p.alive[i]) continue;
    assert.equal(p.type[i], 1, 'parting map spawns parting puffs');
    assert.ok(p.zAgl[i] >= 4 && p.zAgl[i] <= 14, `zAgl ${p.zAgl[i]}`);
    assert.ok(p.orbitR[i] >= 15 && p.orbitR[i] <= 35, `orbit ${p.orbitR[i]}`);
    n++;
  }
  assert.ok(n > 150, 'pool fills from the seam');
  const x0 = p.spawnX[0];
  for (let s = 0; s < 40; s++) stepPuffs(p, e, 0.05, { activeCount: 200 });
  assert.ok(p.spawnX[0] > x0, 'drifts outward along +vx');
});

test('spawn follows the winning map, pixel-locally', () => {
  const rotor = mk((x, y) => (x === 4 && y === 4 ? 0.9 : 0));
  const parting = mk((x, y) => (x === 20 && y === 20 ? 0.9 : 0));
  const p = createPuffPool(PUFF_CAP, 9);
  stepPuffs(p, env({ rotor, parting }), 0.01, { activeCount: 200 });
  let r = 0, q = 0;
  for (let i = 0; i < p._active; i++) {
    if (!p.alive[i]) continue;
    if (p.type[i] === 0) { r++; assert.ok(Math.abs(p.spawnX[i] - 4.5 / W) < 1e-6); }
    else { q++; assert.ok(Math.abs(p.spawnX[i] - 20.5 / W) < 1e-6); }
  }
  assert.ok(r > 0 && q > 0, 'both seams spawn');
});