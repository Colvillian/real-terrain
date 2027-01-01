// src/viewports/flow-seams.js — 3D grounded vector seams: magenta collision
// seams and clean blue parting seams traced from the flow diagnostics, every
// vertex projected through the live camera at exact ground elevation + ~2.5 m
// AGL so the lines hug the rock without z-fighting or floating.
// Magnitude-driven ribbons: raw vertex strength maps smoothly to both alpha
// and stroke width (slim translucent subtle clashes through broad bold vivid
// wind-amplified fronts), scaled by the HUD Opacity slider and tapered to
// zero over the first/last ~20% of each polyline so ends fade out and short
// segments never puff into round dots. Soft outer glow + crisp bright core,
// theme-aware palette: deep magenta rotors and vivid electric-cyan partings
// with a dark-navy halo on light Topo, bright magenta/sky-blue on dark.
// Static geometry: redraws on camera move and on data changes — no rAF
// loop, nothing stalls while the seams are hidden.

import { project3 } from './proj3.js';
import { elevationAt } from '../core/terrain.js';

const PALETTES = {
  // Light basemaps (Topo/Relief): deep high-contrast magenta rotors, vivid
  // electric-cyan partings with a subtle dark-navy outer halo so they pop
  // over pale terrain without blending into creek lines.
  light: { rotor: '160, 14, 140', parting: '0, 175, 255', partingHalo: '10, 42, 118' },
  // Dark basemaps (Hybrid/Sat/LiDAR): bright magenta, bright cyan-blue.
  dark: { rotor: '240, 76, 224', parting: '88, 196, 255', partingHalo: '24, 90, 205' },
};
const LIFT = 2.5; // m AGL above the rock: grounded, never z-fighting or floating

// Magnitude stops: raw vertex strength (0..1) → [coreAlpha, coreWidth,
// glowAlpha, glowWidth], piecewise-linear between stops. Calibrated to the
// physical-front strength scale (0.15 → 1.00): 0 mph sunlit collision fronts
// (~0.35–0.60) render bold continuous 3.0–3.8 px / 0.78–0.88 α magenta over
// light Topo without wind; wind-amplified heads (0.85–1.00) stay sharp and
// sleek — the 1.0 core width caps at 4.2 px instead of growing chunky. Every
// value scales by the HUD Opacity slider and tapers to zero over the
// first/last ~20% of each polyline, so short segments never puff into dots.
const ROTOR_STOPS = [
  [0.15, 0.62, 2.5, 0.14, 4.5],
  [0.35, 0.78, 3.0, 0.20, 6.0],
  [0.60, 0.88, 3.8, 0.24, 7.5],
  [0.85, 0.93, 4.1, 0.26, 9.0],
  [1.00, 0.96, 4.2, 0.28, 10.0],
];
// Parting stops start at 0.15 (α 0.45 / 2.0 px) so the cyan split lines —
// whose vertices average ~0.30–0.60 — are clearly visible over Topo.
const PARTING_STOPS = [
  [0.15, 0.45, 2.0, 0.10, 4.0],
  [0.30, 0.68, 3.0, 0.15, 6.0],
  [0.55, 0.85, 4.0, 0.20, 8.0],
  [1.00, 0.95, 4.8, 0.25, 10.0],
];

// Piecewise-linear stop interpolation at strength s → [alpha, width,
// glowAlpha, glowWidth].
function stopsAt(stops, s) {
  let k = 1;
  while (k < stops.length - 1 && stops[k][0] < s) k++;
  const a = stops[k - 1], b = stops[k];
  const t = b[0] > a[0] ? Math.min(1, Math.max(0, (s - a[0]) / (b[0] - a[0]))) : 0;
  return [
    a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t,
    a[3] + (b[3] - a[3]) * t, a[4] + (b[4] - a[4]) * t,
  ];
}

// Draw order: parting first so collision seams land on top. The halo key
// picks the glow colour per tier: partings get the theme's dark-navy/cobalt
// halo so the cyan core pops over pale Topo; rotors glow in their own hue.
const TIERS = [
  { key: 'partingSeams', color: 'parting', halo: 'partingHalo', stops: PARTING_STOPS },
  { key: 'rotorSeams', color: 'rotor', halo: 'rotor', stops: ROTOR_STOPS },
];

