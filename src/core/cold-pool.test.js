import test from 'node:test';
import assert from 'node:assert/strict';
import { stepColdPool, resetColdPool } from './cold-pool.js';

test('cold pool starts full, erodes under wind shear, rebuilds in calm', () => {
  // Symmetric N-S valley: the floor (x=32) is the most enclosed spot.
  const W = 64, H = 64, mpp = 10;
  const elevation = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    elevation[y * W + x] = 300 - 120 * Math.exp(-(((x - 32) / 16) ** 2));
  }
  const drive = new Float32Array(W * H).fill(-0.8);
  const bottom = 32 * W + 32;

  resetColdPool();
  let pool = stepColdPool(elevation, W, H, mpp, drive, 6, 0);
  assert.equal(pool[bottom], 1, 'dt=0 does not step the pool');

  // 6 m/s shear erodes the draining bottom toward its equilibrium depth.
  for (let s = 0; s < 4; s++) pool = stepColdPool(elevation, W, H, mpp, drive, 6, 1);
  const eroded = pool[bottom];
  assert.ok(eroded < 0.6, `wind shear erodes the bottom (${eroded})`);

  // Calm rebuilds it from the drainage supply of the enclosing slopes.
  for (let s = 0; s < 4; s++) pool = stepColdPool(elevation, W, H, mpp, drive, 0, 1);
  assert.ok(pool[bottom] > eroded + 0.2, `calm re-holds the bottom (${pool[bottom]})`);

  // Sunlit (positive drive) pixels never hold a pool: erode first, then the
  // switch to positive drive must clear the bottom entirely.
  for (let s = 0; s < 4; s++) pool = stepColdPool(elevation, W, H, mpp, drive, 6, 1);
  assert.ok(pool[bottom] < 0.6, 'eroded again before the sunlit switch');
  const sunny = new Float32Array(W * H).fill(0.5);
  for (let s = 0; s < 2; s++) pool = stepColdPool(elevation, W, H, mpp, sunny, 6, 1);
  assert.equal(pool[bottom], 0, 'sunlit pixels hold no pool');
});