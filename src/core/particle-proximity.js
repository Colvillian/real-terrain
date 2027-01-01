// src/core/particle-proximity.js — read-only proximity & trend sensor.
// No DOM, no MapLibre: pure math over the particle pool, fully Node-testable.
//
// senseProximity() finds opposing/shearing particle pairs within a physical
// radius using a reusable spatial hash (Int32Array head/next, cellSize =
// radius, 3x3 neighbourhood scan). It NEVER mutates positions or velocities —
// only pool.collide rises, gated by a density-normalised per-cell clash heat
// with a ~2.5 s half-life: isolated one-off crossings stay ember-level
// (0.0-0.05), sustained cell heat (2+ hits in the window) flares collide from
// 0.4 toward 1.0. A second pass bleeds 0.6 of a hot particle's collide onto
// nearby parallel neighbours (dot > 0.5) so real fronts light up as cohesive
// ribbons instead of isolated dots. decaySpikes() owns the per-frame
// collide/part exponential decay (tau 1.4 s) so particle-advect stays small.

export const PROX_RADIUS = 90;      // m: pair interaction radius
export const MIN_SPEED = 0.2;       // m/s: calm gate — 0 mph wind stays 0
export const HEAT_HALF_LIFE = 2.5;  // s: cell-heat e-fold half-life
export const SPIKE_DECAY = 1.4;     // s: collide/part e-folding decay
export const BLEED = 0.6;           // wave contagion fraction onto parallels
const EMBER_MAX = 0.05;             // cold-cell ember ceiling (never magenta)
const SUSTAIN_HITS = 2;             // hits in the cell window before full flare
const SUSTAIN_BASE = 0.4;           // collide floor once a cell is sustained
const HEAT_FULL = 0.8;              // occupancy-normalised heat for collide 1.0
const PARALLEL_DOT = 0.5;           // contagion needs dot > this
const HOT_COL = 0.4;                // collide above which a particle seeds waves
const LN2 = Math.LN2;

// Persistent sensor state: hash head/next sized for the active grid and
// particle count, per-cell occupancy/heat/hits, per-step clash weights and
// scratch accumulators. Allocated once, reused every frame — zero GC per step.
export function createProximitySensor(maxCount) {
  return {
    _max: maxCount,
    _gw: 0, _gh: 0, _cells: 0,
    head: new Int32Array(0),
    next: new Int32Array(maxCount),
    occ: new Int32Array(0),
    heat: new Float32Array(0),
    hits: new Float32Array(0),
    w: new Float32Array(maxCount),
    accH: new Float32Array(0),
    accN: new Float32Array(0),
  };
}

// (Re)size the grid arrays when the patch geometry changes. cellSize = radius
// in metres; the grid spans the patch in physical metres.
function ensureGrid(sensor, spanX, spanY, radius) {
  const gw = Math.max(1, Math.ceil(spanX / radius));
  const gh = Math.max(1, Math.ceil(spanY / radius));
  if (gw === sensor._gw && gh === sensor._gh) return;
  sensor._gw = gw; sensor._gh = gh; sensor._cells = gw * gh;
  sensor.head = new Int32Array(sensor._cells);
  sensor.occ = new Int32Array(sensor._cells);
  sensor.heat = new Float32Array(sensor._cells);
  sensor.hits = new Float32Array(sensor._cells);
  sensor.accH = new Float32Array(sensor._cells);
  sensor.accN = new Float32Array(sensor._cells);
}

// Per-frame collide/part exponential decay (tau = SPIKE_DECAY). Moved out of
// particle-advect.js so the advection loop stays under the 250-line cap.
export function decaySpikes(pool, active, dtSec) {
  const decay = Math.exp(-dtSec / SPIKE_DECAY);
  for (let i = 0; i < active; i++) {
    pool.collide[i] *= decay;
    pool.part[i] *= decay;
  }
}

