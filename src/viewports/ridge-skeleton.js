// src/viewports/ridge-skeleton.js — 3D elevation-hugging ridge skeleton.
// Every vertex of every tier polyline is projected through the live camera at
// exact absolute elevation (elevationAt + 2 m ASL), so the gold/cyan/coral
// spines hug the rock under any pitch and never float in the sky. A subtle
// dark casing keeps all three tiers readable over light Topo and dark Hybrid.
// Static geometry: redraws on camera move and on skeleton/opacity changes —
// no rAF loop, nothing to stall while the HUD layer is off.

import { project3 } from './proj3.js';
import { elevationAt } from '../core/terrain.js';

// Draw order: tertiary first so primary lands on top.
const TIERS = [
  { key: 'tertiary', color: '#ff7a6b', width: 1.2 },
  { key: 'secondary', color: '#38d9f5', width: 1.7 },
  { key: 'primary', color: '#f5c542', width: 2.4 },
];
const CASING = 'rgba(9, 13, 26, 0.55)'; // subtle dark casing under every tier
const CASING_W = 1.6;                   // extra casing width (canvas px)
const LIFT = 2;                         // metres ASL above the rock: hugs

export class RidgeSkeleton {
  // map: the MapLibre map; patch: TerrainPatch whose bounds give lon/lat and
  // whose elevation array is the rock every vertex stands on.
  constructor({ map, patch }) {
    this.map = map;
    this.patch = patch;
    const [sw, , ne] = patch.bounds; // SW and NE corners
    this._west = sw[0]; this._dlon = ne[0] - sw[0];
    this._north = ne[1]; this._dlat = ne[1] - sw[1];
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;';
    map.getContainer().appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.skeleton = null;
    this.visible = false;
    this.opacity = 0.56; // shared Opacity slider default
    this._p = new Float32Array(2);     // project3() scratch
    this._onMove = () => this._draw();
    map.on('move', this._onMove);
    this.resize();
  }

  resize() {
    const c = this.map.getContainer();
    const w = c.clientWidth, h = c.clientHeight;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this._w = w; this._h = h;
    this._draw();
  }

  setSkeleton(skeleton) {
    this.skeleton = skeleton;
    this._draw();
  }

  setVisible(visible) {
    this.visible = visible;
    this.canvas.style.display = visible ? '' : 'none';
    if (visible) this._draw();
  }

  setOpacity(opacity) {
    this.opacity = opacity;
    this._draw();
  }

  _draw() {
    if (!this.visible || !this.skeleton) return;
    const { ctx } = this;
    ctx.clearRect(0, 0, this._w, this._h);
    const west = this._west, dlon = this._dlon, north = this._north, dlat = this._dlat;
    const W = this.patch.width, H = this.patch.height;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalAlpha = this.opacity;
    for (const tier of TIERS) {
      for (const line of this.skeleton[tier.key]) {
        // Project every vertex at exact ground elevation + LIFT metres ASL.
        const pts = [];
        for (const p of line) {
          const x = p.u * W - 0.5, y = p.v * H - 0.5; // pixel-centre coords
          const z = elevationAt(this.patch, x, y) + LIFT;
          project3(this.map, this._w, this._h,
            west + (x / (W - 1)) * dlon, north - (y / (H - 1)) * dlat, z, this._p);
          pts.push(this._p[0], this._p[1]);
        }
        // Dark casing first, then the tier colour on top.
        for (let pass = 0; pass < 2; pass++) {
          ctx.strokeStyle = pass === 0 ? CASING : tier.color;
          ctx.lineWidth = pass === 0 ? tier.width + CASING_W : tier.width;
          ctx.beginPath();
          ctx.moveTo(pts[0], pts[1]);
          for (let k = 2; k < pts.length; k += 2) ctx.lineTo(pts[k], pts[k + 1]);
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  destroy() {
    this.map.off('move', this._onMove);
    this.canvas.remove();
    this.skeleton = null;
  }
}
