import { ViewportAdapter } from './adapter.js';
import { FlowSource } from './flow-source.js';
import { OverlayStack, OVERLAY_IDS } from './overlay-stack.js';
import { AloftRibbons } from './aloft-ribbons.js';
import { EnvDebug } from './env-debug.js';
import { ThermalPlumes } from './thermal-plumes.js';
import { BasemapStack } from './basemap-stack.js';
import { ContourLayer } from './contour-layer.js';
import { RidgeSkeleton } from './ridge-skeleton.js';
import { FlowSeams } from './flow-seams.js';

// MapLibre GL JS viewport implementation.
// ALL MapLibre-specific code lives in this file and nowhere else.
// `maplibregl` is the global exposed by the UMD build loaded in index.html.

export class MapLibreAdapter extends ViewportAdapter {
  constructor(container, options = {}) {
    super();
    this.patch = null;
    this._overlays = new OverlayStack(this); // raster overlay lifecycle
    this._basemaps = null;         // BasemapStack, created on style load
    this._ready = false;
    this._flowSource = null;    // FlowSource, created once the map exists
    this._aloft = null;         // AloftRibbons, created on first setAloftField
    this._aloftVisible = false; // Aloft pill defaults off (app.js layers.aloft)
    this._plume = null;         // ThermalPlumes, created on first setThermalField
    this._plumeVisible = true;  // thermals default on, matching Flow
    this._envDebug = null;      // EnvDebug, created on first setEnvDebugVisible
    this._envDebugVisible = true; // green envelope lines default on
    this._ridges = null;        // RidgeSkeleton, created on first setRidgeSkeleton
    this._ridgesVisible = false; // Ridges HUD pill defaults off
    this._ridgeOpacity = 0.56;  // shared Opacity slider default
    this._seamOpacity = 0.56;   // shared Opacity slider default
    this._flowVisible = true;   // Flow pill defaults on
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
      this._overlays.flush();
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

  // Smooth overlay updates: the stack reuses one canvas + one image source.
  // Repeated calls push a fresh frame via updateImage() — no layer teardown,
  // no flicker while scrubbing.
  setOverlayTexture(id, bounds, rgba) {
    if (!this.patch || !bounds) return;
    this._overlays.set(id, bounds, rgba);
  }

  setOverlayLayerOpacity(id, opacity) {
    this._overlays.setOpacity(id, opacity);
  }

  // Global science-overlay opacity (0..1): applies to existing overlay layers
  // and to any created later. Pure paint change — no physics recomputation.
  setOverlayOpacity(opacity) {
    this._overlays.setGlobal(opacity);
  }

  // Switch basemap: visibility toggles only, style/terrain/flow untouched.
  setBasemap(id) {
    if (!this._basemaps) return;
    this._basemaps.set(id);
    this._seams?.setBasemapTheme(this._basemaps.theme);
    if (this._ready) this._reorder();
  }

  _reorder() {
    this._basemaps?.reorder(OVERLAY_IDS.filter((id) => this.map.getLayer(id)));
  }

  removeOverlay(id) {
    this._overlays.remove(id);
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
  // active overlay (FlowSource owns the image-source lifecycle).
  setFlowField(field, bounds) {
    this._flowSource.setField(field, bounds);
  }

  setFlowVisible(visible) {
    this._flowVisible = visible;
    this._flowSource.setVisible(visible);
  }

  // Magenta rotor & cyan parting seams; visible whenever Heat/Therm is on.
  setFlowSeams(seams) {
    this._seams = this._seams ?? new FlowSeams({ map: this.map, patch: this.patch });
    this._seams.setSeams(seams);
    this._seams.setVisible(this._seamVisible ?? true);
    this._seams.setOpacity(this._seamOpacity);
  }

  // Seams ride the Heat/Therm pill pair, not Flow: toggling Flow only moves
  // the tadpole ribbons.
  setSeamsVisible(visible) {
    this._seamVisible = visible; this._seams?.setVisible(visible);
  }

  setFlowSeamOpacity(opacity) {
    this._seamOpacity = opacity; this._seams?.setOpacity(opacity);
  }

  // Density slider: scales the active particle count (pool pre-allocated).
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
    // The rising plumes ride the Aloft pill too: canopy off = columns off.
    if (this._plume) this._plume.setVisible(visible && this._plumeVisible);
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
    this._plume.setVisible(this._plumeVisible && this._aloftVisible);
  }

  setThermalVisible(visible) {
    this._plumeVisible = visible;
    if (this._plume) this._plume.setVisible(visible && this._aloftVisible);
  }

  setThermalDensity(density) {
    if (this._plume) this._plume.setDensity(density);
  }

  // --- Ridge & finger skeleton ---------------------------------------------
  // Gold/cyan/coral tier lines hugging the rock at exact elevation. The
  // skeleton itself is WeakMap-cached in core/ridge-skeleton.js; the renderer
  // only projects and strokes, redrawing on camera move.
  setRidgeSkeleton(skeleton) {
    this._ridges = this._ridges ?? new RidgeSkeleton({ map: this.map, patch: this.patch });
    this._ridges.setSkeleton(skeleton);
    this._ridges.setVisible(this._ridgesVisible);
    this._ridges.setOpacity(this._ridgeOpacity);
  }

  setRidgesVisible(visible) {
    this._ridgesVisible = visible;
    if (this._ridges) this._ridges.setVisible(visible);
  }

  setRidgesOpacity(opacity) {
    this._ridgeOpacity = opacity;
    if (this._ridges) this._ridges.setOpacity(opacity);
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
    this._ridges?.destroy();
    this._seams?.destroy();
    this.map.remove();
  }

  resize() {
    this.map.resize();
    this._aloft?.resize();
    this._envDebug?.resize();
    this._plume?.resize();
    this._ridges?.resize();
    this._seams?.resize();
  }
}