// Read-only proximity & trend pass over the active particles. Positions and
// velocities are only read; pool.collide only rises. field supplies the patch
// geometry (width, height, metersPerPixel); opts: { activeCount, radius }.
export function senseProximity(pool, field, dtSec, sensor, opts = {}) {
  const { width, height, metersPerPixel: mpp } = field;
  const active = opts.activeCount == null
    ? (pool._active ?? pool.count)
    : Math.max(0, Math.min(pool.count, opts.activeCount | 0));
  const radius = opts.radius ?? PROX_RADIUS;
  const spanX = (width - 1) * mpp, spanY = (height - 1) * mpp;
  ensureGrid(sensor, spanX, spanY, radius);
  const { _gw: gw, _gh: gh, head, next, occ, heat, hits, w, accH, accN } = sensor;
  head.fill(-1); occ.fill(0); accH.fill(0); accN.fill(0);

  // Link every active particle into the hash.
  for (let i = 0; i < active; i++) {
    const cx = Math.min(gw - 1, Math.max(0, (pool.x[i] * spanX / radius) | 0));
    const cy = Math.min(gh - 1, Math.max(0, (pool.y[i] * spanY / radius) | 0));
    const c = cy * gw + cx;
    next[i] = head[c]; head[c] = i; occ[c]++;
  }

  // Pass 1 — opposing & shear pairs. Clash weight ramps from just past 90°
  // (dot < 0) to head-on (dot = -1). Each particle keeps its strongest pair;
  // the cell accumulates weight/occupancy so HUD density never skews heat.
  const r2 = radius * radius;
  for (let i = 0; i < active; i++) {
    w[i] = 0;
    if (pool.speed[i] <= MIN_SPEED) continue;
    const dix = (pool.x[i] - pool.prevX[i]) * spanX;
    const diy = (pool.y[i] - pool.prevY[i]) * spanY;
    const dl = Math.hypot(dix, diy);
    if (dl < 1e-9) continue;
    const cx = Math.min(gw - 1, Math.max(0, (pool.x[i] * spanX / radius) | 0));
    const cy = Math.min(gh - 1, Math.max(0, (pool.y[i] * spanY / radius) | 0));
    let best = 0;
    for (let gy = cy - 1; gy <= cy + 1; gy++) {
      if (gy < 0 || gy >= gh) continue;
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        if (gx < 0 || gx >= gw) continue;
        for (let j = head[gy * gw + gx]; j >= 0; j = next[j]) {
          if (j === i || pool.speed[j] <= MIN_SPEED) continue;
          const dx = (pool.x[i] - pool.x[j]) * spanX;
          const dy = (pool.y[i] - pool.y[j]) * spanY;
          if (dx * dx + dy * dy >= r2) continue;
          const djx = (pool.x[j] - pool.prevX[j]) * spanX;
          const djy = (pool.y[j] - pool.prevY[j]) * spanY;
          const jl = Math.hypot(djx, djy);
          if (jl < 1e-9) continue;
          const dot = (dix * djx + diy * djy) / (dl * jl);
          if (dot < 0 && -dot > best) best = -dot;
        }
      }
    }
    if (best > 0) {
      w[i] = best;
      const c = cy * gw + cx;
      accH[c] += best; accN[c] += 0.5; // a pair shares one hit
    }
  }

  // Decay the persistent cell heat/hits, then add this step's normalised
  // accumulation. Half-life decay keeps the window ~a few seconds long.
  const decay = Math.pow(0.5, dtSec / HEAT_HALF_LIFE);
  for (let c = 0; c < sensor._cells; c++) {
    heat[c] = heat[c] * decay + (occ[c] > 0 ? accH[c] / occ[c] : 0);
    hits[c] = hits[c] * decay + accN[c];
  }

  // Pass 2 — assign collide. Cold cells stay ember-level (0.0-0.05) so a lone
  // crossing never flashes magenta; sustained cells (2+ hits) flare from 0.4
  // toward 1.0 with heat. Zero-tail particles (fresh respawn) never flare.
  for (let i = 0; i < active; i++) {
    if (w[i] <= 0 || pool.trailCount[i] < 2) continue;
    const c = Math.min(gh - 1, Math.max(0, (pool.y[i] * spanY / radius) | 0)) * gw
      + Math.min(gw - 1, Math.max(0, (pool.x[i] * spanX / radius) | 0));
    const target = hits[c] >= SUSTAIN_HITS
      ? SUSTAIN_BASE + (1 - SUSTAIN_BASE) * Math.min(1, heat[c] / HEAT_FULL)
      : Math.min(EMBER_MAX, heat[c] * EMBER_MAX);
    if (target > pool.collide[i]) pool.collide[i] = target;
  }

  // Pass 3 — wider parallel wave contagion: hot colliding particles bleed
  // BLEED of their collide onto nearby parallel neighbours (dot > 0.5), so a
  // real front lights up as a cohesive ribbon instead of isolated dots.
  for (let i = 0; i < active; i++) {
    if (pool.collide[i] <= HOT_COL) continue;
    const dix = (pool.x[i] - pool.prevX[i]) * spanX;
    const diy = (pool.y[i] - pool.prevY[i]) * spanY;
    const dl = Math.hypot(dix, diy);
    if (dl < 1e-9) continue;
    const cx = Math.min(gw - 1, Math.max(0, (pool.x[i] * spanX / radius) | 0));
    const cy = Math.min(gh - 1, Math.max(0, (pool.y[i] * spanY / radius) | 0));
    const bleed = pool.collide[i] * BLEED;
    for (let gy = cy - 1; gy <= cy + 1; gy++) {
      if (gy < 0 || gy >= gh) continue;
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        if (gx < 0 || gx >= gw) continue;
        for (let j = head[gy * gw + gx]; j >= 0; j = next[j]) {
          if (j === i || pool.speed[j] <= MIN_SPEED) continue;
          const dx = (pool.x[i] - pool.x[j]) * spanX;
          const dy = (pool.y[i] - pool.y[j]) * spanY;
          if (dx * dx + dy * dy >= r2) continue;
          const djx = (pool.x[j] - pool.prevX[j]) * spanX;
          const djy = (pool.y[j] - pool.prevY[j]) * spanY;
          const jl = Math.hypot(djx, djy);
          if (jl < 1e-9) continue;
          if ((dix * djx + diy * djy) / (dl * jl) > PARALLEL_DOT
            && bleed > pool.collide[j]) pool.collide[j] = bleed;
        }
      }
    }
  }
}