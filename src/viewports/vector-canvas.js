// src/viewports/vector-canvas.js — interactive draped slope-wind vectors.
// A ~22×22 arrow grid over the patch, bilinearly sampled from the active
// computeWindField() result (vx east, vy south — canvas axes match grid axes).
// Amber = upslope (anabatic), cyan = downslope (katabatic), silver = neutral;
// every arrow carries a thin dark outline and a length that scales smoothly
// with wind speed above a readable minimum.
//
// Redraws only when the field changes (setField) — never on its own rAF — and
// the adapter pushes frames through the same image-source updateImage() path
// the flow particles use, so vectors stay live through Play/Pause, scrubs and
// weather changes while Flow and Vectors toggle independently.

const COLS = 22, ROWS = 22;   // arrow grid across the patch
const MIN_LEN = 7;            // px: readable minimum arrow length
const MAX_LEN = 26;           // px: length at reference speed
const SPEED_REF = 6;          // m/s mapping to MAX_LEN
const HEAD = 4.5;             // px: arrowhead wing length
const LINE_W = 1.4;           // px: colour stroke width
const OUTLINE_W = 3.0;        // px: dark casing stroke width
const OUTLINE = 'rgba(9, 13, 26, 0.75)';
const DRIVE_EPS = 0.12;       // |thermalDrive| below this reads neutral

const AMBER = [251, 191, 36];   // #fbbf24 upslope
const CYAN = [56, 189, 248];    // #38bdf8 downslope
const SILVER = [235, 240, 250]; // neutral

const MAX_SIDE = 1280;
const MIN_SIDE = 512;

// Bilinear sample of a width×height Float32Array at pixel coords (clamped).
function sampleBilinear(grid, width, height, px, py) {
  const cx = px < 0 ? 0 : px > width - 1 ? width - 1 : px;
  const cy = py < 0 ? 0 : py > height - 1 ? height - 1 : py;
  const x0 = Math.floor(cx), y0 = Math.floor(cy);
  const x1 = x0 < width - 1 ? x0 + 1 : x0;
  const y1 = y0 < height - 1 ? y0 + 1 : y0;
  const fx = cx - x0, fy = cy - y0;
  const r0 = y0 * width, r1 = y1 * width;
  const top = grid[r0 + x0] * (1 - fx) + grid[r0 + x1] * fx;
  const bot = grid[r1 + x0] * (1 - fy) + grid[r1 + x1] * fx;
  return top * (1 - fy) + bot * fy;
}

function arrowColor(drive) {
  if (drive > DRIVE_EPS) return AMBER;
  if (drive < -DRIVE_EPS) return CYAN;
  return SILVER;
}

export class VectorCanvas {
  // onFrame (optional): called after every redraw so the adapter can push the
  // canvas through its image source.
  constructor({ onFrame } = {}) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = MIN_SIDE;
    this.canvas.height = MIN_SIDE;
    this.ctx = this.canvas.getContext('2d');
    this.field = null;
    this.visible = false;
    this._onFrame = onFrame ?? null;
  }

  setField(field) {
    this.field = field;
    const w = Math.min(MAX_SIDE, Math.max(MIN_SIDE, field.width * 2));
    const h = Math.min(MAX_SIDE, Math.max(MIN_SIDE, field.height * 2));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this._draw();
    if (this._onFrame) this._onFrame();
  }

  setVisible(visible) {
    this.visible = visible;
  }

  _draw() {
    const { ctx, field } = this;
    if (!field) return;
    const W = this.canvas.width, H = this.canvas.height;
    const { width: gw, height: gh, vx, vy, thermalDrive } = field;
    ctx.clearRect(0, 0, W, H);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // Two passes: dark casing first, colour on top — keeps arrows legible
    // over bright satellite timber and white topo paper.
    for (let pass = 0; pass < 2; pass++) {
      ctx.strokeStyle = pass === 0 ? OUTLINE : null;
      ctx.lineWidth = pass === 0 ? OUTLINE_W : LINE_W;
      for (let gy = 0; gy < ROWS; gy++) {
        for (let gx = 0; gx < COLS; gx++) {
          const u = (gx + 0.5) / COLS, v = (gy + 0.5) / ROWS;
          const px = u * W, py = v * H;
          const fx = u * (gw - 1), fy = v * (gh - 1);
          const wvx = sampleBilinear(vx, gw, gh, fx, fy);
          const wvy = sampleBilinear(vy, gw, gh, fx, fy);
          const speed = Math.hypot(wvx, wvy);
          if (speed < 1e-4) continue;
          const drive = sampleBilinear(thermalDrive, gw, gh, fx, fy);
          if (pass === 1) ctx.strokeStyle = `rgb(${arrowColor(drive).join(',')})`;
          this._arrow(ctx, px, py, wvx / speed, wvy / speed, speed);
        }
      }
    }
  }

  // One arrow: shaft from tail to head plus two swept-back wings. Length scales
  // smoothly with speed between MIN_LEN and MAX_LEN (readable floor included).
  _arrow(ctx, px, py, dx, dy, speed) {
    const len = MIN_LEN + (MAX_LEN - MIN_LEN) * Math.min(1, speed / SPEED_REF);
    const hx = px + dx * len * 0.5, hy = py + dy * len * 0.5;
    const tx = px - dx * len * 0.5, ty = py - dy * len * 0.5;
    // Wings: the backward direction rotated ±35°, swept back from the head.
    const bx = -dx, by = -dy;
    const c = Math.cos(0.61), s = Math.sin(0.61);
    const w1x = bx * c - by * s, w1y = bx * s + by * c;
    const w2x = bx * c + by * s, w2y = by * c - bx * s;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(hx, hy);
    ctx.moveTo(hx + w1x * HEAD, hy + w1y * HEAD);
    ctx.lineTo(hx, hy);
    ctx.lineTo(hx + w2x * HEAD, hy + w2y * HEAD);
    ctx.stroke();
  }

  destroy() {
    this.field = null;
  }
}