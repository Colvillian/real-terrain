// src/viewports/env-debug.js — green envelope debug overlay.
// Draws the ridge-line envelope the aloft wind rides as a green projected
// line mesh, with the ground beneath it in faint white, so hug-on-crest and
// bridge-in-valley behaviour can be inspected against the painted relief.
// Pure debug aid: nothing else reads it. Redraws on every camera move.

import { project3 } from './proj3.js';

const ENV_ROW = 16, ENV_COL = 7;    // envelope mesh sampling strides (patch px)
const GND_ROW = 24, GND_COL = 12;   // ground mesh strides (coarser, fainter)

export class EnvDebug {
  // map: the MapLibre map; patch: TerrainPatch whose bounds give lon/lat and
  // whose elevation array is the white ground mesh.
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
    this.field = null;
    this.visible = false;
    this._p = new Float32Array(2); // project3() scratch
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

  setField(aloft) {
    this.field = aloft;
    this._draw();
  }

  setVisible(visible) {
    this.visible = visible;
    this.canvas.style.display = visible ? '' : 'none';
    if (visible) this._draw();
  }

  _draw() {
    if (!this.visible || !this.field) return;
    const { ctx } = this;
    ctx.clearRect(0, 0, this._w, this._h);
    const { width: W, height: H, envelopeZ: env } = this.field;
    const elev = this.patch.elevation;
    const west = this._west, dlon = this._dlon, north = this._north, dlat = this._dlat;
    const proj = (x, y, z) => {
      project3(this.map, this._w, this._h,
        west + (x / (W - 1)) * dlon, north - (y / (H - 1)) * dlat, z, this._p);
      return this._p;
    };
    // Ground: faint white mesh beneath the envelope.
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    for (let y = 6; y < H; y += GND_ROW) {
      ctx.beginPath();
      let started = false;
      for (let x = 0; x < W; x += GND_COL) {
        const p = proj(x, y, elev[y * W + x]);
        if (started) ctx.lineTo(p[0], p[1]);
        else { ctx.moveTo(p[0], p[1]); started = true; }
      }
      ctx.stroke();
    }
    // Envelope: the green ridge-line surface the wind rides.
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(0,255,0,0.9)';
    for (let y = 8; y < H; y += ENV_ROW) {
      ctx.beginPath();
      let started = false;
      for (let x = 0; x < W; x += ENV_COL) {
        const p = proj(x, y, env[y * W + x]);
        if (started) ctx.lineTo(p[0], p[1]);
        else { ctx.moveTo(p[0], p[1]); started = true; }
      }
      ctx.stroke();
    }
  }

  destroy() {
    this.map.off('move', this._onMove);
    this.canvas.remove();
    this.field = null;
  }
}
