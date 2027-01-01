// src/core/particle-proximity.js — read-only proximity & trend sensor.
// No DOM, no MapLibre: pure math over the particle pool, fully Node-testable.
//
// senseProximity() finds opposing/shearing particle pairs within a physical
// radius using a reusable spatial hash (Int32Array head/next, cellSize =
// radius, 3x3 neighbourhood scan). It NEVER mutates positions or velocities —
// only pool.collide / pool.part rise. The radius is spacing-adaptive:
// clamp(1.05 * sqrt(patchArea / activeCount), 75, 650) metres, so the expected
// neighbour count — and the flare rate — holds constant as the patch grows or
// the density slider moves (~640 m on the expanded 21 km basin at 900, about
// pi*1.05^2 ~ 3.5 neighbours per particle at any density).
//
// Pass 1 splits every opposing pair (heading dot < 0) by radial motion:
// converging pairs ((rj - ri)·(vj - vi) < 0, separation shrinking) feed the
// pink collide channel; diverging pairs feed the cyan part channel. Each
// channel keeps its own density-normalised cell heat (e-fold half-life 2.5 s)
// with a 0.05 ember ceiling for isolated hits and a 0.4 floor once a cell
// sustains 2+ hits, then bleeds 0.6 of a hot particle's value onto nearby
// parallel neighbours (dot > 0.5) so fronts light up as cohesive ribbons
// instead of isolated dots. Zero-tail particles (fresh respawn) never flare.
// decaySpikes() owns the per-frame collide/part exponential decay (tau 1.4 s).

export const PROX_RADIUS = 90;       // m: fallback when geometry is unknown
export const PROX_RADIUS_MIN = 75;   // m: adaptive clamp floor
export const PROX_RADIUS_MAX = 650;  // m: adaptive clamp ceiling
export const MIN_SPEED = 0.2;        // m/s: calm gate — 0 mph wind stays 0
export const HEAT_HALF_LIFE = 2.5;   // s: cell-heat e-fold half-life
export const SPIKE_DECAY = 1.4;      // s: collide/part e-folding decay
export const BLEED = 0.6;            // wave contagion fraction onto parallels
const EMBER_MAX = 0.05;              // cold-cell ember ceiling (never magenta)
const SUSTAIN_HITS = 2;              // hits in the cell window before full flare
const SUSTAIN_BASE = 0.4;            // collide floor once a cell is sustained
const HEAT_FULL = 0.8;               // occupancy-normalised heat for flare 1.0
const PARALLEL_DOT = 0.5;            // contagion needs dot > this
const HOT_COL = 0.4;                 // value above which a particle seeds waves

// Spacing-adaptive radius: mean particle spacing is sqrt(area/count); 1.05 of
// that keeps the expected neighbour count (and so the flare rate) constant as
// the patch grows or the density slider moves.
export function proxRadius(spanX, spanY, count) {
  const area = spanX * spanY;
  if (!(area > 0) || !(count > 0)) return PROX_RADIUS;
  const r = 1.05 * Math.sqrt(area / count);
  return r < PROX_RADIUS_MIN ? PROX_RADIUS_MIN : r > PROX_RADIUS_MAX ? PROX_RADIUS_MAX : r;
}

// Persistent sensor state: hash head/next sized for the active grid and
// particle count, per-cell occupancy/heat/hits for BOTH channels, per-step
// clash weights and scratch accumulators. Allocated once, reused every frame
// — zero GC per step.
export function createProximitySensor(maxCount) {
  return {
    _max: maxCount,
    _gw: 0, _gh: 0, _cells: 0,
    head: new Int32Array(0),
    next: new Int32Array(maxCount),
    occ: new Int32Array(0),
    heat: new Float32Array(0),
    hits: new Float32Array(0),
    heatP: new Float32Array(0),
    hitsP: new Float32Array(0),
    w: new Float32Array(maxCount),
    wp: new Float32Array(maxCount),
    accH: new Float32Array(0),
    accN: new Float32Array(0),
    accHp: new Float32Array(0),
    accNp: new Float32Array(0),
  };
}

