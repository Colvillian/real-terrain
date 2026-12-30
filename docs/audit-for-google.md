# Real Therm audit — handoff for the Google-side session

Date: 2026-12-30. Repo: Colvillian/real-terrain (Real Terrain), pure browser
ES modules, no build step, GitHub Pages. Read `AGENTS.md`, then
`docs/ARCHITECTURE.md`, then `docs/night-flow-rules.md` before touching
anything in `src/core/` or `src/plugins/`.

## State of the repo
- `main` @ `1a7eb17` — Milestone 5.5 merged (heat overlay, flow density &
  speed scaling, shorter tails).
- Unmerged: `fix/night-drainage-owns-the-canyon`, six commits on top of main:
  - `958bbec` night drainage owns the canyon (katMs drainage wind; draw
    shelter yields under drainage; strong drainage rides the smoothed axis)
  - `d98590e` barrier swirl (curl of band-passed terrain potential; head-on
    gate; capped; shelter-aware; flat ground stays smooth)
  - `11259cf` drainage slope floor `0.25 + slopeSin` — a 3 mph breeze can no
    longer lift the windward side
  - `aec360a` stateful cold pool — wind lifts the bottom briefly, then the
    pool re-holds it
  - `5183b8a` docs: `night-flow-rules.md` + refreshed branch state
  - `4fe3431` `tools/diag/` diag scripts kept in-repo
- `node --test src`: 107/107 pass. Working tree clean.
- Pending: approval to merge the branch into `main`.

## The physics contract (do not break these)
1. Conventions: grid row 0 = north, `vy` south-positive; `windFromDeg` blows
   FROM; synoptic vector `[-sin(from), +cos(from)]`.
2. Night drainage slope factor `0.25 + slopeSin`: shallow facets drain too;
   daytime anabatic untouched.
3. Channelization: draw pixels blend drainage toward the smoothed gradient
   (radius 120 m, weight 0.7) — cold air runs down the canyon axis.
4. Ridge lee shelter: `LEE_DOT = -0.35`, `LEE_MAX_CUT = 0.6`.
5. Swirl: divergence-free curl of ψ = fine(60 m) − broad(120 m) boxMean;
   shed only where head-on crossing ≥ `SWIRL_MIN_CROSS = 0.05`; rate
   `min(1.2, 0.40 · mag · cross)`; gain 14.
6. Cold pool (`src/core/cold-pool.js`): per-pixel depth 0..1 seeded by
   enclosure (150 m smoothing, gain 30); erodes under shear (4.0 m/s scale)
   toward `eq = 0.35 + 0.65·(1 − min(1, −drive))`; rebuilds in calm (1.2 m/s
   scale) toward enclosure; sunlit pixels reset to 0. Applied only when
   drive < 0: draw drainage × pool; synoptic × (1 − 0.55·pool). Open-slope
   katabatics drain freely. `dtSec` via env or wall-clock clamped 0..0.5 s;
   cache keyed by geometry + elevation fingerprint; `resetColdPool()` for
   tests.
7. The physical rule the whole night flow serves: **at night the wind does
   not reach the canyon bottoms when ridges stand on top.** Measured at
   20:00/9 mph/165°: crests 4.07 m/s (along-wind 0.97), bottoms 0.52 m/s
   (alignment −0.02 — that motion is drainage), 51% of bottoms in the ridge
   lee. The wind touches the bottom only in the brief entrainment transient
   and where a draw channels it.

## Regression numbers (20:00, clear, from 165°)
- 3 mph: 11–12% up / 87–88% down; draw-seed particles never climb.
- 9 mph: 31% up / 68% down. Calm: 0% up / 99% down.
- Transient: fresh pool drains bottom at 0.48 m/s → shear erodes to 0.30 in
  ~2.5 s → calm rebuilds to 0.55 → wind returns, lift repeats.
- Draw flow alignment 90%; barrier curl mean 0.0081 / max 0.0662 1/s.

## Determinism rule for tests
The pool is stateful: any test comparing two fields exactly must
`resetColdPool()` before **each** call and pass `dtSec: 0`.

## Scene reproduction
Terrarium z12 tiles, bounds W −118.42 / S 48.62 / E −118.32 / N 48.69,
stitched at 512 px; date 2026-10-15 20:00 local; weather
`{ windSpeedMs: mph·0.44704, windFromDeg: 165, cloudCover: 0 }`.
Diag scripts: `tools/diag/diag-3mph.mjs`, `diag-transient.mjs`,
`diag-bottom-wind.mjs` (run with node; each resets the pool between solves).
