// src/viewports/turbulence-puffs.js — screen-space streaky-wisp renderer for
// the collision/seam eddies simulated in core/turbulence-puffs.js. Every
// puff is a real world coordinate (lon, lat, terrainElev + zAgl metres ASL)
// pushed through MapLibre's live 3D camera via proj3, so the wisps float
// above the rock and parallax under pitch. Each puff draws as 3–4 stretched
// feathered elliptical lobes (~2.2:1) staggered along the roll/orbit tangent
// and gently rotating with phase — a streaky wisp, never a round blotch.
// The palette is color-coded and theme-aware: warm-meets-cold collisions
// (rotors) render magenta — deep 192,40,168 on light grounds, bright
// 240,76,224 on dark; separating/parting air renders blue — deep 32,116,224
// on light, bright 88,196,255 on dark. Soft spans are world metres (rotor
// ~100 m, parting ~70 m) converted to px per frame with a 32/24 px floor, so
// they scale gently with zoom and stay readable out wide. Owned by FlowCanvas:
// stepped and drawn on the flow rAF, visible whenever Flow is on, scaled by
// Density + Opacity.

import { createPuffPool, stepPuffs, PUFF_BASE, PUFF_CAP } from '../core/turbulence-puffs.js';
import { project3 } from './proj3.js';

const SEED = 20261015;
const DEG = Math.PI / 180;
const PALETTES = {
  // Light basemaps (topo/relief): deep magenta rotors, deep blue partings.
  light: {
    rotor: '192, 40, 168', parting: '32, 116, 224',
    rotorA: [0.32, 0.46], partingA: [0.28, 0.42],
  },
  // Dark basemaps (hybrid/sat/lidar): bright magenta, bright cyan-blue.
  dark: {
    rotor: '240, 76, 224', parting: '88, 196, 255',
    rotorA: [0.28, 0.44], partingA: [0.24, 0.40],
  },
};
const ROTOR_SPAN_M = 100, PARTING_SPAN_M = 70;   // soft lobe spans in metres
const ROTOR_FLOOR_PX = 32, PARTING_FLOOR_PX = 24; // px floors at wide zoom
const LOBE_ASPECT = 2.2;                          // long:short lobe ratio
const SPRITE_W = 128, SPRITE_H = 58;              // ≈ 2.2:1 feathered ellipse

function makeWispSprite(rgb) {
  const c = document.createElement('canvas');
  c.width = SPRITE_W; c.height = SPRITE_H;
  const g = c.getContext('2d');
  // Squash a radial gradient into a 2.2:1 feathered ellipse: bright core,
  // soft mid, fully transparent rim — a streak, not a disc.
  g.translate(SPRITE_W / 2, SPRITE_H / 2);
  g.scale(1, SPRITE_H / SPRITE_W);
  const grad = g.createRadialGradient(0, 0, 2, 0, 0, SPRITE_W / 2 - 3);
  grad.addColorStop(0, `rgba(${rgb}, 0.95)`);
  grad.addColorStop(0.5, `rgba(${rgb}, 0.38)`);
  grad.addColorStop(1, `rgba(${rgb}, 0)`);
  g.fillStyle = grad;
  g.fillRect(-SPRITE_W / 2, -SPRITE_H / 2, SPRITE_W, SPRITE_H);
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
    this.sprites = [makeWispSprite(PALETTES.light.rotor), makeWispSprite(PALETTES.light.parting)];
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
    this.sprites = [makeWispSprite(pal.rotor), makeWispSprite(pal.parting)];
  }

  // Screen px per world metre at the patch centre: projects a 30 m eastward
  // offset through the live camera, so puff sizes scale gently with zoom.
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
      const ar = rotor ? pal.rotorA : pal.partingA;
      const a0 = (ar[0] + (ar[1] - ar[0]) * pool.strength[i])
        * pool.fade[i] * this._opacity;
      if (a0 <= 0.004) continue;
      // Cluster tangent: rotors oscillate gently about their roll axis;
      // partings ride the orbit tangent (phase + 0.9 rad/s, matching the
      // core orbit rate). Lobes stagger along it, long axes aligned.
      const tang = rotor
        ? pool.rollAng[i] + 0.35 * Math.sin(pool.phase[i] + pool.age[i] * 0.9)
        : pool.phase[i] + 0.9 * pool.age[i] + 1.5708;
      const base = Math.min(300, Math.max(
        rotor ? ROTOR_FLOOR_PX : PARTING_FLOOR_PX,
        (rotor ? ROTOR_SPAN_M : PARTING_SPAN_M) * pxM));
      const lobes = 3 + ((i + ((pool.phase[i] * 10) | 0)) % 2); // 3–4 wisps
      const sprite = this.sprites[pool.type[i]];
      const ca = Math.cos(tang), sa = Math.sin(tang);
      const len = base, wid = base / LOBE_ASPECT;
      for (let k = 0; k < lobes; k++) {
        const mid = (lobes - 1) / 2;
        const off = (k - mid) * base * 0.42;
        const sc = 0.82 + 0.18 * Math.sin(pool.phase[i] * 3 + k * 2.1);
        ctx.globalAlpha = a0 * (0.62 + 0.38 * (1 - k / lobes));
        ctx.save();
        ctx.translate(sx + ca * off, sy + sa * off);
        ctx.rotate(tang + 0.12 * (k - mid));
        ctx.drawImage(sprite, -len * sc / 2, -wid * sc / 2, len * sc, wid * sc);
        ctx.restore();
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