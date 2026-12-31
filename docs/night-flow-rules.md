# Night-flow rules — the physics and tuned constants of the night wind

Design notes for `src/core/wind-field.js`, `src/core/cold-pool.js`,
`src/core/drainage-field.js`, `src/core/synoptic-shelter.js`,
`src/core/barrier-swirl.js`, and the thermal plugin. Every rule here was
decided against the real scene (Terrarium z12, bounds west −118.42 / south
48.62 / east −118.32 / north 48.69, stitched at 512 px) and is
regression-tested. Read this before touching the wind solver; the numbers
below are the contract.

## 1. Coordinate and wind conventions
- Grid row 0 is **north**; `vy` is **south-positive**.
- `windFromDeg` is the direction the wind blows **FROM** (met convention).
  The synoptic vector is `[-sin(from), +cos(from)]` in grid space:
  270° blows east (+vx), 0° blows south (+vy). Tested in
  `wind-field.test.js` ("met convention").
- Thermal drive sign: positive = anabatic (upslope, warm), negative =
  katabatic (downslope, cold). Night drainage is negative drive.

## 2. Drainage owns gentle slopes at night
- Night drainage slope factor is `floorRamp + slopeSin` with
  `floorRamp = 0.25 · clamp01(slopeDeg / 3)`: cold air drains off shallow
  facets too, ramped smoothly over 0..3° — a 0.2° plain stays calm, a 3°+
  facet keeps full protection against light breezes. Daytime anabatic flow
  is untouched by this floor.
- Consequence (measured, 3 mph prevailing wind at 20:00): the wind must NOT
  lift the whole windward side. Before the floor fix the windward side was
  27% upslope; after, 11% up / 88% down (with the §4 boundary-layer slice).
  Draw-seed particles climb ≤ 2 m over a 60 s sim at 3 mph (median 0).

## 3. Continuous curved drainage (`src/core/drainage-field.js`)
The old binary `LANDFORM.DRAW` channelization boundary is **gone**. One
WeakMap-cached field per TerrainPatch drives every night pixel:
- `valleyWeight[i]` — smoothstep of the ~200 m-smoothed **true** enclosure
  (`clamp01((relief − elev)/28)`): ~0 on ridge crests, ramping 0.2..0.7
  across mid-to-lower finger flanks, approaching 1 in draws and valley
  bottoms (0.68 measured on the synthetic V-canyon floor).
- `axisX/axisY` — unit downhill of the ~300 m-smoothed DEM (`zBroad`): the
  macro canyon axis, so creeks keep flowing down-valley across flat benches
  and side spurs.
- `pullX/pullY` — unit inward vector along +∇(enclosureSmooth), the
  "magnetic" trough pull that bends air off side fingers in J-curves.
  Faded to 0 where the gradient is small (`pullRef = 0.003` 1/m): crests
  and the creek centerline never jitter.
- `blendNightDrainage(localDown, idx, field)` mixes local downslope +
  `0.30 · sin(π · valleyWeight)` trough pull + canyon axis ramping to
  `axisMax = 0.85` weighted by valleyWeight and modulated by the cold pool
  (`0.35 + 0.65 · pool`). Returns a unit vector; `[0, 0]` on flat ground
  with no drainage weight. Daytime never touches this field.
- Solver magnitude: `(floorRamp + slopeSin + 0.35 · dw · pool) · (−drive) ·
  katMs · thermScale · hold`, `hold = 1 − dw · DRAIN_HOLD · (1 − pool)`,
  `DRAIN_HOLD = 0.85`. No 3× cliff at any class boundary; quiet bottoms run
  a cohesive creek. Measured on the synthetic V-canyon: floor 0.70 m/s due
  east, centerline speed step 0.001 m/s/pixel, flank curves continuous.

