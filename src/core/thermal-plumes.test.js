import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPlumePool, stepPlumes, readPlumeTrail, PLUME_TRAIL, PLUME_BASE, PLUME_CAP,
} from './thermal-plumes.js';
import { makeTerrainPatch } from './terrain.js';

// Flat 600 m plateau at 1000 m ASL, 61x61 at mpp 10. One heated cell bump in
// the drive field seeds plumes at the centre; the envelope sits 80 m up so the
// shear band (env-45..env+15) crosses the climb before the 100 m climb cap.
const W = 61, H = 61, MPP = 10, GROUND = 1000, ENV = GROUND + 80;
function flatPatch() {
  const elev = new Float32Array(W * H).fill(GROUND);
  return makeTerrainPatch({
    bounds: [[-118.4, 48.6], [-118.3, 48.6], [-118.3, 48.7], [-118.4, 48.7]],
    width: W, height: H, metersPerPixel: MPP, elevation: elev,
  });
}
function makeEnv({ drive = 0.9, avx = 0, avy = 0, windMs = 0 } = {}) {
  const patch = flatPatch();
  const thermalDrive = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      thermalDrive[y * W + x] = drive * Math.exp(-(((x - 30) ** 2 + (y - 30) ** 2) / 50));
    }
  }
  const wind = { width: W, height: H, metersPerPixel: MPP, vx: new Float32Array(W * H), vy: new Float32Array(W * H), thermalDrive };
  const aloft = {
    width: W, height: H, metersPerPixel: MPP,
    envelopeZ: new Float32Array(W * H).fill(ENV),
    avx: new Float32Array(W * H).fill(avx),
    avy: new Float32Array(W * H).fill(avy),
    elevation: patch.elevation,
    windSpeedMs: windMs,
  };
  return { wind, aloft };
}

test('pool allocates flat 3D state arrays at the ceiling', () => {
  const pool = createPlumePool(PLUME_CAP, 3);
  assert.equal(pool.count, PLUME_CAP);
  assert.equal(pool.trail, PLUME_TRAIL);
  for (const k of ['x', 'y', 'z', 'seedX', 'seedY', 'ground', 'strength', 'age']) {
    assert.ok(pool[k] instanceof Float32Array, k);
    assert.equal(pool[k].length, PLUME_CAP, k);
  }
  assert.ok(PLUME_BASE > 0.1 * 550 && PLUME_BASE < 0.22 * 550, 'baseline ~16% of ground');
});

test('calm canopy: the column stands vertical and climbs', () => {
  const env = makeEnv({ windMs: 0 });
  const pool = createPlumePool(16, 7);
  for (let s = 0; s < 40; s++) stepPlumes(pool, env, 0.25, { speedScale: 20 });
  const out = new Float32Array(PLUME_TRAIL * 3);
  let climbed = 0, vertical = true;
  for (let i = 0; i < 16; i++) {
    if (pool.trailCount[i] === 0) continue;
    climbed++;
    assert.ok(pool.z[i] > GROUND + 6, `plume climbs: z ${pool.z[i]}`);
    const n = readPlumeTrail(pool, i, out);
    for (let k = 0; k < n; k++) {
      if (Math.abs(out[k * 3] - pool.seedX[i]) > 1e-6) vertical = false;
    }
  }
  assert.ok(climbed > 8, `plumes seeded: ${climbed}`);
  assert.ok(vertical, 'calm air holds the column vertical — layers separate');
});

test('canopy wind shears the top downwind and caps it at the envelope', () => {
  const env = makeEnv({ avx: 4, windMs: 4 });
  const pool = createPlumePool(16, 7);
  let maxZ = -Infinity, drifted = 0;
  for (let s = 0; s < 100; s++) {
    stepPlumes(pool, env, 0.25, { speedScale: 20 });
    for (let i = 0; i < 16; i++) {
      maxZ = Math.max(maxZ, pool.z[i]);
      if (pool.trailCount[i] > 2 && pool.x[i] - pool.seedX[i] > 0.15) drifted++;
    }
  }
  assert.ok(drifted > 0, `sheared downwind: ${drifted} samples`);
  assert.ok(maxZ <= ENV + 15 + 6, `top capped above the envelope: ${maxZ} <= ${ENV + 21} (one step of overshoot)`);
  assert.ok(maxZ <= GROUND + 100 + 6, `climb cap holds columns short: ${maxZ} <= ${GROUND + 106}`);
});

test('dead ground drive leaves no live plumes', () => {
  const env = makeEnv();
  const pool = createPlumePool(16, 7);
  stepPlumes(pool, env, 0.25, { speedScale: 20 });
  env.wind.thermalDrive.fill(0);
  for (let s = 0; s < 40; s++) stepPlumes(pool, env, 0.25, { speedScale: 20 });
  for (let i = 0; i < 16; i++) assert.equal(pool.trailCount[i], 0, 'plume decayed and stays dead');
});

test('plume advection is deterministic for a given seed', () => {
  const env = makeEnv({ avx: 4, windMs: 4 });
  const a = createPlumePool(16, 99);
  const b = createPlumePool(16, 99);
  for (let s = 0; s < 40; s++) {
    stepPlumes(a, env, 0.25, { speedScale: 20 });
    stepPlumes(b, env, 0.25, { speedScale: 20 });
  }
  assert.deepEqual(a.x, b.x);
  assert.deepEqual(a.z, b.z);
  assert.deepEqual(a.strength, b.strength);
});