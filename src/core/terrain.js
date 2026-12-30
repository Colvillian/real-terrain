// src/core/terrain.js — pure terrain math. No DOM, no MapLibre, no window.

// A TerrainPatch is the only terrain input a plugin receives:
// { bounds, width, height, metersPerPixel, elevation: Float32Array }

export function makeTerrainPatch({ bounds, width, height, metersPerPixel, elevation }) {
  if (elevation.length !== width * height) {
    throw new Error('elevation length must be width*height');
  }
  return { bounds, width, height, metersPerPixel, elevation };
}

// Nearest-pixel elevation sample. x,y are pixel coords.
export function elevationAt(patch, x, y) {
  const cx = Math.min(patch.width - 1, Math.max(0, Math.round(x)));
  const cy = Math.min(patch.height - 1, Math.max(0, Math.round(y)));
  return patch.elevation[cy * patch.width + cx];
}

// Central-difference gradient (elevation change per pixel) at (x,y).
export function gradientAt(patch, x, y) {
  const left = elevationAt(patch, x - 1, y);
  const right = elevationAt(patch, x + 1, y);
  const up = elevationAt(patch, x, y - 1);
  const down = elevationAt(patch, x, y + 1);
  return { dx: (right - left) / 2, dy: (down - up) / 2 };
}

// Slope (radians) and aspect (radians, steepest-descent direction) at (x,y).
export function slopeAspectAt(patch, x, y) {
  const { dx, dy } = gradientAt(patch, x, y);
  const gx = dx / patch.metersPerPixel; // elevation change per meter east
  const gy = dy / patch.metersPerPixel; // elevation change per meter south
  const slope = Math.atan(Math.hypot(gx, gy));
  const aspect = Math.atan2(-gx, gy);
  return { slope, aspect };
}

// Geographic center of a bounds corner array ([SW, SE, NE, NW] lon/lat pairs).
export function patchCenter(bounds) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [lon, lat] of bounds) {
    if (lon < w) w = lon;
    if (lon > e) e = lon;
    if (lat < s) s = lat;
    if (lat > n) n = lat;
  }
  return { lat: (n + s) / 2, lon: (w + e) / 2 };
}

// Deterministic procedural heightfield for demos/tests (pure math).
export function synthElevation(width, height, seed = 1) {
  const out = new Float32Array(width * height);
  let s = seed >>> 0 || 1;
  const rand = () => (s = (s * 1664525 + 1013904223) >>> 0) / 0xffffffff;
  const phases = Array.from({ length: 6 }, () => rand() * Math.PI * 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let h = 0;
      for (let k = 0; k < 6; k++) {
        h += Math.sin((x + 1) * (k + 1) * 0.7 + phases[k]) *
             Math.cos((y + 1) * (k + 1) * 0.5 + phases[k]);
      }
      out[y * width + x] = 400 + h * 60; // meters, around 400 m datum
    }
  }
  return out;
}