// Transient check at 20:00: wind lifts the cold pool briefly (drainage in the
// draw weakens as the pool erodes), then calm re-holds it (drainage recovers).
import zlib from 'node:zlib';
const ROOT = 'file:///F:/Documents/Default Project/Real Therm/src';
const { tilesForBounds, stitchTilesToPatch } = await import(`${ROOT}/data/terrarium.js`);
const { computeWindField } = await import(`${ROOT}/core/wind-field.js`);
const { analyzeLandforms, LANDFORM } = await import(`${ROOT}/core/landforms.js`);
const { sunPosition } = await import(`${ROOT}/core/sun-ephemeris.js`);
const { computeShadowMask } = await import(`${ROOT}/core/shadow-cast.js`);
const { resetColdPool } = await import(`${ROOT}/core/cold-pool.js`);

const BOUNDS = { west: -118.42, south: 48.62, east: -118.32, north: 48.69 };
function decodePNG(buf) {
  let pos = 8, width, height, colorType;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); colorType = data[9]; }
    else if (type === 'IDAT') idat.push(data);
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);
  let prev = Buffer.alloc(stride);
  let p = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[p++];
    const line = raw.subarray(p, p + stride); p += stride;
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
      }
      cur[x] = v & 255;
    }
    prev = cur;
  }
  if (channels === 4) return { width, height, rgba: out };
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = out[i * channels];
    rgba[i * 4 + 1] = out[i * channels + 1];
    rgba[i * 4 + 2] = out[i * channels + 2];
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, rgba };
}

const tiles = tilesForBounds(BOUNDS, 12);
const decoded = await Promise.all(tiles.map(async (t) => {
  const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${t.z}/${t.x}/${t.y}.png`;
  const res = await fetch(url);
  const { width, height, rgba } = decodePNG(Buffer.from(await res.arrayBuffer()));
  return { ...t, width, height, rgba };
}));
const patch = stitchTilesToPatch(decoded, BOUNDS, 512);
const lat = (BOUNDS.north + BOUNDS.south) / 2, lon = (BOUNDS.west + BOUNDS.east) / 2;
const date = new Date(2026, 9, 15, 20, 0, 0);
const sun = sunPosition(date, lat, lon);
const shadow = computeShadowMask(patch, sun.vector);
const lf = analyzeLandforms(patch);
const W = patch.width, H = patch.height;

// Bottom pixels: the most enclosed draw pixels (where the pool lives).
const bottom = [];
for (let i = 0; i < W * H; i++) {
  if (lf.classes[i] === LANDFORM.DRAW) bottom.push(i);
}
bottom.sort((a, b) => patch.elevation[b] - patch.elevation[a]);
const bottomSet = new Set(bottom.slice(0, Math.max(50, bottom.length >> 2)));

function meanBottom(field) {
  let s = 0, n = 0;
  for (const i of bottomSet) { s += Math.hypot(field.vx[i], field.vy[i]); n++; }
  return s / n;
}

function step(weather, dtSec) {
  return computeWindField(patch, { sun, shadow, landforms: lf, weather, date, dtSec });
}

// Phase 1: fresh pool, 9 mph wind — drainage should start strong, then the
// wind erodes the pool and the bottom drainage weakens (entrainment).
resetColdPool();
const wind = { windSpeedMs: 9 * 0.44704, windFromDeg: 165, cloudCover: 0 };
let f = step(wind, 0.25);
console.log(`t=0.0s  fresh pool, 9 mph:  bottom |v|=${meanBottom(f).toFixed(2)} m/s`);
for (let t = 1; t <= 20; t++) {
  f = step(wind, 0.25);
  if (t % 5 === 0) console.log(`t=${(t * 0.25).toFixed(1).padStart(4)}s  9 mph shear:   bottom |v|=${meanBottom(f).toFixed(2)} m/s`);
}

// Phase 2: wind dies — the pool rebuilds and drainage re-holds the bottom.
const calm = { windSpeedMs: 0, windFromDeg: 165, cloudCover: 0 };
for (let t = 21; t <= 50; t++) {
  f = step(calm, 0.25);
  if (t % 5 === 0) console.log(`t=${(t * 0.25).toFixed(1).padStart(4)}s  calm rebuild:  bottom |v|=${meanBottom(f).toFixed(2)} m/s`);
}

// Phase 3: wind returns — brief lift again, then re-hold.
for (let t = 51; t <= 70; t++) {
  f = step(wind, 0.25);
  if (t % 5 === 0) console.log(`t=${(t * 0.25).toFixed(1).padStart(4)}s  9 mph again:   bottom |v|=${meanBottom(f).toFixed(2)} m/s`);
}
