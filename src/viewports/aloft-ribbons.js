// src/viewports/aloft-ribbons.js — true-3D ridge-to-ridge aloft wind streamers.
// Screen-space canvas: every point is a real world coordinate (lon, lat, z
// metres ASL) projected through MapLibre's 3D camera matrix each frame, so the
// canopy floats above the terrain and parallaxes under pitch. Projection
// (verified vs map.project): x = (lon+180)/360, y = mercator lat, z = alt /
// (2*pi*R*cos(lat)); clip = mercatorMatrix*[x,y,z,1]/w; screen y flips.
//
// Each streamer is a long coherent ribbon riding the ridge-line envelope: it
// arcs crest-to-crest and stays up over the holes instead of diving in. The
// whole ribbon is projected at the head's altitude so a tail never hangs at an
// old ridge height after a descent.

import {
  createAloftPool, stepAloft, readAloftTrail,
  ALOFT_TRAIL, ALOFT_BASE, ALOFT_CAP,
} from '../core/aloft-advect.js';
import { speedAlpha, SPEED_FLOOR } from '../core/particle-advect.js';
import { brighten, rgba, ELECTRIC } from './flow-ribbons.js';

const SEED = 20261230, SPEED_SCALE = 20; // seed / visual m/s multiplier
const MAX_DT = 0.05, TRAIL_EVERY = 24, CALM_MS = 0.4; // stall clamp / record cadence / calm gate
const CIRC = 2 * Math.PI * 6371008.8; // MapLibre's MercatorCoordinate z reference
const ICE = [205, 220, 238];          // silver-ice cool-white base
const HEAD_W = 1.6, TAIL_W = 0.25;    // ribbon width under head / hairline tip
const HEAD_A = 0.85, TAIL_A = 0.02;   // head alpha / transparent tip alpha
const HEAD_R = 1.7;                   // round head dot radius (canvas px)
const HALO = 'rgba(9, 13, 26, 0.30)'; // faint dark casing along the tail
const SHADOW_CLEAR = 0.5, SHADOW_A = 0.26; // wisp above this clearance / alpha
const FLARE_AT = 0.25;                // impact where the magenta flare starts

