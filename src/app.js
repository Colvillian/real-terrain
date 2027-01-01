// src/app.js — application glue. Wires core math + plugins into the viewport
// and drives the floating HUD. This is the only module that touches the DOM;
// core/ and plugins/ stay pure. HUD widgets live in src/hud/.

import { MapLibreAdapter } from './viewports/maplibre-adapter.js';
import { makeTerrainPatch, synthElevation } from './core/terrain.js';
import { makeFieldSolver } from './app-field.js';
import { register, run } from './plugins/registry.js';
import { shadowsPlugin } from './plugins/shadows.js';
import { thermalPlugin } from './plugins/thermal.js';
import { flowZonesPlugin } from './plugins/flow-zones.js';
import { computeFlowDiagnostics } from './core/flow-diagnostics.js';
import { loadDem } from './data/dem-loader.js';
import { boundsToCorners } from './data/terrarium.js';
import { SunCompass } from './hud/sun-compass.js';
import { Playback, nextSlot } from './hud/playback.js';
import { wireWeather, MPH } from './hud/weather.js';
import { wireBasemapControls } from './hud/basemap.js';
import { wireWashControls } from './hud/wash.js';
import { wireDensity } from './hud/density.js';
import { wireShadeBoost } from './hud/shade-boost.js';
import { hud } from './hud/refs.js';
import { getAloftField } from './core/aloft-wind.js';
import { getRidgeSkeleton } from './core/ridge-skeleton.js';
import { extractFlowSeams } from './core/flow-seams.js';
import { setShadeBoost } from './viewports/flow-ribbons.js';

// Expanded Kettle Crest demo box (NE WA): the Sherman Pass / Mack Mountain
// basin, ~21 km E-W × ~15.6 km N-S, shifted SSW of the old 7 km patch.
// N edge sits south of Copper Butte / Mack Mountain / C C Mountain; S edge
// south of Paradise Peak / Fritz Creek / South Fork Sherman Creek; W edge
// west of Columbia Mountain / Sherman Peak; E edge east of Graves Mountain /
// Milk Creek / upper Sherman Creek. Easy to swap.
export const DEFAULT_BOUNDS = { west: -118.55, south: 48.53, east: -118.26, north: 48.67 };
const CENTER = {
  lat: (DEFAULT_BOUNDS.north + DEFAULT_BOUNDS.south) / 2,
  lon: (DEFAULT_BOUNDS.west + DEFAULT_BOUNDS.east) / 2,
};

async function buildPatch() {
  try {
    return await loadDem(DEFAULT_BOUNDS, { z: 12, targetWidth: 640, maxTiles: 9 });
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
  zoom: 11,
  pitch: 50,
});
viewport.setTerrainPatch(patch);
// Pre-warm the always-cached ridge skeleton and hand it to the renderer:
// solved once per patch load, kept hot for seam math even while the Ridges
// HUD layer is off (the pill starts OFF; opacity follows the shared slider).
viewport.setRidgeSkeleton(getRidgeSkeleton(patch));

register({ id: 'shadows', run: shadowsPlugin });
register({ id: 'thermal', run: thermalPlugin });
register({ id: 'flow-zones', run: flowZonesPlugin });

// --- Layer state: Shadows/Heat are mutually exclusive ground-wash modes;
// Flow, Aloft, Therm and Zones are independent visibility toggles. Zones shares
// the opacity slider with the washes. Defaults: Shadows On, Heat Off, Zones
// Off, Aloft Off (joins Zones/Ridges/Env), Flow / Therm On (Aloft and Therm
// scale off the Density slider).
const layers = { shadows: true, heat: false, flow: true, aloft: false, env: false, therm: true, zones: false, ridges: false };
const activeWash = () => (layers.shadows ? 'shadows' : layers.heat ? 'thermal' : null);

// --- Weather state (SI internally; HUD converts) -----------------------------
const weather = {
  windSpeedMs: 0, windFromDeg: 165, cloudCover: 0,
  precipMmHr: 0, tempC: 12, dewpointC: 5, source: 'default',
};

// ?shadeBoost knob: daytime sun-vs-shade flow exaggeration, clamped [1, 6],
// default 1 (off); the HUD pill cycles 1×→4× live without reloading.
const boostParam = Number(new URLSearchParams(window.location.search).get('shadeBoost'));
const shadeBoost = { value: Number.isFinite(boostParam) ? Math.min(6, Math.max(1, boostParam)) : 1 };

