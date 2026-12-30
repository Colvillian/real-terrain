// src/app.js — application glue. Wires core math + plugins into the viewport
// and drives the floating HUD. This is the only module that touches the DOM;
// core/ and plugins/ stay pure. HUD widgets live in src/hud/.

import { MapLibreAdapter } from './viewports/maplibre-adapter.js';
import { makeTerrainPatch, synthElevation } from './core/terrain.js';
import { sunPosition } from './core/sun-ephemeris.js';
import { computeShadowMask } from './core/shadow-cast.js';
import { computeWindField } from './core/wind-field.js';
import { register, run } from './plugins/registry.js';
import { shadowsPlugin } from './plugins/shadows.js';
import { thermalPlugin } from './plugins/thermal.js';
import { getLandformAnalysis } from './plugins/landforms.js';
import { loadDem } from './data/dem-loader.js';
import { boundsToCorners } from './data/terrarium.js';
import { SunCompass } from './hud/sun-compass.js';
import { Playback, nextSlot } from './hud/playback.js';
import { wireWeather, MPH } from './hud/weather.js';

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

// --- Weather state (SI internally; HUD converts) -----------------------------
const weather = {
  windSpeedMs: 3.0, windFromDeg: 270, cloudCover: 0.15,
  precipMmHr: 0, tempC: 12, dewpointC: 5, source: 'default',
};
let flowVisible = true;

// --- HUD refs ----------------------------------------------------------------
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
  flow: document.getElementById('hud-flow'),
  wxToggle: document.getElementById('hud-wx-toggle'),
  wxBadge: document.getElementById('hud-wx-badge'),
  wx: document.getElementById('hud-wx'),
  wxPresets: document.getElementById('hud-wx-presets'),
  wind: document.getElementById('hud-wind'),
  windLabel: document.getElementById('hud-wind-label'),
  windFrom: document.getElementById('hud-windfrom'),
  windFromLabel: document.getElementById('hud-windfrom-label'),
  clouds: document.getElementById('hud-clouds'),
  cloudsLabel: document.getElementById('hud-clouds-label'),
  rain: document.getElementById('hud-rain'),
  rainLabel: document.getElementById('hud-rain-label'),
  wxMean: document.getElementById('hud-wx-mean'),
  wxMax: document.getElementById('hud-wx-max'),
  wxUp: document.getElementById('hud-wx-up'),
  wxDown: document.getElementById('hud-wx-down'),
  sun: document.getElementById('hud-sun'),
  sunRing: document.getElementById('hud-sun-ring'),
  sunArrow: document.getElementById('hud-sun-arrow'),
  sunOrb: document.getElementById('hud-sun-orb'),
  sunAz: document.getElementById('hud-sun-az'),
  sunEl: document.getElementById('hud-sun-el'),
  play: document.getElementById('hud-play'),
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

// Wind field for the particle layer. Shadow is cached per sun position and
// landforms come from the shared WeakMap cache, so weather/slider scrubs
// only re-run the cheap O(W·H) solve — never the geometry analyses.
let shadowCache = { key: '', shadow: null };
function flowField(date) {
  const sun = sunPosition(date, CENTER.lat, CENTER.lon);
  const key = `${sun.azimuthDeg.toFixed(2)},${sun.altitudeDeg.toFixed(2)}`;
  if (shadowCache.key !== key) {
    shadowCache = { key, shadow: computeShadowMask(patch, sun.vector) };
  }
  return computeWindField(patch, {
    sun,
    shadow: shadowCache.shadow,
    landforms: getLandformAnalysis(patch).analysis,
    weather,
    date,
  });
}

function render() {
  const date = buildDate();
  const overlay = hud.overlay.value;
  const t0 = performance.now();
  const out = overlay === 'off' ? null
    : run(overlay, patch, overlay === 'landforms' ? { date, landformMode } : { date, weather });
  const ms = performance.now() - t0;

  if (out) {
    viewport.setOverlayTexture(out.id, patch.bounds, out.overlayRGBA);
    viewport.setOverlayOpacity(out.id, Number(hud.opacity.value));
  } else {
    viewport.removeOverlay('shadows');
    viewport.removeOverlay('thermal');
    viewport.removeOverlay('landforms');
  }

  // Airflow particles: reuse the thermal plugin's field when it just solved
  // one, otherwise solve here. Runs over every overlay mode, including Off.
  const field = out?.id === 'thermal' ? out.vectorField : flowField(date);
  viewport.setFlowField(field, patch.bounds);

  // Landform sub-row only while the Landforms overlay is active.
  hud.lfRow.hidden = overlay !== 'landforms';
  hud.lfLegendRow.hidden = overlay !== 'landforms';

  const label = fmtSlot(Number(hud.time.value));
  hud.timeLabel.textContent = label;
  const sun = sunPosition(date, CENTER.lat, CENTER.lon);
  hud.localTime.textContent = label;
  hud.az.textContent = sun.azimuthDeg.toFixed(1);
  hud.el.textContent = sun.altitudeDeg.toFixed(1);
  hud.ms.textContent = ms.toFixed(1);
  hud.wxMean.textContent = (field.stats.meanSpeedMs / MPH).toFixed(1);
  hud.wxMax.textContent = (field.stats.maxSpeedMs / MPH).toFixed(1);
  hud.wxUp.textContent = field.stats.upslopePct.toFixed(0);
  hud.wxDown.textContent = field.stats.downslopePct.toFixed(0);

  // Sun-synced relief lighting + compass needle/orb.
  viewport.setHillshadeIllumination(sun.azimuthDeg);
  compass.setSun(sun.azimuthDeg, sun.altitudeDeg);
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
// Manual slider drag stops ONLY the clock; particles keep flowing.
hud.time.addEventListener('input', () => playback.stop());

const compass = new SunCompass({
  svg: hud.sun, ring: hud.sunRing, arrow: hud.sunArrow, orb: hud.sunOrb,
  azLabel: hud.sunAz, elLabel: hud.sunEl,
  onResetNorth: () => viewport.resetNorth(),
});
viewport.onBearingChange((bearing) => compass.setBearing(bearing));

// Diurnal playback: +15 min per tick, self-rescheduling guard inside.
const playback = new Playback({
  button: hud.play,
  onTick: () => { hud.time.value = String(nextSlot(Number(hud.time.value))); render(); },
});

wireWeather(hud, weather, { patch, getDate: buildDate, schedule });

// Flow pill: toggle the particle layer.
hud.flow.addEventListener('click', () => {
  flowVisible = !flowVisible;
  hud.flow.classList.toggle('on', flowVisible);
  viewport.setFlowVisible(flowVisible);
});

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

// Align weather state with the initial slider values, then first render.
weather.windSpeedMs = Number(hud.wind.value) * MPH;
render();
window.addEventListener('resize', () => viewport.resize());

// Debug/audit handle (harmless in production; used by console checks).
window.__rt = { viewport, patch, weather, compass, playback };