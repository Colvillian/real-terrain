// Viewport adapter contract.
//
// The viewport is the ONLY layer allowed to touch MapLibre GL JS, the DOM, or
// `window`. `maplibre-adapter.js` implements this contract. `src/core/` and
// `src/plugins/` must never depend on anything here.
//
// Concrete adapters translate a TerrainPatch + plugin output into what the map
// draws. Keep this file free of MapLibre specifics.

export class ViewportAdapter {
  // Lifecycle / rendering hooks are finalized in the first viewport milestone.
  // The concrete adapter implements them; this base defines the contract.
}