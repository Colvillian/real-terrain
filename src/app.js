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
  lfRow: document.getElementById('hud-landforms'),
  lfLegendRow: document.getElementById('hud-lf-legend'),
  lfLegend: document.getElementById('hud-lf-legend-items'),
  lfModes: document.getElementById('hud-lf-modes'),
};

// Landform overlay state + per-mode legend swatches.
let landformMode = 'composite';
const LEGENDS = {
  composite: [
    ['Ridge', 'rgb(255,190,60)'],
    ['Draw', 'rgb(64,214,224)'],
    ['Bench', 'rgb(56,232,130)'],
    ['Saddle', 'rgb(255,84,220)'],
  ],
  'slope-band': [
    ['15–45% band', 'linear-gradient(90deg, rgb(255,196,80), rgb(80,220,140))'],
  ],
  aspect: [
    ['N', 'rgb(70,130,230)'],
    ['E', 'rgb(255,190,70)'],
    ['S', 'rgb(235,90,50)'],
    ['W', 'rgb(170,90,220)'],
  ],
};

function renderLandformLegend() {
  hud.lfLegend.innerHTML = LEGENDS[landformMode]
    .map(([label, color]) =>
      `<span><span class="sw" style="background:${color}"></span>${label}</span>`)
    .join('');
}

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
  const out = overlay === 'off' ? null
    : run(overlay, patch, overlay === 'landforms' ? { date, landformMode } : { date });
  const ms = performance.now() - t0;

  if (out) {
    viewport.setOverlayTexture(out.id, patch.bounds, out.overlayRGBA);
    viewport.setOverlayOpacity(out.id, Number(hud.opacity.value));
  } else {
    viewport.removeOverlay('shadows');
    viewport.removeOverlay('thermal');
    viewport.removeOverlay('landforms');
  }

  // Landform sub-row only while the Landforms overlay is active.
  const lfActive = overlay === 'landforms';
  hud.lfRow.hidden = !lfActive;
  hud.lfLegendRow.hidden = !lfActive;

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

// Landform mode buttons: switch mode, refresh legend, re-render.
for (const btn of hud.lfModes.querySelectorAll('button')) {
  btn.addEventListener('click', () => {
    landformMode = btn.dataset.mode;
    for (const b of hud.lfModes.querySelectorAll('button')) {
      b.classList.toggle('on', b === btn);
    }
    renderLandformLegend();
    schedule();
  });
}
renderLandformLegend();

render();
window.addEventListener('resize', () => viewport.resize());