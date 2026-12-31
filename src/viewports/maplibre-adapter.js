import { ViewportAdapter } from './adapter.js';
import { FlowSource, imageCoords } from './flow-source.js';
import { AloftRibbons } from './aloft-ribbons.js';
import { EnvDebug } from './env-debug.js';
import { ThermalPlumes } from './thermal-plumes.js';
import { BasemapStack } from './basemap-stack.js';
import { ContourLayer } from './contour-layer.js';

// Science overlay layer ids, in canonical z-order slots (above hillshade,
// below hybrid reference rasters).
const OVERLAY_IDS = ['shadows', 'thermal', 'flow-zones', 'landforms'];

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
    this._flowSource = null;    // FlowSource, created once the map exists
    this._aloft = null;         // AloftRibbons, created on first setAloftField
    this._aloftVisible = true;  // aloft defaults on, matching Flow
    this._plume = null;         // ThermalPlumes, created on first setThermalField
    this._plumeVisible = true;  // thermals default on, matching Flow
    this._envDebug = null;      // EnvDebug, created on first setEnvDebugVisible
    this._envDebugVisible = true; // green envelope lines default on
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
    this._flowSource = new FlowSource(this.map);
    // Overlay frames are data URLs that cannot fail to load; the only error
    // an image source ever fires is the AbortError from updateImage when a
    // newer frame supersedes an in-flight load. MapLibre console-errors any
    // ErrorEvent that reaches the top of the evented chain unlistened, so
    // filter it here at the map and surface anything else verbatim.
    this.map.on('error', (e) => {
      if (!(e.error && e.error.name === 'AbortError')) console.error(e.error);
    });
    // Style loads async; queue patch/overlay until it is ready.
    this.map.on('load', () => {
      this._ready = true;
      this._basemaps = new BasemapStack(this.map);
      this._basemaps.addHillshadeLayer();
      this._basemaps.addAll();
      this._contours = new ContourLayer(this.map);
      this._contours.add();
      this._contours.update();
      if (this._hillshadeDir != null) this._applyHillshadeDir();
      // Fit before the terrain is set: addTerrain polls the zoom to stability,
      // and a pre-fit poll would lock the tile cache onto the default zoom.
      if (this.patch) this._fit();
      this._basemaps.addTerrain(this.patch);
      if (this._pendingOverlay) this._drawOverlay(this._pendingOverlay);
      this._flowSource.setReady(true);
      this._reorder();
    });
  }

  setTerrainPatch(patch) {
    this.patch = patch;
    if (this._ready) {
      this._fit();
      this._basemaps.addTerrain(patch);
    }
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
      this.map.addSource(id, { type: 'image', url, coordinates: imageCoords(bounds) });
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
  // Ground flow: FlowCanvas draped over the 3D DEM as a raster above the
  // active overlay (FlowSource owns the image-source lifecycle). Turbulence
  // puffs ride the same canvas tick on a screen-space layer.
  setFlowField(field, bounds, elevation) {
    this._flowSource.setField(field, bounds, elevation);
  }

  setFlowVisible(visible) {
    this._flowSource.setVisible(visible);
  }

  setFlowPuffOpacity(opacity) {
    this._flowSource.setPuffOpacity(opacity);
  }

  // Density slider: scales the active particle count. The pool is allocated
  // once at the 2.0× ceiling, so this never recreates sources or allocates.
  setFlowDensity(density) {
    this._flowSource.setDensity(density);
  }

  // --- Aloft canopy streamers ------------------------------------------------
  // True-3D ridge-to-ridge ribbons on a screen-space canvas above the map. The
  // field is rebuilt per weather scrub in app.js; the renderer owns its own
  // rAF loop and particle pool.
  setAloftField(aloft) {
    this._aloft = this._aloft ?? new AloftRibbons({ map: this.map, patch: this.patch });
    this._aloft.setField(aloft);
    this._aloft.setVisible(this._aloftVisible);
    // Plume columns shear into the same ridge-line envelope the canopy rides.
    this._plume?.setAloft(aloft);
    if (this._envDebugVisible) this._setEnvDebug(true);
  }

  // --- Envelope debug lines ---------------------------------------------
  // Green mesh of the ridge-line envelope the wind rides (white: the ground
  // beneath). Debug aid for inspecting hug/bridge behaviour; deferred until
  // the aloft renderer exists.
  setEnvDebugVisible(visible) {
    this._envDebugVisible = visible;
    if (this._aloft) this._setEnvDebug(visible);
  }

  _setEnvDebug(visible) {
    this._envDebug = this._envDebug ?? new EnvDebug({ map: this.map, patch: this.patch });
    this._envDebug.setField(this._aloft.field);
    this._envDebug.setVisible(visible);
  }

  setAloftVisible(visible) {
    this._aloftVisible = visible;
    if (this._aloft) this._aloft.setVisible(visible);
  }

  setAloftDensity(density) {
    if (this._aloft) this._aloft.setDensity(density);
  }

  // --- Thermal plume columns ------------------------------------------------
  // Rising columns seeded over heated ground; their tops shear into the aloft
  // canopy wind and stand vertical under calm air. Fed the same coupled wind
  // solve the ground flow uses.
  setThermalField(wind) {
    this._plume = this._plume ?? new ThermalPlumes({ map: this.map, patch: this.patch });
    this._plume.setWind(wind);
    this._plume.setVisible(this._plumeVisible);
  }

  setThermalVisible(visible) {
    this._plumeVisible = visible;
    if (this._plume) this._plume.setVisible(visible);
  }

  setThermalDensity(density) {
    if (this._plume) this._plume.setDensity(density);
  }

  // Compass dial click: snap the camera back to true north.
  resetNorth() {
    this.map.easeTo({ bearing: 0, duration: 250 });
  }

  // Tear everything down: pause the particle loops, drop the flow source.
  destroy() {
    this._flowSource?.destroy();
    this._flowSource?.remove();
    this._aloft?.destroy();
    this._envDebug?.destroy();
    this._plume?.destroy();
    this.map.remove();
  }

  resize() {
    this.map.resize();
    this._aloft?.resize();
    this._envDebug?.resize();
    this._plume?.resize();
  }
}