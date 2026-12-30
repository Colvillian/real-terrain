# Architecture — Real Terrain (Colvillian / real-terrain)

Required reading before starting any milestone (see `AGENTS.md`).

## Overview
Real Terrain renders thermal overlays on terrain in the browser. It is pure ES
modules with no build step and deploys directly to GitHub Pages.

## Directory layout
```
src/
  core/        pure-math modules (terrain math, utilities)
  plugins/     science plugins that compute thermal overlays
  hud/         DOM widgets (sun compass dial, playback clock, weather drawer)
  viewports/   viewport abstraction
    adapter.js            the viewport contract
    maplibre-adapter.js   MapLibre GL JS implementation
docs/          this document and design notes
  night-flow-rules.md   the night-wind physics contract + tuned constants
```

## Strict architectural boundaries
- `src/core/` and `src/plugins/` MUST NEVER import, reference, or depend on
  MapLibre GL JS, DOM elements, or `window`. They are pure math.
- All MapLibre-specific code stays strictly inside
  `src/viewports/maplibre-adapter.js`, which implements `src/viewports/adapter.js`.

## Data contracts
### TerrainPatch
The only terrain input a plugin receives:
```
{
  bounds,          // geographic bounds
  width,           // patch width in pixels
  height,          // patch height in pixels
  metersPerPixel,  // scale
  elevation        // Float32Array of elevations
}
```

### Plugin
- Input: a `TerrainPatch` plus `{ date, weather }`.
- Output: `{ id, overlayRGBA?, particles? }`.
  - `overlayRGBA` — an RGBA overlay for the viewport to composite.
  - `particles` — optional particle data.

### Viewport adapter
`src/viewports/adapter.js` defines the contract; `maplibre-adapter.js` is the
concrete MapLibre GL JS implementation. The viewport is the only layer that
touches MapLibre.

## Testing
Pure-math modules in `src/core/` and `src/plugins/` are tested with Node's
built-in runner:
```
node --test
```
Run it before pushing.

## Git workflow
- Never commit directly to `main`.
- One descriptive branch per task: `feat/<milestone>`, `fix/<issue>`.
- Small, atomic commits.

## Branch state
- `main` — Milestone 5.5 merged at `1a7eb17` (thermal heat overlay, flow
  density & speed scaling, shorter tails), then the night-drainage branch
  merged on top (no-ff).
- `fix/night-drainage-owns-the-canyon` — merged into `main` (no-ff), cut
  from `main` @ `1a7eb17`, seven commits: `958bbec` (drainage owns the
  canyon), `d98590e` (barrier swirl), `11259cf` (drainage slope floor at
  light wind), `aec360a` (stateful cold pool), `5183b8a` (night-flow rules
  doc), `4fe3431` (diag scripts), `c5be7e2` (audit handoff). The night-wind
  physics contract lives in `docs/night-flow-rules.md`.
- Older feature branches (`feat/sun-aspect-compass`, `feat/landforms`, etc.)
  remain unmerged; their work is superseded by what is now on `main`.