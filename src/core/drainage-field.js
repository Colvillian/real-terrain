// src/core/drainage-field.js — continuous curved night drainage field.
// Pure math only: no DOM, no MapLibre, no window. Node-testable. O(W·H).
//
// Replaces the binary DRAW-class channelization boundary with one smooth
// three-part field, WeakMap-cached per TerrainPatch:
//   valleyWeight[i]  0..1 — how much the pixel belongs to the drainage
//     system: ~0 on primary/secondary ridge crests, ramping across the
//     mid-to-lower finger flanks (0.2..0.7), approaching 1.0 in draws and
//     main valley bottoms. Built from a broadly smoothed (~200 m) true
//     normalized enclosure passed through a smoothstep.
//   axisX/axisY      unit downhill vector of the broadly smoothed DEM
//     (~300 m boxMean, zBroad): the macro canyon-axis drainage direction,
//     so Deadman Creek, Wash Creek and Graves Creek keep flowing smoothly
//     down-valley even across flat benches and side spurs.
//   pullX/pullY      unit inward vector along +grad(enclosureSmooth), from
//     open finger flanks into the nearest draw/trough crease — the "magnetic"
//     pull that bends air off side fingers in sweeping J-curves. Faded to 0
//     where the gradient is small (ridge crests, creek centerline) so
//     particles never jitter back and forth across the creek.
//
// blendNightDrainage() combines the three parts into one continuous night
// drainage direction. Daytime anabatic flow never touches this field.

import { boxMean } from './grid-filters.js';

export const DRAINAGE = {
  encRadiusM: 150,     // relief smoothing radius of the true enclosure
  encGain: 28,         // metres of enclosure -> full enclosure (POOL.supplyGain)
  broadRadiusM: 200,   // enclosure smoothing radius for valleyWeight (180-220)
  axisRadiusM: 300,    // zBroad radius for the canyon axis (280-320)
  pullRef: 0.003,      // |grad enclosure| (1/m) where the inward pull fades in
  axisMax: 0.85,       // canyon-axis weight at full valley weight
  pullMax: 0.30,       // trough-pull weight peak at mid-flank (valleyWeight .5)
};

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (k) => k * k * (3 - 2 * k);

const fieldCache = new WeakMap();

// Build (once per patch) the cached drainage field. `pool` is attached by the
// solver each step so the axis term can ride the cold-pool transient.
export function drainageField(patch) {
  const cached = fieldCache.get(patch);
  if (cached) return cached;
  const { width, height, metersPerPixel: mpp, elevation } = patch;
  const n = width * height;

  // True normalized enclosure: how far below the smoothed surroundings the
  // pixel sits, over encGain metres — the same measure the cold pool seeds on.
  const rEnc = Math.max(1, Math.round(DRAINAGE.encRadiusM / mpp));
  const relief = boxMean(elevation, width, height, rEnc);
  const enc = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const e = (relief[i] - elevation[i]) / DRAINAGE.encGain;
    enc[i] = clamp01(e);
  }
  // Valley weight: broadly smoothed enclosure through a smoothstep — crests
  // stay at 0, flanks ramp 0.2..0.7, draws and valley bottoms reach ~1.
  const encSmooth = boxMean(enc, width, height,
    Math.max(1, Math.round(DRAINAGE.broadRadiusM / mpp)));
  const valleyWeight = new Float32Array(n);
  for (let i = 0; i < n; i++) valleyWeight[i] = smoothstep(clamp01(encSmooth[i]));

  // Canyon axis: unit downhill of the broadly smoothed DEM.
  const zBroad = boxMean(elevation, width, height,
    Math.max(1, Math.round(DRAINAGE.axisRadiusM / mpp)));
  const axisX = new Float32Array(n), axisY = new Float32Array(n);
  // Inward pull: unit +grad(enclosureSmooth), faded where the gradient is
  // small so crests and the creek centerline never jitter.
  const pullX = new Float32Array(n), pullY = new Float32Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const xl = x > 0 ? x - 1 : x, xr = x < width - 1 ? x + 1 : x;
      const yu = y > 0 ? y - 1 : y, yd = y < height - 1 ? y + 1 : y;
      const bx = (zBroad[y * width + xr] - zBroad[y * width + xl]) * 0.5 / mpp;
      const by = (zBroad[yd * width + x] - zBroad[yu * width + x]) * 0.5 / mpp;
      const bm = Math.hypot(bx, by);
      if (bm > 1e-6) { axisX[i] = -bx / bm; axisY[i] = -by / bm; }
      const px = (encSmooth[y * width + xr] - encSmooth[y * width + xl]) * 0.5 / mpp;
      const py = (encSmooth[yd * width + x] - encSmooth[yu * width + x]) * 0.5 / mpp;
      const pm = Math.hypot(px, py);
      if (pm > 1e-6) {
        const fade = smoothstep(clamp01(pm / DRAINAGE.pullRef));
        pullX[i] = px / pm * fade;
        pullY[i] = py / pm * fade;
      }
    }
  }

  const field = { valleyWeight, axisX, axisY, pullX, pullY, pool: null };
  fieldCache.set(patch, field);
  return field;
}

// Continuous night drainage direction at pixel idx: local downslope
// (localDownX/Y, unit; dominant on the finger ridges), plus the smooth
// inward trough pull (peaks at mid-flank valleyWeight), plus the macro
// canyon axis (ramping with valleyWeight, pool-modulated so the shear
// transient still works). Returns a unit vector [dx, dy]; [0, 0] on flat
// ground with no drainage weight.
export function blendNightDrainage(localDownX, localDownY, idx, field) {
  const vw = field.valleyWeight[idx];
  let bx = localDownX, by = localDownY;
  // Magnetic trough pull: sin curve peaks at mid-flank, fades at crest and
  // at the creek centerline (pull itself is already faded there).
  const pullW = DRAINAGE.pullMax * Math.sin(Math.PI * vw);
  bx += field.pullX[idx] * pullW;
  by += field.pullY[idx] * pullW;
  // Canyon axis: ramps to axisMax in the valley bottoms; the pool keeps the
  // flat trough floor coherent only while the cold pool holds it down.
  const axisW = DRAINAGE.axisMax * vw * (0.35 + 0.65 * (field.pool ? field.pool[idx] : 1));
  bx += field.axisX[idx] * axisW;
  by += field.axisY[idx] * axisW;
  const m = Math.hypot(bx, by);
  if (m < 1e-6) return [0, 0];
  return [bx / m, by / m];
}