// src/viewports/flow-ribbons.js — ribbon colour helpers for FlowCanvas.
// Thermal drive -> ribbon colour, the speed-coupled brightness lift, and the
// cached rgba() string builder. Pure colour math, no DOM: extracted from
// flow-canvas.js so the renderer stays small and the colour vocabulary lives
// in one place.

import { WOBBLE_THRESHOLD } from '../core/particle-advect.js';

const CYAN = [56, 189, 248];    // #38bdf8 katabatic
const SILVER = [203, 213, 225]; // #cbd5e1 neutral
const AMBER = [251, 191, 36];   // #fbbf24 anabatic

// ?shadeBoost testing knob (app.js calls setShadeBoost, daytime-gated): lifts
// negative-drive ribbon colour toward the white-hot part cyan so the shaded
// side reads with the sunlit side's punch. 1 = off — bit-identical output.
let shadeBoost = 1;
export function setShadeBoost(k) { shadeBoost = k > 1 ? Math.min(6, k) : 1; }

// Thermal drive -> ribbon colour: silver at neutral, toward cyan (downslope)
// or amber (upslope) with |drive|. The negative (katabatic) side saturates on
// a sqrt curve around |drive| 0.35 so shaded daytime drainage (SHADED_DAY
// -0.30) reads as near-full cyan instead of a washed-out third; the positive
// (anabatic) side keeps the linear 0.8 ramp.
export function ribbonRgb(thermal) {
  const a = Math.abs(thermal);
  const t = thermal >= 0
    ? Math.min(1, a / 0.8)
    : Math.min(1, Math.sqrt(a / 0.35));
  const target = thermal >= 0 ? AMBER : CYAN;
  let r = SILVER[0] + (target[0] - SILVER[0]) * t;
  let g = SILVER[1] + (target[1] - SILVER[1]) * t;
  let b = SILVER[2] + (target[2] - SILVER[2]) * t;
  // shadeBoost knob: negative-drive (shaded katabatic) ribbons lift toward the
  // white-hot part cyan so the shaded side matches the sunlit side's punch.
  if (shadeBoost > 1 && thermal < 0) {
    const k = Math.min(1, (shadeBoost - 1) / 3) * 0.45;
    r += (CYAN_HOT[0] - r) * k;
    g += (CYAN_HOT[1] - g) * k;
    b += (CYAN_HOT[2] - b) * k;
  }
  return [Math.round(r), Math.round(g), Math.round(b)];
}

// Speed-coupled brightness lift: calm air stays soft and dim, stormy ridges
// get a white-hot sheen. k in [0, 1] — 0 leaves the colour untouched.
export function brighten(rgb, k) {
  return [
    Math.round(rgb[0] + (255 - rgb[0]) * k),
    Math.round(rgb[1] + (255 - rgb[1]) * k),
    Math.round(rgb[2] + (255 - rgb[2]) * k),
  ];
}

export const ELECTRIC = [236, 72, 224];   // electric magenta-violet for turbulent air
const TURB_TINT_HI = 0.8;          // turbulence where the tint fully saturates

// Turbulent tint: wobbling particles (turb above the wobble threshold) blend
// toward electric magenta-violet, ramping WOBBLE_THRESHOLD -> TURB_TINT_HI so
// steady particles come back untouched and turbulent ones pop immediately.
export function turbTint(rgb, turb) {
  const t = (turb - WOBBLE_THRESHOLD) / (TURB_TINT_HI - WOBBLE_THRESHOLD);
  if (t <= 0) return rgb;
  const c = t > 1 ? 1 : t;
  return [
    Math.round(rgb[0] + (ELECTRIC[0] - rgb[0]) * c),
    Math.round(rgb[1] + (ELECTRIC[1] - rgb[1]) * c),
    Math.round(rgb[2] + (ELECTRIC[2] - rgb[2]) * c),
  ];
}

export const PINK = [255, 80, 220];          // collision front spike — hot neon
export const BRIGHT_CYAN = [0, 235, 255];    // parting front spike
const PINK_HOT = [255, 190, 240];            // white-hot core of a flaring front
const CYAN_HOT = [190, 255, 255];            // white-hot core of a flaring part
const FLARE_LO = 0.3;                        // collide/part where exaggeration opens
const FLARE_GAIN = 0.45;                     // white-hot blend at value = 1

// Front spike tint: blend toward hot neon pink by collide and bright cyan by
// part, pink winning ties and overlaps, so a colliding tadpole reads pink and
// a parting one reads cyan. Above 0.3 each side lifts toward its white-hot
// core (pink for collide, neon cyan for part), so flaring tadpoles read as
// bright stretched ribbons — the self-colored glow pass and the tail strokes
// both carry the lift. Zero-tail/stalled particles never arrive here with a
// high value: the proximity sensor gates both flares by tail length, so no
// round polka dots. Both decay to 0 in steady flow, fading the tadpole cleanly
// back to its thermal/neutral colour.
export function frontTint(rgb, collide, part) {
  const c = collide > 0 ? (collide > 1 ? 1 : collide) : 0;
  const p = part > 0 ? (part > 1 ? 1 : part) * (1 - c) : 0;
  if (c <= 0 && p <= 0) return rgb;
  const hot = c > FLARE_LO ? (c - FLARE_LO) / (1 - FLARE_LO) * FLARE_GAIN : 0;
  const hotP = p > FLARE_LO ? (p - FLARE_LO) / (1 - FLARE_LO) * FLARE_GAIN : 0;
  let r = rgb[0] + (PINK[0] - rgb[0]) * c;
  let g = rgb[1] + (PINK[1] - rgb[1]) * c;
  let b = rgb[2] + (PINK[2] - rgb[2]) * c;
  r += (PINK_HOT[0] - r) * hot;
  g += (PINK_HOT[1] - g) * hot;
  b += (PINK_HOT[2] - b) * hot;
  r += (BRIGHT_CYAN[0] - r) * p;
  g += (BRIGHT_CYAN[1] - g) * p;
  b += (BRIGHT_CYAN[2] - b) * p;
  r += (CYAN_HOT[0] - r) * hotP;
  g += (CYAN_HOT[1] - g) * hotP;
  b += (CYAN_HOT[2] - b) * hotP;
  return [Math.round(r), Math.round(g), Math.round(b)];
}

// CSS colour strings are built once per (rgb, alpha-tenth) and cached: the
// ribbon re-strokes ~4,400 segments per frame and must not allocate per stroke.
const COLOR_CACHE = new Map();
export function rgba(rgb, alpha) {
  const a10 = Math.max(0, Math.min(10, Math.round(alpha * 10)));
  const key = rgb[0] * 100000 + rgb[1] * 1000 + rgb[2] * 10 + a10;
  let s = COLOR_CACHE.get(key);
  if (s === undefined) {
    s = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(a10 / 10).toFixed(1)})`;
    COLOR_CACHE.set(key, s);
  }
  return s;
}
