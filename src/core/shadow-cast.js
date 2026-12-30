// src/core/shadow-cast.js — horizon-ray shadow casting on a TerrainPatch.
// Pure math only: no DOM, no MapLibre, no window. Node-testable.
//
// Grid orientation (strict):
//   - Row y = 0 is NORTH (bounds.north); y increases going SOUTH.
//   - Column x = 0 is WEST (bounds.west); x increases going EAST.
//   - A ray marching toward the sun therefore steps
//       dx = +east, dy = -north   (per pixel of horizontal travel).
//
// insolation[i] = lit[i] * max(0, dot(normal, sunVec)) where the surface
// normal is derived from the same central-difference gradient as
// gradientAt() in terrain.js: normal ∝ (-dx/mpp, dy/mpp, 1) in
// (east, north, up). A South-facing slope (higher to the North, lower to
// the South => dy < 0) gets a normal pointing -north/+south, so a Southern
// sun (north component < 0) yields dot(normal, sunVec) > 0.

const DEFAULT_MAX_STEPS = 4096;

function computeMaxElev(elevation) {
  let m = -Infinity;
  for (let i = 0; i < elevation.length; i++) if (elevation[i] > m) m = elevation[i];
  return m;
}

// patch: TerrainPatch { bounds, width, height, metersPerPixel, elevation }.
// sunVec: unit vector [east, north, up] toward the sun (see sun-ephemeris.js).
// options: { maxElev?, maxSteps? } — maxElev may be precomputed by the caller.
// Returns { lit, insolation }: Float32Arrays of length width*height, each in
// [0, 1]. lit = 1 where the point sees the sun, 0 in shadow.
export function computeShadowMask(patch, sunVec, options = {}) {
  const { width, height, metersPerPixel: mpp, elevation } = patch;
  const n = width * height;
  const lit = new Float32Array(n);
  const insolation = new Float32Array(n);
  const [east, north, up] = sunVec;

  // Fast path: sun at or below the horizon -> everything is dark.
  if (up <= 0) return { lit, insolation };

  const maxElev = options.maxElev ?? computeMaxElev(elevation);
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  const risePerPx = mpp * up; // ray height gained per pixel of horizontal travel

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const z0 = elevation[i];

      // March toward the sun. Progressive stepping keeps the near field crisp
      // (1 px) while the far field finishes fast (2 px, then 4 px).
      let px = x, py = y, z = z0, t = 0, step = 1;
      let shadowed = false;
      while (t < maxSteps) {
        if (step === 1 && t >= 20) step = 2;
        else if (step === 2 && t >= 80) step = 4;
        px += east * step;
        py -= north * step; // y grows southward; north travel decreases y
        t += step;
        z += risePerPx * step;
        if (z > maxElev) break; // above every possible occluder -> lit
        if (px < 0 || px >= width || py < 0 || py >= height) break; // left patch -> lit
        const h = elevation[(py | 0) * width + (px | 0)];
        if (h > z) { shadowed = true; break; }
      }

      lit[i] = shadowed ? 0 : 1;

      // Solar incidence on the local surface normal (central differences,
      // matching gradientAt in terrain.js).
      const xl = x > 0 ? x - 1 : x;
      const xr = x < width - 1 ? x + 1 : x;
      const yu = y > 0 ? y - 1 : y;
      const yd = y < height - 1 ? y + 1 : y;
      const dx = (elevation[row + xr] - elevation[row + xl]) * 0.5;
      const dy = (elevation[yd * width + x] - elevation[yu * width + x]) * 0.5;
      const nx = -dx / mpp, ny = dy / mpp;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      const dot = (nx * east + ny * north + up) * inv;
      insolation[i] = lit[i] * (dot > 0 ? dot : 0);
    }
  }
  return { lit, insolation };
}