// (Re)size the grid arrays when the patch geometry or radius changes.
// cellSize = radius in metres; the grid spans the patch in physical metres.
function ensureGrid(sensor, spanX, spanY, radius) {
  const gw = Math.max(1, Math.ceil(spanX / radius));
  const gh = Math.max(1, Math.ceil(spanY / radius));
  if (gw === sensor._gw && gh === sensor._gh) return;
  sensor._gw = gw; sensor._gh = gh; sensor._cells = gw * gh;
  sensor.head = new Int32Array(sensor._cells);
  sensor.occ = new Int32Array(sensor._cells);
  sensor.heat = new Float32Array(sensor._cells);
  sensor.hits = new Float32Array(sensor._cells);
  sensor.heatP = new Float32Array(sensor._cells);
  sensor.hitsP = new Float32Array(sensor._cells);
  sensor.accH = new Float32Array(sensor._cells);
  sensor.accN = new Float32Array(sensor._cells);
  sensor.accHp = new Float32Array(sensor._cells);
  sensor.accNp = new Float32Array(sensor._cells);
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
// velocities are only read; pool.collide / pool.part only rise. field supplies
// the patch geometry (width, height, metersPerPixel); opts: { activeCount,
// radius, shadeBoost } — radius defaults to the spacing-adaptive proxRadius(),
// shadeBoost eases the calm gate when the UI knob is on (field.shadeBoost too).
export function senseProximity(pool, field, dtSec, sensor, opts = {}) {
  const { width, height, metersPerPixel: mpp } = field;
  const active = opts.activeCount == null
    ? (pool._active ?? pool.count)
    : Math.max(0, Math.min(pool.count, opts.activeCount | 0));
  const spanX = (width - 1) * mpp, spanY = (height - 1) * mpp;
  const radius = opts.radius ?? proxRadius(spanX, spanY, active);
  // shadeBoost knob (field.shadeBoost from the wind field, opts override for
  // tests): ease the calm gate so slower shaded-edge particles still register
  // flares against sunlit neighbours. Default 1 -> MIN_SPEED exactly.
  const boost = opts.shadeBoost ?? field.shadeBoost ?? 1;
  const minSpeed = boost > 1 ? MIN_SPEED / Math.min(boost, 2.5) : MIN_SPEED;
  ensureGrid(sensor, spanX, spanY, radius);
  const { _gw: gw, _gh: gh, head, next, occ, heat, hits, heatP, hitsP,
    w, wp, accH, accN, accHp, accNp } = sensor;
  head.fill(-1); occ.fill(0); accH.fill(0); accN.fill(0);
  accHp.fill(0); accNp.fill(0);

  // Link every active particle into the hash.
  for (let i = 0; i < active; i++) {
    const cx = Math.min(gw - 1, Math.max(0, (pool.x[i] * spanX / radius) | 0));
    const cy = Math.min(gh - 1, Math.max(0, (pool.y[i] * spanY / radius) | 0));
    const c = cy * gw + cx;
    next[i] = head[c]; head[c] = i; occ[c]++;
  }

  // Pass 1 — opposing & shear pairs, split by radial motion. Converging pairs
  // (separation shrinking: (rj-ri)·(vj-vi) < 0) feed collide; diverging pairs
  // feed part. Each particle keeps its strongest pair per channel; the cell
  // accumulates weight/occupancy so HUD density never skews heat.
  const r2 = radius * radius;
  for (let i = 0; i < active; i++) {
    w[i] = 0; wp[i] = 0;
    if (pool.speed[i] <= minSpeed) continue;
    const dix = (pool.x[i] - pool.prevX[i]) * spanX;
    const diy = (pool.y[i] - pool.prevY[i]) * spanY;
    const dl = Math.hypot(dix, diy);
    if (dl < 1e-9) continue;
    const cx = Math.min(gw - 1, Math.max(0, (pool.x[i] * spanX / radius) | 0));
    const cy = Math.min(gh - 1, Math.max(0, (pool.y[i] * spanY / radius) | 0));
    let best = 0, bestP = 0;
    for (let gy = cy - 1; gy <= cy + 1; gy++) {
      if (gy < 0 || gy >= gh) continue;
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        if (gx < 0 || gx >= gw) continue;
        for (let j = head[gy * gw + gx]; j >= 0; j = next[j]) {
          if (j === i || pool.speed[j] <= minSpeed) continue;
          const dx = (pool.x[i] - pool.x[j]) * spanX;
          const dy = (pool.y[i] - pool.y[j]) * spanY;
          if (dx * dx + dy * dy >= r2) continue;
          const djx = (pool.x[j] - pool.prevX[j]) * spanX;
          const djy = (pool.y[j] - pool.prevY[j]) * spanY;
          const jl = Math.hypot(djx, djy);
          if (jl < 1e-9) continue;
          const dot = (dix * djx + diy * djy) / (dl * jl);
          if (dot >= 0) continue; // parallel or wider: neither channel
          // Radial relative velocity along the i->j line: < 0 converging,
          // > 0 diverging. Normalised by the leg lengths for a scale-free ramp.
          const rad = (-dx * (djx - dix) - dy * (djy - diy)) / (dl * jl);
          const opp = -dot;
          if (rad < 0) { if (opp > best) best = opp; }
          else if (rad > 0) { if (opp > bestP) bestP = opp; }
        }
      }
    }
    const c = cy * gw + cx;
    if (best > 0) { w[i] = best; accH[c] += best; accN[c] += 0.5; }
    if (bestP > 0) { wp[i] = bestP; accHp[c] += bestP; accNp[c] += 0.5; }
  }

  // Decay both channels' heat/hits, then add this step's occupancy-normalised
  // accumulation. Half-life decay keeps the window ~a few seconds long.
  const decay = Math.pow(0.5, dtSec / HEAT_HALF_LIFE);
  for (let c = 0; c < sensor._cells; c++) {
    heat[c] = heat[c] * decay + (occ[c] > 0 ? accH[c] / occ[c] : 0);
    hits[c] = hits[c] * decay + accN[c];
    heatP[c] = heatP[c] * decay + (occ[c] > 0 ? accHp[c] / occ[c] : 0);
    hitsP[c] = hitsP[c] * decay + accNp[c];
  }

  // Pass 2 — assign collide (converging) and part (diverging). Cold cells stay
  // ember-level (0.0-0.05) so a lone crossing never flashes; sustained cells
  // (2+ hits) flare from 0.4 toward 1.0 with heat. Zero-tail particles (fresh
  // respawn) never flare either channel.
  for (let i = 0; i < active; i++) {
    if (pool.trailCount[i] < 2) continue;
    const c = Math.min(gh - 1, Math.max(0, (pool.y[i] * spanY / radius) | 0)) * gw
      + Math.min(gw - 1, Math.max(0, (pool.x[i] * spanX / radius) | 0));
    if (w[i] > 0) {
      const target = hits[c] >= SUSTAIN_HITS
        ? SUSTAIN_BASE + (1 - SUSTAIN_BASE) * Math.min(1, heat[c] / HEAT_FULL)
        : Math.min(EMBER_MAX, heat[c] * EMBER_MAX);
      if (target > pool.collide[i]) pool.collide[i] = target;
    }
    if (wp[i] > 0) {
      const target = hitsP[c] >= SUSTAIN_HITS
        ? SUSTAIN_BASE + (1 - SUSTAIN_BASE) * Math.min(1, heatP[c] / HEAT_FULL)
        : Math.min(EMBER_MAX, heatP[c] * EMBER_MAX);
      if (target > pool.part[i]) pool.part[i] = target;
    }
  }

  // Pass 3 — wider parallel wave contagion, both channels: hot particles bleed
  // BLEED of their value onto nearby parallel neighbours (dot > 0.5), so a real
  // front lights up as a cohesive ribbon instead of isolated dots.
  bleedWaves(pool, active, spanX, spanY, radius, gw, gh, head, next, pool.collide, minSpeed);
  bleedWaves(pool, active, spanX, spanY, radius, gw, gh, head, next, pool.part, minSpeed);
}

