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

// Shaded terrain: clean translucent cool indigo/slate wash.
const SHADOW_RGB = [52, 60, 102];
const SHADOW_A = 118;
// Sunlit terrain: mostly transparent, slight warm tint scaled by insolation.
const WARM_RGB = [255, 210, 140];
const WARM_A_MAX = 46;

export function shadowsPlugin(patch, { date } = {}) {
  const { width, height } = patch;
  const center = patchCenter(patch.bounds);
  const sun = sunPosition(date ?? new Date(), center.lat, center.lon);
  const { lit, insolation } = computeShadowMask(patch, sun.vector);

  const overlayRGBA = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const j = i * 4;
    if (lit[i] > 0.5) {
      const a = insolation[i] * WARM_A_MAX;
      overlayRGBA[j] = WARM_RGB[0];
      overlayRGBA[j + 1] = WARM_RGB[1];
      overlayRGBA[j + 2] = WARM_RGB[2];
      overlayRGBA[j + 3] = a;
    } else {
      overlayRGBA[j] = SHADOW_RGB[0];
      overlayRGBA[j + 1] = SHADOW_RGB[1];
      overlayRGBA[j + 2] = SHADOW_RGB[2];
      overlayRGBA[j + 3] = SHADOW_A;
    }
  }
  return { id: 'shadows', overlayRGBA, meta: { sun } };
}