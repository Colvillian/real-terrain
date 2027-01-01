// src/core/wind-field.js — coupled diurnal thermal + terrain-deflected wind.
// Pure math only: no DOM, no MapLibre, no window. O(W·H). Grid: y = 0 NORTH,
// x = 0 WEST; vx east, vy south. windFromDeg blows FROM: vector [-sin, +cos].

import { sunPosition } from './sun-ephemeris.js';
import { computeShadowMask } from './shadow-cast.js';
import { analyzeLandforms } from './landforms.js';
import { stepColdPool } from './cold-pool.js';
import { shelterSynoptic } from './synoptic-shelter.js';
import { computeWindShadow } from './wind-shadow.js';
import { computeAscentField } from './ascent-field.js';
import { buildSwirlPotential, barrierSwirl } from './barrier-swirl.js';
import { drainageField, blendNightDrainage } from './drainage-field.js';
import { getRidgeSkeleton } from './ridge-skeleton.js';
import { thermalDriveAt, TWILIGHT_DEG } from './thermal-drive.js';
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
const SHADE_MS = 1.3;          // daytime shade drainage speed (1.2-1.4 m/s)
const SHADE_FLOOR = 0.02;      // minimal slope floor in daytime shade
const STALL_EPS = 0.02;        // m/s: radial-flow sign epsilon for stats
const DRAIN_HOLD = 0.85;       // cold-pool damping of the drainage vector

// Coupling: katabatic reads as a drainage wind (katMs); light synoptic air
// (< calmMs) leaves thermals intact, storms wash toward the floor. washMs 7.5 /
// floor 0.18: a 16 mph breeze strips weak open-slope anabatic thermals to ~1/4
// drive, keeping the exposed windward side quiet, while the drainage branch
// stays exempt so sheltered leeward draws (cut 78-85% by LEE_MAX_CUT/WAKE_CUT)
// remain active and drainage-driven.
export const THERMAL_COUPLING = { ms: 2.2, katMs: 3.0, calmMs: 2.5, washMs: 7.5, floor: 0.18 };

let lastSolveMs = 0; // wall-clock dt tracking for the cold-pool transient

function resolveSun(patch, env) {
  if (env.sun) return env.sun;
  const c = patchCenter(patch.bounds);
  return sunPosition(env.date ?? new Date(), c.lat, c.lon);
}

// Effective weather: DEFAULT_WEATHER overridden by every finite supplied field.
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
const smoothstep = (k) => k * k * (3 - 2 * k);

// Compass angles wrap: 360 ≡ 0, −90 ≡ 270. Normalize once so the wind-shadow
// cache key and the sin/cos march never see duplicate or off-axis angles.
export const normDeg = (d) => ((d % 360) + 360) % 360;

