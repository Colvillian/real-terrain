# Real Therm audit — night physics & curved drainage, handoff for the Google-side session

Date: 2026-12-30. Repo: Colvillian/real-terrain (Real Terrain), pure browser
ES modules, no build step, GitHub Pages. Read `AGENTS.md`, then
`docs/ARCHITECTURE.md`, then `docs/night-flow-rules.md` before touching
anything in `src/core/` or `src/plugins/`.

## State of the repo
- `main` @ `e26e700` — Milestone: night drainage owns the canyon (merged).
- Unmerged: `fix/night-physics-and-curved-drainage`, three commits on top of
  main:
  - `fe6eec0` fix(core): six night-physics bugs in cold pool and wind field
  - `b1463dd` feat(core): continuous curved night drainage replaces binary
    DRAW channelization
  - `f27d8cf` test(core): adversarial night-physics suite + refreshed
    night-flow contract
- `node --test src`: **121/121 pass** (107 baseline + 6 drainage-field +
  8 adversarial), zero-DOM boundary test included.
- Working tree clean except an unstaged `AGENTS.md` +5 (user edit,
  intentionally left uncommitted).
- Pending: approval to merge the branch into `main`.

## What changed
**Commit 1 — six physics bugs:**
1. `enclosure()` now true `clamp01((relief − elev)/supplyGain)` with
   `supplyGain = 28`; supply cached in `poolCache` (no per-frame boxMean).
2. Equilibrium bounded by supply: `eq = supply·(0.15 + 0.35·stability)`;
   erosion gated on `pool > eq` — clear nights resist shear, shear can't
   invent a pool on a crest.
3. Draw shelter rebuilt around rsp:
   `max(0, 0.25 + 0.20·clamp01(rsp/0.25) − 0.25·clamp01(−drive))` — deepest
   bottoms shelter most; daytime term strictly 0.
4. Night slope floor ramped `0.25·clamp01(slopeDeg/3)` (0.2° plain stays
   calm); first-frame `dtSec = 0`; saddle Venturi guarded on flat centers
   (`aspect ≥ 0`).
5. Swirl: wind-direction-aware handedness `sign(sx·dpx + sy·dpy)`,
   leeward-biased shed (`leeW = clamp01((0.20 − dotUp)/0.55)`), flat ground
   sheds nothing, 1.2 m/s cap.
6. The 3× cliff at DRAW edges removed (katMs·thermScale scaling kept);
   valley-floor damping smoothed; contradicting comment fixed.
- Extraction to hold the 250-line budget: `synoptic-shelter.js` (74),
  `barrier-swirl.js` (73).

**Commit 2 — curved drainage (`src/core/drainage-field.js`, 119 lines,
WeakMap-cached per patch):**
- `valleyWeight`: smoothstep of 200 m-smoothed true enclosure (crests 0,
  flanks 0.2–0.7, bottoms → 1).
- `axisX/axisY`: unit downhill of 300 m `zBroad` — the macro canyon axis.
- `pullX/pullY`: +∇(enclosureSmooth), faded where the gradient is small
  (`pullRef 0.003`) — no centerline jitter.
- `blendNightDrainage`: local downslope + `0.30·sin(π·vw)` pull + axis
  ramping to `0.85`, pool-modulated (`0.35 + 0.65·pool`). Solver magnitude
  `(floorRamp + slopeSin + 0.35·dw·pool)·(−drive)·katMs·thermScale·hold`,
  `hold = 1 − dw·0.85·(1 − pool)`. Daytime untouched.

**Commit 3 — adversarial suite + docs:** `night-physics.test.js` (213 lines,
8 tests), `drainage-field.test.js` (131 lines, 6 tests),
`docs/night-flow-rules.md` rewritten as the contract with all regression
numbers re-measured.

## Audit block
- `git log --oneline main..HEAD`: `f27d8cf`, `b1463dd`, `fe6eec0` (above).
- `git diff --stat main`: 9 files, **815 insertions(+), 211 deletions(−)** —
  `wind-field.js` 203 changed, `cold-pool.js` 41, new `drainage-field.js`
  119 / `synoptic-shelter.js` 74 / `barrier-swirl.js` 73 /
  `night-physics.test.js` 213 / `drainage-field.test.js` 131,
  `docs/night-flow-rules.md` 167, `AGENTS.md` 5 (unstaged).
- Line counts (all ≤ 250): `wind-field.js` 250, `night-physics.test.js` 213,
  `drainage-field.test.js` 131, `drainage-field.js` 119, `cold-pool.js` 102,
  `synoptic-shelter.js` 74, `barrier-swirl.js` 73, docs 170. Pre-existing
  overages on main, untouched: `wind-field.test.js` 360, `thermal.test.js`
  255.
