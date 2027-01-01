// src/core/particle-proximity.test.js — proximity sensor: ember vs sustained
// cell heat, shear ramp, wave contagion, diverging-part vs converging-collide
// split, spacing-adaptive radius, calm/distance gates, cell-boundary pairs,
// read-only guarantee, and density (occupancy) normalisation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticlePool } from './particle-advect.js';
import {
  createProximitySensor, senseProximity, decaySpikes, proxRadius,
  MIN_SPEED, BLEED,
} from './particle-proximity.js';

const W = 65, H = 65, MPP = 10;
const SPAN = (W - 1) * MPP; // 640 m on both axes; geometry tests pin radius 90

function makeField() {
  const n = W * H;
  return {
    width: W, height: H, metersPerPixel: MPP,
    vx: new Float32Array(n), vy: new Float32Array(n),
    thermalDrive: new Float32Array(n),
  };
}

// Place particle i at normalized (x, y) moving (vx, vy) m/s over dt seconds.
function put(pool, i, x, y, vx, vy, dt = 0.1) {
  pool.x[i] = x; pool.y[i] = y;
  pool.prevX[i] = x - (vx * dt) / SPAN;
  pool.prevY[i] = y - (vy * dt) / SPAN;
  pool.speed[i] = Math.hypot(vx, vy);
  pool.trailCount[i] = 3; // tail exists: flare-eligible
  pool.collide[i] = 0;
  pool.part[i] = 0;
}

function setup(count) {
  const pool = createParticlePool(count, 7);
  return { pool, sensor: createProximitySensor(count), field: makeField() };
}

const m = (metres) => metres / SPAN; // metres -> normalized patch units

test('head-on opposing pair: isolated first hit stays ember, sustained heat flares', () => {
  const { pool, sensor, field } = setup(2);
  put(pool, 0, 0.5, 0.5, 3, 0);
  put(pool, 1, 0.5 + m(30), 0.5, -3, 0); // 30 m apart, head-on (dot = -1)
  senseProximity(pool, field, 0.1, sensor, { activeCount: 2, radius: 90 });
  assert.ok(pool.collide[0] <= 0.1 && pool.collide[1] <= 0.1,
    `cold-cell ember muted: ${pool.collide[0]}, ${pool.collide[1]}`);
  for (let s = 0; s < 3; s++) senseProximity(pool, field, 0.1, sensor, { activeCount: 2, radius: 90 });
  assert.ok(pool.collide[0] > 0.5 && pool.collide[1] > 0.5,
    `sustained cell flares: ${pool.collide[0]}, ${pool.collide[1]}`);
});

test('angled shear (~120 deg) triggers; parallel particles alone stay 0', () => {
  const { pool, sensor, field } = setup(4);
  put(pool, 0, 0.5, 0.5, 3, 0);
  put(pool, 1, 0.5 + m(20), 0.5, 3 * Math.cos(2 * Math.PI / 3), 3 * Math.sin(2 * Math.PI / 3));
  put(pool, 2, 0.2, 0.2, 3, 0); // parallel pair, far from the shear pair
  put(pool, 3, 0.2 + m(20), 0.2, 3, 0);
  for (let s = 0; s < 4; s++) senseProximity(pool, field, 0.1, sensor, { activeCount: 4, radius: 90 });
  assert.ok(pool.collide[0] > 0.4 && pool.collide[1] > 0.4,
    `shear triggers: ${pool.collide[0]}, ${pool.collide[1]}`);
  assert.equal(pool.collide[2], 0, 'parallel stays 0');
  assert.equal(pool.collide[3], 0, 'parallel stays 0');
});

test('wave contagion: hot particle bleeds ~0.6 of collide onto parallel neighbour', () => {
  const { pool, sensor, field } = setup(3);
  put(pool, 0, 0.5, 0.5, 3, 0);            // A: hot head-on with B
  put(pool, 1, 0.5 + m(60), 0.5, -3, 0);   // B: 60 m from A
  put(pool, 2, 0.5, 0.5 - m(70), 3, 0);    // C: 70 m from A (parallel), 92 m from B
  for (let s = 0; s < 5; s++) senseProximity(pool, field, 0.1, sensor, { activeCount: 3, radius: 90 });
  assert.ok(pool.collide[0] > 0.5, `A hot: ${pool.collide[0]}`);
  assert.ok(Math.abs(pool.collide[2] - pool.collide[0] * BLEED) < 1e-6,
    `C bled exactly BLEED of A: ${pool.collide[2]}`);
  assert.ok(pool.collide[2] >= 0.55 * pool.collide[0] && pool.collide[2] <= 0.65 * pool.collide[0],
    `C bleed fraction in 0.55-0.65: ${pool.collide[2] / pool.collide[0]}`);
  assert.ok(pool.collide[2] > 0.4, `C flared by wave: ${pool.collide[2]}`);
});

