// src/app.js — application glue. Wires core math + a plugin into the viewport.
// This is the only module that touches the DOM; core/ and plugins/ stay pure.

import { MapLibreAdapter } from './viewports/maplibre-adapter.js';
import { makeTerrainPatch, synthElevation } from './core/terrain.js';
import { thermalPlugin } from './plugins/thermal.js';

// Demo terrain patch. BOUNDS is a placeholder — swap in real Colvillian bounds
// (and real elevation data) in a later milestone.
const BOUNDS = [[-0.2, -0.15], [0.2, -0.15], [0.2, 0.15], [-0.2, 0.15]];
const WIDTH = 256;
const HEIGHT = 256;
const METERS_PER_PIXEL = 30;

const patch = makeTerrainPatch({
  bounds: BOUNDS,
  width: WIDTH,
  height: HEIGHT,
  metersPerPixel: METERS_PER_PIXEL,
  elevation: synthElevation(WIDTH, HEIGHT, 42),
});

const viewport = new MapLibreAdapter(document.getElementById('map'), {
  center: [0, 0],
  zoom: 11,
});
viewport.setTerrainPatch(patch);

const weather = { sunAzimuth: 200, sunAltitude: 55, cloudCover: 0.1 };
viewport.setOverlay(thermalPlugin(patch, { date: new Date(), weather }));

window.addEventListener('resize', () => viewport.resize());