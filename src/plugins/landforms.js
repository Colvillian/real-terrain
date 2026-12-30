// src/plugins/landforms.js — landform overlay plugin. Pure math only: no
// DOM, no MapLibre, no window. Input: TerrainPatch + { landformMode }.
// Output: { id: 'landforms', overlayRGBA, meta: { mode, stats, analysisMs } }.
//
// analyzeLandforms() is cached per patch reference in a WeakMap, so re-renders
// and view switches never recompute the geometry — only the cheap colorization
// runs per frame.

import { analyzeLandforms, LANDFORM } from '../core/landforms.js';

// patch -> { analysis, analysisMs }. Exported for tests.
export const landformCache = new WeakMap();

export function getLandformAnalysis(patch) {
  let entry = landformCache.get(patch);
  if (!entry) {
    const t0 = performance.now();
    const analysis = analyzeLandforms(patch);
    entry = { analysis, analysisMs: performance.now() - t0 };
    landformCache.set(patch, entry);
  }
  return entry;
}

// Composite mode: crisp semi-transparent coding per class.
const RIDGE_RGB = [255, 190, 60];   // amber/gold
const DRAW_RGB = [64, 214, 224];    // cyan/teal
const BENCH_RGB = [56, 232, 130];   // bright emerald
const SADDLE_RGB = [255, 84, 220];  // magenta
const CLASS_RGB = {
  [LANDFORM.RIDGE]: RIDGE_RGB,
  [LANDFORM.DRAW]: DRAW_RGB,
  [LANDFORM.BENCH]: BENCH_RGB,
  [LANDFORM.SADDLE]: SADDLE_RGB,
};
const CLASS_A = {
  [LANDFORM.RIDGE]: 150,
  [LANDFORM.DRAW]: 140,
  [LANDFORM.BENCH]: 150,
  [LANDFORM.SADDLE]: 170,
};

// Slope-band mode: warm gold low in the band, emerald high, alpha scaled by
// local steepness.
const BAND_LO_RGB = [255, 196, 80];
const BAND_HI_RGB = [80, 220, 140];

// Aspect mode: compass wheel anchors (N cool blue, E warm gold,
// S burnt orange/red, W violet/plum).
const WHEEL_RGB = [
  [70, 130, 230],  // N
  [255, 190, 70],  // E
  [235, 90, 50],   // S
  [170, 90, 220],  // W
];

function lerp3(a, b, t) {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

// Compass-wheel color for an aspect in [0,360).
function wheelColor(aspect) {
  const seg = Math.floor(aspect / 90) % 4;
  const t = (aspect - seg * 90) / 90;
  return lerp3(WHEEL_RGB[seg], WHEEL_RGB[(seg + 1) % 4], t);
}

function colorizeComposite(analysis, out) {
  const { classes } = analysis;
  for (let i = 0; i < classes.length; i++) {
    const cls = classes[i];
    const rgb = CLASS_RGB[cls];
    const j = i * 4;
    if (rgb) {
      out[j] = rgb[0];
      out[j + 1] = rgb[1];
      out[j + 2] = rgb[2];
      out[j + 3] = CLASS_A[cls];
    } else {
      out[j + 3] = 0; // NONE stays fully transparent over the 3D relief
    }
  }
}

function colorizeSlopeBand(analysis, out) {
  const { band15_45, rsp, slopeDeg, aspectDeg } = analysis;
  for (let i = 0; i < band15_45.length; i++) {
    const j = i * 4;
    if (!band15_45[i]) {
      out[j + 3] = 0;
      continue;
    }
    // Gentle modulation: gold low in the band -> emerald high; brighter on
    // steeper ground.
    const t = Math.min(1, Math.max(0, (rsp[i] - 0.15) / 0.3));
    const rgb = lerp3(BAND_LO_RGB, BAND_HI_RGB, t);
    const a = 100 + 80 * Math.min(1, slopeDeg[i] / 40);
    out[j] = rgb[0];
    out[j + 1] = rgb[1];
    out[j + 2] = rgb[2];
    out[j + 3] = a;
  }
}

function colorizeAspect(analysis, out) {
  const { slopeDeg, aspectDeg } = analysis;
  for (let i = 0; i < aspectDeg.length; i++) {
    const j = i * 4;
    const a = aspectDeg[i];
    if (a < 0) {
      out[j + 3] = 0; // flat terrain transparent
      continue;
    }
    const rgb = wheelColor(a);
    const alpha = 80 + 90 * Math.min(1, slopeDeg[i] / 35);
    out[j] = rgb[0];
    out[j + 1] = rgb[1];
    out[j + 2] = rgb[2];
    out[j + 3] = alpha;
  }
}

const MODES = {
  composite: colorizeComposite,
  'slope-band': colorizeSlopeBand,
  aspect: colorizeAspect,
};

export function landformsPlugin(patch, { landformMode = 'composite' } = {}) {
  const mode = MODES[landformMode] ? landformMode : 'composite';
  const wasCached = landformCache.has(patch);
  const { analysis, analysisMs } = getLandformAnalysis(patch);

  const overlayRGBA = new Uint8ClampedArray(patch.width * patch.height * 4);
  MODES[mode](analysis, overlayRGBA);

  return {
    id: 'landforms',
    overlayRGBA,
    // analysisMs is the geometry cost of THIS call: 0 when the cached
    // analysis was reused (mode switches / re-renders).
    meta: { mode, stats: analysis.stats, analysisMs: wasCached ? 0 : analysisMs },
  };
}