export class FlowSeams {
  // map: the MapLibre map; patch: TerrainPatch whose bounds give lon/lat and
  // whose elevation array is the rock every vertex stands on.
  constructor({ map, patch }) {
    this.map = map;
    this.patch = patch;
    const [sw, , ne] = patch.bounds; // SW and NE corners
    this._west = sw[0]; this._dlon = ne[0] - sw[0];
    this._north = ne[1]; this._dlat = ne[1] - sw[1];
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;';
    map.getContainer().appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.seams = null;
    this.visible = false;
    this.opacity = 0.56; // shared Opacity slider default
    this._theme = 'light';
    this._p = new Float32Array(2); // project3() scratch
    this._onMove = () => this._draw();
    map.on('move', this._onMove);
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
    this._draw();
  }

  setSeams(seams) {
    this.seams = seams;
    this._draw();
  }

  setVisible(visible) {
    this.visible = visible;
    this.canvas.style.display = visible ? '' : 'none';
    if (visible) this._draw();
  }

  setOpacity(opacity) {
    this.opacity = opacity;
    this._draw();
  }

  setBasemapTheme(theme) {
    this._theme = theme;
    this._draw();
  }

  _draw() {
    if (!this.visible || !this.seams) return;
    const { ctx } = this;
    ctx.clearRect(0, 0, this._w, this._h);
    const pal = PALETTES[this._theme] ?? PALETTES.light;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const tier of TIERS) {
      const rgb = pal[tier.color];
      const halo = pal[tier.halo] ?? rgb;
      for (const line of this.seams[tier.key]) {
        const pts = this._project(line);
        if (pts.length < 4) continue;
        this._ribbon(pts, line, rgb, halo, tier);
      }
    }
  }

  // Magnitude-driven tapered ribbon: per-segment alpha and width come from
  // the raw vertex strength through the tier's stops, the soft outer glow
  // strokes in the tier's halo colour, and both taper to zero over the
  // first/last ~20% of vertices so seam ends fade out and short segments
  // never puff into round dots.
  _ribbon(pts, line, rgb, halo, tier) {
    const n = line.length;
    const ramp = Math.max(2, Math.round(n * 0.20));
    for (let k = 0; k < n - 1; k++) {
      const t = Math.min(1, k / ramp, (n - 1 - k) / ramp);
      const s = (line[k].strength + line[k + 1].strength) * 0.5;
      const cs = s > 1 ? 1 : s < 0 ? 0 : s;
      const [ca, cw, ga, gw] = stopsAt(tier.stops, cs);
      this._seg(pts, k, `rgba(${halo}, ${ga * this.opacity * t})`, gw * t);
      this._seg(pts, k, `rgba(${rgb}, ${ca * this.opacity * t})`, cw * t);
    }
  }

  _seg(pts, k, style, width) {
    const { ctx } = this;
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(pts[2 * k], pts[2 * k + 1]);
    ctx.lineTo(pts[2 * k + 2], pts[2 * k + 3]);
    ctx.stroke();
  }

  // Project one polyline: pixel-centre coords → lon/lat at exact ground
  // elevation + LIFT metres AGL through the live 3D camera.
  _project(line) {
    const west = this._west, dlon = this._dlon, north = this._north, dlat = this._dlat;
    const W = this.patch.width, H = this.patch.height;
    const pts = [];
    for (const p of line) {
      const x = p.u * W - 0.5, y = p.v * H - 0.5;
      const z = elevationAt(this.patch, x, y) + LIFT;
      project3(this.map, this._w, this._h,
        west + (x / (W - 1)) * dlon, north - (y / (H - 1)) * dlat, z, this._p);
      pts.push(this._p[0], this._p[1]);
    }
    return pts;
  }

  destroy() {
    this.map.off('move', this._onMove);
    this.canvas.remove();
    this.seams = null;
  }
}