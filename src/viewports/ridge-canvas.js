// src/viewports/ridge-canvas.js — tiered ridge-crest centerlines draped over
// the patch. Static geometry: lines come from extractRidgeLines() (core), are
// drawn once per patch into a ~2x offscreen canvas, and are pushed through the
// same image-source updateImage() path the flow particles use. Redraws only
// when the lines change — never on its own rAF — and toggles independently of
// Shadows and Flow.
//
// Tiers: gold primary spines, cyan finger ridges, coral tertiary sub-fingers.
// Every line carries a subtle dark casing so it stays crisp over Hybrid,
// Topo, and LiDAR basemaps. Casings are stroked in one pass, colours in a
// second, so no casing ever dulls a neighbouring line.

const TIER_STYLE = [
  { color: '#facc15', width: 2.4 },   // PRIMARY   — gold ridge spines
  { color: '#22d3ee', width: 2.0 },   // SECONDARY — cyan finger ridges
  { color: '#fb7185', width: 1.6 },   // TERTIARY  — coral sub-fingers
];
const CASING = 'rgba(8, 12, 24, 0.55)';
const CASING_EXTRA = 1.4;             // px on the 2x canvas

export class RidgeCanvas {
  constructor() {
    this.canvas = document.createElement('canvas');
    this._lines = [];
    this._paths = [];
  }

  // lines: [{ pts: Float32Array normalized [x,y,...], tier }] from core.
  setLines(lines, width, height) {
    this._lines = lines;
    // Same sizing convention as FlowCanvas: ~2x the patch, clamped per side.
    const w = Math.min(1280, Math.max(512, Math.round(width * 2)));
    const h = Math.min(1280, Math.max(512, Math.round(height * 2)));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    // Pre-build one smoothed Path2D per line (quadratic through midpoints),
    // reused by the casing and colour passes.
    this._paths = lines.map((l) => buildPath(l.pts, w, h));
    this.draw();
  }

  draw() {
    const ctx = this.canvas.getContext('2d');
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // Pass 1: dark casings.
    for (let i = 0; i < this._paths.length; i++) {
      ctx.strokeStyle = CASING;
      ctx.lineWidth = TIER_STYLE[this._lines[i].tier].width + CASING_EXTRA;
      ctx.stroke(this._paths[i]);
    }
    // Pass 2: tier colours.
    for (let i = 0; i < this._paths.length; i++) {
      const tier = TIER_STYLE[this._lines[i].tier];
      ctx.strokeStyle = tier.color;
      ctx.lineWidth = tier.width;
      ctx.stroke(this._paths[i]);
    }
  }

  // Static layer: visibility is owned by the map layer, not the canvas.
  setVisible() {}

  destroy() {}
}

// Smoothed polyline through normalized points, scaled to canvas pixels.
// Two Chaikin corner-cutting passes round the 1-px stair-steps that row-wise
// thinning leaves on gently sloping crests; the result is stroked as a plain
// polyline (already smooth at this density).
function buildPath(pts, w, h) {
  const n = pts.length / 2;
  let cur = [];
  for (let i = 0; i < n; i++) cur.push([pts[i * 2] * w, pts[i * 2 + 1] * h]);
  for (let it = 0; it < 2; it++) {
    const out = [cur[0]];
    for (let i = 0; i < cur.length - 1; i++) {
      const [x0, y0] = cur[i];
      const [x1, y1] = cur[i + 1];
      out.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1]);
      out.push([0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1]);
    }
    out.push(cur[cur.length - 1]);
    cur = out;
  }
  const path = new Path2D();
  path.moveTo(cur[0][0], cur[0][1]);
  for (let i = 1; i < cur.length; i++) path.lineTo(cur[i][0], cur[i][1]);
  return path;
}