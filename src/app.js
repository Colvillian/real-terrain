// src/app.js — application glue. Wires core math + plugins into the viewport
// and drives the floating HUD (time/overlay/weather/flow). This is the only
// module that touches the DOM; core/ and plugins/ stay pure.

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
import { fetchWeatherForPatch } from './data/weather-loader.js';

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

// --- Weather state (SI internally; UI converts) -----------------------------
const MPH = 0.44704;          // 1 mph in m/s
const MS_TO_MPH = 1 / MPH;
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const weather = {
  windSpeedMs: 3.0, windFromDeg: 270, cloudCover: 0.15,
  precipMmHr: 0, tempC: 12, dewpointC: 5,
};
let weatherSource = 'default';
let flowVisible = true;

const PRESETS = {
  clear: { cloudCover: 0.05, precipMmHr: 0 },
  broken: { cloudCover: 0.5, precipMmHr: 0 },
  overcast: { cloudCover: 1, precipMmHr: 0 },
  fog: { cloudCover: 0.1, precipMmHr: 0, tempC: 12, dewpointC: 10.5, windSpeedMs: 2.0 },
  rain: { cloudCover: 0.9, precipMmHr: 5 },
};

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
  sunRing: document.getElementById('hud-sun-ring'),
  sunArrow: document.getElementById('hud-sun-arrow'),
  sunAz: document.getElementById('hud-sun-az'),
  play: document.getElementById('hud-play'),
};

const compassLabel = (deg) =>
  `${Math.round(deg)}° ${COMPASS[Math.round(deg / 45) % 8]}`;

function syncWeatherUi() {
  hud.wind.value = Math.round(weather.windSpeedMs / MPH);
  hud.windLabel.textContent = `${hud.wind.value} mph`;
  hud.windFrom.value = weather.windFromDeg;
  hud.windFromLabel.textContent = compassLabel(weather.windFromDeg);
  hud.clouds.value = Math.round(weather.cloudCover * 100);
  hud.cloudsLabel.textContent = `${hud.clouds.value}%`;
  hud.rain.value = weather.precipMmHr;
  hud.rainLabel.textContent = weather.precipMmHr.toFixed(1);
  hud.wxBadge.textContent = weatherSource;
}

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
  hud.wxMean.textContent = (field.stats.meanSpeedMs * MS_TO_MPH).toFixed(1);
  hud.wxMax.textContent = (field.stats.maxSpeedMs * MS_TO_MPH).toFixed(1);
  hud.wxUp.textContent = field.stats.upslopePct.toFixed(0);
  hud.wxDown.textContent = field.stats.downslopePct.toFixed(0);

  // Sun-synced relief lighting + compass needle.
  viewport.setHillshadeIllumination(sun.azimuthDeg);
  hud.sunArrow.setAttribute('transform', `rotate(${sun.azimuthDeg.toFixed(1)})`);
  hud.sunAz.textContent = `${Math.round(sun.azimuthDeg)}°`;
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

// Weather sliders: update SI state, labels, and re-render.
hud.wind.addEventListener('input', () => {
  weather.windSpeedMs = Number(hud.wind.value) * MPH;
  syncWeatherUi();
  schedule();
});
hud.windFrom.addEventListener('input', () => {
  weather.windFromDeg = Number(hud.windFrom.value);
  syncWeatherUi();
  schedule();
});
hud.clouds.addEventListener('input', () => {
  weather.cloudCover = Number(hud.clouds.value) / 100;
  syncWeatherUi();
  schedule();
});
hud.rain.addEventListener('input', () => {
  weather.precipMmHr = Number(hud.rain.value);
  syncWeatherUi();
  schedule();
});

// Presets: apply a sky/rain state, or fetch live Open-Meteo weather.
async function fetchLiveWeather() {
  hud.wxBadge.textContent = 'loading…';
  const w = await fetchWeatherForPatch(patch, buildDate());
  for (const k of ['windSpeedMs', 'windFromDeg', 'cloudCover', 'precipMmHr', 'tempC', 'dewpointC']) {
    weather[k] = w[k];
  }
  weatherSource = w.source;
  syncWeatherUi();
  schedule();
}
for (const btn of hud.wxPresets.querySelectorAll('button')) {
  btn.addEventListener('click', () => {
    if (btn.dataset.preset === 'live') { fetchLiveWeather(); return; }
    Object.assign(weather, PRESETS[btn.dataset.preset]);
    syncWeatherUi();
    schedule();
  });
}

// Flow pill: toggle the particle layer.
hud.flow.addEventListener('click', () => {
  flowVisible = !flowVisible;
  hud.flow.classList.toggle('on', flowVisible);
  viewport.setFlowVisible(flowVisible);
});

// Sun compass ring counter-rotates with the map bearing so N stays true north.
viewport.onBearingChange((bearing) => {
  hud.sunRing.setAttribute('transform', `rotate(${(-bearing).toFixed(1)})`);
});

// Diurnal playback: step the 15-min slider through a full day, looping.
const PLAY_STEP_MS = 120;
let playTimer = 0;
function setPlaying(on) {
  if (on && !playTimer) {
    playTimer = setInterval(() => {
      hud.time.value = String((Number(hud.time.value) + 1) % 96);
      render();
    }, PLAY_STEP_MS);
    hud.play.textContent = '❚❚';
    hud.play.title = 'Pause playback';
  } else if (!on && playTimer) {
    clearInterval(playTimer);
    playTimer = 0;
    hud.play.textContent = '▶';
    hud.play.title = 'Play through the day';
  }
  hud.play.classList.toggle('on', Boolean(playTimer));
  hud.play.setAttribute('aria-pressed', String(Boolean(playTimer)));
}
hud.play.addEventListener('click', () => setPlaying(!playTimer));

// Weather & Wind drawer.
hud.wxToggle.addEventListener('click', () => {
  const open = hud.wx.hidden;
  hud.wx.hidden = !open;
  hud.wxToggle.textContent = `${open ? '▾' : '▸'} Weather & Wind`;
  hud.wxToggle.setAttribute('aria-expanded', String(open));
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
syncWeatherUi();
render();
window.addEventListener('resize', () => viewport.resize());

// Debug/audit handle (harmless in production; used by console checks).
window.__rt = { viewport, patch, weather };