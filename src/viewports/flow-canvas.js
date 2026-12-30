// src/viewports/flow-canvas.js — animated terrain-draped airflow particles.
// Owns a 512×512 offscreen <canvas> and a requestAnimationFrame loop that
// advects ~1,500 particles through a computeWindField() field and draws
// fading streamline trails color-coded by local thermalDrive:
//   warm amber  = anabatic upslope
//   cool cyan   = katabatic drainage / rain downdraft
//   silver      = strong synoptic ridge wind
// The loop pauses cleanly while the tab is hidden or the flow is toggled off.
// It is fully decoupled from the Time Play/Pause clock: wind streams keep
// advecting continuously whenever Flow is On, and setField() swaps the vector
// field in place (the particle pool is never reset) so streams bend and
// reverse smoothly instead of blinking.

import { createParticlePool, stepParticles } from '../core/particle-advect.js';

const SIZE = 512;
const PARTICLES = 1500;
// Visual multiplier over physical m/s. At Kettle Crest scale (mpp ~14,
// 512 px ≈ 7.3 km) a 3 m/s wind is only ~0.2 px/frame, so particles would
// read as dots; 320× gives ~52 px/s streaks that survive the fade.
const SPEED_SCALE = 320;
const MAX_DT = 0.05;       // s: clamp after tab stalls
const STALL = 0.05;        // m/s: respawn threshold
const TRAIL_FADE = 0.12;   // destination-out alpha per frame (~18-frame tails)

function ramp(lo, hi, steps = 7) {
  const out = [];
  for (let k = 0; k < steps; k++) {
    const t = k / (steps - 1);
    out.push(
      `rgba(${Math.round(lo[0] + (hi[0] - lo[0]) * t)},` +
      `${Math.round(lo[1] + (hi[1] - lo[1]) * t)},` +
      `${Math.round(lo[2] + (hi[2] - lo[2]) * t)},0.85)`,
    );
  }
  return out;
}

const WARM = ramp([255, 190, 90], [255, 84, 44]);
const COOL = ramp([120, 214, 235], [92, 110, 255]);
const SYNOPTIC = 'rgba(235,240,252,0.9)';

function trailColor(thermal, speed) {
  if (speed > 6 && Math.abs(thermal) < 0.15) return SYNOPTIC;
  const t = Math.min(1, Math.abs(thermal) / 0.8);
  const bucket = Math.round(t * 6);
  return thermal >= 0 ? WARM[bucket] : COOL[bucket];
}

export class FlowCanvas {
  // onFrame (optional): called after every drawn frame. The MapLibre adapter
  // uses it to triggerRepaint() so the animated canvas source re-reads even
  // while the map is otherwise idle.
  constructor({ onFrame } = {}) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = SIZE;
    this.canvas.height = SIZE;
    this.ctx = this.canvas.getContext('2d');
    this.pool = createParticlePool(PARTICLES, 20261015);
    this.field = null;
    this.visible = false;
    this._onFrame = onFrame ?? null;
    this._raf = 0;
    this._last = 0;
    this._tick = this._tick.bind(this);
    this._onVisibility = () => {
      if (document.hidden) this._stop();
      else this._maybeStart();
    };
    document.addEventListener('visibilitychange', this._onVisibility);
  }

  setField(field) {
    this.field = field;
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
    // Fade previous trails toward transparent (keeps empty space clear).
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = `rgba(0,0,0,${TRAIL_FADE})`;
    ctx.fillRect(0, 0, SIZE, SIZE);
    // Dark halo pass first: keeps streaks legible over bright satellite
    // timber and white topo paper, where additive color alone would wash out.
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineWidth = 3.6;
    ctx.lineCap = 'round';
    this._strokeSegments('rgba(9, 13, 26, 0.5)');
    // Additive streamline segments prev -> current on top of the halo.
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineWidth = 1.8;
    this._strokeSegments();
    ctx.globalCompositeOperation = 'source-over';
  }

  _strokeSegments(fixedColor = null) {
    const { ctx, pool } = this;
    const { x, y, prevX, prevY, thermal, speed } = pool;
    for (let i = 0; i < pool.count; i++) {
      ctx.strokeStyle = fixedColor ?? trailColor(thermal[i], speed[i]);
      ctx.beginPath();
      ctx.moveTo(prevX[i] * SIZE, prevY[i] * SIZE);
      ctx.lineTo(x[i] * SIZE, y[i] * SIZE);
      ctx.stroke();
    }
  }

  destroy() {
    this._stop();
    document.removeEventListener('visibilitychange', this._onVisibility);
    this.field = null;
  }
}