// src/viewports/turbulence-puffs.js — screen-space wispy puff renderer for
// the collision/seam eddies simulated in core/turbulence-puffs.js. Every
// puff is a real world coordinate (lon, lat, terrainElev + zAgl metres ASL)
// pushed through MapLibre's live 3D camera via proj3, so the wisps float
// above the rock and parallax under pitch. Each puff draws as 3–5 soft
// radial-gradient lobes from two pre-rendered sprites. The palette follows
// the active basemap theme: light grounds (topo/relief) get darker dusty
// smoky-slate / amber-umber wisps at 0.26–0.62 alpha; dark grounds (hybrid/
// sat/lidar) keep pale chalk / silver-mist at 0.24–0.56. Soft radii are
// world metres (rotor ~47 m, parting ~31 m) converted to px per frame with
// a 46 px floor, so they scale gently with zoom and stay readable out wide.
// Owned by FlowCanvas: stepped and drawn on the flow rAF, visible whenever
// Flow is on, scaled by Density + Opacity.

import { createPuffPool, stepPuffs, PUFF_BASE, PUFF_CAP } from '../core/turbulence-puffs.js';
import { project3 } from './proj3.js';

const SEED = 20261015;
const DEG = Math.PI / 180;
const PALETTES = {
  // Light basemaps: dusty smoky-slate / warm amber-umber, readable on cream.
  light: { warm: '122, 92, 62', cool: '84, 92, 104', rotor: [0.36, 0.62], parting: [0.26, 0.50] },
  // Dark basemaps: dusty warm chalk / pale silver-mist, boosted to read.
  dark: { warm: '222, 205, 186', cool: '198, 208, 218', rotor: [0.30, 0.56], parting: [0.24, 0.44] },
};
const ROTOR_D_M = 140, PARTING_D_M = 90;  // soft puff diameters in metres
const ROTOR_RAD_M = 22, PARTING_RAD_M = 15; // lobe offsets in metres

function makeSprite(rgb) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, `rgba(${rgb}, 0.9)`);
  grad.addColorStop(0.55, `rgba(${rgb}, 0.35)`);
  grad.addColorStop(1, `rgba(${rgb}, 0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return c;
}

export class TurbulencePuffs {
  constructor({ map }) {
    this.map = map;
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;';
    map.getContainer().appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.pool = createPuffPool(PUFF_CAP, SEED);
    this._theme = 'light';
    this.sprites = [makeSprite(PALETTES.light.warm), makeSprite(PALETTES.light.cool)];
    this._opacity = 1;
    this._active = PUFF_BASE;
    this._field = null;
    this._elev = null;
    this._west = 0; this._dlon = 1; this._north = 0; this._dlat = 1;
    this._w = 0; this._h = 0;
    this._p = new Float32Array(2);
    this._q = new Float32Array(2);
    this.visible = false;
    this.resize();
  }

  setBasemapTheme(theme) {
    if (theme === this._theme) return;
    this._theme = theme;
    const pal = PALETTES[theme] ?? PALETTES.light;
    this.sprites = [makeSprite(pal.warm), makeSprite(pal.cool)];
  }

  // Screen px per world metre at the patch centre: projects a 30 m eastward
  // offset through the live camera, so puff radii scale gently with zoom.
  _pxPerMeter() {
    const lon = this._west + this._dlon * 0.5;
    const lat = this._north - this._dlat * 0.5;
    project3(this.map, this._w, this._h, lon, lat, 0, this._p);
    const dLon = 30 / (111320 * Math.cos(lat * DEG));
    project3(this.map, this._w, this._h, lon + dLon, lat, 0, this._q);
    const d = Math.hypot(this._q[0] - this._p[0], this._q[1] - this._p[1]);
    return d > 1e-6 ? d / 30 : 0.05;
  }

  resize() {
    const c = this.map.getContainer();
    const w = c.clientWidth, h = c.clientHeight;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this._w = w; this._h = h;
  }

  setField(field, bounds, elevation) {
    this._field = field;
    this._elev = elevation;
    const [sw, , ne] = bounds;
    this._west = sw[0]; this._dlon = ne[0] - sw[0];
    this._north = ne[1]; this._dlat = ne[1] - sw[1];
  }

  setVisible(visible) {
    this.visible = visible;
    this.canvas.style.display = visible ? '' : 'none';
  }

  setDensity(density) {
    this._active = Math.round(PUFF_BASE * Math.max(0.5, Math.min(2, density)));
  }

  setOpacity(opacity) {
    this._opacity = Math.max(0, Math.min(1, opacity));
  }

  step(dt) {
    const f = this._field;
    stepPuffs(this.pool, {
      rotor: f.rotor, parting: f.parting, vx: f.vx, vy: f.vy,
      width: f.width, height: f.height, metersPerPixel: f.metersPerPixel,
      elevation: this._elev,
    }, dt, { activeCount: this._active });
  }

  draw() {
    const { ctx, pool } = this;
    if (this._w !== this.map.getContainer().clientWidth) this.resize();
    ctx.clearRect(0, 0, this._w, this._h);
    if (!this.visible || !this._field) return;
    const f = this._field;
    const pal = PALETTES[this._theme] ?? PALETTES.light;
    const pxM = this._pxPerMeter();
    for (let i = 0; i < pool._active; i++) {
      if (!pool.alive[i] || pool.fade[i] <= 0.01) continue;
      const cx = Math.min(f.width - 1, (pool.x[i] * f.width) | 0);
      const cy = Math.min(f.height - 1, (pool.y[i] * f.height) | 0);
      const lon = this._west + pool.x[i] * this._dlon;
      const lat = this._north - pool.y[i] * this._dlat;
      const z = this._elev[cy * f.width + cx] + pool.zAgl[i]; // absolute ASL
      project3(this.map, this._w, this._h, lon, lat, z, this._p);
      const sx = this._p[0], sy = this._p[1];
      const rotor = pool.type[i] === 0;
      const ar = rotor ? pal.rotor : pal.parting;
      const alpha = (ar[0] + (ar[1] - ar[0]) * pool.strength[i])
        * pool.fade[i] * this._opacity;
      if (alpha <= 0.004) continue;
      const sprite = this.sprites[pool.type[i]];
      const lobes = 3 + ((i + ((pool.phase[i] * 10) | 0)) % 3); // 3–5 wisps
      const base = Math.max(46, Math.min(260,
        (rotor ? ROTOR_D_M : PARTING_D_M) * pxM));
      const radM = (rotor ? ROTOR_RAD_M : PARTING_RAD_M) * pxM;
      for (let k = 0; k < lobes; k++) {
        const ang = pool.phase[i] * 6.283 + k * 2.094;
        const rad = radM * (0.8 + 0.2 * k);
        const s = base * (0.7 + 0.3 * Math.sin(pool.phase[i] * 3 + k));
        ctx.globalAlpha = alpha * (0.75 + 0.25 * Math.cos(ang));
        ctx.drawImage(sprite,
          sx + Math.cos(ang) * rad - s / 2,
          sy + Math.sin(ang) * rad * 0.6 - s / 2, s, s);
      }
    }
    ctx.globalAlpha = 1;
  }

  destroy() {
    this.canvas.remove();
    this._field = null;
    this._elev = null;
  }
}