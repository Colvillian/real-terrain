// Adversarial tests for the night-physics fixes and the curved drainage
// field: supply-bounded pools, shear-resistant equilibrium, shallow dips,
// calm plains, daytime purity, draw shelter ordering, swirl handedness,
// and V-canyon flow continuity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch } from '../core/terrain.js';
import { computeWindField } from './wind-field.js';
import { stepColdPool, resetColdPool } from './cold-pool.js';
import { shelterSynoptic } from './synoptic-shelter.js';
import { barrierSwirl } from './barrier-swirl.js';

const W = 64, H = 64, MPP = 10;
const patchOf = (elev) => makeTerrainPatch({
  bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
  width: W, height: H, metersPerPixel: MPP, elevation: elev,
});
const idx = (x, y) => y * W + x;

// Synthetic V-canyon: east-west trough along y=32 with a 200 m flat floor
// and a slight downstream (east) gradient; near-cliff walls 250 m up rise
// just off the floor edge; symmetric finger spurs at x=16 and x=48 descend
// from both walls, leaving draws on either side.
function vCanyon() {
  const e = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let v = 100 - 0.05 * (x - 32);
      const d = Math.max(0, Math.abs(y - 32) - 10);
      v += 250 * Math.min(1, (d / 5) ** 1.5);
      const spur = Math.exp(-(((x - 16) / 6) ** 2)) + Math.exp(-(((x - 48) / 6) ** 2));
      v += 50 * spur * Math.min(1, d / 8);
      e[idx(x, y)] = v;
    }
  }
  return patchOf(e);
}

// A plain with a single dip of the given depth at (32, 32).
function dipPatch(depth) {
  const e = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const r = Math.hypot(x - 32, y - 32);
      e[idx(x, y)] = 200 - depth * Math.max(0, 1 - r / 6);
    }
  }
  return patchOf(e);
}

const NIGHT = { altitudeDeg: -10, azimuthDeg: 0, vector: [0, -1, 0] };
const SOUTH_SUN = {
  altitudeDeg: 60, azimuthDeg: 180,
  vector: [0, -Math.cos(Math.PI / 3), Math.sin(Math.PI / 3)],
};

test('ridge crest holds no pool under 9 mph for 5 s while the dip keeps one', () => {
  resetColdPool();
  const p = dipPatch(15);
  const drive = new Float32Array(W * H).fill(-0.97);
  let pool = null;
  for (let s = 0; s < 10; s++) { // 10 x 0.5 s = 5 s at 9 mph
    pool = stepColdPool(p.elevation, W, H, MPP, drive, 9, 0.5);
  }
  assert.equal(pool[idx(4, 4)], 0, 'crest pool stays exactly zero');
  assert.ok(pool[idx(32, 32)] > 0.2, `dip keeps its supply-bounded pool (${pool[idx(32, 32)]})`);
});

test('clear night resists shear better than overcast at equal supply', () => {
  resetColdPool();
  const p = dipPatch(10);
  const drive = new Float32Array(W * H).fill(-0.30);
  drive[idx(30, 32)] = -0.97; // clear-night pixel, same supply as its neighbour
  let pool = null;
  for (let s = 0; s < 10; s++) pool = stepColdPool(p.elevation, W, H, MPP, drive, 4, 0.5);
  const clear = pool[idx(30, 32)], over = pool[idx(34, 32)];
  assert.ok(clear > over, `clear (${clear}) outlasts overcast (${over})`);
  assert.ok(over > 0.05 && clear > 0.1, 'both hold well above zero under shear');
});

test('a 2 m depression stays shallow: pool never exceeds its 2/28 supply', () => {
  resetColdPool();
  const p = dipPatch(2);
  const drive = new Float32Array(W * H).fill(-0.7);
  const pool = stepColdPool(p.elevation, W, H, MPP, drive, 0, 0.5);
  const dip = pool[idx(32, 32)];
  assert.ok(dip > 0.04 && dip < 0.1, `2 m dip pools ${(dip * 100).toFixed(1)}% depth`);
  assert.equal(pool[idx(4, 4)], 0, 'open plain stays empty');
});

test('0.2 deg plain runs near zero at calm night', () => {
  resetColdPool();
  const e = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) e[idx(x, y)] = 100 + x * 0.0349;
  const f = computeWindField(patchOf(e), { sun: NIGHT, weather: { windSpeedMs: 0 }, dtSec: 0.5 });
  assert.ok(f.stats.meanSpeedMs < 0.06, `mean ${f.stats.meanSpeedMs.toFixed(3)} m/s`);
  assert.ok(f.stats.maxSpeedMs < 0.12, `max ${f.stats.maxSpeedMs.toFixed(3)} m/s`);
});

