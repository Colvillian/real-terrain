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
  // Drape the FlowCanvas over the 3D DEM as an animated canvas raster source,
  // positioned above the active overlay layer.
  setFlowField(field, bounds) {
    this._flow = this._flow ?? new FlowCanvas({
      // Animated canvas sources only re-read their canvas when the map
      // renders; an idle map would freeze the trails. Repaint each frame.
      onFrame: () => this.map.triggerRepaint(),
    });
    this._flow.setField(field);
    const pending = { field, bounds };
    this._pendingFlow = pending;
    if (this._ready) this._applyFlow(pending);
  }

  _applyFlow({ bounds }) {
    const src = this.map.getSource('flow');
    if (!src) {
      this.map.addSource('flow', {
        type: 'canvas',
        canvas: this._flow.canvas,
        animate: true,
        coordinates: bounds,
      });
      this.map.addLayer({
        id: 'flow',
        type: 'raster',
        source: 'flow',
        paint: { 'raster-opacity': 0.95 },
      });
      this._forceFlowMipmaps();
    }
    // Canvas-source coordinates are the fixed patch bounds, set once at
    // creation (canvas sources expose no geometry setter); the live canvas
    // contents update every frame. Re-assert visibility and keep the layer
    // above overlays + terrain on every re-apply.
    this.setFlowVisible(this._flowVisible);
    this.map.moveLayer('flow');
  }

  // MapLibre binds canvas-source textures with min filter
  // LINEAR_MIPMAP_NEAREST. A 512×512 canvas with no mipmap chain is an
  // incomplete texture and samples as opaque black, hiding the terrain.
  // Force useMipmap on every upload so the chain stays fresh.
  _forceFlowMipmaps() {
    const src = this.map.getSource('flow');
    const origPrepare = src.prepare.bind(src);
    src.prepare = (...args) => {
      const result = origPrepare(...args);
      const tex = src.texture;
      if (tex && !tex._mipWrapped) {
        tex._mipWrapped = true;
        const origUpdate = tex.update.bind(tex);
        tex.update = (img, opts) => origUpdate(img, { ...opts, useMipmap: true });
      }
      return result;
    };
  }

  setFlowVisible(visible) {
    this._flowVisible = visible;
    if (this._flow) this._flow.setVisible(visible);
    if (this._ready && this.map.getLayer('flow')) {
      this.map.setLayoutProperty('flow', 'visibility', visible ? 'visible' : 'none');
      // Nudge the canvas source whenever Flow is on; never paused by Time.
      const src = this.map.getSource('flow');
      src?.play?.();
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