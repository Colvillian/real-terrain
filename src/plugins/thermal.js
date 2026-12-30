// src/plugins/thermal.js — first science plugin. Pure math only:
// no DOM, no MapLibre, no window. Input: TerrainPatch + { date, weather }.
// Output: { id, overlayRGBA }.

import { elevationAt, slopeAspectAt } from '../core/terrain.js';

// weather: { sunAzimuth (deg), sunAltitude (deg), cloudCover (0..1) }
const DEG = Math.PI / 180;

export function thermalPlugin(patch, { date, weather }) {
  const { width, height } = patch;
  const overlayRGBA = new Uint8ClampedArray(width * height * 4);
  const sunAz = (weather?.sunAzimuth ?? 180) * DEG;
  const sunAlt = (weather?.sunAltitude ?? 45) * DEG;
  const cloud = weather?.cloudCover ?? 0;
  const sunGain = Math.max(0, Math.sin(sunAlt)) * (1 - cloud);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const elev = elevationAt(patch, x, y);
      const { slope, aspect } = slopeAspectAt(patch, x, y);
      // Solar gain on the slope relative to the sun direction.
      const facing = Math.cos(aspect - sunAz) * Math.cos(slope);
      const solar = Math.max(0, facing) * sunGain;
      // Lapse-rate warming + solar heating -> thermal strength (0..1).
      const lapse = (elev - 300) / 600;
      const strength = Math.min(1, Math.max(0, 0.35 + 0.4 * solar + 0.25 * lapse));

      const i = (y * width + x) * 4;
      overlayRGBA[i] = Math.round(255 * strength);          // R
      overlayRGBA[i + 1] = Math.round(120 * (1 - strength)); // G
      overlayRGBA[i + 2] = Math.round(255 * (1 - strength)); // B
      overlayRGBA[i + 3] = Math.round(200 * strength);       // A
    }
  }
  return { id: 'thermal', overlayRGBA };
}