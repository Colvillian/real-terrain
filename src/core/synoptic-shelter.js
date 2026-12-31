// src/core/synoptic-shelter.js — per-pixel synoptic exposure & shelter.
// Pure math only: no DOM, no MapLibre, no window. Node-testable. O(1)/pixel.
//
// Extracted from wind-field.js to keep the solver inside the 250-line
// budget. The shelter chain, in order: tangent-plane projection around
// spurs, landform-class shelter (ridge exposure, saddle Venturi, draw
// shelter), barrier-wake / steep-lee attenuation (stronger wins), windward
// stagnation, and the cold-pool hold-down damping. Every formula here is
// the night-flow contract in docs/night-flow-rules.md.

import { LANDFORM } from './landforms.js';
import { POOL_HOLD } from './cold-pool.js';

const DEG = Math.PI / 180;
const FOG_RSP = 0.25;          // valley-bottom rsp cutoff for draw shelter
const TANGENT_LO = 18;         // deg: tangent projection begins
const TANGENT_HI = 35;         // deg: tangent projection complete
const LEE_DOT = -0.35;         // leeward shelter threshold on dot(syn, uphill)
const LEE_MAX_CUT = 0.78;      // max synoptic attenuation on steep lee faces
const WAKE_CUT = 0.85;         // deep barrier wake keeps ~15% of the wind
const STAG_DOT = 0.55;         // windward stagnation threshold on dot(syn, uphill)
const STAG_SLOPE = 30;         // deg: stagnation needs a steep face to pile on
const STAG_CUT = 0.30;         // max damping on a head-on windward face

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// Mutates ctx.sx/sy/mag/dotUp for pixel i and returns mag. ctx carries the
// landform grids plus { drive, pool, windSpeedMs, synX, synY }. sx/sy start
// as the raw synoptic vector; ux/uy are the uphill unit vector (0,0 flat).
export function shelterSynoptic(i, ctx) {
  const { slopeDeg, aspectDeg, rsp, tpiBroad, classes } = ctx;
  let sx = ctx.synX, sy = ctx.synY;
  const a = aspectDeg[i];
  const ux = a >= 0 ? -Math.sin(a * DEG) : 0;
  const uy = a >= 0 ? Math.cos(a * DEG) : 0;
  ctx.ux = ux; ctx.uy = uy;

  if (slopeDeg[i] > TANGENT_LO) {
    // Project onto the slope tangent plane so flow wraps around spurs.
    const tanS = Math.tan(slopeDeg[i] * DEG);
    const nx = -ux * tanS, ny = uy * tanS;
    const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
    const dot = (sx * nx + (-sy) * ny) * inv; // wind is horizontal
    const t = clamp01((slopeDeg[i] - TANGENT_LO) / (TANGENT_HI - TANGENT_LO));
    const veT = sx - dot * nx * inv, vnT = -sy - dot * ny * inv; // tangent
    sx += (veT - sx) * t;
    sy += (-vnT - sy) * t;             // back to grid (south-positive)
  }
  let mag = ctx.windSpeedMs;
  const cls = classes[i];
  if (cls === LANDFORM.RIDGE) {
    // Daytime crests retain ~100% of the free-stream (the tpi term only
    // nudges sharp crests above ambient). Night keeps its contractual
    // 1.05 + 0.15·tpi boost; dayK rides the drive sign across twilight.
    const t = clamp01(tpiBroad[i] / 20);
    const dayK = clamp01(ctx.drive * 3);
    mag *= 1.05 + 0.15 * t - (0.05 + 0.07 * t) * dayK;
  } else if (cls === LANDFORM.SADDLE) {
    // Venturi: wind aligned with the saddle axis accelerates through.
    // Flat saddle centers have no axis (aspect -1) — no boost there.
    if (a >= 0) {
      const align = Math.abs(sx * Math.sin(a * DEG) - sy * Math.cos(a * DEG));
      mag *= 1.05 + 0.20 * align * align;
    }
  } else if (cls === LANDFORM.DRAW) {
    // Synoptic shelter: the deepest valley floors (rsp -> 0) get the most
    // shelter; upper gullies keep more of the prevailing wind. The drainage
    // damping term is strictly 0 during daytime (drive >= 0), so a sunlit
    // draw never gains extra wind from -drive.
    mag *= Math.max(0, 0.25 + 0.20 * clamp01(rsp[i] / FOG_RSP)
      - 0.25 * clamp01(-ctx.drive));
  }
  // Ground boundary layer: w.windSpeedMs is ridgetop free-stream; off the
  // crest the ground feels a roughness slice of it — exposed crests ~100%,
  // mid-slopes ~79%, lower slopes ~62% — applied before lee/wake blocking.
  if (cls !== LANDFORM.RIDGE && cls !== LANDFORM.SADDLE) {
    mag *= 0.58 + 0.42 * clamp01(rsp[i]);
  }
  // Barrier wake (wind-shadow.js) and lee shelter overlap on steep faces
  // turned away from the wind; the stronger attenuation wins rather than
  // stacking (a product would double-count). The RIDGE crest band is exempt:
  // the crest IS the barrier and pokes above its own wake, so exposed crests
  // keep full speed while everything below it feels the shadow.
  const ws = cls === LANDFORM.RIDGE ? 0 : (ctx.windShadow ? ctx.windShadow[i] : 0);
  const dotUp = sx * ux + sy * uy;
  let cut = WAKE_CUT * ws;
  if (dotUp < LEE_DOT) cut = Math.max(cut, LEE_MAX_CUT * clamp01((-dotUp - 0.35) / 0.65));
  if (cut > 0) mag *= 1 - cut;
  // Windward stagnation: a steep face turned head-on into the wind slows
  // the air that piles against it.
  if (dotUp > STAG_DOT && slopeDeg[i] > STAG_SLOPE) {
    const head = clamp01((dotUp - STAG_DOT) / (1 - STAG_DOT));
    const face = clamp01((slopeDeg[i] - STAG_SLOPE) / 20);
    mag *= 1 - STAG_CUT * head * face;
  }
  // Pooled bottoms hold the synoptic wind down: while the pool is deep the
  // cold air is too dense for a light breeze to lift it.
  if (ctx.drive < 0) mag *= 1 - POOL_HOLD * ctx.pool[i];

  ctx.sx = sx; ctx.sy = sy; ctx.mag = mag; ctx.dotUp = dotUp;
  return mag;
}