test('daytime draws gain no drainage wind: flow never runs downslope', () => {
  resetColdPool();
  const p = vCanyon();
  const f = computeWindField(p, { sun: SOUTH_SUN, weather: { windSpeedMs: 0 }, dtSec: 0.5 });
  // Recompute slope/aspect from the patch to get the uphill direction.
  const { slopeDeg, aspectDeg } = analyze(p);
  let checked = 0;
  for (let i = 0; i < W * H; i++) {
    if (f.thermalDrive[i] <= 0 || slopeDeg[i] <= 3) continue;
    const a = aspectDeg[i] * Math.PI / 180;
    const ux = -Math.sin(a), uy = Math.cos(a);
    const sp = Math.hypot(f.vx[i], f.vy[i]);
    if (sp < 1e-6) continue;
    const radial = (f.vx[i] * ux + f.vy[i] * uy) / sp;
    assert.ok(radial > -0.02, `sunlit pixel ${i % W},${(i / W) | 0} runs downslope (${radial})`);
    checked++;
  }
  assert.ok(checked > 50, `${checked} sunlit pixels checked`);
});

function analyze(patch) {
  // Local slope/aspect via central differences (matches landforms.js).
  const { width, height, metersPerPixel: mpp, elevation } = patch;
  const slopeDeg = new Float32Array(width * height), aspectDeg = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const xl = x > 0 ? x - 1 : x, xr = x < width - 1 ? x + 1 : x;
    const yu = y > 0 ? y - 1 : y, yd = y < height - 1 ? y + 1 : y;
    const gx = (elevation[y * width + xr] - elevation[y * width + xl]) * 0.5 / mpp;
    const gy = (elevation[yd * width + x] - elevation[yu * width + x]) * 0.5 / mpp;
    const i = y * width + x;
    slopeDeg[i] = Math.atan(Math.hypot(gx, gy)) * 180 / Math.PI;
    aspectDeg[i] = Math.hypot(gx, gy) > 1e-9
      ? Math.atan2(-gx, gy) * 180 / Math.PI : -1;
  }
  return { slopeDeg, aspectDeg };
}

test('deep draw shelters more than the upper draw at equal drive', () => {
  const mk = (rsp) => ({
    slopeDeg: new Float32Array([10]), aspectDeg: new Float32Array([-1]),
    rsp: new Float32Array([rsp]), tpiBroad: new Float32Array([0]),
    classes: new Float32Array([1]), // LANDFORM.DRAW
    pool: new Float32Array([0.5]), drive: -0.6, windSpeedMs: 2,
    synX: 0, synY: 1, sx: 0, sy: 0, mag: 0, dotUp: 0, ux: 0, uy: 0,
  });
  const deep = shelterSynoptic(0, mk(0.02));
  const upper = shelterSynoptic(0, mk(0.25));
  assert.ok(deep < upper, `deep ${deep.toFixed(3)} < upper ${upper.toFixed(3)}`);
  assert.ok(deep > 0, 'deep draw still keeps some wind');
});

test('180 deg wind reversal flips the barrier-swirl handedness', () => {
  // Potential with a pure east gradient; uphill axis east; two winds with
  // equal cross-axis fraction and equal leeward weight, opposite along-axis.
  const psi = new Float32Array(8 * 8);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) psi[y * 8 + x] = x * 0.1;
  const ctx = {
    psi, mpp: 10, width: 8, height: 8,
    mag: 1, dotUp: 0.1, ux: 1, uy: 0, windSpeedMs: 2, swirlX: 0, swirlY: 0,
  };
  ctx.sx = 0.1; ctx.sy = 0.995;
  assert.ok(barrierSwirl(4, 4, idx(4, 4, 8), ctx), 'east wind sheds');
  const ax = ctx.swirlX, ay = ctx.swirlY;
  ctx.sx = -0.1; ctx.sy = 0.995;
  assert.ok(barrierSwirl(4, 4, idx(4, 4, 8), ctx), 'reversed wind sheds');
  assert.equal(ctx.swirlX, -ax, 'swirl x flips');
  assert.equal(ctx.swirlY, -ay, 'swirl y flips');
});

