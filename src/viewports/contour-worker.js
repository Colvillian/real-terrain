// src/viewports/contour-worker.js — module worker: fetches and decodes the
// terrarium DEM tiles for the current view, runs marching squares, chains
// the segments into polylines, and posts back a finished GeoJSON
// FeatureCollection. Keeps the ~1 s of generation off the main thread so
// pan/zoom never stalls the flow particles.

import { contourLines } from '../core/contours.js';
import { decodeTerrariumPixel, tileToBounds } from '../data/terrarium.js';

const TILE = 256;

self.onmessage = async (e) => {
  const { seq, z, tiles, minX, minY, gw, gh, interval } = e.data;
  phases.fetch = 0;
  phases.decode = 0;
  try {
    const t0 = performance.now();
    const grid = new Float32Array(gw * gh);
    await Promise.all(tiles.map(t => loadTile(t, minX, minY, grid, gw)));
    const t1 = performance.now();
    const segs = [];
    for (const level of contourLines(grid, gw, gh, interval)) {
      for (const [p, q] of level) segs.push(toFeature(p, q, minX, minY, z));
    }
    const t2 = performance.now();
    const fc = { type: 'FeatureCollection', features: chain(segs) };
    const t3 = performance.now();
    self.postMessage({
      seq, fc,
      timing: [t1 - t0, t2 - t1, t3 - t2].map(Math.round),
      phases: { fetch: Math.round(phases.fetch), decode: Math.round(phases.decode) },
    });
  } catch (err) {
    self.postMessage({ seq, error: String((err && err.message) || err) });
  }
};

const phases = { fetch: 0, decode: 0 };
// One canvas reused for every tile and every generation: per-tile canvases
// each held GPU-backed memory until GC.
const cv = new OffscreenCanvas(TILE, TILE);
const ctx = cv.getContext('2d', { willReadFrequently: true });

async function loadTile(t, minX, minY, grid, gw) {
  const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${t.z}/${t.x}/${t.y}.png`;
  try {
    const f0 = performance.now();
    const resp = await fetch(url);
    phases.fetch += performance.now() - f0;
    if (!resp.ok) return;
    const d0 = performance.now();
    const bmp = await createImageBitmap(await resp.blob());
    ctx.drawImage(bmp, 0, 0);
    bmp.close();   // release the GPU-backed bitmap; every generation makes ~24
    const d = ctx.getImageData(0, 0, TILE, TILE).data;
    phases.decode += performance.now() - d0;
    const ox = (t.x - minX) * TILE, oy = (t.y - minY) * TILE;
    for (let py = 0; py < TILE; py++) {
      for (let px = 0; px < TILE; px++) {
        const i = (py * TILE + px) * 4;
        grid[(oy + py) * gw + ox + px] = decodeTerrariumPixel(d[i], d[i + 1], d[i + 2]);
      }
    }
  } catch { /* missing tile: leave zeros */ }
}

function toFeature(p, q, minX, minY, z) {
  const lonLat = (pt) => {
    const tx = minX + Math.floor(pt[0] / TILE), ty = minY + Math.floor(pt[1] / TILE);
    const box = tileToBounds(tx, ty, z);
    const fx = (pt[0] % TILE) / TILE, fy = (pt[1] % TILE) / TILE;
    return [box.west + fx * (box.east - box.west), box.north - fy * (box.north - box.south)];
  };
  return { type: 'Feature', geometry: { type: 'LineString', coordinates: [lonLat(p), lonLat(q)] } };
}

// Walk segment adjacency into polylines so the GeoJSON source holds ~73k
// features instead of ~529k two-point stubs.
function chain(segs) {
  const key = (p) => Math.round(p[0] * 1e6) + ',' + Math.round(p[1] * 1e6);
  const adj = new Map();
  segs.forEach((f, i) => {
    const [a, b] = f.geometry.coordinates;
    for (const [e, o] of [[a, 0], [b, 1]]) {
      const k = key(e);
      let list = adj.get(k);
      if (!list) adj.set(k, list = []);
      list.push([i, o]);
    }
  });
  const used = new Uint8Array(segs.length);
  const out = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const line = segs[i].geometry.coordinates.slice();
    let cur = line[line.length - 1];
    for (;;) {
      let nxt = null;
      for (const [j, o] of (adj.get(key(cur)) || [])) if (!used[j]) { nxt = [j, o]; break; }
      if (!nxt) break;
      used[nxt[0]] = 1;
      const seg = segs[nxt[0]].geometry.coordinates;
      line.push(seg[nxt[1] === 0 ? 1 : 0]);
      cur = line[line.length - 1];
    }
    out.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: line } });
  }
  return out;
}