// src/plugins/thermal.js — thermal plugin. Pure math only: no DOM, no
// MapLibre, no window. Input: TerrainPatch + { date, weather, shadow? }.
// Output: { id: 'thermal', overlayRGBA, vectorField, meta }.
//
// The heatmap is a diverging thermal-drive ramp colored from the coupled
// diurnal wind field's thermalDrive: 3-shade orange (light -> medium -> dark
// burnt) for active anabatic upslope, 3-shade blue (light sky -> cobalt ->
// dark deep) for katabatic drainage and rain downdrafts — clear-night
// drainage bottoms read darkest blue, no purple/violet — fully transparent
// inside a small deadband around zero so Topo contours and satellite imagery
// stay crisp where thermal forcing is weak. The raw drive field is piecewise
// flat (binary shadow edges, uniform night drainage), so the wash colorizes a
// small separable box-blur of it — every plateau boundary becomes a real
// gradient.
// Landforms come from the shared WeakMap cache in landforms.js and shadows are
// cached per (patch, sun), so time/weather scrubs never recompute geometry —
// only the cheap O(W·H) field solve runs per frame.

import { sunPosition } from '../core/sun-ephemeris.js';
import { computeShadowMask } from '../core/shadow-cast.js';
import { computeWindField, resolveWeather } from '../core/wind-field.js';
import { patchCenter } from '../core/terrain.js';
import { getLandformAnalysis, landformCache } from './landforms.js';

const DEG = Math.PI / 180;

// Resolve the sun: an explicit env.sun wins; then precomputed weather.sun;
// legacy weather.sunAzimuth/sunAltitude are converted; otherwise compute
// from date + patch center.
function resolveSun(patch, { date, weather, sun }) {
  if (sun) return sun;
  if (weather?.sun) return weather.sun;
  if (weather?.sunAzimuth != null && weather?.sunAltitude != null) {
    const az = weather.sunAzimuth * DEG;
    const alt = weather.sunAltitude * DEG;
    return {
      altitudeRad: alt, azimuthRad: az,
      altitudeDeg: weather.sunAltitude, azimuthDeg: weather.sunAzimuth,
      vector: [
        Math.cos(alt) * Math.sin(az),
        Math.cos(alt) * Math.cos(az),
        Math.sin(alt),
      ],
    };
  }
  const c = patchCenter(patch.bounds);
  return sunPosition(date ?? new Date(), c.lat, c.lon);
}

// patch -> { key, shadow }: shadows are only recomputed when the sun moves.
const shadowCache = new WeakMap();

function getShadow(patch, sun) {
  const key = `${sun.azimuthDeg.toFixed(3)},${sun.altitudeDeg.toFixed(3)}`;
  let entry = shadowCache.get(patch);
  if (!entry || entry.key !== key) {
    entry = { key, shadow: computeShadowMask(patch, sun.vector) };
    shadowCache.set(patch, entry);
  }
  return entry.shadow;
}

// Diverging thermal-drive ramp, tuned to drape over Topo, Hybrid, and LiDAR:
//   positive drive: light orange -> medium orange -> dark burnt orange
//     (anabatic heating; peak sunlit slopes read dark burnt orange)
//   negative drive: light sky blue -> medium cobalt -> dark deep blue
//     (katabatic chill; clear-night drainage bottoms read darkest blue,
//     no purple/violet anywhere on the ramp)
//   |drive| <= THERMAL_DEAD: fully transparent — a small deadband around
//   zero keeps contours and imagery crisp where thermal forcing is weak.
//   Alpha scales smoothly with intensity across the whole ramp.
const WARM_STOPS = [
  [255, 190, 110], // light orange (mild heating)
  [242, 128, 34],  // medium orange (moderate heating)
  [184, 62, 12],   // dark burnt orange (strongest anabatic drive)
];
const COOL_STOPS = [
  [120, 192, 245], // light sky blue (mild shaded/upper drainage)
  [42, 114, 214],  // medium cobalt blue (moderate katabatic drainage)
  [14, 48, 138],   // dark deep blue (strongest cold-air pooling, draw bottoms)
];
export const THERMAL_DEAD = 0.05; // |drive| at or below this renders alpha 0
const ALPHA_MAX = 220;
export const THERMAL_SMOOTH_RADIUS = 2; // px: drive-blur radius for the wash

// Separable box blur over the drive field. The raw field is piecewise flat —
// binary shadow edges, uniform night drainage, uniform daytime shade — so
// colorizing it directly bands into discrete color plates. Blending a small
// neighborhood first turns every plateau boundary into a real gradient.
// Visualization-only: vectorField.thermalDrive stays raw for the physics.
export function smoothDrive(drive, width, height, radius = THERMAL_SMOOTH_RADIUS) {
  const n = width * height;
  const tmp = new Float32Array(n);
  const out = new Float32Array(n);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let sum = 0, cnt = 0;
      for (let k = -radius; k <= radius; k++) {
        const xx = x + k;
        if (xx < 0 || xx >= width) continue;
        sum += drive[row + xx]; cnt++;
      }
      tmp[row + x] = sum / cnt;
    }
  }
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      let sum = 0, cnt = 0;
      for (let k = -radius; k <= radius; k++) {
        const yy = y + k;
        if (yy < 0 || yy >= height) continue;
        sum += tmp[yy * width + x]; cnt++;
      }
      out[y * width + x] = sum / cnt;
    }
  }
  return out;
}

// Piecewise-linear 3-stop ramp; t in [0, 1].
function ramp3(stops, t) {
  const seg = t < 0.5 ? 0 : 1;
  const k = t < 0.5 ? t * 2 : (t - 0.5) * 2;
  const a = stops[seg];
  const b = stops[seg + 1];
  return [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
  ];
}

function colorize(thermalDrive, out) {
  for (let i = 0; i < thermalDrive.length; i++) {
    const d = thermalDrive[i];
    const j = i * 4;
    const mag = Math.abs(d);
    if (mag <= THERMAL_DEAD) { out[j + 3] = 0; continue; } // neutral deadband
    const t = (mag - THERMAL_DEAD) / (1 - THERMAL_DEAD);
    const [r, g, b] = ramp3(d > 0 ? WARM_STOPS : COOL_STOPS, t);
    out[j] = r;
    out[j + 1] = g;
    out[j + 2] = b;
    out[j + 3] = ALPHA_MAX * t; // smooth alpha from the deadband edge to full
  }
}

export function thermalPlugin(patch, { date, weather, shadow, sun, dtSec } = {}) {
  const { width, height } = patch;
  const sunResolved = resolveSun(patch, { date, weather, sun });
  const wasCached = landformCache.has(patch);
  const lfEntry = getLandformAnalysis(patch);
  const shadowMask = shadow ?? getShadow(patch, sunResolved);

  const field = computeWindField(patch, {
    sun: sunResolved,
    shadow: shadowMask,
    landforms: lfEntry.analysis,
    weather,
    date,
    dtSec,
  });

  const overlayRGBA = new Uint8ClampedArray(width * height * 4);
  colorize(smoothDrive(field.thermalDrive, width, height), overlayRGBA);

  return {
    id: 'thermal',
    overlayRGBA,
    vectorField: field,
    meta: {
      sun: { altitudeDeg: sunResolved.altitudeDeg, azimuthDeg: sunResolved.azimuthDeg },
      weather: resolveWeather(weather),
      stats: field.stats,
      // Geometry cost of THIS call: 0 when cached analyses were reused.
      analysisMs: wasCached ? 0 : lfEntry.analysisMs,
    },
  };
}