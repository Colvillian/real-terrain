// src/viewports/adapter.js — the viewport contract.
//
// The viewport is the ONLY layer allowed to touch MapLibre GL JS, the DOM, or
// `window`. `maplibre-adapter.js` implements this contract. `src/core/` and
// `src/plugins/` must never depend on anything here.
//
// A viewport adapter owns the map and composites plugin overlays onto it.

export class ViewportAdapter {
  // Place a TerrainPatch: defines the geographic region the overlays cover.
  // eslint-disable-next-line no-unused-vars
  setTerrainPatch(patch) { throw new Error('not implemented'); }

  // Composite a plugin overlay: { id, overlayRGBA } where overlayRGBA is a
  // Uint8ClampedArray of width*height*4 (RGBA per pixel).
  // eslint-disable-next-line no-unused-vars
  setOverlay(overlay) { throw new Error('not implemented'); }

  // Update (or create) the image overlay `id` covering `bounds` with raw RGBA
  // pixels. Repeated calls must update the existing source smoothly — no
  // layer teardown, no flicker on scrub.
  // eslint-disable-next-line no-unused-vars
  setOverlayTexture(id, bounds, rgba) { throw new Error('not implemented'); }

  // Set the composited opacity (0..1) of overlay `id`.
  // eslint-disable-next-line no-unused-vars
  setOverlayOpacity(id, opacity) { throw new Error('not implemented'); }

  // Remove overlay `id` (layer + source) if present.
  // eslint-disable-next-line no-unused-vars
  removeOverlay(id) { throw new Error('not implemented'); }

  // Attach the animated airflow particle layer: `field` is a
  // computeWindField() result, `bounds` the corner array the field covers.
  // eslint-disable-next-line no-unused-vars
  setFlowField(field, bounds) { throw new Error('not implemented'); }

  // Show/hide the airflow particle layer.
  // eslint-disable-next-line no-unused-vars
  setFlowVisible(visible) { throw new Error('not implemented'); }

  // Re-fit the map after a container resize.
  resize() { throw new Error('not implemented'); }
}