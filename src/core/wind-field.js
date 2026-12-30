// src/core/wind-field.js — coupled diurnal thermal + terrain-deflected wind.
// Pure math only: no DOM, no MapLibre, no window. Node-testable. O(W·H).
// Grid: row y = 0 is NORTH, y grows SOUTH; x = 0 is WEST, x grows EAST.
// vx = east m/s, vy = SOUTH m/s. windFromDeg blows FROM (met convention):
// grid vector = [-sin, +cos]. Inputs: TerrainPatch plus { sun?, shadow?,
// landforms?, weather?, date? }; precomputed inputs are reused, else lazy.

import { sunPosition } from './sun-ephemeris.js';
import { computeShadowMask } from './shadow-cast.js';
import { analyzeLandforms, LANDFORM } from './landforms.js';
import { boxMean } from './grid-filters.js';
import { stepColdPool } from './cold-pool.js';
import { shelterSynoptic } from './synoptic-shelter.js';
import { buildSwirlPotential, barrierSwirl } from './barrier-swirl.js';

export const DEFAULT_WEATHER = {
  windSpeedMs: 3.0,
  windFromDeg: 270,
  cloudCover: 0.15,
  precipMmHr: 0,
  tempC: 12,
  dewpointC: 5,
};

const DEG = Math.PI / 180;
const SUNLIT_GAIN = 2.3;       // insolation*solarFactor -> drive scale
const SHADED_DAY = -0.30;      // cool drainage bias in daytime shade
const NIGHT_KAT = -0.70;       // clear-night radiative katabatic drive
const KAT_POOL = 0.8;          // cold-air pooling: drainage bottoms darkest
const TWILIGHT_DEG = 8;        // ±deg: night drainage blends into dawn here
const FOG_SPREAD_C = 2.0;      // valley-fog lid: temp-dewpoint threshold
const FOG_WIND_MS = 3.5;       // valley-fog lid: calm threshold
const FOG_RSP = 0.25;          // valley-fog lid: valley-bottom rsp cutoff
const FOG_DAMP = 0.15;         // valley-fog lid: upslope damping factor
const RAIN_MIN = 0.2;          // mm/hr: rain downdraft activation
const RAIN_INJECT = 0.5;       // evaporative negative drive at full rain
const DRAW_BLEND = 0.7;        // channelization: smoothed-gradient weight
const DRAW_RADIUS_M = 120;     // channelization: smoothing radius (meters)
const STALL_EPS = 0.02;        // m/s: radial-flow sign epsilon for stats

// Thermal–synoptic coupling: katabatic drainage reads at katMs so night flow
// owns the canyon; light synoptic air (< calmMs) leaves thermals intact.
export const THERMAL_COUPLING = { ms: 1.6, katMs: 3.0, calmMs: 2.5, washMs: 9.0, floor: 0.25 };

// Wall-clock dt tracking for the cold-pool transient: the solver steps the
// pool by the elapsed real time (clamped), or by env.dtSec when supplied.
let lastSolveMs = 0;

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

function resolveSun(patch, env) {
  if (env.sun) return env.sun;
  const c = patchCenter(patch.bounds);
  return sunPosition(env.date ?? new Date(), c.lat, c.lon);
}

