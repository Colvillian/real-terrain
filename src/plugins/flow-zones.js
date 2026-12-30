// src/plugins/flow-zones.js — turbulence & split-zone overlay. Pure math
// only: no DOM, no MapLibre, no window. Input: TerrainPatch + { vectorField }
// — the shared computeWindField() solve the app already runs for the particles
// (never re-solved here). Output: { id: 'flow-zones', overlayRGBA, diagnostics }.
//
// Visual vocabulary:
//   turbulence + convergence  amber -> magenta glow, alpha rising smoothly
//                             from a generous transparent deadband;
//   separation                crisp cyan -> white seam on a narrow ramp.
// The seam composites over the glow so split lines stay legible inside a
// turbulent wash. Dead calm and weak flow stay fully transparent, keeping
// contours and imagery crisp.

import { computeFlowDiagnostics } from '../core/flow-diagnostics.js';

const GLOW_LO = [255, 176, 59];    // amber (weak turbulence/convergence)
const GLOW_HI = [224, 64, 205];    // magenta (strong)
const GLOW_DEAD = 0.48;            // transparent deadband: only true clash pockets
const GLOW_RAMP = 0.45;            // smoothstep window after the deadband
const GLOW_CONTRAST = 1.6;         // steep curve: mid-intensity stays dark
const GLOW_ALPHA = 100;            // peak glow alpha (~33% under the old 150)
const SEAM_LO = [64, 220, 235];    // cyan (weak separation)
const SEAM_HI = [240, 253, 255];   // white (strong separation)
const SEAM_DEAD = 0.26;            // faint separation tails stay clear
const SEAM_RAMP = 0.30;            // narrow window: seams read crisp
const SEAM_ALPHA = 225;

const smoothstep = (k) => {
  const c = k < 0 ? 0 : k > 1 ? 1 : k;
  return c * c * (3 - 2 * c);
};

function ramp(lo, hi, t) {
  return [
    lo[0] + (hi[0] - lo[0]) * t,
    lo[1] + (hi[1] - lo[1]) * t,
    lo[2] + (hi[2] - lo[2]) * t,
  ];
}

function colorize(diagnostics, out) {
  const { turbulence, convergence, separation } = diagnostics;
  for (let i = 0; i < turbulence.length; i++) {
    const j = i * 4;
    const g = Math.max(turbulence[i], convergence[i]);
    const s = separation[i];
    let r = 0, gr = 0, b = 0, a = 0;
    if (g > GLOW_DEAD) {
      const t = Math.pow(smoothstep((g - GLOW_DEAD) / GLOW_RAMP), GLOW_CONTRAST);
      [r, gr, b] = ramp(GLOW_LO, GLOW_HI, t);
      a = GLOW_ALPHA * t;
    }
    if (s > SEAM_DEAD) {
      const t = smoothstep((s - SEAM_DEAD) / SEAM_RAMP);
      const [cr, cg, cb] = ramp(SEAM_LO, SEAM_HI, t);
      const sa = SEAM_ALPHA * t;
      const oa = sa + a * (1 - sa); // source-over: seam onto glow
      r = (cr * sa + r * a * (1 - sa)) / oa;
      gr = (cg * sa + gr * a * (1 - sa)) / oa;
      b = (cb * sa + b * a * (1 - sa)) / oa;
      a = oa;
    }
    out[j] = r;
    out[j + 1] = gr;
    out[j + 2] = b;
    out[j + 3] = a;
  }
}

export function flowZonesPlugin(patch, { vectorField, diagnostics } = {}) {
  if (!vectorField) throw new Error('flow-zones requires a vectorField');
  const { width, height } = patch;
  // The app passes its own diagnostics when it already computed them for the
  // particle wobble; otherwise solve here. Either way the wind field itself
  // is never re-solved.
  const diag = diagnostics ?? computeFlowDiagnostics(vectorField);
  const overlayRGBA = new Uint8ClampedArray(width * height * 4);
  colorize(diag, overlayRGBA);
  return { id: 'flow-zones', overlayRGBA, diagnostics: diag };
}