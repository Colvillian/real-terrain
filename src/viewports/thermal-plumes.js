// src/viewports/thermal-plumes.js — true-3D rising thermal columns. Screen-
// space canvas: every point is a real world coordinate (lon, lat, z metres
// ASL) projected through MapLibre's 3D camera each frame, so columns stand on
// the heated ground and their tops shear into the aloft canopy above.
//
// Each plume draws as one tapered ribbon: wide warm base on the seed cell,
// narrowing and brightening toward the head, bending downwind across the shear
// band where the canopy wind takes over. Calm canopy air leaves it vertical.

import { createPlumePool, stepPlumes, readPlumeTrail, PLUME_TRAIL, PLUME_BASE, PLUME_CAP } from '../core/thermal-plumes.js';
import { project3 } from './proj3.js';

const SEED = 20261231, SPEED_SCALE = 20; // seed / visual m/s multiplier
const MAX_DT = 0.05;
const GOLD = [255, 200, 96], BURNT = [226, 68, 38]; // weak -> strong plume
const BASE_W = 3.0, HEAD_W = 1.0;   // ribbon width at ground base / at head
const HEAD_A = 0.75;                // head alpha at full strength
const HEAD_R = 1.1;                 // head dot radius (canvas px)

const lerp = (a, b, t) => a + (b - a) * t;
const mix3 = (a, b, t) => [
  Math.round(lerp(a[0], b[0], t)),
  Math.round(lerp(a[1], b[1], t)),
  Math.round(lerp(a[2], b[2], t)),
];

export class ThermalPlumes {
  // map: the MapLibre map; patch: TerrainPatch whose bounds give lon/lat.
  constructor({ map, patch }) {
    this.map = map;
    const [sw, , ne] = patch.bounds;
    this._west = sw[0]; this._east = ne[0];
    this._south = sw[1]; this._north = ne[1];
    this._dlon = ne[0] - sw[0]; this._dlat = ne[1] - sw[1];
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;';
    map.getContainer().appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.resize();
    this.pool = createPlumePool(PLUME_CAP, SEED);
    this._density = 1;
    this._active = PLUME_BASE;
    this._wind = null;
    this._aloft = null;
    this.visible = false;
    this._raf = 0;
    this._last = 0;
    this._pts = new Float32Array(PLUME_TRAIL * 3); // readPlumeTrail scratch
    this._sx = new Float32Array(PLUME_TRAIL + 2);  // screen scratch, newest-first
    this._sy = new Float32Array(PLUME_TRAIL + 2);
    this._p = new Float32Array(2);
    this._tick = this._tick.bind(this);
    this._onVisibility = () => { if (document.hidden) this._stop(); else this._maybeStart(); };
    document.addEventListener('visibilitychange', this._onVisibility);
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

  setWind(wind) { this._wind = wind; this._maybeStart(); }
  setAloft(aloft) { this._aloft = aloft; this._maybeStart(); }

  setVisible(visible) {
    this.visible = visible;
    // Hide AND wipe: stopping the loop alone leaves the last frame frozen on
    // screen, so the pill would look dead on the first click.
    this.canvas.style.display = visible ? '' : 'none';
    if (visible) this._maybeStart();
    else { this._stop(); this.ctx.clearRect(0, 0, this._w, this._h); }
  }

  setDensity(density) {
    const d = Math.max(0.5, Math.min(2, density));
    this._density = d;
    this._active = Math.round(PLUME_BASE * d);
  }

  _maybeStart() {
    if (this.visible && this._wind && this._aloft && !this._raf && !document.hidden) this._start();
  }

  _start() {
    this._last = performance.now();
    this._raf = requestAnimationFrame(this._tick);
  }

  _stop() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
  }

  _tick(now) {
    const dt = Math.min(MAX_DT, (now - this._last) / 1000);
    this._last = now;
    stepPlumes(this.pool, { wind: this._wind, aloft: this._aloft }, dt, {
      speedScale: SPEED_SCALE, activeCount: this._active,
    });
    this._draw();
    this._raf = requestAnimationFrame(this._tick);
  }

  _proj(lon, lat, z, out) {
    project3(this.map, this._w, this._h, lon, lat, z, out);
  }

  _draw() {
    const { ctx } = this;
    ctx.clearRect(0, 0, this._w, this._h);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = 0; i < this._active; i++) this._drawPlume(i);
  }

  _drawPlume(i) {
    const { ctx, pool, _pts: pts, _sx: sx, _sy: sy } = this;
    const n = readPlumeTrail(pool, i, pts);
    if (n === 0) return;
    const west = this._west, dlon = this._dlon, north = this._north, dlat = this._dlat;
    const strength = pool.strength[i];
    if (strength <= 0.02) return;
    // Whole ribbon at the head's altitude for the top points; the base stays
    // pinned to the seed cell on the ground so the column stands on its heat.
    const zHead = pool.z[i];
    let count = 0;
    this._proj(west + pool.seedX[i] * dlon, north - pool.seedY[i] * dlat, pool.ground[i], this._p);
    sx[count] = this._p[0]; sy[count] = this._p[1]; count++;
    for (let k = 0; k < n; k++) {
      const j = n - 1 - k; // oldest first
      this._proj(west + pts[j * 3] * dlon, north - pts[j * 3 + 1] * dlat, pts[j * 3 + 2], this._p);
      sx[count] = this._p[0]; sy[count] = this._p[1]; count++;
    }
    this._proj(west + pool.x[i] * dlon, north - pool.y[i] * dlat, zHead, this._p);
    const lx = this._p[0], ly = this._p[1];
    const dx = lx - sx[count - 1], dy = ly - sy[count - 1];
    if (dx * dx + dy * dy > 0.25) { sx[count] = lx; sy[count] = ly; count++; }

    const rgb = mix3(GOLD, BURNT, Math.min(1, strength));
    const alpha = HEAD_A * (0.35 + 0.65 * strength);
    // Tapered ribbon: wide warm base, narrowing bright head.
    for (let k = 0; k < count - 1; k++) {
      const t = k / (count - 1); // 0 at base, 1 at head
      const e = Math.pow(t, 0.8);
      ctx.strokeStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${(alpha * (0.55 + 0.45 * e)).toFixed(3)})`;
      ctx.lineWidth = BASE_W + (HEAD_W - BASE_W) * e;
      ctx.beginPath();
      ctx.moveTo(sx[k], sy[k]);
      ctx.lineTo(sx[k + 1], sy[k + 1]);
      ctx.stroke();
    }
    ctx.fillStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(sx[count - 1], sy[count - 1], HEAD_R, 0, 6.2832);
    ctx.fill();
  }

  destroy() {
    this._stop();
    document.removeEventListener('visibilitychange', this._onVisibility);
    this.canvas.remove();
    this._wind = null;
    this._aloft = null;
  }
}