test('distant opposing particles and calm particles stay 0', () => {
  const { pool, sensor, field } = setup(4);
  put(pool, 0, 0.2, 0.2, 3, 0);
  put(pool, 1, 0.2 + m(200), 0.2, -3, 0); // 200 m apart: beyond the radius
  put(pool, 2, 0.7, 0.7, MIN_SPEED / 2, 0); // calm: below the speed floor
  put(pool, 3, 0.7 + m(10), 0.7, -MIN_SPEED / 2, 0);
  for (let s = 0; s < 4; s++) senseProximity(pool, field, 0.1, sensor, { activeCount: 4, radius: 90 });
  assert.equal(pool.collide[0], 0, 'distant pair stays 0');
  assert.equal(pool.collide[1], 0, 'distant pair stays 0');
  assert.equal(pool.collide[2], 0, 'calm pair stays 0');
  assert.equal(pool.collide[3], 0, 'calm pair stays 0');
});

test('cross-cell boundary: opposing particles straddling a hash edge trigger', () => {
  const { pool, sensor, field } = setup(2);
  const edge = 3 * 90 / SPAN; // exact cell boundary between cells 2 and 3
  put(pool, 0, edge, 0.5, -3, 0);          // cell 3, heading left into j
  put(pool, 1, edge - m(20), 0.5, 3, 0);   // cell 2, 20 m away, heading right
  for (let s = 0; s < 5; s++) senseProximity(pool, field, 0.1, sensor, { activeCount: 2, radius: 90 });
  assert.ok(pool.collide[0] > 0.5 && pool.collide[1] > 0.5,
    `boundary pair triggers: ${pool.collide[0]}, ${pool.collide[1]}`);
});

test('read-only guarantee: positions and velocities are never mutated', () => {
  const { pool, sensor, field } = setup(2);
  put(pool, 0, 0.5, 0.5, 3, 0);
  put(pool, 1, 0.5 + m(30), 0.5, -3, 0);
  const keys = ['x', 'y', 'prevX', 'prevY', 'speed'];
  const before = keys.map((k) => Float32Array.from(pool[k]));
  for (let s = 0; s < 4; s++) senseProximity(pool, field, 0.1, sensor, { activeCount: 2, radius: 90 });
  keys.forEach((k, n) => assert.deepEqual(pool[k], before[n], `${k} unchanged`));
});

test('density normalization: cell occupancy does not skew heat or saturate collide', () => {
  const a = setup(2);
  put(a.pool, 0, 0.5, 0.5, 3, 0);
  put(a.pool, 1, 0.5 + m(30), 0.5, -3, 0);
  const b = setup(4); // same pair plus two fillers stacked on A (occupancy 4)
  put(b.pool, 0, 0.5, 0.5, 3, 0);
  put(b.pool, 1, 0.5 + m(30), 0.5, -3, 0);
  put(b.pool, 2, 0.5, 0.5, 3, 0);
  put(b.pool, 3, 0.5, 0.5, 3, 0);
  for (let s = 0; s < 4; s++) {
    senseProximity(a.pool, a.field, 0.1, a.sensor, { activeCount: 2, radius: 90 });
    senseProximity(b.pool, b.field, 0.1, b.sensor, { activeCount: 4, radius: 90 });
  }
  const cellA = 3 * a.sensor._gw + 3, cellB = 3 * b.sensor._gw + 3;
  assert.ok(Math.abs(a.sensor.heat[cellA] - b.sensor.heat[cellB]) < 0.05,
    `heat parity: ${a.sensor.heat[cellA]} vs ${b.sensor.heat[cellB]}`);
  assert.ok(Math.abs(a.pool.collide[0] - b.pool.collide[0]) < 0.05, 'collide parity');
  assert.ok(b.pool.collide[0] > 0.9 && b.pool.collide[0] <= 1, 'no runaway saturation');
});

