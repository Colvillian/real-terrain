// src/viewports/basemaps.js — pure basemap catalog. No DOM, no MapLibre.
//
// Each basemap declares:
//   base      raster layer ids drawn beneath the sun-synced hillshade,
//   reference raster layer ids drawn above the semi-transparent science
//             overlay (contours/roads/labels) but beneath the flow particles,
//   hillshade which sun-synced hillshade preset applies (see below).
// Layer ids reference BASEMAP_SOURCES; the stack builder adds them all once
// and setBasemap() only toggles visibility — the map style is never rebuilt.

export const DEFAULT_BASEMAP_ID = 'hybrid';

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
// USGS National Map contours WMS. The service only renders a layer when the
// requested bbox is small enough for its internal store at that scale: id 18
// (intermediate contours) is the line layer verified to render at exact z12
// and z13 tile bboxes over Kettle Crest, so tiles stay native-resolution
// instead of being stretched. Label layers (e.g. 19) are omitted — they
// render as huge white blobs at this tile size.
const CONTOURS_WMS =
  'https://carto.nationalmap.gov/arcgis/services/contours/MapServer/WMSServer' +
  '?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=18&STYLES=&FORMAT=image/png32' +
  '&TRANSPARENT=TRUE&CRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX={bbox-epsg-3857}';
const USGS_TOPO =
  'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}';
const USGS_RELIEF =
  'https://basemap.nationalmap.gov/arcgis/rest/services/USGSShadedReliefOnly/MapServer/tile/{z}/{y}/{x}';
const DEPTH_HILLSHADE_WMS =
  'https://elevation.nationalmap.gov/arcgis/services/3DEPElevation/ImageServer/WMSServer' +
  '?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=3DEPElevation:Hillshade%20Multidirectional' +
  '&STYLES=&FORMAT=image/png32&TRANSPARENT=TRUE&CRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX={bbox-epsg-3857}';

// Raster source specs (id -> MapLibre raster source). Attribution strings are
// surfaced by the map's AttributionControl.
export const BASEMAP_SOURCES = {
  imagery: {
    type: 'raster', tiles: [ESRI_IMAGERY], tileSize: 256, maxzoom: 19,
    attribution: 'Esri',
  },
  // maxzoom 13: id 18 renders down to exact z13 tile bboxes (~4.9 km);
  // deeper zooms reuse z13 tiles instead of requesting empty ones.
  contours: {
    type: 'raster', tiles: [CONTOURS_WMS], tileSize: 256, maxzoom: 13,
    attribution: 'USGS The National Map',
  },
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
  lidarBase: {
    type: 'raster', tiles: [USGS_RELIEF], tileSize: 256, minzoom: 12, maxzoom: 16,
    attribution: 'USGS The National Map',
  },
  lidarHillshade: {
    type: 'raster', tiles: [DEPTH_HILLSHADE_WMS], tileSize: 256, maxzoom: 16,
    attribution: 'USGS 3DEP',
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
  },
  satellite: {
    label: 'Sat',
    base: ['imagery'],
    reference: [],
    hillshade: 'light',
  },
  topo: {
    label: 'Topo',
    base: ['topo'],
    reference: [],
    hillshade: 'none',
  },
  lidar: {
    label: 'LiDAR',
    base: ['lidarBase', 'lidarHillshade'],
    reference: [],
    hillshade: 'none',
  },
  relief: {
    label: 'Relief',
    base: [],
    reference: [],
    hillshade: 'full',
  },
};

// Sun-synced hillshade presets: exaggeration plus shadow/highlight alpha.
// `light` keeps 3D relief subtly visible over imagery; `full` carries relief.
export const HILLSHADE_PRESETS = {
  full: { exaggeration: 1.0, shadowAlpha: 0.6, highlightAlpha: 0.7 },
  light: { exaggeration: 0.3, shadowAlpha: 0.3, highlightAlpha: 0.35 },
  none: null,
};
