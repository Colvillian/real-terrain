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
- `feat/basemap-layers` — unmerged, pushed through `8eb5267`: basemap stack
  (Hybrid/Sat/Topo/LiDAR/Relief + overlay-opacity slider), client-side vector
  contours generated off-thread by `src/viewports/contour-worker.js`, and the
  LiDAR raster trim/preset fix.
- The Milestone 5 polish pass modifies the same HUD, adapter, and flow-canvas
  files, so its branch is cut from `feat/basemap-layers`, not `main` — that
  preserves the unmerged basemaps and contour worker without merge conflicts.
- `feat/sun-aspect-compass` — unmerged, cut from `main` @ `7997da7`: floating
  bearing-synced sun-aspect compass (`src/hud/sun-compass.js` + pure
  `src/hud/compass-aspect.js`), replacing the in-panel sun dial.