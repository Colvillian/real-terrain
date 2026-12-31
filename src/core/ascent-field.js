// src/core/ascent-field.js — the daytime "easy road to the sky".
// Pure math only: no DOM, no MapLibre, no window. Node-testable. O(W·H).
//
// Heated ground (drive > 0) lifts air; the cool pixels around it — shaded
// north faces, creek bottoms — feel a cross-creek suction toward the heat,
// and the upslope flow on heated pixels bends toward the hot ground plus
// the broad uphill terrain. Night (max drive <= 0) is an exact-zero fast
// path: the ascent field never touches the night contract.

import { boxMean } from './grid-filters.js';

export const ASCENT = {
  heatRadiusM: 300,    // heating-field smoothing radius (280-340 m)
  zRadiusM: 240,       // broad-terrain radius for the bend target
  suctMs: 0.9,         // peak cross-creek suction at full contrast (m/s)
  suctRef: 0.004,      // |grad heat| (1/m) where suction reaches full
  bendMax: 0.28,       // max fraction of the upslope vector the bend takes
  bendRef: 0.004,      // |grad target| (1/m) where bending reaches full
};

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (k) => k * k * (3 - 2 * k);

const zCache = new WeakMap(); // patch -> zBroad (terrain, weather-independent)

// Returns { suctX, suctY, bendX, bendY, bendW }:
//   suctX/Y  cross-creek suction (m/s), added to the thermal vector at
//     every pixel; zero on heated pixels (coolWeight fades them out).
//   bendX/Y  unit direction of +grad(heatSmooth) + grad(zBroad) on heated
//     pixels; bendW is the 0..bendMax fraction of the upslope vector the
//     caller may rotate toward it. All zero at night.
export function computeAscentField(patch, driveArr, thermScale) {
  const { width, height, metersPerPixel: mpp, elevation } = patch;
  const n = width * height;
  const suctX = new Float32Array(n), suctY = new Float32Array(n);
  const bendX = new Float32Array(n), bendY = new Float32Array(n);
  const bendW = new Float32Array(n);

  // Night fast path: nothing heated, nothing to pull toward.
  let maxDrive = 0;
  for (let i = 0; i < n; i++) if (driveArr[i] > maxDrive) maxDrive = driveArr[i];
  if (maxDrive <= 0) return { suctX, suctY, bendX, bendY, bendW };

  const heat = new Float32Array(n);
  for (let i = 0; i < n; i++) heat[i] = driveArr[i] > 0 ? driveArr[i] : 0;
  const heatSmooth = boxMean(heat, width, height,
    Math.max(1, Math.round(ASCENT.heatRadiusM / mpp)));

  let zBroad = zCache.get(patch);
  if (!zBroad) {
    zBroad = boxMean(elevation, width, height,
      Math.max(1, Math.round(ASCENT.zRadiusM / mpp)));
    zCache.set(patch, zBroad);
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const xl = x > 0 ? x - 1 : x, xr = x < width - 1 ? x + 1 : x;
      const yu = y > 0 ? y - 1 : y, yd = y < height - 1 ? y + 1 : y;
      // +grad(heatSmooth): toward hotter ground. grad(zBroad): broad uphill.
      const hx = (heatSmooth[y * width + xr] - heatSmooth[y * width + xl]) * 0.5 / mpp;
      const hy = (heatSmooth[yd * width + x] - heatSmooth[yu * width + x]) * 0.5 / mpp;
      const zx = (zBroad[y * width + xr] - zBroad[y * width + xl]) * 0.5 / mpp;
      const zy = (zBroad[yd * width + x] - zBroad[yu * width + x]) * 0.5 / mpp;
      const hm = Math.hypot(hx, hy);
      const drive = driveArr[i];

      // Cross-creek suction on cool pixels: pulled toward the heated ground,
      // scaled by the coupling (thermScale) and the heating contrast (hm).
      const cool = clamp01(1 - drive * 1.4);
      if (cool > 0 && hm > 1e-9) {
        const s = cool * thermScale * ASCENT.suctMs
          * smoothstep(clamp01(hm / ASCENT.suctRef));
        suctX[i] = hx / hm * s;
        suctY[i] = hy / hm * s;
      }

      // Upslope bend on heated pixels: toward hot ground + broad uphill.
      if (drive > 0) {
        const tx = hx + zx, ty = hy + zy;
        const tm = Math.hypot(tx, ty);
        if (tm > 1e-9) {
          bendW[i] = ASCENT.bendMax * smoothstep(clamp01(drive / 0.5))
            * smoothstep(clamp01(tm / ASCENT.bendRef));
          bendX[i] = tx / tm;
          bendY[i] = ty / tm;
        }
      }
    }
  }
  return { suctX, suctY, bendX, bendY, bendW };
}