## 4. Ridge shelter (lee side) — `src/core/synoptic-shelter.js`
Shelter chain, in order: tangent-plane projection around spurs (18..35°),
landform-class shelter, ground boundary-layer slice, barrier-wake /
steep-lee attenuation (stronger wins), windward stagnation, cold-pool
hold-down.
- Ridge: `mag *= 1.05 + 0.15 · clamp01(tpiBroad/20)`.
- Saddle Venturi: `mag *= 1.05 + 0.20 · align²` only where the saddle has
  an axis (`aspect ≥ 0`) — flat saddle centers get no boost.
- Draw shelter: `mag *= max(0, 0.25 + 0.20 · clamp01(rsp / 0.25) −
  0.25 · clamp01(−drive))` — the **deepest** valley floors (rsp → 0) get
  the most shelter, upper gullies keep more of the prevailing wind. The
  −drive term is strictly 0 in daytime, so a sunlit draw never gains extra
  wind.
- Ground boundary layer: `w.windSpeedMs` is the ridgetop / free-stream
  ambient wind; everywhere outside RIDGE / SADDLE the ground feels a
  roughness slice `mag *= 0.58 + 0.42 · clamp01(rsp)` — exposed crests
  ~100%, mid-slopes ~79%, lower slopes ~62% — applied before the
  lee / wake blocking below.
- Barrier wake (`src/core/wind-shadow.js`): a per-pixel upwind raymarch
  (out to 800 m, progressive 1→2→4 px stepping) tracks the peak horizon
  tangent `tanMax`; smoothstep over `tanMax` 0.06→0.28 (~3.5°–16°) gives
  `windShadow ∈ [0,1]`. Deep wake attenuates to ~15% of the wind
  (`WAKE_CUT = 0.85`). The RIDGE crest band is **exempt** — the crest IS the
  barrier and pokes above its own wake, so exposed crests keep full speed
  while everything below it feels the shadow. Cached per
  `(patch, rounded windFromDeg)`.
- Lee: threshold `LEE_DOT = −0.35` on dot(synoptic, uphill), max cut
  `LEE_MAX_CUT = 0.78`. The wake and the lee cut **overlap** on steep faces
  turned away from the wind; the stronger attenuation wins (`max`), never a
  product (a product would double-count). Ridge exposure beats draw shelter.
- Windward stagnation: a face turned head-on into the wind (`dotUp > 0.55`)
  and steep (`slope > 30°`) slows the air that piles against it,
  `mag *= 1 − 0.30 · head · face`.
- Pool hold-down: `mag *= 1 − POOL_HOLD · pool`, `POOL_HOLD = 0.55`, only
  when drive < 0.

## 5. Swirl only where wind crosses a barrier head-on — `src/core/barrier-swirl.js`
- Swirl is the divergence-free curl of a band-passed potential
  ψ = fine(60 m) − broad(120 m) boxMean. Flat ground (zero gradient) sheds
  nothing.
- Gate: head-on fraction `cross = |dot(syn, uphill)| / |syn|` must exceed
  `minCross = 0.05`.
- Leeward bias: `leeW = clamp01((0.20 − dotUp) / 0.55)` — full shed on
  faces turned away from the wind, zero on windward noses (dotUp ≥ 0.20).
  A crest sheds downwind, not identically on both sides.
- Shed rate `min(1.2, 0.45 · windSpeedMs, 0.40 · mag · cross · leeW)` m/s
  cap — the shed never exceeds 45% of the free wind, so light air sheds
  light eddies and calm air sheds nothing.
- Handedness is wind-direction-aware: `hand = sign(sx·dpx + sy·dpy)` across
  the potential gradient, so reversing the wind 180° reverses the eddy
  rotation. Potential-gradient gain `gain = 14`.
- Measured on the real scene at 20:00/9 mph: barrier curl mean 0.010 /
  max 0.116 1/s (finite-difference curl over ridge pixels, per meter);
  deep draw bottoms (valleyWeight ≥ 0.3) ride the canyon axis at 0.86
  alignment, upper gullies follow their local slope.

