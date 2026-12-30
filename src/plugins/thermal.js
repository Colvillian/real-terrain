// src/plugins/thermal.js — thermal plugin. Pure math only: no DOM, no
// MapLibre, no window. Input: TerrainPatch + { date, weather, shadow? }.
// Output: { id: 'thermal', overlayRGBA, vectorField, meta }.
//
// The heatmap is colored from the coupled diurnal wind field's thermalDrive:
// warm amber/red for active anabatic upslope, cool cyan/indigo for katabatic
// drainage and rain downdrafts, muted/transparent near the neutral
// transition. Landforms come from the shared WeakMap cache in landforms.js
// and shadows are cached per (patch, sun), so time/weather scrubs never
// recompute geometry — only the cheap O(W·H) field solve runs per frame.

import { sunPosition } from '../core/sun-ephemeris.js';
import { computeShadowMask } from '../core/shadow-cast.js';
import { computeWindField, resolveWeather } from '../core/wind-field.js';
import { getLandformAnalysis, landformCache } from './landforms.js';

const DEG = Math.PI / 180;

function patchCenter(bounds) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [lon, lat] of bounds) {
    if (lon < w) w = lon;
    if (lon > e) e = lon;
    if (lat < s) s = lat;
    if (lat > n) n = lat;
  }
  return { lat: (n + s) / 2, lon: (w + e) / 2 };
}

// Resolve the sun: precomputed weather.sun wins; legacy weather.sunAzimuth/
// sunAltitude are converted; otherwise compute from date + patch center.
function resolveSun(patch, { date, weather }) {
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

// Heatmap ramps: positive drive amber -> red-orange, negative cyan -> indigo.
const WARM_LO = [255, 186, 84];
const WARM_HI = [255, 84, 44];
const COOL_LO = [96, 208, 228];
const COOL_HI = [92, 100, 224];
const NEUTRAL = 0.06;   // |drive| below this fades to transparent
const ALPHA_MAX = 215;

function colorize(thermalDrive, out) {
  for (let i = 0; i < thermalDrive.length; i++) {
    const d = thermalDrive[i];
    const j = i * 4;
    const mag = Math.abs(d);
    if (mag <= NEUTRAL) { out[j + 3] = 0; continue; } // neutral transition
    const t = (mag - NEUTRAL) / (1 - NEUTRAL);
    const lo = d > 0 ? WARM_LO : COOL_LO;
    const hi = d > 0 ? WARM_HI : COOL_HI;
    out[j] = lo[0] + (hi[0] - lo[0]) * t;
    out[j + 1] = lo[1] + (hi[1] - lo[1]) * t;
    out[j + 2] = lo[2] + (hi[2] - lo[2]) * t;
    out[j + 3] = Math.min(ALPHA_MAX, ALPHA_MAX * (mag - NEUTRAL) / 0.5);
  }
}

export function thermalPlugin(patch, { date, weather, shadow } = {}) {
  const { width, height } = patch;
  const sun = resolveSun(patch, { date, weather });
  const wasCached = landformCache.has(patch);
  const lfEntry = getLandformAnalysis(patch);
  const shadowMask = shadow ?? getShadow(patch, sun);

  const field = computeWindField(patch, {
    sun,
    shadow: shadowMask,
    landforms: lfEntry.analysis,
    weather,
    date,
  });

  const overlayRGBA = new Uint8ClampedArray(width * height * 4);
  colorize(field.thermalDrive, overlayRGBA);

  return {
    id: 'thermal',
    overlayRGBA,
    vectorField: field,
    meta: {
      sun: { altitudeDeg: sun.altitudeDeg, azimuthDeg: sun.azimuthDeg },
      weather: resolveWeather(weather),
      stats: field.stats,
      // Geometry cost of THIS call: 0 when cached analyses were reused.
      analysisMs: wasCached ? 0 : lfEntry.analysisMs,
    },
  };
}