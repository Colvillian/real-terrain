import { ViewportAdapter } from './adapter.js';
import { FlowCanvas } from './flow-canvas.js';
import { VectorCanvas } from './vector-canvas.js';
import { BasemapStack } from './basemap-stack.js';
import { ContourLayer } from './contour-layer.js';

// Science overlay layer ids, in canonical z-order slots (above hillshade,
// below hybrid reference rasters).
const OVERLAY_IDS = ['shadows', 'thermal', 'landforms'];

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
    this._overlayOpacity = 0.55;   // global science-overlay opacity (0..1)
    this._basemaps = null;         // BasemapStack, created on style load
    this._ready = false;
    this._flow = null;          // FlowCanvas, created on first setFlowField
    this._flowVisible = true;
    this._pendingFlow = null;   // { field, bounds } queued until style load
    this._vectors = null;       // VectorCanvas, created on first setFlowField
    this._vectorsVisible = false; // Vectors start Off; the app pill owns it
    this._pendingVectors = null;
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
    this.map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    // Style loads async; queue patch/overlay until it is ready.
    this.map.on('load', () => {
      this._ready = true;
      this._basemaps = new BasemapStack(this.map);
      this._basemaps.addTerrain();
      this._basemaps.addHillshadeLayer();
      this._basemaps.addAll();
      this._contours = new ContourLayer(this.map);
      this._contours.add();
      this._contours.update();
      if (this._hillshadeDir != null) this._applyHillshadeDir();
      if (this.patch) this._fit();
      if (this._pendingOverlay) this._drawOverlay(this._pendingOverlay);
      if (this._pendingFlow) this._applyFlow(this._pendingFlow);
      if (this._pendingVectors) this._applyVectors(this._pendingVectors);
      this._reorder();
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
        paint: { 'raster-opacity': this._opacities[id] ?? this._overlayOpacity },
      });
    }
    // Keep the canonical z-order: overlay above hillshade, flow strictly on top.
    if (this._ready) this._reorder();
  }

  setOverlayLayerOpacity(id, opacity) {
    this._opacities[id] = opacity;
    if (this._ready && this.map.getLayer(id)) {
      this.map.setPaintProperty(id, 'raster-opacity', opacity);
    }
  }

  // Global science-overlay opacity (0..1): applies to existing overlay layers
  // and to any created later. Pure paint change — no physics recomputation.
  setOverlayOpacity(opacity) {
    this._overlayOpacity = Math.min(1, Math.max(0, opacity));
    if (!this._ready) return;
    for (const id of OVERLAY_IDS) {
      if (this.map.getLayer(id)) {
        this.map.setPaintProperty(id, 'raster-opacity', this._overlayOpacity);
      }
    }
  }

  // Switch basemap: visibility toggles only, style/terrain/flow untouched.
  setBasemap(id) {
    if (!this._basemaps) return;
    this._basemaps.set(id);
    if (this._ready) this._reorder();
  }

  _reorder() {
    this._basemaps?.reorder(OVERLAY_IDS.filter((id) => this.map.getLayer(id)));
  }

  removeOverlay(id) {
    if (!this._ready) return;
    if (this.map.getLayer(id)) this.map.removeLayer(id);
    if (this.map.getSource(id)) this.map.removeSource(id);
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
    // Vectors share the same field solve: one computeWindField() drives both
    // the particle ribbons and the arrow grid, and they toggle independently.
    this._vectors = this._vectors ?? new VectorCanvas({
      onFrame: () => this._pushVectors(),
    });
    this._vectors.setField(field);
    const pending = { field, bounds };
    this._pendingFlow = pending;
    this._pendingVectors = pending;
    if (this._ready) {
      this._applyFlow(pending);
      this._applyVectors(pending);
    }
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
    // visibility and restore the canonical z-order (flow strictly on top).
    this.setFlowVisible(this._flowVisible);
    this._reorder();
  }

  setFlowVisible(visible) {
    this._flowVisible = visible;
    if (this._flow) this._flow.setVisible(visible);
    if (this._ready && this.map.getLayer('flow')) {
      this.map.setLayoutProperty('flow', 'visibility', visible ? 'visible' : 'none');
    }
  }

  // --- Slope-wind vector arrows --------------------------------------------
  // Same image-source push path as the flow particles, but redrawn only when
  // the field changes (setField), not every animation frame.
  _pushVectors() {
    const src = this._ready ? this.map.getSource('vectors') : null;
    if (!src || !this._vectors || src._request) return;
    src.updateImage({ url: this._vectors.canvas.toDataURL('image/png') });
  }

  _applyVectors({ bounds }) {
    const src = this.map.getSource('vectors');
    if (!src) {
      this.map.addSource('vectors', {
        type: 'image',
        url: this._vectors.canvas.toDataURL('image/png'),
        coordinates: bounds,
      });
      this.map.addLayer({
        id: 'vectors',
        type: 'raster',
        source: 'vectors',
        paint: { 'raster-opacity': 0.9 },
      });
    }
    this.setVectorsVisible(this._vectorsVisible);
    this._reorder();
  }

  setVectorsVisible(visible) {
    this._vectorsVisible = visible;
    if (this._vectors) this._vectors.setVisible(visible);
    if (this._ready && this.map.getLayer('vectors')) {
      this.map.setLayoutProperty('vectors', 'visibility', visible ? 'visible' : 'none');
    }
  }

  // Compass dial click: snap the camera back to true north.
  resetNorth() {
    this.map.easeTo({ bearing: 0, duration: 250 });
  }

  // Tear everything down: pause the particle loop, drop the flow + vector sources.
  destroy() {
    if (this._flow) this._flow.destroy();
    this._flow = null;
    if (this._vectors) this._vectors.destroy();
    this._vectors = null;
    if (this._ready) {
      if (this.map.getLayer('flow')) this.map.removeLayer('flow');
      if (this.map.getSource('flow')) this.map.removeSource('flow');
      if (this.map.getLayer('vectors')) this.map.removeLayer('vectors');
      if (this.map.getSource('vectors')) this.map.removeSource('vectors');
    }
    this.map.remove();
  }

  resize() {
    this.map.resize();
  }
}