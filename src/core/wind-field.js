// src/core/wind-field.js — coupled diurnal thermal + terrain-deflected wind.
// Pure math only: no DOM, no MapLibre, no window. Node-testable. O(W·H).
//
// Grid orientation (matches shadow-cast.js / landforms.js): row y = 0 is
// NORTH, y grows SOUTH; column x = 0 is WEST, x grows EAST. vx = east m/s,
// vy = SOUTH m/s.
// Meteorological convention: windFromDeg is the direction the wind blows FROM
// (0 = N blowing S, 270 = W blowing E); grid vector = [-sin, +cos] (east, south).
//
// Inputs: TerrainPatch plus { sun?, shadow?, landforms?, weather?, date? };
// precomputed shadow/landforms are reused when supplied, else computed lazily.

import { sunPosition } from './sun-ephemeris.js';
import { computeShadowMask } from './shadow-cast.js';
import { analyzeLandforms, LANDFORM } from './landforms.js';
import { boxMean } from './grid-filters.js';
import { stepColdPool, POOL_HOLD } from './cold-pool.js';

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
const LEE_DOT = -0.35;         // leeward shelter threshold on dot(syn, uphill)
const LEE_MAX_CUT = 0.6;       // max synoptic attenuation on steep lee faces
const SWIRL_K = 0.40;          // shed rate: wind speed × barrier-crossing fraction
const SWIRL_MAX = 1.2;         // m/s: cap on the shed eddy speed
const SWIRL_RADIUS_M = 60;     // band-pass potential radius for the eddy curl
const SWIRL_GAIN = 14;         // potential-gradient -> eddy-speed gain
const SWIRL_MIN_CROSS = 0.05;  // wind component across uphill that sheds eddies
const TANGENT_LO = 18;         // deg: tangent projection begins
const TANGENT_HI = 35;         // deg: tangent projection complete
const STALL_EPS = 0.02;        // m/s: radial-flow sign epsilon for stats

// Thermal–synoptic coupling: anabatic drive ~ms on steep slope; the katabatic
// side reads as a real drainage wind (katMs), not a 1 m/s nudge, so night flow
// owns the canyon instead of drifting across it. Light synoptic air (< calmMs)
// leaves thermals intact; a prevailing breeze starts to overtake them; storms
// wash to the floor. ms < light-breeze speed: drift reads downwind.
export const THERMAL_COUPLING = { ms: 1.6, katMs: 3.0, calmMs: 2.5, washMs: 9.0, floor: 0.25 };

