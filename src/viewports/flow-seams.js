// src/viewports/flow-seams.js — 3D grounded vector seams: bold magenta
// collision seams and clean blue parting seams traced from the flow
// diagnostics, every vertex projected through the live camera at exact ground
// elevation + ~2.5 m AGL so the lines hug the rock without z-fighting or
// floating. Tapered ribbons: per-segment width and alpha scale with the
// vertex strength and ramp in over the first/last ~12% of vertices, so ends
// fade out instead of ending in blunt chopped bars. Layered soft outer glow +
// crisp bright inner core, theme-aware palette (deep magenta/cobalt on light
// basemaps, bright magenta/sky-blue on dark), opacity scaled by the HUD
// slider. Static geometry: redraws on camera move and on data changes — no
// rAF loop, nothing stalls while Flow is off.

import { project3 } from './proj3.js';
import { elevationAt } from '../core/terrain.js';

const PALETTES = {
  // Light basemaps (Topo/Relief): deep magenta rotors, deep cobalt partings.
  light: { rotor: '192, 40, 168', parting: '32, 116, 224' },
  // Dark basemaps (Hybrid/Sat/LiDAR): bright magenta, bright cyan-blue.
  dark: { rotor: '240, 76, 224', parting: '88, 196, 255' },
};
const LIFT = 2.5; // m AGL above the rock: grounded, never z-fighting or floating

// Draw order: parting first so collision seams land on top. Glow widths
// 10–14 px (rotor) / 7–10 px (parting); cores 2.5–4.5 px / 2–3 px, all
// scaled per segment by seam strength s ∈ [0,1].
const TIERS = [
  { key: 'partingSeams', color: 'parting', glowW: 7, glowBW: 3, glowA: 0.14, glowBA: 0.18, coreW: 2, coreBW: 1, coreA: 0.70, coreBA: 0.30 },
  { key: 'rotorSeams', color: 'rotor', glowW: 10, glowBW: 4, glowA: 0.16, glowBA: 0.22, coreW: 2.5, coreBW: 2, coreA: 0.75, coreBA: 0.25 },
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
      for (const line of this.seams[tier.key]) {
        const pts = this._project(line);
        if (pts.length < 4) continue;
        this._ribbon(pts, line, rgb, tier);
      }
    }
  }

  // Tapered ribbon: per-segment width and alpha scale with the vertex
  // strength, and the first/last ~12% of vertices ramp in from zero so seam
  // ends fade out instead of ending in blunt chopped bars.
  _ribbon(pts, line, rgb, tier) {
    const n = line.length;
    const ramp = Math.max(2, Math.round(n * 0.12));
    const w = (k) => {
      const t = Math.min(1, k / ramp, (n - 1 - k) / ramp);
      const s = line[k].strength;
      return t * (s > 1 ? 1 : s < 0 ? 0 : s);
    };
    for (let k = 0; k < n - 1; k++) {
      const s = (w(k) + w(k + 1)) / 2;
      this._seg(pts, k, `rgba(${rgb}, ${(tier.glowA + tier.glowBA * s) * this.opacity})`,
        tier.glowW + tier.glowBW * s);
      this._seg(pts, k, `rgba(${rgb}, ${(tier.coreA + tier.coreBA * s) * this.opacity})`,
        tier.coreW + tier.coreBW * s);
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