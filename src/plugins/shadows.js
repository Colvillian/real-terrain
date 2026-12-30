// src/plugins/shadows.js — Sun & Shadows overlay plugin. Pure math only:
// no DOM, no MapLibre, no window. Input: TerrainPatch + { date }.
// Output: { id: 'shadows', overlayRGBA, meta: { sun } }.

import { sunPosition } from '../core/sun-ephemeris.js';
import { computeShadowMask } from '../core/shadow-cast.js';

// bounds may be a corner array (boundsToCorners output) — derive the center.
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

// Shadow-only ground wash: shaded terrain gets a smooth translucent
// slate/indigo wash; sunlit terrain is fully transparent so the Hybrid,
// Topo, and LiDAR basemaps stay crisp underneath.
const SHADOW_RGB = [52, 60, 102]; // slate/indigo
const SHADOW_A = 118;             // translucent wash (~46% before HUD opacity)

export function shadowsPlugin(patch, { date } = {}) {
  const { width, height } = patch;
  const center = patchCenter(patch.bounds);
  const sun = sunPosition(date ?? new Date(), center.lat, center.lon);
  const { lit } = computeShadowMask(patch, sun.vector);

  const overlayRGBA = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const j = i * 4;
    if (lit[i] > 0.5) {
      // Sunlit: fully transparent — the basemap reads through untouched.
      overlayRGBA[j] = 0;
      overlayRGBA[j + 1] = 0;
      overlayRGBA[j + 2] = 0;
      overlayRGBA[j + 3] = 0;
    } else {
      // Shaded: smooth translucent slate/indigo shadow wash.
      overlayRGBA[j] = SHADOW_RGB[0];
      overlayRGBA[j + 1] = SHADOW_RGB[1];
      overlayRGBA[j + 2] = SHADOW_RGB[2];
      overlayRGBA[j + 3] = SHADOW_A;
    }
  }
  return { id: 'shadows', overlayRGBA, meta: { sun } };
}