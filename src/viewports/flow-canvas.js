// src/viewports/flow-canvas.js — animated terrain-draped airflow particles.
// Owns an offscreen <canvas> (~2× the patch, capped at 1280px per side) and a
// requestAnimationFrame loop that advects ~550 particles through a
// computeWindField() field and draws each as a smooth curved tapered ribbon:
// a thin transparent tail growing to a crisp rounded head, with a faint dark
// casing for readability over bright Topo/Hybrid/LiDAR basemaps.
//
// Colour tracks local thermal drive: katabatic cyan #38bdf8 → neutral silver
// #cbd5e1 → anabatic amber #fbbf24. The frame is cleared with clearRect every
// tick (no destination-out ghost fade); tails come entirely from the particle
// ring buffer in core/particle-advect.js. The loop pauses cleanly while the
// tab is hidden or Flow is toggled off, and is fully decoupled from the Time
// Play/Pause clock: wind streams keep advecting whenever Flow is On.

import { createParticlePool, stepParticles, readTrail, TRAIL } from '../core/particle-advect.js';

const PARTICLES = 550;        // ~450–650 keeps frame times smooth on mobile
const SEED = 20261015;
const SPEED_SCALE = 320;      // visual multiplier over physical m/s
const MAX_DT = 0.05;          // s: clamp after tab stalls
const STALL = 0.05;           // m/s: respawn threshold
const MAX_SIDE = 1280;        // offscreen canvas cap per side
const MIN_SIDE = 512;
const MIN_TAIL_PX = 16;       // minimum visible tail at light thermal speeds
const HEAD_W = 2.4;           // ribbon head width (canvas px)
const TAIL_W = 0.5;           // ribbon tail width (canvas px)
const HEAD_A = 0.95;          // ribbon head alpha
const TAIL_A = 0.10;          // ribbon tail alpha (fades to transparent)
const HALO = 'rgba(9, 13, 26, 0.32)';   // faint dark casing
const HALO_W = HEAD_W + 1.5;

const CYAN = [56, 189, 248];    // #38bdf8 katabatic
const SILVER = [203, 213, 225]; // #cbd5e1 neutral
const AMBER = [251, 191, 36];   // #fbbf24 anabatic

// Thermal drive -> ribbon colour: silver at neutral, toward cyan (downslope)
// or amber (upslope) with |drive|.
function ribbonRgb(thermal) {
  const t = Math.min(1, Math.abs(thermal) / 0.8);
  const target = thermal >= 0 ? AMBER : CYAN;
  return [
    Math.round(SILVER[0] + (target[0] - SILVER[0]) * t),
    Math.round(SILVER[1] + (target[1] - SILVER[1]) * t),
    Math.round(SILVER[2] + (target[2] - SILVER[2]) * t),
  ];
}