## 6. The cold pool is stateful (`src/core/cold-pool.js`)
The steady-state field cannot express the dusk transient: wind pulls cold
air out of the bottom **briefly**, then the denser pool re-holds it down.
- Per-pixel pool depth 0..1, cached per patch, keyed by
  `width x height @ mpp @ elevation[0],elevation[mid],elevation[n-1]`
  (different patches never share a pool). `resetColdPool()` clears it. The
  enclosure **supply** is computed once and cached with the pool.
- **Seeding**: on first sight of a patch, each draining pixel starts at its
  **enclosure** — true normalized depth `clamp01((relief − elev) /
  supplyGain)` with `supplyGain = 28` (a 2 m dip stays shallow, 2/28 ≈
  0.07; deep draws approach 1.0 smoothly, no binary clipping). Open ground
  and sunlit pixels start empty.
- **Erosion**: synoptic shear erodes toward a local equilibrium bounded by
  the supply, `eq = supply · (0.15 + 0.35 · min(1, −drive))`, at rate
  `min(1, windMs / erodeMs)`, `erodeMs = 4.0`, and **only while
  pool > eq**. Stronger radiative cooling (larger −drive) raises the
  equilibrium: a clear night resists shear better than an overcast one
  (measured eq 0.110 clear vs 0.057 overcast). Supply 0 means eq 0: shear
  can only reduce an existing pool, never invent one on a crest.
- **Rebuild**: in calm (`windMs < rebuildMs = 1.2`) the pool rebuilds toward
  its enclosure depth, rate `min(1, (rebuildMs − windMs)/rebuildMs · 2)`.
- **Sunlit pixels** (drive ≥ 0) reset to 0 every step — the pool has lifted.
- **Application in `computeWindField`** (only when drive < 0):
  - drainage magnitude carries the `0.35 · dw · pool` floor term and the
    `hold` damping (§3);
  - synoptic magnitude damped `mag *= 1 − POOL_HOLD · pool[i]`, after lee
    shelter, before swirl.
  - Open-slope katabatics drain **freely** — the pool only modulates draws
    and the valley floor (steep-slope drainage test depends on this).