// Wall-clock dt tracking for the cold-pool transient: the solver steps the
// pool once per call by the elapsed real time (clamped), or by env.dtSec
// when the caller supplies one (tests, fast-forward).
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
  // (or caller-supplied dtSec), then the pool depth scales the drainage
  // wind and holds the synoptic wind down over pooled bottoms.
  const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const dtSec = typeof env.dtSec === 'number' && env.dtSec >= 0
    ? env.dtSec
    : Math.min(0.5, Math.max(0, (nowMs - lastSolveMs) / 1000));
  lastSolveMs = nowMs;
  const driveArr = new Float32Array(n);
  for (let i = 0; i < n; i++) driveArr[i] = thermalDriveAt(i, sun, shadow, lf, w);
  const pool = stepColdPool(elevation, width, height, mpp, driveArr, w.windSpeedMs, dtSec);

  // Smoothed gradient for draw channelization: cold air drains down creeks.
  const rDraw = Math.max(1, Math.round(DRAW_RADIUS_M / mpp));
  const smooth = boxMean(elevation, width, height, rDraw);
  // Finer smoothing for the swirl potential: fine - smooth is a band-pass
  // that isolates crest bumps and draw heads without the broad terrain trend.
  const rSwirl = Math.max(1, Math.round(SWIRL_RADIUS_M / mpp));
  const fine = boxMean(elevation, width, height, rSwirl);
  // Band-pass potential: fine relief minus the broad terrain trend. Its curl
  // is divergence-free, so shed eddies swirl without injecting sources/sinks.
  const psi = new Float32Array(n);
  for (let i = 0; i < n; i++) psi[i] = fine[i] - smooth[i];

  const fromRad = w.windFromDeg * DEG;
  const synX = -Math.sin(fromRad), synY = Math.cos(fromRad); // east, south

  // Light air leaves thermals intact; strong synoptic wind mixes them out.
  const wash = smoothstep(clamp01((w.windSpeedMs - THERMAL_COUPLING.calmMs) / (THERMAL_COUPLING.washMs - THERMAL_COUPLING.calmMs)));
  const thermScale = 1 - (1 - THERMAL_COUPLING.floor) * wash;

  const vx = new Float32Array(n);
  const vy = new Float32Array(n);
  const speed = new Float32Array(n);
  const thermalDrive = new Float32Array(n);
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

      // Slope-coupled thermal vector: positive drive pushes upslope at ms;
      // negative drive is the katabatic drainage wind at katMs — strong enough
      // to carry flow down the canyon against a prevailing breeze. Night
      // drainage keeps a floor on gentle slopes too: cold air drains off even
      // shallow facets, so a light breeze can't lift the whole windward side.
      const tvMs = drive < 0 ? THERMAL_COUPLING.katMs : THERMAL_COUPLING.ms;
      const tvSlope = drive < 0 ? 0.25 + slopeSin : slopeSin;
      let tvx = ux * tvSlope * drive * tvMs * thermScale;
      let tvy = uy * tvSlope * drive * tvMs * thermScale;
      // The cold pool holds the bottom down: in the enclosed lows (draws)
      // the deeper the pool, the weaker the drainage wind it spawns — the
      // wind already pulled the cold air out of the bottom, so the
      // entrainment phase is brief by design. Open-slope katabatics drain
      // freely; the pool only modulates the draws and valley floor.
      if (drive < 0 && classes[i] === LANDFORM.DRAW) { tvx *= pool[i]; tvy *= pool[i]; }

      // Draw channelization during katabatic drainage on DRAW pixels.
      if (drive < 0 && classes[i] === LANDFORM.DRAW) {
        const xl = x > 0 ? x - 1 : x, xr = x < width - 1 ? x + 1 : x;
        const yu = y > 0 ? y - 1 : y, yd = y < height - 1 ? y + 1 : y;
        const gx = (smooth[y * width + xr] - smooth[y * width + xl]) * 0.5 / mpp;
        const gy = (smooth[yd * width + x] - smooth[yu * width + x]) * 0.5 / mpp;
        const gm = Math.hypot(gx, gy);
        if (gm > 1e-6) {
          // Blend local downslope with the broader smoothed downhill gradient;
          // strong drainage rides the smoothed canyon axis like a real creek,
          // weak drainage keeps the local-downslope blend.
          const blend = DRAW_BLEND + (1 - DRAW_BLEND) * Math.min(1, -drive);
          let bx = -ux + blend * (-gx / gm);
          let by = -uy + blend * (-gy / gm);
          const bm = Math.hypot(bx, by);
          if (bm > 1e-6) {
            // Drainage is driven by the smoothed valley gradient, not just the
            // local facet slope: the flat canyon floor still runs a creek.
            const k = (0.35 + slopeSin) * -drive * pool[i] / bm; // preserve |vThermal|
            tvx = bx * k;
            tvy = by * k;
          }
        }
      }

      // Synoptic wind: exposure/shelter, tangent projection, lee shelter.
      let sx = synX, sy = synY;
      if (slopeDeg[i] > TANGENT_LO) {
        // Project onto the slope tangent plane so flow wraps around spurs.
        const tanS = Math.tan(slopeDeg[i] * DEG);
        const nx = -ux * tanS, ny = uy * tanS;
        const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
        const dot = (sx * nx + (-sy) * ny) * inv; // wind is horizontal
        const t = clamp01((slopeDeg[i] - TANGENT_LO) / (TANGENT_HI - TANGENT_LO));
        const veT = sx - dot * nx * inv, vnT = -sy - dot * ny * inv; // tangent
        sx += (veT - sx) * t;
        sy += (-vnT - sy) * t;             // back to grid (south-positive)
      }
      let mag = w.windSpeedMs;
      const cls = classes[i];
      if (cls === LANDFORM.RIDGE) {
        mag *= 1.05 + 0.15 * clamp01(tpiBroad[i] / 20);
      } else if (cls === LANDFORM.SADDLE) {
        // Venturi: wind aligned with the saddle axis accelerates through.
        const align = Math.abs(sx * Math.sin(a * DEG) - sy * Math.cos(a * DEG));
        mag *= 1.05 + 0.20 * align * align;
      } else if (cls === LANDFORM.DRAW) {
        // Synoptic shelter; strong drainage calms the canyon floor further so
        // the drainage wind owns the channel instead of the prevailing wind.
        mag *= Math.max(0, 0.45 - 0.20 * Math.min(1, rsp[i] / FOG_RSP)
          - 0.25 * Math.min(1, -drive));
      }
      // Lee shelter: steep faces pointing away from the wind go calm.
      const dotUp = sx * ux + sy * uy;
      if (dotUp < LEE_DOT) {
        mag *= 1 - LEE_MAX_CUT * clamp01((-dotUp - 0.35) / 0.65);
      }
      // Pooled bottoms hold the synoptic wind down: while the pool is deep
      // the cold air is too dense for a light breeze to lift it.
      if (drive < 0) mag *= 1 - POOL_HOLD * pool[i];

      // Swirl: wind crossing a thermal barrier (ridge crests, draw walls)
      // sheds divergence-free eddies — the curl of the band-passed terrain
      // potential. The gate is the head-on fraction of the wind along the
      // uphill axis: flow skimming a crest stays smooth, flow pushing into a
      // face curls around it. Flat ground has no uphill vector, never sheds.
      const synMag = Math.hypot(sx, sy);
      const cross = synMag > 1e-6 ? Math.abs(sx * ux + sy * uy) / synMag : 0;
      let swirlX = 0, swirlY = 0;
      if (cross > SWIRL_MIN_CROSS) {
        const shed = Math.min(SWIRL_MAX, SWIRL_K * mag * cross);
        const xl = x > 0 ? x - 1 : x, xr = x < width - 1 ? x + 1 : x;
        const yu = y > 0 ? y - 1 : y, yd = y < height - 1 ? y + 1 : y;
        const dpx = (psi[y * width + xr] - psi[y * width + xl]) * 0.5 / mpp;
        const dpy = (psi[yd * width + x] - psi[yu * width + x]) * 0.5 / mpp;
        swirlX = shed * dpy * SWIRL_GAIN;   // curl: (dψ/dy, -dψ/dx)
        swirlY = -shed * dpx * SWIRL_GAIN;
        const sm = Math.hypot(swirlX, swirlY);
        if (sm > SWIRL_MAX) { swirlX *= SWIRL_MAX / sm; swirlY *= SWIRL_MAX / sm; }
      }

      const fx = tvx + sx * mag + swirlX;
      const fy = tvy + sy * mag + swirlY;
      vx[i] = fx;
      vy[i] = fy;
      const sp = Math.hypot(fx, fy);
      speed[i] = sp;
      sum += sp;
      if (sp > max) max = sp;
      const radial = fx * ux + fy * uy;
      if (radial > STALL_EPS) up++;
      else if (radial < -STALL_EPS) down++;
    }
  }

  const computeMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  return {
    width, height, metersPerPixel: mpp, vx, vy, speed, thermalDrive,
    stats: {
      meanSpeedMs: n ? sum / n : 0,
      maxSpeedMs: max,
      upslopePct: n ? (up / n) * 100 : 0,
      downslopePct: n ? (down / n) * 100 : 0,
      computeMs,
    },
  };
}