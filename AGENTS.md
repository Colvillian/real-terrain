# AGENTS.md — Real Therm (Colvillian/Thermals-3d)

## Stack & Constraints
- Pure browser ES modules (`<script type="module">`) deployable directly to GitHub Pages. No build step, no bundler, no frameworks unless explicitly approved.
- Keep files small and modular (<250 lines where practical). Never collapse modules back into a single HTML file.
- Use Node's built-in test runner (`node --test`) for pure-math modules in `src/core/` and `src/plugins/`.

## Strict Architectural Boundaries
- `src/core/` and `src/plugins/` MUST NEVER import, reference, or depend on MapLibre GL JS, DOM elements, or `window`.
- Every science plugin receives only a `TerrainPatch` (`{ bounds, width, height, metersPerPixel, elevation: Float32Array }`) plus `{ date, weather }` and returns `{ id, overlayRGBA?, particles? }`.
- All MapLibre-specific code stays strictly inside `src/viewports/maplibre-adapter.js` implementing `src/viewports/adapter.js`.

## Git & GitHub Workflow
- Never commit directly to `main`. Create a descriptive branch per task (`feat/<milestone>`, `fix/<issue>`).
- Keep commits small and atomic. Run `node --test` before pushing.
- Read `docs/ARCHITECTURE.md` before starting any new milestone.