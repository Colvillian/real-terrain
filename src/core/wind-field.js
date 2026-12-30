// src/core/wind-field.js — coupled diurnal thermal + terrain-deflected wind.
// Pure math only: no DOM, no MapLibre, no window. Node-testable. O(W·H).
//
// Grid: row y = 0 is NORTH, y grows SOUTH; x = 0 is WEST, x grows EAST.
// vx = east m/s, vy = SOUTH m/s. windFromDeg blows FROM (met convention):
// grid vector = [-sin, +cos] (east, south). Inputs: TerrainPatch plus
// { sun?, shadow?, landforms?, weather?, date? }; precomputed shadow/
// landforms are reused when supplied, else computed lazily.

import { sunPosition } from './sun-ephemeris.js';
import { computeShadowMask } from './shadow-cast.js';
import { analyzeLandforms } from './landforms.js';
import { stepColdPool } from './cold-pool.js';
import { shelterSynoptic } from './synoptic-shelter.js';
import { buildSwirlPotential, barrierSwirl } from './barrier-swirl.js';
import { drainageField, blendNightDrainage } from './drainage-field.js';
import { patchCenter } from './terrain.js';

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
const STALL_EPS = 0.02;        // m/s: radial-flow sign epsilon for stats
const DRAIN_HOLD = 0.85;       // cold-pool damping of the drainage vector

// Thermal–synoptic coupling: the katabatic side reads as a real drainage
// wind (katMs), not a 1 m/s nudge, so night flow owns the canyon. Light
// synoptic air (< calmMs) leaves thermals intact; storms wash to the floor.
export const THERMAL_COUPLING = { ms: 1.6, katMs: 3.0, calmMs: 2.5, washMs: 9.0, floor: 0.25 };

// Wall-clock dt tracking for the cold-pool transient: the solver steps the
// pool by the elapsed real time (clamped), or by env.dtSec when supplied.
let lastSolveMs = 0;

function resolveSun(patch, env) {
  if (env.sun) return env.sun;
  const c = patchCenter(patch.bounds);
  return sunPosition(env.date ?? new Date(), c.lat, c.lon);
}

// Effective weather: DEFAULT_WEATHER overridden by every finite field the
// caller supplied. Exported so plugins can report what they actually used.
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

// Thermal drive per pixel, [-1, +1]: night drainage blends into the daytime
// field across the ±TWILIGHT_DEG twilight band — the gradual dawn.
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

  // Cold-pool transient: step the stateful pool by the elapsed real time
  // (or caller-supplied dtSec). The first frame of a session has no previous
  // solve — dt stays 0 instead of jumping a half-second on initial load.
  const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const dtSec = typeof env.dtSec === 'number' && env.dtSec >= 0
    ? env.dtSec
    : lastSolveMs === 0 ? 0
      : Math.min(0.5, Math.max(0, (nowMs - lastSolveMs) / 1000));
  lastSolveMs = nowMs;
  const driveArr = new Float32Array(n);
  for (let i = 0; i < n; i++) driveArr[i] = thermalDriveAt(i, sun, shadow, lf, w);
  const pool = stepColdPool(elevation, width, height, mpp, driveArr, w.windSpeedMs, dtSec);

  // Barrier-swirl potential and the cached curved night drainage field; the
  // solver attaches the current pool so the canyon-axis term rides it.
  const psi = buildSwirlPotential(elevation, width, height, mpp);
  const drainField = drainageField(patch);
  drainField.pool = pool;

  const fromRad = w.windFromDeg * DEG;
  const synX = -Math.sin(fromRad), synY = Math.cos(fromRad); // east, south

  // Light air leaves thermals intact; strong synoptic wind mixes them out.
  const wash = smoothstep(clamp01((w.windSpeedMs - THERMAL_COUPLING.calmMs) / (THERMAL_COUPLING.washMs - THERMAL_COUPLING.calmMs)));
  const thermScale = 1 - (1 - THERMAL_COUPLING.floor) * wash;

  // Shared scratch context for the per-pixel shelter/swirl helpers.
  const sctx = {
    slopeDeg, aspectDeg, rsp, tpiBroad, classes, psi,
    mpp, width, height,
    pool, drive: 0, windSpeedMs: w.windSpeedMs, synX, synY,
    sx: 0, sy: 0, mag: 0, dotUp: 0, ux: 0, uy: 0, swirlX: 0, swirlY: 0,
  };

  const vx = new Float32Array(n);
  const vy = new Float32Array(n);
  const speed = new Float32Array(n);
  const thermalDrive = new Float32Array(n);
  // Component split for flow diagnostics: thermal vs synoptic+swirl flow.
  const thermVx = new Float32Array(n), synVx = new Float32Array(n);
  const thermVy = new Float32Array(n), synVy = new Float32Array(n);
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

      // Slope-coupled thermal vector. Daytime: anabatic upslope at ms,
      // untouched by the night floor. Night: one continuous curved drainage
      // field (drainage-field.js) replaces the binary DRAW channelization —
      // local downslope spills off the finger ridges, the magnetic trough
      // pull bends it into the draws mid-flank, and the canyon axis carries
      // it down-canyon in the bottoms. The magnitude keeps the katMs scale
      // (no 3x cliff); the cold pool damps the vector where the drainage
      // weight is high, so quiet bottoms run a cohesive 0.5-1.2 m/s creek.
      // The night slope floor ramps over 0..3 deg: flat meadows stay calm.
      const floorRamp = 0.25 * clamp01(slopeDeg[i] / 3);
      let tvx = 0, tvy = 0;
      if (drive < 0) {
        const dw = drainField.valleyWeight[i];
        const [dx, dy] = blendNightDrainage(-ux, -uy, i, drainField);
        const hold = 1 - dw * DRAIN_HOLD * (1 - pool[i]);
        const mag = (floorRamp + slopeSin + 0.35 * dw * pool[i]) * -drive
          * THERMAL_COUPLING.katMs * thermScale * hold;
        tvx = dx * mag;
        tvy = dy * mag;
      } else {
        tvx = ux * slopeSin * drive * THERMAL_COUPLING.ms * thermScale;
        tvy = uy * slopeSin * drive * THERMAL_COUPLING.ms * thermScale;
      }

      // Synoptic shelter (synoptic-shelter.js), then the leeward-biased,
      // wind-direction-aware barrier swirl (barrier-swirl.js).
      sctx.drive = drive;
      const mag = shelterSynoptic(i, sctx);
      const { sx, sy, ux: sux, uy: suy } = sctx;
      barrierSwirl(x, y, i, sctx);

      // Component split: thermal (tvx/tvy) + synoptic&swirl (svx/svy).
      // vx = thermVx + synVx, vy = thermVy + synVy, bit-for-bit.
      const svx = sx * mag + sctx.swirlX;
      const svy = sy * mag + sctx.swirlY;
      const fx = tvx + svx;
      const fy = tvy + svy;
      thermVx[i] = tvx; thermVy[i] = tvy;
      synVx[i] = svx; synVy[i] = svy;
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
    thermVx, thermVy, synVx, synVy,
    stats: {
      meanSpeedMs: n ? sum / n : 0,
      maxSpeedMs: max,
      upslopePct: n ? (up / n) * 100 : 0,
      downslopePct: n ? (down / n) * 100 : 0,
      computeMs,
    },
  };
}