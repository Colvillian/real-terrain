// src/viewports/flow-ribbons.js — ribbon colour helpers for FlowCanvas.
// Thermal drive -> ribbon colour, the speed-coupled brightness lift, and the
// cached rgba() string builder. Pure colour math, no DOM: extracted from
// flow-canvas.js so the renderer stays small and the colour vocabulary lives
// in one place.

const CYAN = [56, 189, 248];    // #38bdf8 katabatic
const SILVER = [203, 213, 225]; // #cbd5e1 neutral
const AMBER = [251, 191, 36];   // #fbbf24 anabatic

// Thermal drive -> ribbon colour: silver at neutral, toward cyan (downslope)
// or amber (upslope) with |drive|.
export function ribbonRgb(thermal) {
  const t = Math.min(1, Math.abs(thermal) / 0.8);
  const target = thermal >= 0 ? AMBER : CYAN;
  return [
    Math.round(SILVER[0] + (target[0] - SILVER[0]) * t),
    Math.round(SILVER[1] + (target[1] - SILVER[1]) * t),
    Math.round(SILVER[2] + (target[2] - SILVER[2]) * t),
  ];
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
