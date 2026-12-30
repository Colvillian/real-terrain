// src/data/terrarium.js — pure AWS Terrarium DEM decoding + Web Mercator math.
// No DOM, no fetch, no MapLibre. Node-testable.

const EARTH_RADIUS = 6378137; // meters (WGS84 semi-major axis)
const TILE_SIZE = 256;

// Terrarium encoding: elevation = (r*256 + g + b/256) - 32768
export function decodeTerrariumPixel(r, g, b) {
  return (r * 256 + g + b / 256) - 32768;
}

export function decodeTerrariumRGBA(rgba, width, height) {
  const out = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    out[i] = decodeTerrariumPixel(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
  }
  return out;
}

function clampTile(v, n) { return Math.min(n - 1, Math.max(0, v)); }

export function lonLatToTile(lon, lat, z) {
  const n = 2 ** z;
  const latRad = (lat * Math.PI) / 180;
  const x = Math.floor(((lon + 180) / 360) * n);
  const y = Math.floor(((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2) * n);
  return { x: clampTile(x, n), y: clampTile(y, n), z };
}

function tileLat(y, z) {
  const n = 2 ** z;
  return (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
}

export function tileToBounds(x, y, z) {
  const n = 2 ** z;
  return {
    west: (x / n) * 360 - 180,
    east: ((x + 1) / n) * 360 - 180,
    north: tileLat(y, z),
    south: tileLat(y + 1, z),
  };
}

export function tilesForBounds(bounds, z) {
  const tl = lonLatToTile(bounds.west, bounds.north, z);
  const br = lonLatToTile(bounds.east, bounds.south, z);
  const tiles = [];
  for (let y = tl.y; y <= br.y; y++) {
    for (let x = tl.x; x <= br.x; x++) tiles.push({ x, y, z });
  }
  return tiles;
}

export function boundsToCorners(b) {
  return [[b.west, b.south], [b.east, b.south], [b.east, b.north], [b.west, b.north]];
}

function sampleBilinear(arr, w, h, x, y) {
  const cx = (v, m) => Math.min(m - 1, Math.max(0, v));
  const x0 = cx(Math.floor(x), w), y0 = cx(Math.floor(y), h);
  const fx = x - Math.floor(x), fy = y - Math.floor(y);
  const g = (px, py) => arr[cx(py, h) * w + cx(px, w)];
  const v00 = g(x0, y0), v10 = g(x0 + 1, y0), v01 = g(x0, y0 + 1), v11 = g(x0 + 1, y0 + 1);
  return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
}

// Stitch decoded tiles, crop to bounds, bilinear-resample so pixels are square
// in meters. Returns a TerrainPatch (bounds as corner array).
export function stitchTilesToPatch(tiles, bounds, targetWidth) {
  if (!tiles.length) throw new Error('stitchTilesToPatch: no tiles');
  const z = tiles[0].z;
  const minX = Math.min(...tiles.map(t => t.x));
  const minY = Math.min(...tiles.map(t => t.y));
  const maxX = Math.max(...tiles.map(t => t.x));
  const maxY = Math.max(...tiles.map(t => t.y));
  const gw = (maxX - minX + 1) * TILE_SIZE;
  const gh = (maxY - minY + 1) * TILE_SIZE;
  const stitched = new Float32Array(gw * gh);
  for (const t of tiles) {
    const elev = decodeTerrariumRGBA(t.rgba, t.width, t.height);
    const ox = (t.x - minX) * TILE_SIZE;
    const oy = (t.y - minY) * TILE_SIZE;
    for (let y = 0; y < t.height; y++) {
      for (let x = 0; x < t.width; x++) {
        stitched[(oy + y) * gw + (ox + x)] = elev[y * t.width + x];
      }
    }
  }

  // Crop region in stitched pixel coords.
  const n = 2 ** z;
  const px = lon => ((lon + 180) / 360) * n * TILE_SIZE - minX * TILE_SIZE;
  const py = lat => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n * TILE_SIZE - minY * TILE_SIZE;
  const left = px(bounds.west), right = px(bounds.east);
  const top = py(bounds.north), bottom = py(bounds.south);
  const cropW = right - left, cropH = bottom - top;

  // Square-in-meters output size.
  const midLat = (((bounds.north + bounds.south) / 2) * Math.PI) / 180;
  const groundW = EARTH_RADIUS * (((bounds.east - bounds.west) * Math.PI) / 180) * Math.cos(midLat);
  const groundH = EARTH_RADIUS * (((bounds.north - bounds.south) * Math.PI) / 180);
  const metersPerPixel = groundW / targetWidth;
  const targetHeight = Math.max(1, Math.round(groundH / metersPerPixel));

  const elevation = new Float32Array(targetWidth * targetHeight);
  for (let oy = 0; oy < targetHeight; oy++) {
    const sy = top + ((oy + 0.5) * cropH) / targetHeight;
    for (let ox = 0; ox < targetWidth; ox++) {
      const sx = left + ((ox + 0.5) * cropW) / targetWidth;
      elevation[oy * targetWidth + ox] = sampleBilinear(stitched, gw, gh, sx, sy);
    }
  }
  return {
    bounds: boundsToCorners(bounds),
    width: targetWidth,
    height: targetHeight,
    metersPerPixel,
    elevation,
  };
}