export function computeWindField(patch, env = {}) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { width, height, metersPerPixel: mpp, elevation } = patch;
  const n = width * height;
  const w = resolveWeather(env.weather);
  const sun = resolveSun(patch, env);
  // ?shadeBoost testing knob (parsed + clamped in the UI layer, default 1):
  // scales the daytime shaded katabatic drive only — full night never sees it.
  const shadeBoost = env.shadeBoost > 1 ? Math.min(6, env.shadeBoost) : 1;
  const shadow = env.shadow ?? computeShadowMask(patch, sun.vector);
  const lf = env.landforms ?? analyzeLandforms(patch);
  const { slopeDeg, aspectDeg, rsp, tpiBroad, classes } = lf;

  // Cold-pool transient: step the stateful pool by elapsed real time (or
  // env.dtSec); the first frame of a session has dt 0 instead of jumping.
  const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const dtSec = typeof env.dtSec === 'number' && env.dtSec >= 0
    ? env.dtSec
    : lastSolveMs === 0 ? 0
      : Math.min(0.5, Math.max(0, (nowMs - lastSolveMs) / 1000));
  lastSolveMs = nowMs;
  // Twilight bandK: 0 full night, 1 past +TWILIGHT_DEG; blends drive value,
  // drainage speed (katMs -> SHADE_MS) and slope floor (0.25 -> SHADE_FLOOR).
  const alt = sun.altitudeDeg;
  const bandK = alt > TWILIGHT_DEG ? 1 : alt > -TWILIGHT_DEG
    ? smoothstep((alt + TWILIGHT_DEG) / (2 * TWILIGHT_DEG)) : 0;
  const drainMs = THERMAL_COUPLING.katMs + (SHADE_MS - THERMAL_COUPLING.katMs) * bandK;
  const floorBase = 0.25 + (SHADE_FLOOR - 0.25) * bandK;

  const driveArr = new Float32Array(n);
  for (let i = 0; i < n; i++) driveArr[i] = thermalDriveAt(i, sun, shadow, lf, w, bandK, shadeBoost);
  // Cold-pool supply rides the WeakMap-cached D8 watershed skeleton
  // (drawMask + drainageArea): deep high-catchment draws hold a fuller pool
  // than isolated dimples, ridge crests hold nothing. The skeleton solve is
  // cached per patch, so this adds zero per-frame geometry cost.
  const skel = getRidgeSkeleton(patch);
  const pool = stepColdPool(elevation, width, height, mpp, driveArr, w.windSpeedMs, dtSec,
    { drawMask: skel.drawMask, drainageArea: skel.drainageArea });

  // Barrier-swirl potential + cached curved drainage field; pool rides the
  // canyon-axis term.
  const psi = buildSwirlPotential(elevation, width, height, mpp);
  const drainField = drainageField(patch);
  drainField.pool = pool;

  const fromDeg = normDeg(w.windFromDeg);
  const fromRad = fromDeg * DEG;
  const synX = -Math.sin(fromRad), synY = Math.cos(fromRad); // east, south
  const windShadow = computeWindShadow(patch, fromDeg); // cached per wind dir

  const wash = smoothstep(clamp01((w.windSpeedMs - THERMAL_COUPLING.calmMs) / (THERMAL_COUPLING.washMs - THERMAL_COUPLING.calmMs)));
  const thermScale = 1 - (1 - THERMAL_COUPLING.floor) * wash;
  const ascent = computeAscentField(patch, driveArr, thermScale); // cross-creek suction + upslope bend

  const sctx = {
    slopeDeg, aspectDeg, rsp, tpiBroad, classes, psi, windShadow, mpp, width, height,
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

      // Slope-coupled thermal vector. Daytime: anabatic upslope on a
      // mountain-slope ramp (pow(slope/26, 0.72) — real slopes leverage far
      // more than raw sin), bent toward heat + broad terrain. Night: curved
      // drainage field at drainMs with the floorRamp + slopeSin contract.
      const floorRamp = floorBase * clamp01(slopeDeg[i] / 3);
      let tvx = 0, tvy = 0;
      if (drive < 0) {
        const dw = drainField.valleyWeight[i];
        const [dx, dy] = blendNightDrainage(-ux, -uy, i, drainField);
        const hold = 1 - dw * DRAIN_HOLD * (1 - pool[i]);
        const mag = (floorRamp + slopeSin + 0.35 * dw * pool[i]) * -drive
          * drainMs * hold; // drainage exempt from the wind wash: sheltered
          // leeward draws stay drainage-driven at 9-12 mph (diag L308)
        tvx = dx * mag;
        tvy = dy * mag;
      } else {
        const bw = ascent.bendW[i];
        let bx = ux, by = uy;
        if (bw > 0) {
          bx += bw * ascent.bendX[i]; by += bw * ascent.bendY[i];
          const m = Math.hypot(bx, by) || 1;
          bx /= m; by /= m;
        }
        const upSlope = Math.pow(clamp01(slopeDeg[i] / 26), 0.72);
        const vm = upSlope * drive * THERMAL_COUPLING.ms * thermScale;
        tvx = bx * vm; tvy = by * vm;
      }
      tvx += ascent.suctX[i]; tvy += ascent.suctY[i];

      // Synoptic shelter, then the wind-direction-aware barrier swirl.
      sctx.drive = drive;
      const mag = shelterSynoptic(i, sctx);
      const { sx, sy, ux: sux, uy: suy } = sctx;
      barrierSwirl(x, y, i, sctx);

      // Component split: vx = thermVx + synVx, vy = thermVy + synVy.
      let svx = sx * mag + sctx.swirlX;
      let svy = sy * mag + sctx.swirlY;
      // Synoptic stack cap (daytime only): crest boost + shed eddy stay under
      // ~1.15x free-stream; full night (bandK=0) keeps crests exempt.
      if (bandK > 0) {
        const smag = Math.hypot(svx, svy), synCap = 1.15 * w.windSpeedMs;
        if (smag > synCap) { svx *= synCap / smag; svy *= synCap / smag; }
      }
      let fx = tvx + svx;
      let fy = tvy + svy;
      // Aligned-gust cap: a daytime thermal running WITH the synoptic sums
      // to at most the blended root-sum-square of the two streams (4 mph
      // thermal + 5 mph wind -> ~6.4 mph, not 9-11.8). Opposing vectors keep
      // 100% linear subtraction. Both components scale by the same factor,
      // so the vx = thermVx + synVx split stays bit-for-bit exact.
      if (drive > 0) {
        const tm = Math.hypot(tvx, tvy), sm = Math.hypot(svx, svy);
        if (tm > 1e-6 && sm > 1e-6 && tvx * svx + tvy * svy > 0) {
          const rss = Math.hypot(tm, sm);
          const m = Math.hypot(fx, fy);
          if (m > rss) {
            const k = rss / m;
            tvx *= k; tvy *= k; svx *= k; svy *= k;
            fx *= k; fy *= k;
          }
        }
      }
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
    width, height, metersPerPixel: mpp, vx, vy, speed, thermalDrive, shadeBoost,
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