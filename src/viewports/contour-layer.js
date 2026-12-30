// src/viewports/contour-layer.js — vector contour lines generated on the
// client from the terrarium DEM the viewport already uses for 3D terrain.
// Replaces the stretched National Map WMS: sparse 100-foot interval, thin
// anti-aliased strokes, and satellite imagery visible underneath.
// Generation (tile fetch/decode, marching squares, polyline chaining) runs
// in a module worker; the main thread only posts the tile list and calls
// setData with the finished GeoJSON, so pan/zoom never stalls.

import { tilesForBounds } from '../data/terrarium.js';

const INTERVAL_M = 30.48;   // 100-foot contour interval
const TILE = 256;
const MAX_TILES = 36;

export class ContourLayer {
  constructor(map) {
    this.map = map;
    this._seq = 0;
    this._timer = 0;
    this._ready = false;
    this._onMove = () => this._schedule();
  }

  add() {
    this.map.addSource('contours', {
      type: 'geojson',
      attribution: 'USGS The National Map',
      data: { type: 'FeatureCollection', features: [] },
    });
    this.map.addLayer({
      id: 'bm-contours',
      type: 'line',
      source: 'contours',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#000000',
        'line-width': 1,
        'line-opacity': 0.8,
      },
    });
    // Canonical z-order: reference layers sit below roads/labels.
    if (this.map.getLayer('bm-roads')) this.map.moveLayer('bm-contours', 'bm-roads');
    this._worker = new Worker(new URL('./contour-worker.js', import.meta.url), { type: 'module' });
    this._worker.onmessage = (e) => this._onResult(e.data);
    this.map.on('moveend', this._onMove);
    this.map.on('zoomend', this._onMove);
    // setData before the source is attached to the style fires a source
    // error event; poll for attachment (earlier than the style's load
    // event, which waits for every raster tile) and generate then.
    const poll = () => {
      if (this._ready) return;
      if (this.map.style && this.map.style.getSource('contours')) {
        this._ready = true;
        this._schedule();
        return;
      }
      setTimeout(poll, 150);
    };
    poll();
  }

  _schedule() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.update(), 150);
  }

  update() {
    // The first setData races the style/worker boot and fires a source
    // error event; hold generation until the style's load event.
    if (!this._ready) return;
    // One generation in flight at a time; a newer view during it marks
    // dirty and re-runs when the result lands.
    if (this._inFlight) { this._dirty = true; return; }
    const seq = ++this._seq;
    const z = Math.min(13, Math.max(12, Math.round(this.map.getZoom())));
    const gb = this.map.getBounds();
    const pw = (gb.getEast() - gb.getWest()) * 0.15;
    const ph = (gb.getNorth() - gb.getSouth()) * 0.15;
    const tiles = tilesForBounds({
      west: gb.getWest() - pw, east: gb.getEast() + pw,
      south: gb.getSouth() - ph, north: gb.getNorth() + ph,
    }, z).slice(0, MAX_TILES);
    if (!tiles.length) return;
    const minX = Math.min(...tiles.map(t => t.x)), maxX = Math.max(...tiles.map(t => t.x));
    const minY = Math.min(...tiles.map(t => t.y)), maxY = Math.max(...tiles.map(t => t.y));
    this._worker.postMessage({
      seq, z, tiles, minX, minY,
      gw: (maxX - minX + 1) * TILE, gh: (maxY - minY + 1) * TILE,
      interval: INTERVAL_M,
    });
    this._inFlight = true;
    this._posted = [gb.getWest(), gb.getSouth(), gb.getEast(), gb.getNorth()];
  }

  _onResult({ seq, fc, error, timing, phases }) {
    this._inFlight = false;
    if (seq !== this._seq) return;
    if (error) { console.warn('contours:', error); return; }
    if (this._dirty) {
      this._dirty = false;
      // View unchanged since the generation started: reuse its result.
      const gb = this.map.getBounds();
      const p = this._posted;
      const same = p && Math.abs(gb.getWest() - p[0]) < 1e-9 &&
        Math.abs(gb.getSouth() - p[1]) < 1e-9 &&
        Math.abs(gb.getEast() - p[2]) < 1e-9 &&
        Math.abs(gb.getNorth() - p[3]) < 1e-9;
      if (same) {
        this._lastTiming = timing;
        this._lastPhases = phases;
        this.map.getSource('contours').setData(fc);
        return;
      }
      this.update();
      return;
    }
    this._lastTiming = timing;   // [fetch, marchingSquares, chain] ms
    this._lastPhases = phases;   // { fetch, decode } summed per-tile ms
    this.map.getSource('contours').setData(fc);
  }
}