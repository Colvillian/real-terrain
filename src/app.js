// src/app.js — application glue. Wires core math + plugins into the viewport
// and drives the floating HUD. This is the only module that touches the DOM;
// core/ and plugins/ stay pure.

import { MapLibreAdapter } from './viewports/maplibre-adapter.js';
import { makeTerrainPatch, synthElevation } from './core/terrain.js';
import { sunPosition } from './core/sun-ephemeris.js';
import { register, run } from './plugins/registry.js';
import { shadowsPlugin } from './plugins/shadows.js';
import { thermalPlugin } from './plugins/thermal.js';
import { loadDem } from './data/dem-loader.js';
import { boundsToCorners } from './data/terrarium.js';

// Real mountain test box (Kettle Crest / NE WA). Easy to swap.
export const DEFAULT_BOUNDS = { west: -118.42, south: 48.62, east: -118.32, north: 48.69 };
const CENTER = {
  lat: (DEFAULT_BOUNDS.north + DEFAULT_BOUNDS.south) / 2,
  lon: (DEFAULT_BOUNDS.west + DEFAULT_BOUNDS.east) / 2,
};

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
  center: [CENTER.lon, CENTER.lat],
  zoom: 12,
  pitch: 50,
});
viewport.setTerrainPatch(patch);

register({ id: 'shadows', run: shadowsPlugin });
register({ id: 'thermal', run: thermalPlugin });

// --- HUD -------------------------------------------------------------------
const hud = {
  date: document.getElementById('hud-date'),
  time: document.getElementById('hud-time'),
  timeLabel: document.getElementById('hud-time-label'),
  overlay: document.getElementById('hud-overlay'),
  opacity: document.getElementById('hud-opacity'),
  localTime: document.getElementById('hud-local-time'),
  az: document.getElementById('hud-az'),
  el: document.getElementById('hud-el'),
  ms: document.getElementById('hud-ms'),
};

const fmtSlot = (slot) =>
  `${String(Math.floor(slot / 4)).padStart(2, '0')}:${String((slot % 4) * 15).padStart(2, '0')}`;

// Local wall-clock Date for the picked day + slider slot (15-min steps).
function buildDate() {
  const [y, m, d] = hud.date.value.split('-').map(Number);
  const slot = Number(hud.time.value);
  return new Date(y, m - 1, d, Math.floor(slot / 4), (slot % 4) * 15, 0, 0);
}

function render() {
  const date = buildDate();
  const overlay = hud.overlay.value;
  const t0 = performance.now();
  const out = overlay === 'off' ? null : run(overlay, patch, { date });
  const ms = performance.now() - t0;

  if (out) {
    viewport.setOverlayTexture(out.id, patch.bounds, out.overlayRGBA);
    viewport.setOverlayOpacity(out.id, Number(hud.opacity.value));
  } else {
    viewport.removeOverlay('shadows');
    viewport.removeOverlay('thermal');
  }

  const label = fmtSlot(Number(hud.time.value));
  hud.timeLabel.textContent = label;
  const sun = sunPosition(date, CENTER.lat, CENTER.lon);
  hud.localTime.textContent = label;
  hud.az.textContent = sun.azimuthDeg.toFixed(1);
  hud.el.textContent = sun.altitudeDeg.toFixed(1);
  hud.ms.textContent = ms.toFixed(1);
}

// rAF-throttle: drag events collapse into one render per frame.
let rafId = 0;
function schedule() {
  if (rafId) return;
  rafId = requestAnimationFrame(() => { rafId = 0; render(); });
}
for (const el of [hud.date, hud.time, hud.overlay, hud.opacity]) {
  el.addEventListener('input', schedule);
}

render();
window.addEventListener('resize', () => viewport.resize());