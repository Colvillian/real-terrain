import test from 'node:test';
import assert from 'node:assert/strict';
import { stepColdPool, resetColdPool } from './cold-pool.js';
import { getRidgeSkeleton } from './ridge-skeleton.js';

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

// Synthetic N-S V-canyon: a 300 m deep trough along x=96 whose half-width
// grows from a 2-px headwater trickle to 8 px, plus a 0.6 m/row southward
// floor gradient, so D8 accumulation grows downstream — the headwater floor
// is a tiny catchment, the south-end floor the main draw (Deadman-Creek-
// scale). The flat plateau either side sheds south into the trough.
function vCanyonPatch() {
  const W = 192, H = 192, mpp = 10;
  const elevation = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const hw = y < 6 ? 2 : Math.min(8, 2 + 0.176 * (y - 6));
    for (let x = 0; x < W; x++) {
      elevation[y * W + x] = 400 - 300 * Math.exp(-(((x - 96) / hw) ** 2)) - 0.6 * y;
    }
  }
  return { elevation, width: W, height: H, metersPerPixel: mpp };
}

test('watershed supply: the downstream main draw pools deeper than the headwater, ridge stays empty', () => {
  const p = vCanyonPatch();
  const { elevation, width, height, metersPerPixel: mpp } = p;
  const sk = getRidgeSkeleton(p);
  const drive = new Float32Array(width * height).fill(-0.8);
  const head = 3 * width + 96, crest = 2 * width + 6;
  // The downstream main draw: the largest-catchment floor cell near the
  // outlet (the D8 axis wanders a few px off the trough centerline).
  let down = head, best = -1;
  for (let y = 150; y < height; y++) for (let x = 80; x <= 112; x++) {
    const i = y * width + x;
    if (sk.drainageArea[i] > best) { best = sk.drainageArea[i]; down = i; }
  }
  const skel = { drawMask: sk.drawMask, drainageArea: sk.drainageArea };

  resetColdPool();
  let pool = stepColdPool(elevation, width, height, mpp, drive, 6, 0, skel);
  assert.ok(pool[down] > pool[head],
    `downstream main draw (${pool[down].toFixed(3)}) pools deeper than headwater (${pool[head].toFixed(3)})`);
  assert.ok(pool[head] > 0.3, `headwater still pools (${pool[head].toFixed(3)})`);
  assert.ok(pool[down] <= 1, 'watershed supply never exceeds the enclosure ceiling');
  assert.equal(pool[crest], 0, 'exposed ridge crest holds no pool');

  // Shear resilience: the fuller draw holds a higher equilibrium, so it
  // outlasts the headwater under 6 m/s.
  for (let s = 0; s < 6; s++) pool = stepColdPool(elevation, width, height, mpp, drive, 6, 1, skel);
  assert.ok(pool[down] > pool[head],
    `downstream outlasts shear (${pool[down].toFixed(3)} vs ${pool[head].toFixed(3)})`);

  // Calm rebuilds both toward their supplies; the ridge never rebuilds.
  for (let s = 0; s < 6; s++) pool = stepColdPool(elevation, width, height, mpp, drive, 0, 1, skel);
  assert.ok(pool[down] > pool[head], 'calm rebuild keeps the draw ahead');
  assert.equal(pool[crest], 0, 'ridge stays empty through calm rebuild');
});

test('omitting the skeleton keeps the legacy local-enclosure supply', () => {
  const p = vCanyonPatch();
  const { elevation, width, height, metersPerPixel: mpp } = p;
  const drive = new Float32Array(width * height).fill(-0.8);
  const head = 3 * width + 96;
  const sk = getRidgeSkeleton(p);
  let down = head, best = -1;
  for (let y = 150; y < height; y++) for (let x = 80; x <= 112; x++) {
    const i = y * width + x;
    if (sk.drainageArea[i] > best) { best = sk.drainageArea[i]; down = i; }
  }

  resetColdPool();
  const legacy = stepColdPool(elevation, width, height, mpp, drive, 0, 0);
  // Legacy supply is pure enclosure: the deep headwater channel seeds near
  // its enclosure ceiling; the wide downstream floor seeds at its (weaker)
  // enclosure.
  assert.ok(legacy[head] > 0.9, `legacy seeds the headwater floor near its enclosure ceiling (${legacy[head]})`);
  assert.ok(legacy[down] > 0, 'legacy seeds the downstream floor');

  // The watershed path must differ on the same patch — and the cache must
  // not mix the two supplies for one geometry. The main draw keeps its full
  // legacy supply (the boost saturates at 1); the trickle headwater is
  // thinned to its catchment share.
  resetColdPool();
  const shed = stepColdPool(elevation, width, height, mpp, drive, 0, 0,
    { drawMask: sk.drawMask, drainageArea: sk.drainageArea });
  assert.equal(shed[down], legacy[down], 'main draw keeps full legacy supply');
  assert.ok(shed[head] < legacy[head], 'trickle headwater is thinned');
  assert.ok(shed[down] > shed[head], 'watershed supply separates draw from headwater');

  resetColdPool();
  const back = stepColdPool(elevation, width, height, mpp, drive, 0, 0);
  assert.equal(back[head], legacy[head], 'local supply returns when the skeleton is omitted');
});