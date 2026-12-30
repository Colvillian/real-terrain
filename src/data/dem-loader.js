// src/data/dem-loader.js — thin browser-only fetch/decode wrapper.
// Fetches free CORS-enabled AWS Terrarium tiles, decodes them to raw RGBA,
// and stitches them into a TerrainPatch. Not Node-tested (browser only).

import { tilesForBounds, stitchTilesToPatch } from './terrarium.js';

const TILE_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

function decodeBitmap(bitmap) {
  // Prefer OffscreenCanvas; fall back to a detached <canvas>.
  const canvas = typeof OffscreenCanvas !== 'undefined'
    ? new OffscreenCanvas(bitmap.width, bitmap.height)
    : Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  return { rgba: data, width: bitmap.width, height: bitmap.height };
}

async function fetchTile(x, y, z) {
  const url = TILE_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`tile ${z}/${x}/${y} -> ${res.status}`);
  const bitmap = await createImageBitmap(await res.blob());
  return { x, y, z, ...decodeBitmap(bitmap) };
}

export async function loadDem(bounds, { z = 12, targetWidth = 512 } = {}) {
  const tiles = tilesForBounds(bounds, z);
  const decoded = await Promise.all(tiles.map(t => fetchTile(t.x, t.y, t.z)));
  return stitchTilesToPatch(decoded, bounds, targetWidth);
}