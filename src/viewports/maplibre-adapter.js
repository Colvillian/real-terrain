import { ViewportAdapter } from './adapter.js';

// MapLibre GL JS viewport implementation.
// ALL MapLibre-specific code lives in this file and nowhere else.
// `maplibregl` is the global exposed by the UMD build loaded in index.html.

export class MapLibreAdapter extends ViewportAdapter {
  constructor(container, options = {}) {
    super();
    this.patch = null;
    this.map = new maplibregl.Map({
      container,
      style: {
        version: 8,
        sources: {},
        layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#0b1020' } }],
      },
      ...options,
    });
    this.map.addControl(new maplibregl.NavigationControl(), 'top-right');
  }

  setTerrainPatch(patch) {
    this.patch = patch;
    const [ll, lr, ur, ul] = patch.bounds;
    this.map.fitBounds([ll, lr, ur, ul], { padding: 24, duration: 0 });
  }

  setOverlay({ id, overlayRGBA }) {
    if (!this.patch) return;
    const { width, height } = this.patch;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').putImageData(new ImageData(overlayRGBA, width, height), 0, 0);
    const url = canvas.toDataURL('image/png');
    const coords = this.patch.bounds; // [ll, lr, ur, ul] as [lng, lat]

    const src = this.map.getSource(id);
    if (src) {
      src.updateImage({ url });
      return;
    }
    this.map.addSource(id, { type: 'image', url, coords });
    this.map.addLayer({
      id,
      type: 'raster',
      source: id,
      paint: { 'raster-opacity': 0.75 },
    });
  }

  resize() {
    this.map.resize();
  }
}