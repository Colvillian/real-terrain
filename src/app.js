// src/app.js — application glue. Wires core math + a plugin into the viewport.
// This is the only module that touches the DOM; core/ and plugins/ stay pure.

import { MapLibreAdapter } from './viewports/maplibre-adapter.js';
import { makeTerrainPatch, synthElevation } from './core/terrain.js';
import { thermalPlugin } from './plugins/thermal.js';
import { loadDem } from './data/dem-loader.js';
import { boundsToCorners } from './data/terrarium.js';

// Real mountain test box (Kettle Crest / NE WA). Easy to swap.
export const DEFAULT_BOUNDS = { west: -118.42, south: 48.62, east: -118.32, north: 48.69 };

async function buildPatch() {
  try {
    return await loadDem(DEFAULT_BOUNDS, { z: 12, targetWidth: 512 });
  } catch (err) {
    console.warn('DEM fetch failed, falling back to synthetic elevation:', err);
    return makeTerrainPatch({
      bounds: boundsToCorners(DEFAULT_BOUNDS),
      width: 256, height: 256, metersPerPixel: 30,
      elevation: synthElevation(256, 256, 42),
    });
  }
}

const patch = await buildPatch();
let lo = Infinity, hi = -Infinity;
for (const v of patch.elevation) { if (v < lo) lo = v; if (v > hi) hi = v; }
console.log(
  `patch ${patch.width}x${patch.height} mpp=${patch.metersPerPixel.toFixed(2)} ` +
  `elev=[${lo.toFixed(1)}, ${hi.toFixed(1)}] m`,
);

const viewport = new MapLibreAdapter(document.getElementById('map'), {
  center: [(DEFAULT_BOUNDS.west + DEFAULT_BOUNDS.east) / 2, (DEFAULT_BOUNDS.south + DEFAULT_BOUNDS.north) / 2],
  zoom: 12,
  pitch: 50,
});
viewport.setTerrainPatch(patch);

const weather = { sunAzimuth: 200, sunAltitude: 55, cloudCover: 0.1 };
viewport.setOverlay(thermalPlugin(patch, { date: new Date(), weather }));

window.addEventListener('resize', () => viewport.resize());