const fmtSlot = (slot) =>
  `${String(Math.floor(slot / 4)).padStart(2, '0')}:${String((slot % 4) * 15).padStart(2, '0')}`;

// Local wall-clock Date for the picked day + slider slot (15-min steps).
function buildDate() {
  const [y, m, d] = hud.date.value.split('-').map(Number);
  const slot = Number(hud.time.value);
  return new Date(y, m - 1, d, Math.floor(slot / 4), (slot % 4) * 15, 0, 0);
}

// Sun + shadow mask and the wind-field solve live in app-field.js: shadow is
// cached per sun position, landforms come from the shared WeakMap cache, so
// weather/slider scrubs only re-run the cheap O(W·H) solve — never geometry.
const { sunAndShadow, flowField } = makeFieldSolver(patch, CENTER);

function render() {
  const date = buildDate();
  const t0 = performance.now();
  const { sun, shadow } = sunAndShadow(date);
  // Ribbon lift is daytime-gated: the knob only exaggerates sun-vs-shade
  // contrast, so full night keeps the default (off) ribbon colour.
  setShadeBoost(sun.altitudeDeg > 0 ? shadeBoost.value : 1);
  // One wind-field solve drives the particle ribbons, the zone diagnostics,
  // and the particle wobble — never solved twice per frame.
  const field = flowField(date, { sun, shadow, weather, shadeBoost: shadeBoost.value });
  const diag = computeFlowDiagnostics(field);
  field.turbulence = diag.turbulence; // wobble map read by the particle loop
  // Front-spike maps read by the particle loop: collide on convergence/clash,
  // part on separation (sunlit or windy air only).
  field.convergence = diag.convergence;
  field.clash = diag.clash;
  field.separation = diag.separation;

  // Ground wash: Shadows and Heat are mutually exclusive — exactly one raster
  // layer lives at a time, swapped within the same frame (no blank flicker).
  if (layers.shadows) {
    viewport.setOverlayTexture('shadows', patch.bounds, run('shadows', patch, { date, weather }).overlayRGBA);
    viewport.removeOverlay('thermal');
  } else if (layers.heat) {
    viewport.setOverlayTexture('thermal', patch.bounds, run('thermal', patch, { date, weather, sun, shadow }).overlayRGBA);
    viewport.removeOverlay('shadows');
  } else {
    viewport.removeOverlay('shadows');
    viewport.removeOverlay('thermal');
  }
  const wash = activeWash();
  if (wash) viewport.setOverlayLayerOpacity(wash, Number(hud.opacity.value) / 100);
  // Turbulence & split zones: independent overlay riding the same solve.
  if (layers.zones) {
    viewport.setOverlayTexture('flow-zones', patch.bounds,
      run('flow-zones', patch, { vectorField: field, diagnostics: diag }).overlayRGBA);
    viewport.setOverlayLayerOpacity('flow-zones', Number(hud.opacity.value) / 100);
  } else {
    viewport.removeOverlay('flow-zones');
  }
  const ms = performance.now() - t0;

  viewport.setFlowField(field, patch.bounds);
  // Vector seams ride the same solve: true physical front contours — magenta
  // collision fronts and cyan parting lines (vSlope = 0 crossings plus the
  // skeleton-walked sunlit crest/draw fronts), drawn whenever Heat/Therm is on.
  // The skeleton is the WeakMap-cached solve the renderer already shares.
  viewport.setFlowSeams(extractFlowSeams(patch, field, getRidgeSkeleton(patch)));
  // Thermal plumes ride the same coupled wind solve the ground flow uses.
  viewport.setThermalField(field);
  // Aloft canopy: terrain layer is WeakMap-cached per patch, so a weather
  // scrub only rebuilds the cheap velocity arrays.
  viewport.setAloftField(getAloftField(patch, weather));

  const label = fmtSlot(Number(hud.time.value));
  hud.timeLabel.textContent = label;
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
for (const el of [hud.date, hud.time]) {
  el.addEventListener('input', schedule);
}
// Manual slider drag stops ONLY the clock; particles keep flowing.
hud.time.addEventListener('input', () => playback.stop());

const compass = new SunCompass({
  root: hud.compass, ring: hud.compassRing, sun: hud.compassSun,
  beam: hud.compassBeam, stops: hud.compassStops, moon: hud.compassMoon,
  readout: hud.compassReadout,
  onResetNorth: () => viewport.resetNorth(),
});
viewport.onBearingChange((bearing) => compass.setBearing(bearing));

// Diurnal playback: +15 min per tick, self-rescheduling guard inside.
const playback = new Playback({
  button: hud.play,
  onTick: () => { hud.time.value = String(nextSlot(Number(hud.time.value))); render(); },
});

wireWeather(hud, weather, { patch, getDate: buildDate, schedule });

// Ground-wash pills, shared opacity slider, and Heat micro-legend live in
// src/hud/wash.js. Shadows/Heat are mutually exclusive; Flow is independent.
// Seams hidden for now: the front-spike tadpole tints carry the collision/
// parting story. Flip to true to bring the vector seams back.
const SEAMS_ON = false;

wireWashControls(hud, layers, {
  onWash: () => { viewport.setSeamsVisible(SEAMS_ON && (layers.therm || layers.heat)); render(); },
  onFlow: (on) => viewport.setFlowVisible(on),
  onAloft: (on) => viewport.setAloftVisible(on),
  onEnv: (on) => viewport.setEnvDebugVisible(on),
  onTherm: (on) => {
    viewport.setThermalVisible(on);
    viewport.setSeamsVisible(SEAMS_ON && (on || layers.heat));
  },
  onZones: render,
  onRidges: (on) => viewport.setRidgesVisible(on),
  onOpacity: () => {
    const wash = activeWash();
    if (wash) viewport.setOverlayLayerOpacity(wash, Number(hud.opacity.value) / 100);
    if (layers.zones) {
      viewport.setOverlayLayerOpacity('flow-zones', Number(hud.opacity.value) / 100);
    }
    viewport.setRidgesOpacity(Number(hud.opacity.value) / 100);
    viewport.setFlowSeamOpacity(Number(hud.opacity.value) / 100);
  },
});

// Flow density slider: 0.5×–2.0× of the 900-particle baseline, applied
// instantly against the pre-allocated pool (src/hud/density.js). The aloft
// canopy and the thermal plumes scale off the same slider against their own
// pre-allocated pools.
wireDensity(hud, {
  onChange: (d) => {
    viewport.setFlowDensity(d);
    viewport.setAloftDensity(d);
    viewport.setThermalDensity(d);
  },
});
wireShadeBoost(hud, { initial: shadeBoost.value, onChange: (v) => { shadeBoost.value = v; schedule(); } });
viewport.setAloftVisible(layers.aloft);
viewport.setEnvDebugVisible(layers.env);
viewport.setThermalVisible(layers.therm);
viewport.setSeamsVisible(SEAMS_ON && (layers.therm || layers.heat));

// Compact panel collapse: everything but the header row hides.
hud.collapse.addEventListener('click', () => {
  const collapsed = hud.root.classList.toggle('collapsed');
  hud.collapse.textContent = collapsed ? '▸ Show panel' : '▾ Hide panel';
  hud.collapse.setAttribute('aria-expanded', String(!collapsed));
});

// Basemap segmented selector: visibility toggles only — no style rebuild, so
// 3D terrain and wind particles never flicker or stall on switch.
wireBasemapControls(hud.basemaps, (id) => viewport.setBasemap(id));

// Align weather + wash opacity with the initial slider values, then first
// render. The slider is the source of truth: setOverlayLayerOpacity records
// the per-layer opacity before the style is ready, so the first wash paints
// at the slider's default instead of the adapter's global fallback.
weather.windSpeedMs = Number(hud.wind.value) * MPH;
const wash0 = activeWash();
if (wash0) viewport.setOverlayLayerOpacity(wash0, Number(hud.opacity.value) / 100);
viewport.setRidgesOpacity(Number(hud.opacity.value) / 100);
viewport.setFlowSeamOpacity(Number(hud.opacity.value) / 100);
render();
window.addEventListener('resize', () => viewport.resize());

// Debug/audit handle (harmless in production; used by console checks).
window.__rt = { viewport, patch, weather, compass, playback, layers };