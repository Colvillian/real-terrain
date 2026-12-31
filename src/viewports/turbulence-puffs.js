// src/viewports/turbulence-puffs.js — screen-space wispy puff renderer for
// the collision/seam eddies simulated in core/turbulence-puffs.js. Every
// puff is a real world coordinate (lon, lat, terrainElev + zAgl metres ASL)
// pushed through MapLibre's live 3D camera via proj3, so the wisps float
// above the rock and parallax under pitch. Each puff draws as 3–5 soft
// radial-gradient lobes from two pre-rendered sprites: rotor puffs in dusty
// warm chalk / pale amber-violet, parting puffs in fainter cool silver-mist.
// Owned by FlowCanvas: stepped and drawn on the flow rAF, visible whenever
// Flow is on, scaled by the Density and Opacity sliders.

import { createPuffPool, stepPuffs, PUFF_BASE, PUFF_CAP } from '../core/turbulence-puffs.js';
import { project3 } from './proj3.js';

const SEED = 20261015;
const WARM = '222, 205, 186';   // dusty warm chalk / pale amber-violet
const COOL = '198, 208, 218';   // pale silver-mist
const ROTOR_A_LO = 0.10, ROTOR_A_HI = 0.24;
const PARTING_A_LO = 0.08, PARTING_A_HI = 0.18;
const ROTOR_LOBE = 30, PARTING_LOBE = 22; // sprite base size (canvas px)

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
    this.sprites = [makeSprite(WARM), makeSprite(COOL)];
    this._opacity = 1;
    this._active = PUFF_BASE;
    this._field = null;
    this._elev = null;
    this._west = 0; this._dlon = 1; this._north = 0; this._dlat = 1;
    this._w = 0; this._h = 0;
    this._p = new Float32Array(2);
    this.visible = false;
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
      const aLo = rotor ? ROTOR_A_LO : PARTING_A_LO;
      const aHi = rotor ? ROTOR_A_HI : PARTING_A_HI;
      const alpha = (aLo + (aHi - aLo) * pool.strength[i])
        * pool.fade[i] * this._opacity;
      if (alpha <= 0.004) continue;
      const sprite = this.sprites[pool.type[i]];
      const lobes = 3 + ((i + ((pool.phase[i] * 10) | 0)) % 3); // 3–5 wisps
      const base = rotor ? ROTOR_LOBE : PARTING_LOBE;
      for (let k = 0; k < lobes; k++) {
        const ang = pool.phase[i] * 6.283 + k * 2.094;
        const rad = rotor ? 5 + k * 2.5 : 9 + k * 3.5;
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