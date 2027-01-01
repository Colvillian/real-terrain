// src/viewports/flow-canvas.js — animated terrain-draped airflow particles.
// Owns an offscreen <canvas> (~2× the patch, capped at 1280px per side) and a
// requestAnimationFrame loop that advects 450–1,800 particles (Density slider
// 0.5×–2.0× of the 900 baseline; the pool is allocated once at the ceiling)
// through a computeWindField() field and draws each as a tadpole: a round
// bright head dot with a subtle dark casing, plus a smooth tapered tail that
// narrows in both width and alpha to a hairline transparent tip. Head/tail
// alpha and brightness scale with local wind speed — calm air stays soft and
// quiet, brisk ridges read crisp and bold. The tail is drawn strictly from
// the recorded position history ring buffer, so it bends and whips around
// ridges, saddles, and draws — never a rigid stick, never an arrowhead.
//
// Colour tracks local thermal drive: katabatic cyan #38bdf8 → neutral silver
// #cbd5e1 → anabatic amber #fbbf24. The frame is cleared with clearRect every
// tick (no destination-out ghost fade); tails come entirely from the particle
// ring buffer in core/particle-advect.js. The loop pauses cleanly while the
// tab is hidden or Flow is toggled off, and is fully decoupled from the Time
// Play/Pause clock: wind streams keep advecting whenever Flow is On.

import {
  createParticlePool, stepParticles, readTrail, speedAlpha, SPEED_FLOOR, TRAIL,
  sampleBilinear,
} from '../core/particle-advect.js';
import { ribbonRgb, brighten, turbTint, frontTint, rgba, PINK, BRIGHT_CYAN } from './flow-ribbons.js';

const PARTICLES = 900;        // baseline active count at 1.0× density
const POOL_CAP = PARTICLES * 2; // pool allocated once at the 2.0× ceiling
const SEED = 20261015;
const SPEED_SCALE = 60;       // visual multiplier over physical m/s: a 9 mph
                              // breeze drifts the ~21 km patch in ~88 s, a
                              // languid suspended swim rather than a streak
const MAX_DT = 0.05;          // s: clamp after tab stalls
const STALL = 0.05;           // m/s: respawn threshold
const MAX_AGE = 12;           // s: lifetime cap; tadpoles fade in/out at both ends
const MAX_SIDE = 1280;        // offscreen canvas cap per side
const MIN_SIDE = 512;
const MIN_TAIL_PX = 6;        // minimum visible tail at light thermal speeds
const HEAD_R = 2.4;           // round bright head dot radius (canvas px)
const HEAD_W = 2.2;           // ribbon width just under the head dot
const TAIL_W = 0.3;           // hairline tip width (canvas px)
const HEAD_A = 0.95;          // ribbon head alpha
const TAIL_A = 0.03;          // hairline transparent tip alpha
const HALO_RGB = [9, 13, 26];     // dark casing under ribbon and head dot
const HALO_W = HEAD_W + 1.4;

