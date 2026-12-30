import { ViewportAdapter } from './adapter.js';

// MapLibre GL JS viewport implementation.
// ALL MapLibre-specific code lives in this file and nowhere else.
// `maplibregl` is the global exposed by the UMD build loaded in index.html.

export class MapLibreAdapter extends ViewportAdapter {
  constructor(container, options = {}) {
    super();
    this.patch = null;
    this._pendingOverlay = null;
    this._ready = false;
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
    // Style loads async; queue patch/overlay until it is ready.
    this.map.on('load', () => {
      this._ready = true;
      this._addDem();
      if (this.patch) this._fit();
      if (this._pendingOverlay) this._drawOverlay(this._pendingOverlay);
    });
  }

  setTerrainPatch(patch) {
    this.patch = patch;
    if (this._ready) this._fit();
  }

  _fit() {
    const [ll, , ur] = this.patch.bounds; // lower-left, upper-right
    this.map.fitBounds([ll, ur], { padding: 24, duration: 0 });
  }

  setOverlay({ id, overlayRGBA }) {
    this._pendingOverlay = { id, overlayRGBA };
    if (this._ready) this._drawOverlay(this._pendingOverlay);
  }

  _drawOverlay({ id, overlayRGBA }) {
    if (!this.patch) return;
    const { width, height } = this.patch;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').putImageData(new ImageData(overlayRGBA, width, height), 0, 0);
    const url = canvas.toDataURL('image/png');

    const src = this.map.getSource(id);
    if (src) {
      src.updateImage({ url });
      return;
    }
    this.map.addSource(id, { type: 'image', url, coordinates: this.patch.bounds });
    this.map.addLayer({
      id,
      type: 'raster',
      source: id,
      paint: { 'raster-opacity': 0.75 },
    });
  }

  // Bonus: real 3D relief. raster-dem (Terrarium) + pitched terrain.
  _addDem() {
    if (this.map.getSource('dem')) return;
    this.map.addSource('dem', {
      type: 'raster-dem',
      tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
      encoding: 'terrarium',
      maxzoom: 14,
    });
    this.map.setTerrain({ source: 'dem', exaggeration: 1.0 });
  }

  resize() {
    this.map.resize();
  }
}