// One contagion pass over a channel array (pool.collide or pool.part): a hot
// particle (value > HOT_COL) seeds waves onto parallel neighbours within the
// hash radius. Raise-only; read-only over positions and velocities.
function bleedWaves(pool, active, spanX, spanY, radius, gw, gh, head, next, src, minSpeed) {
  const r2 = radius * radius;
  for (let i = 0; i < active; i++) {
    if (src[i] <= HOT_COL) continue;
    const dix = (pool.x[i] - pool.prevX[i]) * spanX;
    const diy = (pool.y[i] - pool.prevY[i]) * spanY;
    const dl = Math.hypot(dix, diy);
    if (dl < 1e-9) continue;
    const cx = Math.min(gw - 1, Math.max(0, (pool.x[i] * spanX / radius) | 0));
    const cy = Math.min(gh - 1, Math.max(0, (pool.y[i] * spanY / radius) | 0));
    const bleed = src[i] * BLEED;
    for (let gy = cy - 1; gy <= cy + 1; gy++) {
      if (gy < 0 || gy >= gh) continue;
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        if (gx < 0 || gx >= gw) continue;
        for (let j = head[gy * gw + gx]; j >= 0; j = next[j]) {
          if (j === i || pool.speed[j] <= minSpeed) continue;
          const dx = (pool.x[i] - pool.x[j]) * spanX;
          const dy = (pool.y[i] - pool.y[j]) * spanY;
          if (dx * dx + dy * dy >= r2) continue;
          const djx = (pool.x[j] - pool.prevX[j]) * spanX;
          const djy = (pool.y[j] - pool.prevY[j]) * spanY;
          const jl = Math.hypot(djx, djy);
          if (jl < 1e-9) continue;
          if ((dix * djx + diy * djy) / (dl * jl) > PARALLEL_DOT
            && bleed > src[j]) src[j] = bleed;
        }
      }
    }
  }
}