export class FlowCanvas {
  // onFrame (optional): called after every drawn frame. The MapLibre adapter
  // uses it to push the canvas through its image-source updateImage() path.
  constructor({ onFrame } = {}) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = MIN_SIDE;
    this.canvas.height = MIN_SIDE;
    this.ctx = this.canvas.getContext('2d');
    // Pool allocated once at the 2.0× ceiling: the density slider only moves
    // `activeCount`, so dragging never recreates sources and never allocates.
    this.pool = createParticlePool(POOL_CAP, SEED);
    this._density = 1;
    this._active = PARTICLES;
    this.field = null;
    this.visible = false;
    this._onFrame = onFrame ?? null;
    this._raf = 0;
    this._last = 0;
    this._pts = new Float32Array(TRAIL * 2);   // readTrail scratch (normalized)
    this._xs = new Float32Array(TRAIL + 2);    // pixel scratch, newest-first
    this._ys = new Float32Array(TRAIL + 2);    // + live head + min-tail extension
    this._tick = this._tick.bind(this);
    this._onVisibility = () => {
      if (document.hidden) this._stop();
      else this._maybeStart();
    };
    document.addEventListener('visibilitychange', this._onVisibility);
  }

  setField(field, bounds) {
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

  // Density slider: 0.5×–2.0× of the 900-particle baseline. Clamped, applied
  // instantly — the pool was allocated at the ceiling, so this is one integer.
  setDensity(density) {
    const d = Math.max(0.5, Math.min(2, density));
    this._density = d;
    this._active = Math.round(PARTICLES * d);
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
    stepParticles(this.pool, this.field, dt, {
      speedScale: SPEED_SCALE, stallSpeed: STALL, maxAgeSec: MAX_AGE,
      activeCount: this._active, trailEvery: 15, // ~0.5 s ribbon: sleek, not cometary
    });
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
    for (let i = 0; i < this._active; i++) this._drawParticle(i);
  }

  // One tadpole per particle: a round bright head dot with a subtle dark
  // casing and a smooth tapered tail drawn strictly from the recorded position
  // history (never projected backward along the current velocity). Points are
  // stored newest-first so the head sits at index 0; width and alpha taper per
  // segment down to a hairline transparent tip, so tails visibly bend and whip
  // as the airflow curves around ridges, saddles, and draws. No arrowheads
  // here — the tadpole shape is the whole vocabulary.
  _drawParticle(i) {
    const { ctx, pool, _pts: pts, _xs: xs, _ys: ys } = this;
    const n = readTrail(pool, i, pts);
    const W = this.canvas.width, H = this.canvas.height;
    let count = n;
    for (let k = 0; k < n; k++) {
      xs[k] = pts[(n - 1 - k) * 2] * W;
      ys[k] = pts[(n - 1 - k) * 2 + 1] * H;
    }
    // Prepend the live position so the head dot tracks the particle exactly
    // between recorded samples — the head never lags the swimmer.
    const liveX = pool.x[i] * W, liveY = pool.y[i] * H;
    if (n >= 1) {
      const dx = liveX - xs[0], dy = liveY - ys[0];
      if (dx * dx + dy * dy > 0.25) {
        xs.copyWithin(1, 0, n);
        ys.copyWithin(1, 0, n);
        xs[0] = liveX; ys[0] = liveY;
        count = n + 1;
      }
    }
    if (count >= 2) {
      // Guarantee a visible tail at light winds: when the recorded trail is
      // too short, extend it behind the oldest point along the recorded path
      // direction (never along the live field vector).
      const tx = xs[count - 1] - xs[count - 2], ty = ys[count - 1] - ys[count - 2];
      const tl = Math.hypot(tx, ty);
      const len = Math.hypot(xs[0] - xs[count - 1], ys[0] - ys[count - 1]);
      if (tl > 1e-6 && len < MIN_TAIL_PX) {
        const push = (MIN_TAIL_PX - len) / tl;
        xs[count] = xs[count - 1] + tx * push;
        ys[count] = ys[count - 1] + ty * push;
        count += 1;
      }
    }
    // Speed-coupled visibility: calm air renders soft and quiet, brisk/stormy
    // ridges crisp and bold — alpha gates the whole ribbon, brightness lifts
    // the colour toward white-hot at speed.
    const a = speedAlpha(pool.speed[i]);
    // Life envelope: fade in over the first 0.6 s and out over the last 0.6 s
    // so respawns read as soft births/deaths, never hard flicker cuts.
    const lim = Math.min(MAX_AGE, pool.maxAge[i]);
    const la = Math.max(0, Math.min(1, pool.age[i] / 0.6, (lim - pool.age[i]) / 0.6));
    const rgbBase = ribbonRgb(pool.thermal[i]);
    let rgb = a >= 1 ? rgbBase
      : brighten(rgbBase, ((a - SPEED_FLOOR) / (1 - SPEED_FLOOR)) * 0.3);
    // Turbulent wobblers pop in electric magenta-violet; steady air unchanged.
    const turb = this.field.turbulence
      ? sampleBilinear(this.field.turbulence, this.field.width, this.field.height,
          pool.x[i] * (this.field.width - 1), pool.y[i] * (this.field.height - 1))
      : 0;
    rgb = turbTint(rgb, turb);
    // Front spikes: flare = max(collide, part) drives the high-DPI pop — tint,
    // self-colored glow pass, width/alpha boost, dark-casing fade above 0.2.
    const collide = pool.collide[i], part = pool.part[i];
    const flare = Math.max(collide, part);
    rgb = frontTint(rgb, collide, part);
    const headA = Math.min(1, HEAD_A * a * la * (1 + 0.6 * flare));
    const dim = flare > 0.2 ? Math.max(0, 1 - (flare - 0.2) / 0.6) : 1;
    if (count === 1) {
      // Freshly respawned: just the round head dot, no streak.
      ctx.fillStyle = rgba(HALO_RGB, 0.5 * la);
      ctx.beginPath();
      ctx.arc(xs[0], ys[0], HEAD_R + 1, 0, 6.2832);
      ctx.fill();
      ctx.fillStyle = rgba(rgb, headA);
      ctx.beginPath();
      ctx.arc(xs[0], ys[0], HEAD_R, 0, 6.2832);
      ctx.fill();
      return;
    }
    // Soft self-colored glow underneath flaring tadpoles: clusters read like
    // colored smoke plumes on high-DPI screens.
    if (flare > 0.2) {
      ctx.strokeStyle = rgba(collide >= part ? PINK : BRIGHT_CYAN, 0.12 * flare * a * la);
      ctx.lineWidth = HEAD_W * (1 + 0.8 * flare) * 3;
      ctx.beginPath(); ctx.moveTo(xs[0], ys[0]);
      for (let k = 1; k < count; k++) ctx.lineTo(xs[k], ys[k]); ctx.stroke();
    }
    // Faint dark casing along the whole ribbon for bright-basemap legibility —
    // suppressed as flare rises so the neon color carries the tadpole.
    ctx.strokeStyle = rgba(HALO_RGB, 0.32 * la * dim);
    ctx.lineWidth = HALO_W * (1 + 0.8 * flare);
    ctx.beginPath();
    ctx.moveTo(xs[0], ys[0]);
    for (let k = 1; k < count; k++) ctx.lineTo(xs[k], ys[k]);
    ctx.stroke();
    // Tapered colour tail: hairline transparent tip → full-width bright head.
    for (let k = 0; k < count - 1; k++) {
      const t = (count - 1 - k) / (count - 1); // 1 at head, 0 at tail
      const e = Math.pow(t, 1.25);             // graceful late widening
      ctx.strokeStyle = rgba(rgb, (TAIL_A + (HEAD_A - TAIL_A) * e) * a * la);
      ctx.lineWidth = (TAIL_W + (HEAD_W - TAIL_W) * e) * (1 + 0.8 * flare);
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
    // Round bright head dot with a subtle dark casing — the tadpole head.
    ctx.fillStyle = rgba(HALO_RGB, 0.5 * la * dim);
    ctx.beginPath();
    ctx.arc(xs[0], ys[0], (HEAD_R + 1) * (1 + 0.5 * flare), 0, 6.2832);
    ctx.fill();
    ctx.fillStyle = rgba(rgb, headA);
    ctx.beginPath();
    ctx.arc(xs[0], ys[0], HEAD_R * (1 + 0.5 * flare), 0, 6.2832);
    ctx.fill();
  }

  destroy() {
    this._stop();
    document.removeEventListener('visibilitychange', this._onVisibility);
    this.field = null;
  }
}