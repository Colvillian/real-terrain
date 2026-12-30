# Night-flow rules — the physics and tuned constants of the night wind

Design notes for `src/core/wind-field.js`, `src/core/cold-pool.js`, and the
thermal plugin. Every rule here was decided against the real scene
(Terrarium z12, bounds west −118.42 / south 48.62 / east −118.32 / north
48.69, stitched at 512 px) and is regression-tested. Read this before
touching the wind solver; the numbers below are the contract.

## 1. Coordinate and wind conventions
- Grid row 0 is **north**; `vy` is **south-positive**.
- `windFromDeg` is the direction the wind blows **FROM** (met convention).
  The synoptic vector is `[-sin(from), +cos(from)]` in grid space:
  270° blows east (+vx), 0° blows south (+vy). Tested in
  `wind-field.test.js` ("met convention").
- Thermal drive sign: positive = anabatic (upslope, warm), negative =
  katabatic (downslope, cold). Night drainage is negative drive.

## 2. Drainage owns gentle slopes at night
- Night drainage slope factor is `THERMAL_COUPLING.floor (0.25) + slopeSin`:
  cold air drains off **shallow** facets too, not just steep ones. Daytime
  anabatic flow is untouched by this floor.
- Consequence (measured, 3 mph prevailing wind at 20:00): the wind must NOT
  lift the whole windward side. Before the floor fix the windward side was
  27% upslope; after, 11–12% up / 87–88% down. Draw-seed particles climb
  ≤ 1 m over a 60 s sim at 3 mph.

## 3. Channelization in draws
- Draw pixels blend their drainage direction toward the **smoothed**
  gradient (radius `DRAW_RADIUS_M = 120 m`, weight `DRAW_BLEND = 0.7`), so
  cold air runs down the canyon axis instead of straight down the steepest
  local facet. Side-slope feeders join the axis.

## 4. Ridge shelter (lee side)
- Synoptic wind is attenuated on steep lee faces: threshold
  `LEE_DOT = -0.35` on dot(synoptic, uphill), max cut `LEE_MAX_CUT = 0.6`.
- Ridge exposure beats draw shelter: crests keep full synoptic speed,
  bottoms lose it.

## 5. Swirl only where wind crosses a barrier head-on
- Swirl is the divergence-free curl of a band-passed potential
  ψ = fine(60 m) − broad(120 m) boxMean (`SWIRL_RADIUS_M = 60`).
- Gate: only shed where the wind has a head-on component across the uphill
  axis, `SWIRL_MIN_CROSS = 0.05`.
- Shed rate `min(SWIRL_MAX, SWIRL_K · mag · cross)` with
  `SWIRL_K = 0.40`, `SWIRL_MAX = 1.2 m/s` cap, potential-gradient gain
  `SWIRL_GAIN = 14`. Flat ground stays smooth (curl ≈ 0 there).
- Measured on the real scene at 20:00/9 mph: barrier curl mean 0.0081 /
  max 0.0662 1/s; draw flow alignment with the canyon axis 90%.

## 6. The cold pool is stateful (`src/core/cold-pool.js`)
The steady-state field cannot express the dusk transient: wind pulls cold
air out of the bottom **briefly**, then the denser pool re-holds it down.
- Per-pixel pool depth 0..1, cached per patch, keyed by
  `width x height @ mpp @ elevation[0],elevation[mid],elevation[n-1]`
  (different patches never share a pool). `resetColdPool()` clears it.
- **Seeding**: on first sight of a patch, each draining pixel starts at its
  **enclosure** — how far below the 150 m-smoothed surroundings it sits,
  `min(1, (relief − elev) · supplyGain/30)` with `supplyGain = 30`. Open
  ground and sunlit pixels start empty; the valley floor starts full.
- **Erosion**: synoptic shear erodes toward a local equilibrium
  `eq = eqFloor + (1 − eqFloor)(1 − min(1, −drive))`, `eqFloor = 0.35`, at
  rate `min(1, windMs / erodeMs)`, `erodeMs = 4.0`.
- **Rebuild**: in calm (`windMs < rebuildMs = 1.2`) the pool rebuilds toward
  its enclosure depth (the surrounding slopes feed it), rate
  `min(1, (rebuildMs − windMs)/rebuildMs · 2)`.
- **Sunlit pixels** (drive ≥ 0) reset to 0 every step — the pool has lifted.
- **Application in `computeWindField`** (only when drive < 0):
  - draw drainage tv and channelization k multiplied by `pool[i]`;
  - synoptic magnitude damped `mag *= 1 − POOL_HOLD · pool[i]`,
    `POOL_HOLD = 0.55`, after lee shelter, before swirl.
  - Open-slope katabatics drain **freely** — the pool only modulates draws
    and the valley floor (steep-slope drainage test depends on this).
- **dt**: `env.dtSec` when supplied (≥ 0; 0 = don't step), else wall-clock
  delta since the last solve, clamped 0..0.5 s.
- Measured transient at 20:00/9 mph: fresh pool drains the bottom at
  0.48 m/s → shear erodes to 0.30 in ~2.5 s → calm rebuilds to 0.55 →
  wind returns, the lift repeats. That is the entrainment phase, by design.

## 7. The physical rule the whole night flow serves
**At night the wind does not reach the canyon bottoms when ridges stand on
top.** Measured at 20:00/9 mph/165°:
- ridge crests 4.07 m/s, along-wind alignment 0.97;
- open slopes 2.74 m/s, alignment 0.90;
- draw bottoms 0.52 m/s, alignment −0.02 (that motion is drainage, not the
  prevailing wind);
- 51% of draw bottoms sit in the ridge lee (higher ground windward within
  400 m).
The shallow stable nocturnal layer rides over the crests; the pooled
stratification suppresses vertical mixing. The wind touches the bottom only
in the brief entrainment transient (§6) and where a draw axis channels it
(§3). Any change that makes bottoms "windy" at night breaks this rule.

## 8. Regression reference numbers (20:00, clear, from 165°)
- 3 mph: 11–12% up / 87–88% down; draw seeds never climb.
- 9 mph: 31% up / 68% down; open-slope particles may climb (2% > 100 m).
- Draw flow alignment 90%; barrier curl mean 0.0081 / max 0.0662 1/s.
- Calm (0 mph): 0% up / 99% down — drainage owns everything.
- `node --test src` must be 107/107 before pushing.

## 9. Determinism rules for tests
The pool is stateful, so any test that compares two fields exactly must
`resetColdPool()` before **each** call and pass `dtSec: 0` (wall-clock dt
differs between runs). The thermal plugin threads `dtSec` through to
`computeWindField` for exactly this reason.

## 10. Scene reproduction recipe
Terrarium z12 tiles over the bounds above, stitched at 512; date
2026-10-15 20:00 local; weather `{ windSpeedMs: mph·0.44704, windFromDeg:
165, cloudCover: 0 }`. Diag scripts live in `tools/diag/`:
`diag-3mph.mjs` (draw/open traces + field stats), `diag-transient.mjs`
(the lift→re-hold cycle), `diag-bottom-wind.mjs` (ridge-vs-bottom wind and
lee fraction). Run with `node tools/diag/<script>.mjs`; each resets the
cold pool between solves so numbers are reproducible.