test('decaySpikes fades collide and part exponentially (tau 1.4 s)', () => {
  const pool = createParticlePool(1, 1);
  pool.collide[0] = 1; pool.part[0] = 1;
  decaySpikes(pool, 1, 1.4);
  assert.ok(Math.abs(pool.collide[0] - Math.exp(-1)) < 1e-6, `collide: ${pool.collide[0]}`);
  assert.ok(Math.abs(pool.part[0] - Math.exp(-1)) < 1e-6, `part: ${pool.part[0]}`);
});

test('proxRadius: 1.05 x mean spacing, clamped to [75, 650] m', () => {
  assert.equal(proxRadius(640, 640, 1), 650, 'wide sparse patch clamps to ceiling');
  assert.equal(proxRadius(640, 640, 100), 75, 'dense patch clamps to floor');
  const basin = proxRadius(21300, 15600, 900); // 1.05 * sqrt(369200) ~ 638
  assert.ok(basin > 600 && basin < 680, `expanded basin adaptive radius: ${basin}`);
  const mid = proxRadius(640, 640, 10); // 1.05 * sqrt(40960) ~ 212.5
  assert.ok(mid > 205 && mid < 220, `mid-range adaptive radius: ${mid}`);
});

test('adaptive radius recovers flares a fixed 90 m radius misses', () => {
  const { pool, sensor, field } = setup(2);
  put(pool, 0, 0.5, 0.5, 3, 0);
  put(pool, 1, 0.5 + m(120), 0.5, -3, 0); // 120 m apart
  for (let s = 0; s < 4; s++) senseProximity(pool, field, 0.1, sensor, { activeCount: 2, radius: 90 });
  assert.equal(pool.collide[0], 0, 'fixed 90 m misses the pair');
  const wide = createProximitySensor(2);
  for (let s = 0; s < 5; s++) senseProximity(pool, field, 0.1, wide, { activeCount: 2, radius: 130 });
  assert.ok(pool.collide[0] > 0.5, `adaptive 130 m flares: ${pool.collide[0]}`);
});

test('converging pairs feed collide only; diverging pairs feed part only', () => {
  const conv = setup(2);
  put(conv.pool, 0, 0.5, 0.5, 3, 0);
  put(conv.pool, 1, 0.5 + m(30), 0.5, -3, 0); // heading into i: separation shrinking
  for (let s = 0; s < 4; s++) senseProximity(conv.pool, conv.field, 0.1, conv.sensor, { activeCount: 2, radius: 90 });
  assert.ok(conv.pool.collide[0] > 0.5, `converging flares collide: ${conv.pool.collide[0]}`);
  assert.equal(conv.pool.part[0], 0, 'converging leaves part 0');

  const div = setup(2);
  put(div.pool, 0, 0.5, 0.5, -3, 0);
  put(div.pool, 1, 0.5 + m(30), 0.5, 3, 0); // heading apart: separation growing
  for (let s = 0; s < 4; s++) senseProximity(div.pool, div.field, 0.1, div.sensor, { activeCount: 2, radius: 90 });
  assert.ok(div.pool.part[0] > 0.5, `diverging flares part: ${div.pool.part[0]}`);
  assert.equal(div.pool.collide[0], 0, 'diverging leaves collide 0');
});

test('part channel mirrors wave contagion: hot part bleeds onto parallel neighbour', () => {
  const { pool, sensor, field } = setup(3);
  put(pool, 0, 0.5, 0.5, -3, 0);            // A: diverging head-on with B
  put(pool, 1, 0.5 + m(60), 0.5, 3, 0);     // B: 60 m from A
  put(pool, 2, 0.5, 0.5 - m(70), -3, 0);    // C: 70 m from A (parallel), 92 m from B
  for (let s = 0; s < 5; s++) senseProximity(pool, field, 0.1, sensor, { activeCount: 3, radius: 90 });
  assert.ok(pool.part[0] > 0.5, `A hot part: ${pool.part[0]}`);
  assert.ok(Math.abs(pool.part[2] - pool.part[0] * BLEED) < 1e-6,
    `C bled exactly BLEED of A: ${pool.part[2]}`);
  assert.ok(pool.part[2] > 0.4, `C flared by part wave: ${pool.part[2]}`);
});