- **dt**: `env.dtSec` when supplied (≥ 0; 0 = don't step), else wall-clock
  delta since the last solve, clamped 0..0.5 s. The **first frame of a
  session has no previous solve — dt stays 0** instead of jumping.
- Measured transient at 20:00/9 mph: fresh pool drains the bottom at
  1.13 m/s → sustained shear holds it at 1.10 (the pool resists) → calm
  rebuilds to 1.39 → wind returns, the bottom drops back to 1.10. That is
  the entrainment phase, by design.

## 7. The physical rule the whole night flow serves
**At night the wind does not reach the canyon bottoms when ridges stand on
top.** Measured at 20:00/9 mph/165° (with the barrier wake active):
- ridge crests 3.89 m/s, along-wind alignment 0.98 (the exempt crest band
  keeps full speed; its shadowed lee flank rides the lee rule);
- open slopes 2.18 m/s, alignment 0.90 (a third of them sit in the ridge
  wake and run calm);
- draw bottoms 1.09 m/s, along-wind 0.09 (that motion is drainage, not the
  prevailing wind);
- 51% of draw bottoms sit in the ridge lee (higher ground windward within
  400 m).
The shallow stable nocturnal layer rides over the crests; the pooled
stratification suppresses vertical mixing. The wind touches the bottom only
in the brief entrainment transient (§6) and where the drainage field carries
it down-valley (§3). Any change that makes bottoms "windy" at night breaks
this rule.

## 8. Regression reference numbers (20:00, clear, from 165°)
- 3 mph: 11% up / 88% down; draw seeds climb ≤ 2 m (median 0).
- 9 mph: 33% up / 67% down; open-slope particles may climb (3% > 100 m).
- Deep-draw axis alignment 0.86; barrier curl mean 0.010 / max 0.116 1/s.
- Calm (0 mph): 0% up / 99% down — drainage owns everything.
- Adversarial suite (`night-physics.test.js`): ridge crest pool stays 0
  under 9 mph for 5 s; clear-night eq 0.110 > overcast 0.057; 2 m dip
  pools shallow; 0.2° plain calm at night; daytime draw gains no extra
  wind; deep draw shelters more than upper draw; 180° wind reversal flips
  swirl handedness; V-canyon flow curves continuously with zero centerline
  jitter and a coherent 0.7 m/s floor creek.
- `node --test src` must be 165/165 before pushing.
- Daytime suite (Commit 5): `wind-shadow.test.js` (ridge shields lee <25%,
  crest exposed, 180° flip), `ascent-field.test.js` (cool-side suction toward
  heat, night exact zeros), `turbulence-puffs.test.js` (zero weight → zero
  puffs, circular rotor loop, parting orbit), and the `wind-field.test.js`
  north-face split (sunlit upslope / shaded drain + cross-creek suction /
  rotor + deceleration under opposing wind).

## 9. Determinism rules for tests
The pool is stateful, so any test that compares two fields exactly must
`resetColdPool()` before **each** call and pass `dtSec: 0` (wall-clock dt
differs between runs). The thermal plugin threads `dtSec` through to
`computeWindField` for exactly this reason. The drainage field is
WeakMap-cached per TerrainPatch — distinct patches always get distinct
fields.

## 10. Scene reproduction recipe
Terrarium z12 tiles over the bounds above, stitched at 512; date
2026-10-15 20:00 local; weather `{ windSpeedMs: mph·0.44704, windFromDeg:
165, cloudCover: 0 }`. Diag scripts live in `tools/diag/`:
`diag-3mph.mjs` (draw/open traces + field stats), `diag-transient.mjs`
(the lift→re-hold cycle), `diag-bottom-wind.mjs` (ridge-vs-bottom wind and
lee fraction). Run with `node tools/diag/<script>.mjs`; each resets the
cold pool between solves so numbers are reproducible.

## 11. Daytime ascent — the "easy road to the sky"
Night is untouched: `bandK = 0` below −TWILIGHT_DEG gives exactly the
night branch above (drainMs = katMs, floorBase = 0.25, ascent field all
zero). Daytime adds:
- **Diffuse sky radiation**: lit pixels add `0.20 · sin(sun.altitudeRad) ·
  solarFactor` before the soft knee, so shaded-but-bright facets still read
  warm. `sun.altitudeRad` falls back to `altitudeDeg · π/180` for hand-built
  test suns.
- **Daytime shade drainage**: shaded daytime pixels keep drive < 0 but run
  at `SHADE_MS = 1.3` m/s (blended katMs → 1.3 across the twilight band)
  with a minimal slope floor `SHADE_FLOOR = 0.02` — a gentle creep, not the
  night's 0.25-floor drainage.
- **Anabatic strength**: `THERMAL_COUPLING.ms = 2.4` (was 2.2, originally
  1.6).
- **Slope leverage**: the daytime drive uses `upSlope =
  clamp01(slopeDeg / 26)^0.72`, not raw `slopeSin` — flat ground gets 0,
  15° gets ~0.67, 21° ~0.85 — so steep sunny walls run ~4.4 mph upslope
  and grazing sunlit slopes ~2.8–4.2 mph at noon, holding against a 5 mph
  prevailing wind. The night branch keeps `floorRamp + slopeSin`.
- **Ascent field** (`src/core/ascent-field.js`, pure, WeakMap-cached
  `zBroad`): heated pixels bend upslope up to 28% toward
  `+∇heatSmooth(~300 m) + ∇zBroad(~240 m)`; cool pixels (`coolWeight =
  clamp01(1 − drive·1.4)`) get cross-creek suction (≤ 0.9 m/s at full
  contrast) along `+∇heatSmooth`, scaled by thermScale. Night fast path:
  `max(drive) ≤ 0` → exact zeros.