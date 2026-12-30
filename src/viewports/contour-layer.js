// src/viewports/contour-layer.js — vector contour lines generated on the
// client from the terrarium DEM the viewport already uses for 3D terrain.
// Replaces the stretched National Map WMS: sparse 100-foot interval, thin
// anti-aliased strokes, and satellite imagery visible underneath.

import { contourLines } from '../core/contours.js';
import {
  decodeTerrariumPixel, tilesForBounds, tileToBounds,
} from '../data/terrarium.js';

const INTERVAL_M = 30.48;   // 100-foot contour interval
const TILE = 256;
const MAX_TILES = 36;

export class ContourLayer {
  constructor(map) {
    this.map = map;
    this._seq = 0;
    this._timer = 0;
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
        'line-color': 'rgba(70, 46, 22, 0.85)',
        'line-width': 1,
        'line-opacity': 0.75,
      },
    });
    // Canonical z-order: reference layers sit below roads/labels.
    if (this.map.getLayer('bm-roads')) this.map.moveLayer('bm-contours', 'bm-roads');
    this.map.on('moveend', this._onMove);
    this.map.on('zoomend', this._onMove);
  }

  _schedule() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.update(), 150);
  }

  async update() {
    const seq = ++this._seq;
    const z = Math.min(13, Math.max(12, Math.round(this.map.getZoom())));
    const gb = this.map.getBounds();
    const pw = (gb.getEast() - gb.getWest()) * 0.15;
    const ph = (gb.getNorth() - gb.getSouth()) * 0.15;
    const bounds = {
      west: gb.getWest() - pw, east: gb.getEast() + pw,
      south: gb.getSouth() - ph, north: gb.getNorth() + ph,
    };
    const tiles = tilesForBounds(bounds, z).slice(0, MAX_TILES);
    if (!tiles.length) return;
    const minX = Math.min(...tiles.map(t => t.x)), maxX = Math.max(...tiles.map(t => t.x));
    const minY = Math.min(...tiles.map(t => t.y)), maxY = Math.max(...tiles.map(t => t.y));
    const gw = (maxX - minX + 1) * TILE, gh = (maxY - minY + 1) * TILE;
    const grid = new Float32Array(gw * gh);
    await Promise.all(tiles.map(t => this._loadTile(t, minX, minY, grid, gw)));
    if (seq !== this._seq) return;
    const features = [];
    for (const segs of contourLines(grid, gw, gh, INTERVAL_M)) {
      for (const [p, q] of segs) {
        features.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: [
            this._toLonLat(p[0], p[1], minX, minY, z),
            this._toLonLat(q[0], q[1], minX, minY, z),
          ] },
        });
      }
    }
    this.map.getSource('contours').setData({ type: 'FeatureCollection', features });
  }

  async _loadTile(t, minX, minY, grid, gw) {
    const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${t.z}/${t.x}/${t.y}.png`;
    try {
      const resp = await fetch(url);
      if (!resp.ok) return;
      const bmp = await createImageBitmap(await resp.blob());
      const cv = new OffscreenCanvas(TILE, TILE);
      const ctx = cv.getContext('2d');
      ctx.drawImage(bmp, 0, 0);
      const d = ctx.getImageData(0, 0, TILE, TILE).data;
      const ox = (t.x - minX) * TILE, oy = (t.y - minY) * TILE;
      for (let py = 0; py < TILE; py++) {
        for (let px = 0; px < TILE; px++) {
          const i = (py * TILE + px) * 4;
          grid[(oy + py) * gw + ox + px] = decodeTerrariumPixel(d[i], d[i + 1], d[i + 2]);
        }
      }
    } catch { /* missing tile: leave zeros */ }
  }

  _toLonLat(px, py, minX, minY, z) {
    const tx = minX + Math.floor(px / TILE), ty = minY + Math.floor(py / TILE);
    const box = tileToBounds(tx, ty, z);
    const fx = (px % TILE) / TILE, fy = (py % TILE) / TILE;
    return [
      box.west + fx * (box.east - box.west),
      box.north - fy * (box.north - box.south),
    ];
  }
}