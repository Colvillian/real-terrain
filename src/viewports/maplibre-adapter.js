import { ViewportAdapter } from './adapter.js';
import { FlowCanvas } from './flow-canvas.js';

// MapLibre GL JS viewport implementation.
// ALL MapLibre-specific code lives in this file and nowhere else.
// `maplibregl` is the global exposed by the UMD build loaded in index.html.

export class MapLibreAdapter extends ViewportAdapter {
  constructor(container, options = {}) {
    super();
    this.patch = null;
    this._pendingOverlay = null;
    this._canvas = null;
    this._opacities = {};
    this._ready = false;
    this._flow = null;          // FlowCanvas, created on first setFlowField
    this._flowVisible = true;
    this._pendingFlow = null;   // { field, bounds } queued until style load
    this._hillshadeDir = null;  // sun-synced illumination direction (deg)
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
      if (this._hillshadeDir != null) this._applyHillshadeDir();
      if (this.patch) this._fit();
      if (this._pendingOverlay) this._drawOverlay(this._pendingOverlay);
      if (this._pendingFlow) this._applyFlow(this._pendingFlow);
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
    this.setOverlayTexture(id, this.patch?.bounds, overlayRGBA);
  }

  // Smooth overlay updates: reuse one canvas + one image source. Repeated
  // calls push a fresh frame via updateImage() — no layer teardown, no
  // flicker while scrubbing.
  setOverlayTexture(id, bounds, rgba) {
    if (!this.patch || !bounds) return;
    this._pendingOverlay = { id, bounds, rgba };
    if (this._ready) this._drawOverlay(this._pendingOverlay);
  }

  _drawOverlay({ id, bounds, rgba }) {
    const { width, height } = this.patch;
    if (!this._canvas) this._canvas = document.createElement('canvas');
    const canvas = this._canvas;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    canvas.getContext('2d').putImageData(new ImageData(rgba, width, height), 0, 0);
    const url = canvas.toDataURL('image/png');

    const src = this.map.getSource(id);
    if (src) {
      src.updateImage({ url });
    } else {
      this.map.addSource(id, { type: 'image', url, coordinates: bounds });
      this.map.addLayer({
        id,
        type: 'raster',
        source: id,
        paint: { 'raster-opacity': this._opacities[id] ?? 0.75 },
      });
    }
    // Keep airflow particles above whatever overlay is active.
    if (this._ready && this.map.getLayer('flow')) this.map.moveLayer('flow');
  }

  setOverlayOpacity(id, opacity) {
    this._opacities[id] = opacity;
    if (this._ready && this.map.getLayer(id)) {
      this.map.setPaintProperty(id, 'raster-opacity', opacity);
    }
  }

  removeOverlay(id) {
    if (!this._ready) return;
    if (this.map.getLayer(id)) this.map.removeLayer(id);
    if (this.map.getSource(id)) this.map.removeSource(id);
  }

  // Bonus: real 3D relief. raster-dem (Terrarium) + pitched terrain, plus a
  // hillshade pass so the relief reads against the dark background.
  _addDem() {
    if (this.map.getSource('dem')) return;
    this.map.addSource('dem', {
      type: 'raster-dem',
      tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
      encoding: 'terrarium',
      maxzoom: 14,
    });
    this.map.addLayer({
      id: 'hillshade',
      type: 'hillshade',
      source: 'dem',
      paint: {
        'hillshade-exaggeration': 0.55,
        'hillshade-illumination-anchor': 'map',
        'hillshade-shadow-color': 'rgba(8, 12, 28, 0.6)',
        'hillshade-highlight-color': 'rgba(255, 238, 205, 0.7)',
        'hillshade-accent-color': 'rgba(130, 150, 200, 0.4)',
      },
    });
    this.map.setTerrain({ source: 'dem', exaggeration: 1.0 });
  }

  // Sun-synced hillshade lighting. MapLibre measures illumination
  // counterclockwise from north; our sun azimuth is clockwise from north,
  // so mirror it. Cached until the style is ready, then applied live.
  setHillshadeIllumination(azimuthDeg) {
    this._hillshadeDir = (360 - azimuthDeg) % 360;
    if (this._ready && this.map.getLayer('hillshade')) this._applyHillshadeDir();
  }

  _applyHillshadeDir() {
    this.map.setPaintProperty(
      'hillshade', 'hillshade-illumination-direction', this._hillshadeDir);
  }

  // Bearing hook for the HUD sun compass (fires on every rotate gesture).
  onBearingChange(cb) {
    this.map.on('rotate', () => cb(this.map.getBearing()));
  }

  // --- Airflow particles ---------------------------------------------------
  // Drape the FlowCanvas over the 3D DEM as a raster layer above the active
  // overlay. MapLibre's native canvas source proved unreliable for live
  // animation (its texture upload stalls against the compositor), so the
  // frame is pushed through the same image-source updateImage() path the
  // thermal overlay uses — proven live on this map.
  setFlowField(field, bounds) {
    this._flow = this._flow ?? new FlowCanvas({
      onFrame: () => this._pushFlow(),
    });
    this._flow.setField(field);
    const pending = { field, bounds };
    this._pendingFlow = pending;
    if (this._ready) this._applyFlow(pending);
  }

  _pushFlow() {
    const src = this._ready ? this.map.getSource('flow') : null;
    if (!src || !this._flow || src._request) return;
    // updateImage() aborts any in-flight load and nulls the texture so the
    // next paint re-uploads. Gating on _request (instead of a busy flag)
    // guarantees no overlap: aborted loads fire source error events that
    // would spam the console, and a skipped frame is invisible at 60 fps.
    src.updateImage({ url: this._flow.canvas.toDataURL('image/png') });
  }

  _applyFlow({ bounds }) {
    const src = this.map.getSource('flow');
    if (!src) {
      this.map.addSource('flow', {
        type: 'image',
        url: this._flow.canvas.toDataURL('image/png'),
        coordinates: bounds,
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
    // visibility and keep the layer above overlays + terrain on re-apply.
    this.setFlowVisible(this._flowVisible);
    this.map.moveLayer('flow');
  }

  setFlowVisible(visible) {
    this._flowVisible = visible;
    if (this._flow) this._flow.setVisible(visible);
    if (this._ready && this.map.getLayer('flow')) {
      this.map.setLayoutProperty('flow', 'visibility', visible ? 'visible' : 'none');
    }
  }

  // Compass dial click: snap the camera back to true north.
  resetNorth() {
    this.map.easeTo({ bearing: 0, duration: 250 });
  }

  // Tear everything down: pause the particle loop, drop the flow source.
  destroy() {
    if (this._flow) this._flow.destroy();
    this._flow = null;
    if (this._ready) {
      if (this.map.getLayer('flow')) this.map.removeLayer('flow');
      if (this.map.getSource('flow')) this.map.removeSource('flow');
    }
    this.map.remove();
  }

  resize() {
    this.map.resize();
  }
}