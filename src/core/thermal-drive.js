// src/core/thermal-drive.js — per-pixel thermal drive: night drainage, day
// insolation + diffuse sky, the twilight bandK blend, fog/rain modifiers and
// the soft knee. Pure math only: no DOM, no MapLibre, no window. O(1)/pixel.
//
// Extracted from wind-field.js to keep the solver inside the 250-line budget.
// Drive sign is the night-flow contract in docs/night-flow-rules.md: positive
// = anabatic (upslope, warm), negative = katabatic (downslope, cold).

const DEG = Math.PI / 180;
const SUNLIT_GAIN = 2.3;       // insolation*solarFactor -> drive scale
const DIFFUSE_GAIN = 0.20;     // diffuse sky radiation added to lit facets
const SHADED_DAY = -0.30;      // cool drainage bias in daytime shade
const NIGHT_KAT = -0.70;       // clear-night radiative katabatic drive
const KAT_POOL = 0.8;          // cold-air pooling: drainage bottoms darkest
export const TWILIGHT_DEG = 8; // ±deg: night drainage blends into dawn here
const FOG_SPREAD_C = 2.0;      // valley-fog lid: temp-dewpoint threshold
const FOG_WIND_MS = 3.5;       // valley-fog lid: calm threshold
const FOG_RSP = 0.25;          // valley-fog lid: valley-bottom rsp cutoff
const FOG_DAMP = 0.15;         // valley-fog lid: upslope damping factor
const RAIN_MIN = 0.2;          // mm/hr: rain downdraft activation
const RAIN_INJECT = 0.5;       // evaporative negative drive at full rain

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

// Daytime drive: lit insolation + diffuse sky radiation, or pooled shade drainage (negative); fog damps.
// shadeBoost (testing knob, default 1) scales only the shaded daytime branch.
function dayDriveAt(i, sun, shadow, lf, w, shadeBoost) {
  const solarFactor = 1 - 0.85 * Math.pow(w.cloudCover, 1.5);
  // Sun exposure rises quickly off the horizon (power curve) so first-lit facets read warm.
  const ramp = Math.pow(clamp01(sun.altitudeDeg / TWILIGHT_DEG), 0.55);
  let drive;
  if (shadow.lit[i] > 0) {
    const altRad = sun.altitudeRad ?? sun.altitudeDeg * DEG;
    const raw = shadow.insolation[i] * solarFactor * SUNLIT_GAIN * ramp
      + DIFFUSE_GAIN * Math.sin(altRad) * solarFactor;
    drive = raw / (1 + 0.42 * raw);
  } else {
    drive = SHADED_DAY * shadeBoost * (1 - 0.5 * w.cloudCover) * katPool(lf.rsp[i]);
  }
  if (drive > 0 && w.tempC - w.dewpointC <= FOG_SPREAD_C &&
      w.windSpeedMs < FOG_WIND_MS && lf.rsp[i] < FOG_RSP) {
    drive *= FOG_DAMP;
  }
  return drive;
}

// Thermal drive per pixel [-1,+1]: night drainage blends into daytime across ±TWILIGHT_DEG (bandK).
export function thermalDriveAt(i, sun, shadow, lf, w, bandK, shadeBoost = 1) {
  const night = NIGHT_KAT * (1 - 0.70 * w.cloudCover) * katPool(lf.rsp[i]);
  let drive = night;
  if (bandK > 0) {
    const day = dayDriveAt(i, sun, shadow, lf, w, shadeBoost);
    drive = night + (day - night) * bandK;
  }
  if (w.precipMmHr > RAIN_MIN) { // rain downdraft: suppress upslope, inject chill
    const rain = Math.min(1, w.precipMmHr / 5);
    if (drive > 0) drive *= 1 - rain;
    drive -= RAIN_INJECT * rain;
  }
  return softLim(drive);
}