test('handedness ramps through the zero contour instead of jumping 2x', () => {
  // East psi gradient; the wind sweeps through the contour where it turns
  // perpendicular to the gradient. The eddy must fade to zero and rebuild
  // mirrored — the old hard sign jumped 2x the full eddy across it.
  const psi = new Float32Array(8 * 8);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) psi[y * 8 + x] = x * 0.1;
  const ctx = {
    psi, mpp: 10, width: 8, height: 8,
    mag: 1, dotUp: 0.1, ux: 0, uy: 1, windSpeedMs: 2, swirlX: 0, swirlY: 0,
  };
  const shed = (sx) => {
    ctx.sx = sx; ctx.sy = 1;
    assert.ok(barrierSwirl(4, 4, idx(4, 4, 8), ctx), `sheds at sx=${sx}`);
    return { x: ctx.swirlX, y: ctx.swirlY };
  };
  const zero = shed(0);
  assert.ok(zero.x === 0 && zero.y === 0, 'tangential flow sheds no eddy');
  const left = shed(-0.001), right = shed(0.001);
  const full = shed(5); // |gcross| at the band edge: hand = +1
  const fullMag = Math.hypot(full.x, full.y);
  assert.ok(fullMag > 0.001, `band edge reaches full handedness (${fullMag})`);
  assert.ok(Math.hypot(left.x, left.y) < 0.1 * fullMag, 'left side faded out');
  assert.ok(Math.hypot(right.x, right.y) < 0.1 * fullMag, 'right side faded out');
  assert.equal(left.x + right.x, 0, 'mirror symmetric');
  assert.equal(left.y + right.y, 0, 'mirror symmetric');
  const rev = shed(-5);
  assert.equal(rev.x, -full.x, 'full-strength reversal flips');
  assert.equal(rev.y, -full.y, 'full-strength reversal flips');
});

test('V-canyon night flow: continuous curves, zero centerline jitter, coherent floor', () => {
  resetColdPool();
  const f = computeWindField(vCanyon(), { sun: NIGHT, weather: { windSpeedMs: 0 }, dtSec: 0.5 });
  const at = (x, y) => idx(x, y);
  // 1. Centerline: every pixel runs downstream (east), no back-and-forth.
  let prevX = f.vx[at(12, 32)], prevY = f.vy[at(12, 32)];
  for (let x = 13; x <= 52; x++) {
    const cx = f.vx[at(x, 32)], cy = f.vy[at(x, 32)];
    assert.ok(cx > 0.05, `centerline x=${x} stalls or reverses (vx=${cx.toFixed(3)})`);
    const dot = (cx * prevX + cy * prevY) / (Math.hypot(cx, cy) * Math.hypot(prevX, prevY));
    assert.ok(dot > 0.85, `centerline jitter at x=${x} (dot=${dot.toFixed(3)})`);
    prevX = cx; prevY = cy;
  }
  // 2. Flat floor: cohesive drainage speed in the creek band, all downstream.
  for (let y = 30; y <= 34; y++) for (let x = 22; x <= 42; x++) {
    const sp = f.speed[at(x, y)];
    assert.ok(sp >= 0.3 && sp <= 1.6, `floor ${x},${y} speed ${sp.toFixed(3)}`);
    assert.ok(f.vx[at(x, y)] > 0.05, `floor ${x},${y} not running downstream`);
  }
  // 3. Flank path diagonally down the finger spur into the draw: the trough
  //    pull bends the flow in a continuous J-curve, never snapping (the old
  //    binary DRAW channelization flipped direction at the class boundary).
  let px = f.vx[at(13, 14)], py = f.vy[at(13, 14)];
  for (let k = 1; k <= 8; k++) {
    const cx = f.vx[at(13 + k, 14 + k)], cy = f.vy[at(13 + k, 14 + k)];
    const m = Math.hypot(cx, cy) * Math.hypot(px, py);
    if (m > 1e-9) {
      const dot = Math.max(-1, Math.min(1, (cx * px + cy * py) / m));
      const turn = Math.acos(dot) * 180 / Math.PI;
      assert.ok(turn < 25, `flank turn ${turn.toFixed(1)} deg at step ${k}`);
    }
    px = cx; py = cy;
  }
  // 4. No speed cliff across the old DRAW boundary: the floor-side
  //    cross-section and the centerline change speed smoothly (< 0.1 m/s
  //    per pixel); only genuine terrain (cliff faces) may step faster.
  for (let y = 23; y <= 31; y++) {
    const step = Math.abs(f.speed[at(32, y)] - f.speed[at(32, y + 1)]);
    assert.ok(step < 0.1, `floor-side cliff at y=${y} (${step.toFixed(3)} m/s)`);
  }
  for (let x = 13; x <= 52; x++) {
    const step = Math.abs(f.speed[at(x, 32)] - f.speed[at(x + 1, 32)]);
    assert.ok(step < 0.05, `centerline cliff at x=${x} (${step.toFixed(3)} m/s)`);
  }
});
