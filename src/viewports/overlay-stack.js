// src/viewports/overlay-stack.js — image-source raster overlay management for
// the adapter: one reused canvas paints RGBA frames to PNG data URLs, sources
// and layers are created on first frame and updated in place afterwards (no
// teardown, no flicker while scrubbing), and per-layer opacities recorded
// before the style is ready are applied at creation. Extracted from
// maplibre-adapter.js so the adapter stays under the line cap. MapLibre-
// specific, so it lives here and nowhere in core/plugins.

import { imageCoords } from './flow-source.js';

// Science overlay layer ids, in canonical z-order slots (above hillshade,
// below hybrid reference rasters).
export const OVERLAY_IDS = ['shadows', 'thermal', 'flow-zones', 'landforms'];

export class OverlayStack {
  // vp: the MapLibreAdapter (owns map, patch, _ready, _basemaps, _reorder).
  constructor(vp) {
    this.vp = vp;
    this.canvas = null;
    this.opacities = {};
    this.global = 0.55;    // global science-overlay opacity (0..1)
    this.pending = null;   // { id, bounds, rgba } queued until the style loads
  }

  set(id, bounds, rgba) {
    this.pending = { id, bounds, rgba };
    if (this.vp._ready) this._draw(this.pending);
  }

  // Replay a queued frame once the style is ready (map 'load' handler).
  flush() {
    if (this.pending) this._draw(this.pending);
  }

  _draw({ id, bounds, rgba }) {
    const { width, height } = this.vp.patch;
    if (!this.canvas) this.canvas = document.createElement('canvas');
    const canvas = this.canvas;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    canvas.getContext('2d').putImageData(new ImageData(rgba, width, height), 0, 0);
    const url = canvas.toDataURL('image/png');

    const src = this.vp.map.getSource(id);
    if (src) {
      src.updateImage({ url });
    } else {
      this.vp.map.addSource(id, { type: 'image', url, coordinates: imageCoords(bounds) });
      this.vp.map.addLayer({
        id,
        type: 'raster',
        source: id,
        paint: { 'raster-opacity': this.opacities[id] ?? this.global },
      });
    }
    // Keep the canonical z-order: overlay above hillshade, flow strictly on top.
    if (this.vp._ready) this.vp._reorder();
  }

  setOpacity(id, opacity) {
    this.opacities[id] = opacity;
    if (this.vp._ready && this.vp.map.getLayer(id)) {
      this.vp.map.setPaintProperty(id, 'raster-opacity', opacity);
    }
  }

  setGlobal(opacity) {
    this.global = Math.min(1, Math.max(0, opacity));
    if (!this.vp._ready) return;
    for (const id of OVERLAY_IDS) {
      if (this.vp.map.getLayer(id)) {
        this.vp.map.setPaintProperty(id, 'raster-opacity', this.global);
      }
    }
  }

  remove(id) {
    if (!this.vp._ready) return;
    if (this.vp.map.getLayer(id)) this.vp.map.removeLayer(id);
    if (this.vp.map.getSource(id)) this.vp.map.removeSource(id);
  }
}
