// src/app-field.js — shared sun/shadow/wind-field helpers extracted from
// app.js. The sun + shadow mask are cached per sun position and landforms
// come from the shared WeakMap cache, so weather/slider scrubs only re-run
// the cheap O(W·H) solve — never the geometry analyses.

import { sunPosition } from './core/sun-ephemeris.js';
import { computeShadowMask } from './core/shadow-cast.js';
import { computeWindField } from './core/wind-field.js';
import { getLandformAnalysis } from './plugins/landforms.js';

export function makeFieldSolver(patch, center) {
  let shadowCache = { key: '', shadow: null };
  function sunAndShadow(date) {
    const sun = sunPosition(date, center.lat, center.lon);
    const key = `${sun.azimuthDeg.toFixed(2)},${sun.altitudeDeg.toFixed(2)}`;
    if (shadowCache.key !== key) {
      shadowCache = { key, shadow: computeShadowMask(patch, sun.vector) };
    }
    return { sun, shadow: shadowCache.shadow };
  }
  function flowField(date, { sun, shadow, weather, shadeBoost }) {
    return computeWindField(patch, {
      sun,
      shadow,
      landforms: getLandformAnalysis(patch).analysis,
      weather,
      date,
      shadeBoost,
    });
  }
  return { sunAndShadow, flowField };
}