export class AloftRibbons {
  // map: the MapLibre map; patch: TerrainPatch whose bounds give lon/lat.
  constructor({ map, patch }) {
    this.map = map;
    const [sw, , ne] = patch.bounds; // SW and NE corners
    this._west = sw[0]; this._east = ne[0];
    this._south = sw[1]; this._north = ne[1];
    this._dlon = ne[0] - sw[0]; this._dlat = ne[1] - sw[1];
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;';
    map.getContainer().appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.resize();
    this.pool = createAloftPool(ALOFT_CAP, SEED); // allocated at the 2.0× ceiling
    this._density = 1;
    this._active = ALOFT_BASE; this._calmFade = 1;
    this.field = null;
    this.visible = false;
    this._raf = 0;
    this._last = 0;
    this._pts = new Float32Array(ALOFT_TRAIL * 3); // readAloftTrail scratch
    this._sx = new Float32Array(ALOFT_TRAIL + 2);  // screen scratch, newest-first
    this._sy = new Float32Array(ALOFT_TRAIL + 2);
    this._p = new Float32Array(2);                 // _proj() scratch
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

  setField(aloft) {
    this.field = aloft;
    this._maybeStart();
  }

  setVisible(visible) {
    this.visible = visible;
    if (visible) this._maybeStart();
    else this._stop();
  }

  setDensity(density) {
    const d = Math.max(0.5, Math.min(2, density));
    this._density = d;
    this._active = Math.round(ALOFT_BASE * d);
  }

  _maybeStart() {
    if (this.visible && this.field && !this._raf && !document.hidden) this._start();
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
    // Calm air freezes the pool; fade the canopy out, never hang frozen streamers.
    this._calmFade += ((this.field.windSpeedMs < CALM_MS ? 0 : 1) - this._calmFade) * Math.min(1, 6 * dt);
    stepAloft(this.pool, this.field, dt, {
      speedScale: SPEED_SCALE, trailEvery: TRAIL_EVERY, activeCount: this._active,
    });
    this._draw();
    this._raf = requestAnimationFrame(this._tick);
  }

  // World (lon, lat, z metres) -> screen pixels through the live camera.
  _proj(lon, lat, z, out) {
    const cx = (lon + 180) / 360;
    const cy = (180 - 180 / Math.PI * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))) / 360;
    const cz = z / (CIRC * Math.cos(lat * Math.PI / 180));
    const m = this.map.transform.mercatorMatrix;
    const ax = m[0] * cx + m[4] * cy + m[8] * cz + m[12];
    const ay = m[1] * cx + m[5] * cy + m[9] * cz + m[13];
    const aw = m[3] * cx + m[7] * cy + m[11] * cz + m[15];
    out[0] = (ax / aw * 0.5 + 0.5) * this._w;
    out[1] = (0.5 - ay / aw * 0.5) * this._h;
  }

  _draw() {
    const { ctx } = this;
    ctx.clearRect(0, 0, this._w, this._h);
    if (this._calmFade < 0.02) return; // fully faded: nothing to draw
    ctx.globalAlpha = this._calmFade;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = 0; i < this._active; i++) this._drawParticle(i);
    ctx.globalAlpha = 1;
  }

  _drawParticle(i) {
    const { ctx, pool, _pts: pts, _sx: sx, _sy: sy } = this;
    const n = readAloftTrail(pool, i, pts);
    if (n === 0) return;
    const west = this._west, dlon = this._dlon, north = this._north, dlat = this._dlat;
    // Project the whole ribbon at the head's altitude: a stored tail z would
    // hang at ridge height after a descent and read as a floating dash.
    const z = pool.z[i];
    for (let k = 0; k < n; k++) {
      const j = n - 1 - k; // newest-first
      this._proj(west + pts[j * 3] * dlon, north - pts[j * 3 + 1] * dlat, z, this._p);
      sx[k] = this._p[0]; sy[k] = this._p[1];
    }
    this._proj(west + pool.x[i] * dlon, north - pool.y[i] * dlat, pool.z[i], this._p);
    const lx = this._p[0], ly = this._p[1];
    let count = n;
    const dx = lx - sx[0], dy = ly - sy[0];
    if (dx * dx + dy * dy > 0.25) { // prepend the live head; it never lags
      sx.copyWithin(1, 0, n); sy.copyWithin(1, 0, n);
      sx[0] = lx; sy[0] = ly;
      count = n + 1;
    }
    const clearance = pool.z[i] - pool.ground[i];
    if (clearance > SHADOW_CLEAR) {
      this._proj(west + pool.x[i] * dlon, north - pool.y[i] * dlat, pool.ground[i], this._p);
      const gx = this._p[0], gy = this._p[1];
      ctx.strokeStyle = rgba([9, 13, 26], SHADOW_A);
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(gx, gy);
      ctx.lineTo(gx + (sx[0] - gx) * 0.18, gy + (sy[0] - gy) * 0.18);
      ctx.stroke();
    }
    // Speed-coupled visibility + impact flare toward the electric palette.
    const a = speedAlpha(pool.speed[i]);
    let rgb = a >= 1 ? ICE : brighten(ICE, ((a - SPEED_FLOOR) / (1 - SPEED_FLOOR)) * 0.3);
    const impact = pool.impact[i];
    if (impact > FLARE_AT) {
      const t = Math.min(1, (impact - FLARE_AT) / (1 - FLARE_AT));
      rgb = [
        Math.round(rgb[0] + (ELECTRIC[0] - rgb[0]) * t),
        Math.round(rgb[1] + (ELECTRIC[1] - rgb[1]) * t),
        Math.round(rgb[2] + (ELECTRIC[2] - rgb[2]) * t),
      ];
    }
    if (count === 1) {
      ctx.fillStyle = rgba(rgb, HEAD_A * a);
      ctx.beginPath();
      ctx.arc(sx[0], sy[0], HEAD_R, 0, 6.2832);
      ctx.fill();
      return;
    }
    // Faint dark casing, then the tapered colour ribbon.
    ctx.strokeStyle = HALO;
    ctx.lineWidth = HEAD_W + 1.2;
    ctx.beginPath();
    ctx.moveTo(sx[0], sy[0]);
    for (let k = 1; k < count; k++) ctx.lineTo(sx[k], sy[k]);
    ctx.stroke();
    for (let k = 0; k < count - 1; k++) {
      const t = (count - 1 - k) / (count - 1); // 1 at head, 0 at tail
      const e = Math.pow(t, 1.25);
      ctx.strokeStyle = rgba(rgb, (TAIL_A + (HEAD_A - TAIL_A) * e) * a);
      ctx.lineWidth = TAIL_W + (HEAD_W - TAIL_W) * e;
      ctx.beginPath();
      const ax = k === 0 ? sx[0] : (sx[k] + sx[k - 1]) / 2;
      const ay = k === 0 ? sy[0] : (sy[k] + sy[k - 1]) / 2;
      const last = k === count - 2;
      const bx = last ? sx[count - 1] : (sx[k] + sx[k + 1]) / 2;
      const by = last ? sy[count - 1] : (sy[k] + sy[k + 1]) / 2;
      ctx.moveTo(ax, ay);
      if (k === 0 || last) ctx.lineTo(bx, by);
      else ctx.quadraticCurveTo(sx[k], sy[k], bx, by);
      ctx.stroke();
    }
    ctx.fillStyle = rgba(rgb, HEAD_A * a);
    ctx.beginPath();
    ctx.arc(sx[0], sy[0], HEAD_R, 0, 6.2832);
    ctx.fill();
  }

  destroy() {
    this._stop();
    document.removeEventListener('visibilitychange', this._onVisibility);
    this.canvas.remove();
    this.field = null;
  }
}