// Effective weather: DEFAULT_WEATHER overridden by every finite supplied
// field. Exported so plugins can report what they actually used.
export function resolveWeather(weather) {
  const w = { ...DEFAULT_WEATHER };
  if (weather) {
    for (const k of Object.keys(DEFAULT_WEATHER)) {
      if (weather[k] != null && Number.isFinite(weather[k])) w[k] = weather[k];
    }
  }
  return w;
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// Soft knee: compresses the extremes smoothly so ±1 never pins a flat plate.
const softLim = (d) => {
  const k = 0.015;
  if (d > 0.97) return 0.97 + k * Math.tanh((d - 0.97) / k);
  if (d < -0.97) return -0.97 - k * Math.tanh((-d - 0.97) / k);
  return d;
};

// Cold-air pooling: drainage bottoms strengthen, ridges weaken — no flat plates.
const katPool = (rsp) => 1 + KAT_POOL * (0.5 - rsp);
const smoothstep = (k) => k * k * (3 - 2 * k);

// Daytime drive: sunlit insolation or pooled shaded drainage; fog damps.
function dayDriveAt(i, sun, shadow, lf, w) {
  const solarFactor = 1 - 0.85 * Math.pow(w.cloudCover, 1.5);
  // Sun exposure rises quickly off the horizon (power curve) so first-lit facets read warm.
  const ramp = Math.pow(clamp01(sun.altitudeDeg / TWILIGHT_DEG), 0.55);
  let drive;
  if (shadow.lit[i] > 0) {
    const raw = shadow.insolation[i] * solarFactor * SUNLIT_GAIN * ramp;
    drive = raw / (1 + 0.42 * raw);
  } else {
    drive = SHADED_DAY * (1 - 0.5 * w.cloudCover) * katPool(lf.rsp[i]);
  }
  if (drive > 0 && w.tempC - w.dewpointC <= FOG_SPREAD_C &&
      w.windSpeedMs < FOG_WIND_MS && lf.rsp[i] < FOG_RSP) {
    drive *= FOG_DAMP;
  }
  return drive;
}

// Thermal drive per pixel, [-1, +1]: night drainage blends into daytime
// across the ±TWILIGHT_DEG twilight band — the gradual dawn.
function thermalDriveAt(i, sun, shadow, lf, w) {
  const night = NIGHT_KAT * (1 - 0.70 * w.cloudCover) * katPool(lf.rsp[i]);
  const alt = sun.altitudeDeg;
  let drive = night;
  if (alt > -TWILIGHT_DEG) {
    const day = dayDriveAt(i, sun, shadow, lf, w);
    const k = alt > TWILIGHT_DEG ? 1 : smoothstep((alt + TWILIGHT_DEG) / (2 * TWILIGHT_DEG));
    drive = night + (day - night) * k;
  }
  if (w.precipMmHr > RAIN_MIN) { // rain downdraft: suppress upslope, inject chill
    const rain = Math.min(1, w.precipMmHr / 5);
    if (drive > 0) drive *= 1 - rain;
    drive -= RAIN_INJECT * rain;
  }
  return softLim(drive);
}

export function computeWindField(patch, env = {}) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { width, height, metersPerPixel: mpp, elevation } = patch;
  const n = width * height;
  const w = resolveWeather(env.weather);
  const sun = resolveSun(patch, env);
  const shadow = env.shadow ?? computeShadowMask(patch, sun.vector);
  const lf = env.landforms ?? analyzeLandforms(patch);
  const { slopeDeg, aspectDeg, rsp, tpiBroad, classes } = lf;

  // Cold-pool transient: step by elapsed real time (or env.dtSec); first frame dt stays 0.
  const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const dtSec = typeof env.dtSec === 'number' && env.dtSec >= 0
    ? env.dtSec
    : lastSolveMs === 0 ? 0
      : Math.min(0.5, Math.max(0, (nowMs - lastSolveMs) / 1000));
  lastSolveMs = nowMs;
  const driveArr = new Float32Array(n);
  for (let i = 0; i < n; i++) driveArr[i] = thermalDriveAt(i, sun, shadow, lf, w);
  const pool = stepColdPool(elevation, width, height, mpp, driveArr, w.windSpeedMs, dtSec);

  // Smoothed gradient for channelization; band-pass potential for the swirl.
  const smooth = boxMean(elevation, width, height,
    Math.max(1, Math.round(DRAW_RADIUS_M / mpp)));
  const psi = buildSwirlPotential(elevation, width, height, mpp);

  const fromRad = w.windFromDeg * DEG;
  const synX = -Math.sin(fromRad), synY = Math.cos(fromRad); // east, south

  // Light air leaves thermals intact; strong synoptic wind mixes them out.
  const wash = smoothstep(clamp01((w.windSpeedMs - THERMAL_COUPLING.calmMs) / (THERMAL_COUPLING.washMs - THERMAL_COUPLING.calmMs)));
  const thermScale = 1 - (1 - THERMAL_COUPLING.floor) * wash;

  const sctx = {
    slopeDeg, aspectDeg, rsp, tpiBroad, classes, psi, mpp, width, height,
    pool, drive: 0, windSpeedMs: w.windSpeedMs, synX, synY,
    sx: 0, sy: 0, mag: 0, dotUp: 0, ux: 0, uy: 0, swirlX: 0, swirlY: 0,
  };

  const vx = new Float32Array(n), vy = new Float32Array(n);
  const speed = new Float32Array(n), thermalDrive = new Float32Array(n);
  let sum = 0, max = 0, up = 0, down = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const drive = driveArr[i];
      thermalDrive[i] = drive;

      // Uphill unit vector from aspect (aspect = downhill compass direction).
      const a = aspectDeg[i];
      let ux = 0, uy = 0;
      if (a >= 0) { const ar = a * DEG; ux = -Math.sin(ar); uy = Math.cos(ar); }
      const slopeSin = Math.sin(slopeDeg[i] * DEG);

      // Slope-coupled thermal vector: anabatic at ms by day; katabatic at
      // katMs by night, with a slope floor ramped over 0..3 deg so flat
      // meadows stay calm. Daytime is untouched by the night floor.
      const tvMs = drive < 0 ? THERMAL_COUPLING.katMs : THERMAL_COUPLING.ms;
      const floorRamp = 0.25 * clamp01(slopeDeg[i] / 3);
      const tvSlope = drive < 0 ? floorRamp + slopeSin : slopeSin;
      let tvx = ux * tvSlope * drive * tvMs * thermScale;
      let tvy = uy * tvSlope * drive * tvMs * thermScale;
      // The cold pool holds the bottom down: deeper pool, weaker drainage
      // wind it spawns. Open-slope katabatics drain freely.
      if (drive < 0 && classes[i] === LANDFORM.DRAW) { tvx *= pool[i]; tvy *= pool[i]; }

      // Draw channelization during katabatic drainage on DRAW pixels.
      if (drive < 0 && classes[i] === LANDFORM.DRAW) {
        const xl = x > 0 ? x - 1 : x, xr = x < width - 1 ? x + 1 : x;
        const yu = y > 0 ? y - 1 : y, yd = y < height - 1 ? y + 1 : y;
        const gx = (smooth[y * width + xr] - smooth[y * width + xl]) * 0.5 / mpp;
        const gy = (smooth[yd * width + x] - smooth[yu * width + x]) * 0.5 / mpp;
        const gm = Math.hypot(gx, gy);
        if (gm > 1e-6) {
          // Blend local downslope with the broader smoothed downhill gradient.
          const blend = DRAW_BLEND + (1 - DRAW_BLEND) * Math.min(1, -drive);
          let bx = -ux + blend * (-gx / gm);
          let by = -uy + blend * (-gy / gm);
          const bm = Math.hypot(bx, by);
          if (bm > 1e-6) {
            // The flat canyon floor still runs a creek: magnitude keeps the
            // katMs * thermScale scaling (no 3x cliff at the DRAW edge); the
            // 0.35 floor base plus the pool hold quiet bottoms at 0.5-1.2 m/s.
            const k = (0.35 + slopeSin) * -drive * pool[i]
              * THERMAL_COUPLING.katMs * thermScale / bm;
            tvx = bx * k;
            tvy = by * k;
          }
        }
      }

      // Synoptic shelter, then the leeward-biased barrier swirl.
      sctx.drive = drive;
      const mag = shelterSynoptic(i, sctx);
      const { sx, sy, ux: sux, uy: suy } = sctx;
      barrierSwirl(x, y, i, sctx);

      const fx = tvx + sx * mag + sctx.swirlX;
      const fy = tvy + sy * mag + sctx.swirlY;
      vx[i] = fx;
      vy[i] = fy;
      const sp = Math.hypot(fx, fy);
      speed[i] = sp;
      sum += sp;
      if (sp > max) max = sp;
      const radial = fx * sux + fy * suy;
      if (radial > STALL_EPS) up++;
      else if (radial < -STALL_EPS) down++;
    }
  }

  const computeMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  return {
    width, height, metersPerPixel: mpp, vx, vy, speed, thermalDrive,
    stats: {
      meanSpeedMs: n ? sum / n : 0, maxSpeedMs: max, computeMs,
      upslopePct: n ? (up / n) * 100 : 0, downslopePct: n ? (down / n) * 100 : 0,
    },
  };
}