- Tests: `node --test src` → 121/121 pass, 0 fail.
- Diags (all clean, no retries):
  - `diag-3mph`: 3 mph 15% up / 84% down, draw seeds median climb 0 m;
    9 mph 35% up / 65% down, open-slope 5% > 100 m.
  - `diag-transient`: fresh pool 1.29 m/s → shear holds 1.28 → calm rebuilds
    1.39 → wind returns 1.28 — erode→re-hold intact.
  - `diag-bottom-wind`: crests 4.05 m/s (align 0.98), open slopes 3.39
    (0.97), draw bottoms 1.17 m/s (along-wind 0.28 — drainage, not wind),
    51% of bottoms in ridge lee.
- Visual confirmation: user played the app on iPad (Safari via LAN server
  `http://192.168.0.141:8080/`) at the three conditions — "that's perfect".
  Headless cross-check on the real 512 px scene: 00:00 Clear 0 mph → 0% up /
  100% down (mean 1.20 m/s); 20:00 Clear 3 mph → 15/84 (mean 1.36); 20:00
  Clear 9 mph → 34/65 (mean 2.89, max 6.32).

## The physics contract (do not break these)
1. Conventions: grid row 0 = north, `vy` south-positive; `windFromDeg` blows
   FROM; synoptic vector `[-sin(from), +cos(from)]`.
2. Night drainage slope factor `0.25·clamp01(slopeDeg/3) + slopeSin`:
   shallow facets drain, flat plains stay calm; daytime anabatic untouched.
3. Continuous curved drainage (§3 of `night-flow-rules.md`): valleyWeight /
   canyon axis / trough pull / blend — no binary DRAW boundary anywhere.
4. Draw shelter by rsp (deepest bottoms most sheltered); lee shelter
   `LEE_DOT = −0.35`, `LEE_MAX_CUT = 0.6`; saddle Venturi only where
   `aspect ≥ 0`.
5. Swirl: divergence-free curl of ψ = fine(60 m) − broad(120 m); gate
   `cross > 0.05`; leeward bias; wind-aware handedness; rate
   `min(1.2, 0.40·mag·cross·leeW)`; gain 14.
6. Cold pool: enclosure `clamp01((relief−elev)/28)` seeded once and cached;
   erodes toward `eq = supply·(0.15 + 0.35·min(1,−drive))` only while
   `pool > eq`; rebuilds in calm toward supply; sunlit resets to 0. Applied
   when drive < 0: drainage magnitude carries `0.35·dw·pool` + hold;
   synoptic × `(1 − 0.55·pool)`. First frame `dtSec = 0`. `resetColdPool()`
   for tests.
7. The physical rule: **at night the wind does not reach the canyon bottoms
   when ridges stand on top.**

## Regression numbers (20:00, clear, from 165°)
- 3 mph: 15% up / 84% down; draw seeds climb ≤ 2 m (median 0).
- 9 mph: 35% up / 65% down; open-slope particles may climb (5% > 100 m).
  Calm 0 mph: 0% up / 100% down.
- Transient: 1.29 → 1.28 (shear) → 1.39 (calm) → 1.28 (wind returns).
- Deep-draw axis alignment 0.86 (vw ≥ 0.3); barrier curl mean 0.010 /
  max 0.116 1/s.
- Synthetic V-canyon: floor 0.70 m/s due east, centerline speed step
  0.001 m/s/px, continuous J-curves down the finger spurs.

## Determinism rule for tests
The pool is stateful: any test comparing two fields exactly must
`resetColdPool()` before **each** call and pass `dtSec: 0`. The drainage
field is WeakMap-cached per TerrainPatch.

## Scene reproduction
Terrarium z12 tiles, bounds W −118.42 / S 48.62 / E −118.32 / N 48.69,
stitched at 512 px; date 2026-10-15 20:00 local; weather
`{ windSpeedMs: mph·0.44704, windFromDeg: 165, cloudCover: 0 }`. Diag
scripts: `tools/diag/diag-3mph.mjs`, `diag-transient.mjs`,
`diag-bottom-wind.mjs` (run with node; each resets the pool between solves).

## Handoff notes for the next session
- Branch `fix/night-physics-and-curved-drainage` is complete and verified;
  the only pending action is merge approval into `main`.
- A static preview server was running from the previous session
  (`node serve.mjs <root> 8080`, bound to 0.0.0.0, LAN
  `http://192.168.0.141:8080/`) for iPad inspection. It may or may not
  still be up; restart it the same way if needed.
- The previous session's full transcript is archived under
  `F:\ai\stack\context-archive\` (see the session-archive script output);
  import it via `/api/experimental/session/import` if the new session needs
  the full history.