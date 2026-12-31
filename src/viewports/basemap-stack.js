// src/viewports/basemap-stack.js — builds the basemap layer stack once and
// toggles visibility on switch. The map style is never rebuilt, so 3D terrain
// and the animated flow layer keep running through every basemap change.
//
// Canonical z-order, bottom to top:
//   bg → active basemap base rasters → sun-synced hillshade →
//   science overlay → hybrid reference rasters (contours/roads/labels) →
//   flow particles (always last).

import {
  BASEMAPS, BASEMAP_SOURCES, DEFAULT_BASEMAP_ID, DEM_TILES, HILLSHADE_PRESETS,
} from './basemaps.js';

const ALL_SOURCE_IDS = Object.keys(BASEMAP_SOURCES);
const layerId = (sourceId) => `bm-${sourceId}`;

export class BasemapStack {
  constructor(map) {
    this.map = map;
    this.id = DEFAULT_BASEMAP_ID;
  }

  // Light vs dark ground: the puff renderer picks its palette from this.
  get theme() { return BASEMAPS[this.id].theme; }

  // Real 3D relief rides its own DEM source ('dem-terrain'), separate from
  // the hillshade's 'dem-shade'. Sharing one source made MapLibre's terrain
  // wrapper fetch tiles into a lightweight cache that never decoded them,
  // leaving the mesh on stale low-zoom tiles and every true-3D layer floating.
  // A dedicated source gives the terrain its own properly-decoding cache.
  // The terrain is set once the view's fit animation settles so the tile
  // cache builds at the final zoom. The patch can arrive after the map's
  // load event; addTerrain is then re-called and _terrain keeps it
  // single-shot.
  //
  // NOTE: when verifying the mesh, read absolute elevation as
  // map.queryTerrainElevation(ll) + map.transform.elevation — the query
  // subtracts the camera's elevation, which otherwise reads as a uniform
  // offset and makes a correct mesh look coarse.
  async addTerrain(patch) {
    if (this._terrain || !patch || !this.map.getSource('dem-terrain')) return;
    this._terrain = true;
    let prev = -1, z = this.map.getZoom();
    while (Math.abs(z - prev) > 0.01) {
      prev = z;
      await new Promise(res => setTimeout(res, 250));
      z = this.map.getZoom();
    }
    this.map.setTerrain({ source: 'dem-terrain', exaggeration: 1.0 });
  }

  // The sun-synced hillshade layer rides its own DEM source copy ('dem-shade')
  // so MapLibre doesn't warn about one source feeding both terrain and
  // hillshade; initial paint matches the hybrid "light" preset. The terrain
  // gets a separate 'dem-terrain' source so its wrapper cache decodes tiles
  // properly instead of sharing the hillshade's.
  addHillshadeLayer() {
    const light = HILLSHADE_PRESETS.light;
    this.map.addSource('dem-shade', {
      type: 'raster-dem',
      tiles: [DEM_TILES],
      encoding: 'terrarium',
      maxzoom: 14,
    });
    this.map.addSource('dem-terrain', {
      type: 'raster-dem',
      tiles: [DEM_TILES],
      encoding: 'terrarium',
      maxzoom: 14,
    });
    this.map.addLayer({
      id: 'hillshade',
      type: 'hillshade',
      source: 'dem-shade',
      paint: {
        'hillshade-exaggeration': light.exaggeration,
        'hillshade-illumination-anchor': 'map',
        'hillshade-shadow-color': `rgba(8, 12, 28, ${light.shadowAlpha})`,
        'hillshade-highlight-color': `rgba(255, 238, 205, ${light.highlightAlpha})`,
        'hillshade-accent-color': 'rgba(130, 150, 200, 0.4)',
      },
    });
  }

  // Add every source + raster layer once (all start hidden except the active
  // basemap's), then apply the initial visibility and hillshade preset.
  addAll() {
    for (const [sourceId, spec] of Object.entries(BASEMAP_SOURCES)) {
      this.map.addSource(sourceId, spec);
      this.map.addLayer({
        id: layerId(sourceId),
        type: 'raster',
        source: sourceId,
        paint: { 'raster-opacity': 1, ...(spec.paint || {}) },
      });
    }
    this.apply();
  }

  set(id) {
    if (!BASEMAPS[id]) return;
    this.id = id;
    this.apply();
  }

  // Toggle raster visibility + hillshade preset for the active basemap.
  apply() {
    const def = BASEMAPS[this.id];
    const visible = new Set([...def.base, ...def.reference]);
    for (const sourceId of ALL_SOURCE_IDS) {
      this.map.setLayoutProperty(
        layerId(sourceId), 'visibility', visible.has(sourceId) ? 'visible' : 'none');
    }
    // The vector contour layer is not a BASEMAP_SOURCES raster; toggle it too.
    if (this.map.getLayer('bm-contours')) {
      this.map.setLayoutProperty(
        'bm-contours', 'visibility', visible.has('contours') ? 'visible' : 'none');
    }
    const preset = HILLSHADE_PRESETS[def.hillshade];
    if (!this.map.getLayer('hillshade')) return;
    this.map.setLayoutProperty('hillshade', 'visibility', preset ? 'visible' : 'none');
    if (!preset) return;
    this.map.setPaintProperty('hillshade', 'hillshade-exaggeration', preset.exaggeration);
    this.map.setPaintProperty(
      'hillshade', 'hillshade-shadow-color', `rgba(8, 12, 28, ${preset.shadowAlpha})`);
    this.map.setPaintProperty(
      'hillshade', 'hillshade-highlight-color',
      `rgba(255, 238, 205, ${preset.highlightAlpha})`);
  }

  // Re-assert the canonical z-order for whichever layers currently exist.
  // moveLayer() promotes to top, so walking the order in sequence lands the
  // stack exactly as declared.
  reorder(overlayIds = []) {
    const def = BASEMAPS[this.id];
    const order = [
      'bg',
      ...def.base.map(layerId),
      'hillshade',
      ...overlayIds,
      ...def.reference.map(layerId),
      'flow',
    ];
    for (const id of order) {
      if (this.map.getLayer(id)) this.map.moveLayer(id);
    }
  }
}