// CSS colour strings are built once per (rgb, alpha-tenth) and cached: the
// ribbon re-strokes ~4,400 segments per frame and must not allocate per stroke.
const COLOR_CACHE = new Map();
function rgba(rgb, alpha) {
  const a10 = Math.max(0, Math.min(10, Math.round(alpha * 10)));
  const key = rgb[0] * 100000 + rgb[1] * 1000 + rgb[2] * 10 + a10;
  let s = COLOR_CACHE.get(key);
  if (s === undefined) {
    s = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(a10 / 10).toFixed(1)})`;
    COLOR_CACHE.set(key, s);
  }
  return s;
}

export class FlowCanvas {
  // onFrame (optional): called after every drawn frame. The MapLibre adapter
  // uses it to push the canvas through its image-source updateImage() path.
  constructor({ onFrame } = {}) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = MIN_SIDE;
    this.canvas.height = MIN_SIDE;
    this.ctx = this.canvas.getContext('2d');
    this.pool = createParticlePool(PARTICLES, SEED);
    this.field = null;
    this.visible = false;
    this._onFrame = onFrame ?? null;
    this._raf = 0;
    this._last = 0;
    this._pts = new Float32Array(TRAIL * 2);   // readTrail scratch (normalized)
    this._xs = new Float32Array(TRAIL + 1);    // pixel scratch, newest-first
    this._ys = new Float32Array(TRAIL + 1);
    this._tick = this._tick.bind(this);
    this._onVisibility = () => {
      if (document.hidden) this._stop();
      else this._maybeStart();
    };
    document.addEventListener('visibilitychange', this._onVisibility);
  }

  setField(field) {
    this.field = field;
    // Offscreen canvas ≈ 2× the patch resolution, capped for texture upload.
    const w = Math.min(MAX_SIDE, Math.max(MIN_SIDE, field.width * 2));
    const h = Math.min(MAX_SIDE, Math.max(MIN_SIDE, field.height * 2));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this._maybeStart();
  }

  setVisible(visible) {
    this.visible = visible;
    if (visible) this._maybeStart();
    else this._stop();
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
    stepParticles(this.pool, this.field, dt, { speedScale: SPEED_SCALE, stallSpeed: STALL });
    this._draw();
    if (this._onFrame) this._onFrame();
    this._raf = requestAnimationFrame(this._tick);
  }

  _draw() {
    const { ctx, pool } = this;
    // Clean clear every frame — tails come from the ring buffer, not ghosting.
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = 0; i < pool.count; i++) this._drawParticle(i);
  }

  // One tapered ribbon: faint dark casing under a smooth quadratic curve that
  // widens and brightens from tail to head. Points are stored newest-first so
  // the head sits at index 0 and any minimum-length extension lands at the end.
  _drawParticle(i) {
    const { ctx, pool, _pts: pts, _xs: xs, _ys: ys } = this;
    const n = readTrail(pool, i, pts);
    const W = this.canvas.width, H = this.canvas.height;
    let count = n;
    for (let k = 0; k < n; k++) {
      xs[k] = pts[(n - 1 - k) * 2] * W;
      ys[k] = pts[(n - 1 - k) * 2 + 1] * H;
    }
    if (n >= 2) {
      // Guarantee a visible tail at light winds: extend behind the oldest
      // point along the direction of travel when the trail is too short.
      const tx = xs[n - 1] - xs[n - 2], ty = ys[n - 1] - ys[n - 2];
      const tl = Math.hypot(tx, ty);
      const len = Math.hypot(xs[0] - xs[n - 1], ys[0] - ys[n - 1]);
      if (tl > 1e-6 && len < MIN_TAIL_PX) {
        const push = (MIN_TAIL_PX - len) / tl;
        xs[n] = xs[n - 1] + tx * push;
        ys[n] = ys[n - 1] + ty * push;
        count = n + 1;
      }
    }
    const rgb = ribbonRgb(pool.thermal[i]);
    if (count === 1) {
      // Freshly respawned: a single crisp head dot, no streak.
      ctx.fillStyle = rgba(rgb, HEAD_A);
      ctx.beginPath();
      ctx.arc(xs[0], ys[0], HEAD_W * 0.6, 0, 6.2832);
      ctx.fill();
      return;
    }
    // Faint dark casing along the whole ribbon for bright-basemap legibility.
    ctx.strokeStyle = HALO;
    ctx.lineWidth = HALO_W;
    ctx.beginPath();
    ctx.moveTo(xs[0], ys[0]);
    for (let k = 1; k < count; k++) ctx.lineTo(xs[k], ys[k]);
    ctx.stroke();
    // Tapered colour ribbon: thin transparent tail → crisp rounded head.
    for (let k = 0; k < count - 1; k++) {
      const t = (count - 1 - k) / (count - 1); // 1 at head, 0 at tail
      ctx.strokeStyle = rgba(rgb, TAIL_A + (HEAD_A - TAIL_A) * t);
      ctx.lineWidth = TAIL_W + (HEAD_W - TAIL_W) * t;
      ctx.beginPath();
      const ax = k === 0 ? xs[0] : (xs[k] + xs[k - 1]) / 2;
      const ay = k === 0 ? ys[0] : (ys[k] + ys[k - 1]) / 2;
      const last = k === count - 2;
      const bx = last ? xs[count - 1] : (xs[k] + xs[k + 1]) / 2;
      const by = last ? ys[count - 1] : (ys[k] + ys[k + 1]) / 2;
      ctx.moveTo(ax, ay);
      if (k === 0 || last) ctx.lineTo(bx, by);
      else ctx.quadraticCurveTo(xs[k], ys[k], bx, by);
      ctx.stroke();
    }
  }

  destroy() {
    this._stop();
    document.removeEventListener('visibilitychange', this._onVisibility);
    this.field = null;
  }
}