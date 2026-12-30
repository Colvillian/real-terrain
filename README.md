# Real Terrain

Colvillian / real-terrain — browser-based thermal terrain visualization.

Pure browser ES modules, no build step, deploys straight to GitHub Pages.

**Live:** https://colvillian.github.io/real-terrain/

## Start here
- **`AGENTS.md`** — the manifest: stack, constraints, architectural boundaries, and git workflow. Read this first.
- **`docs/ARCHITECTURE.md`** — detailed architecture and data contracts. Required reading before any milestone.

## Layout
```
src/
  core/       pure-math modules (no DOM / MapLibre / window)
  plugins/    science plugins (TerrainPatch in -> overlay/particles out)
  viewports/  adapter.js (contract) + maplibre-adapter.js (MapLibre GL JS)
docs/         architecture and design notes
```

## Tests
Pure-math modules in `src/core/` and `src/plugins/` are tested with Node's built-in runner:
```
node --test
```