// src/viewports/flow-source.js — the ground-flow image source lifecycle:
// FlowCanvas draped over the 3D DEM as a raster above the active overlay,
// pushed through the image-source updateImage() path (canvas sources stall).
// Owns the source/layer creation, the per-frame push gate, and the
// visibility/density delegates. Extracted from maplibre-adapter.js so the
// adapter stays small.

import { FlowCanvas } from './flow-canvas.js';

// Image sources map coordinates[0..3] to image corners TL, TR, BR, BL; patch
// bounds are [SW, SE, NE, NW] — rotate or every draped raster mirrors N-S.
export const imageCoords = ([sw, se, ne, nw]) => [nw, ne, se, sw];

export class FlowSource {
  constructor(map) {
    this.map = map;
    this._canvas = null;
    this._ready = false;
    this._visible = true;
    this._theme = 'light'; // active basemap theme for the puff palette
    this._pending = null; // { bounds } queued until the style is ready
  }

  setReady(ready) {
    this._ready = ready;
    if (ready && this._pending) this._apply(this._pending);
  }

  setField(field, bounds, elevation) {
    this._canvas = this._canvas ?? new FlowCanvas({
      map: this.map,
      onFrame: () => this._push(),
    });
    this._canvas.setBasemapTheme(this._theme);
    this._canvas.setField(field, bounds, elevation);
    this._pending = { bounds };
    if (this._ready) this._apply(this._pending);
  }

  _push() {
    const src = this._ready ? this.map.getSource('flow') : null;
    if (!src || !this._canvas || src._request) return;
    // updateImage() aborts any in-flight load and nulls the texture so the
    // next paint re-uploads. Gating on _request (instead of a busy flag)
    // guarantees no overlap: aborted loads fire source error events that
    // would spam the console, and a skipped frame is invisible at 60 fps.
    src.updateImage({ url: this._canvas.canvas.toDataURL('image/png') });
  }

  _apply({ bounds }) {
    const src = this.map.getSource('flow');
    if (!src) {
      this.map.addSource('flow', {
        type: 'image',
        url: this._canvas.canvas.toDataURL('image/png'),
        coordinates: imageCoords(bounds),
      });
      this.map.addLayer({
        id: 'flow',
        type: 'raster',
        source: 'flow',
        paint: { 'raster-opacity': 0.95 },
      });
    }
    // Image-source coordinates are the fixed patch bounds, set once at
    // creation; the live canvas contents update every frame. Re-assert
    // visibility after (re)creation.
    this.setVisible(this._visible);
  }

  setVisible(visible) {
    this._visible = visible;
    if (this._canvas) this._canvas.setVisible(visible);
    if (this._ready && this.map.getLayer('flow')) {
      this.map.setLayoutProperty('flow', 'visibility', visible ? 'visible' : 'none');
    }
  }

  // Density slider: scales the active particle count. The pool is allocated
  // once at the 2.0× ceiling, so this never recreates sources or allocates.
  setDensity(density) {
    if (this._canvas) this._canvas.setDensity(density);
  }

  setPuffOpacity(opacity) {
    if (this._canvas) this._canvas.setPuffOpacity(opacity);
  }

  setBasemapTheme(theme) {
    this._theme = theme;
    if (this._canvas) this._canvas.setBasemapTheme(theme);
  }

  destroy() {
    if (this._canvas) this._canvas.destroy();
    this._canvas = null;
  }

  remove() {
    if (this.map.getLayer('flow')) this.map.removeLayer('flow');
    if (this.map.getSource('flow')) this.map.removeSource('flow');
  }
}
