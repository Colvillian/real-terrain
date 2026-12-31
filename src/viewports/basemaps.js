// src/viewports/basemaps.js — pure basemap catalog. No DOM, no MapLibre.
//
// Each basemap declares:
//   base      raster layer ids drawn beneath the sun-synced hillshade,
//   reference raster layer ids drawn above the semi-transparent science
//             overlay (contours/roads/labels) but beneath the flow particles,
//   hillshade which sun-synced hillshade preset applies (see below).
// Layer ids reference BASEMAP_SOURCES; the stack builder adds them all once
// and setBasemap() only toggles visibility — the map style is never rebuilt.

export const DEFAULT_BASEMAP_ID = 'topo';

// Terrarium DEM tiles. Used twice on purpose: 'dem' drives 3D terrain and a
// second copy 'dem-shade' feeds the hillshade layer, because MapLibre warns
// when one source serves both terrain and hillshade.
export const DEM_TILES =
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

const ESRI_IMAGERY =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const ESRI_TRANSPORT =
  'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}';
const ESRI_PLACES =
  'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';
const USGS_TOPO =
  'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}';
const USGS_RELIEF =
  'https://basemap.nationalmap.gov/arcgis/rest/services/USGSShadedReliefOnly/MapServer/tile/{z}/{y}/{x}';

// Raster source specs (id -> MapLibre raster source). Attribution strings are
// surfaced by the map's AttributionControl.
export const BASEMAP_SOURCES = {
  imagery: {
    type: 'raster', tiles: [ESRI_IMAGERY], tileSize: 256, maxzoom: 19,
    attribution: 'Esri',
  },
  // Contours are NOT a raster source here: the hybrid reference layer
  // 'bm-contours' is vector lines generated client-side by contour-layer.js
  // (the National Map WMS could not render sparse, thin lines at z12+).
  roads: {
    type: 'raster', tiles: [ESRI_TRANSPORT], tileSize: 256, maxzoom: 19,
    attribution: 'Esri',
  },
  labels: {
    type: 'raster', tiles: [ESRI_PLACES], tileSize: 256, maxzoom: 19,
    attribution: 'Esri',
  },
  topo: {
    type: 'raster', tiles: [USGS_TOPO], tileSize: 256, maxzoom: 16,
    attribution: 'USGS The National Map',
  },
  // minzoom 12: USGSShadedReliefOnly has no tiles below z12 over the Pacific
  // Northwest (verified 404s at z9-11), so deeper tiles only.
  // The 3DEP multidirectional hillshade WMS that used to ride on top was
  // dropped: its server-rendered tiles took 8-10 s each, its bbox template
  // produced near-duplicate URLs that re-requested every tile, and the
  // renderer crashed once under the load. It also added nothing visually —
  // white relief on a white background. Depth now comes from the sun-synced
  // hillshade preset below.
  lidarBase: {
    type: 'raster', tiles: [USGS_RELIEF], tileSize: 256, minzoom: 12, maxzoom: 16,
    attribution: 'USGS The National Map',
    // The service raster is near-white; trimming brightness keeps the
    // sun-synced hillshade's shadows readable instead of washing out.
    paint: { 'raster-brightness-max': 0.62, 'raster-contrast': 0.6 },
  },
};

// The switchable catalog. `relief` is the dark background layer plus the full
// sun-synced hillshade — no raster at all.
export const BASEMAPS = {
  hybrid: {
    label: 'Hybrid',
    base: ['imagery'],
    reference: ['contours', 'roads', 'labels'],
    hillshade: 'light',
    theme: 'dark',
  },
  satellite: {
    label: 'Sat',
    base: ['imagery'],
    reference: [],
    hillshade: 'light',
    theme: 'dark',
  },
  topo: {
    label: 'Topo',
    base: ['topo'],
    reference: [],
    hillshade: 'none',
    theme: 'light',
  },
  lidar: {
    label: 'LiDAR',
    base: ['lidarBase'],
    reference: [],
    hillshade: 'lidar',
    theme: 'dark',
  },
  relief: {
    label: 'Relief',
    base: [],
    reference: [],
    hillshade: 'full',
    theme: 'light',
  },
};

// Sun-synced hillshade presets: exaggeration plus shadow/highlight alpha.
// `light` keeps 3D relief subtly visible over imagery; `full` carries relief.
export const HILLSHADE_PRESETS = {
  full: { exaggeration: 1.0, shadowAlpha: 0.6, highlightAlpha: 0.7 },
  light: { exaggeration: 0.3, shadowAlpha: 0.3, highlightAlpha: 0.35 },
  // LiDAR: the shaded-relief raster is near-white, so directional shading
  // carries the relief; strong enough to carve ridges out of the white.
  lidar: { exaggeration: 0.85, shadowAlpha: 0.65, highlightAlpha: 0.3 },
  none: null,
};
