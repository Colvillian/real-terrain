// src/plugins/thermal.js — thermal plugin. Pure math only: no DOM, no
// MapLibre, no window. Input: TerrainPatch + { date, weather, shadow? }.
// Output: { id: 'thermal', overlayRGBA }.
//
// Daytime anabatic heating follows real solar incidence: the sun position
// comes from sunPosition() at the patch center (or from weather.sun when the
// caller precomputed it), and shadows come from computeShadowMask() (or from
// env.shadow when precomputed). Shaded draws flip cool/katabatic instead of
// using a synthetic/hardcoded sun angle.

import { elevationAt } from '../core/terrain.js';
import { sunPosition } from '../core/sun-ephemeris.js';
import { computeShadowMask } from '../core/shadow-cast.js';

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

export function thermalPlugin(patch, { date, weather, shadow } = {}) {
  const { width, height } = patch;
  const overlayRGBA = new Uint8ClampedArray(width * height * 4);
  const sun = resolveSun(patch, { date, weather });
  const cloud = weather?.cloudCover ?? 0;
  const day = sun.vector[2] > 0 ? 1 : 0;

  // Shadows: precomputed via env.shadow, or raymarched for this sun.
  const { lit, insolation } = shadow ?? computeShadowMask(patch, sun.vector);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const elev = elevationAt(patch, x, y);
      // Real solar incidence on the slope, shadow-aware (0..1).
      const solar = insolation[i] * (1 - cloud);
      // Lapse-rate warming + solar heating -> thermal strength (0..1).
      const lapse = (elev - 300) / 600;
      const shade = (1 - lit[i]) * day; // shaded draws flip cool/katabatic
      const strength = Math.min(1, Math.max(0, 0.35 + 0.4 * solar + 0.25 * lapse - 0.5 * shade));

      const j = i * 4;
      overlayRGBA[j] = Math.round(255 * strength);          // R
      overlayRGBA[j + 1] = Math.round(120 * (1 - strength)); // G
      overlayRGBA[j + 2] = Math.round(255 * (1 - strength)); // B
      overlayRGBA[j + 3] = Math.round(200 * strength);       // A
    }
  }
  return { id: 'thermal', overlayRGBA };
}