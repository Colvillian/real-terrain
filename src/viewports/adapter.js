// src/viewports/adapter.js — the viewport contract.
//
// The viewport is the ONLY layer allowed to touch MapLibre GL JS, the DOM, or
// `window`. `maplibre-adapter.js` implements this contract. `src/core/` and
// `src/plugins/` must never depend on anything here.
//
// A viewport adapter owns the map and composites plugin overlays onto it.

export class ViewportAdapter {
  // Construct and attach the map to `container` (a DOM element).
  // eslint-disable-next-line no-unused-vars
  constructor(container, options) { throw new Error('not implemented'); }

  // Place a TerrainPatch: defines the geographic region the overlays cover.
  // eslint-disable-next-line no-unused-vars
  setTerrainPatch(patch) { throw new Error('not implemented'); }

  // Composite a plugin overlay: { id, overlayRGBA } where overlayRGBA is a
  // Uint8ClampedArray of width*height*4 (RGBA per pixel).
  // eslint-disable-next-line no-unused-vars
  setOverlay(overlay) { throw new Error('not implemented'); }

  // Re-fit the map after a container resize.
  resize() { throw new Error('not implemented'); }
}