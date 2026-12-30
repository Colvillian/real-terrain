// Does the prevailing wind reach the canyon bottoms at night when ridges
// stand on top? Measure speed/pool/shelter by landform class at 20:00, 9 mph.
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

resetColdPool();
const weather = { windSpeedMs: 9 * 0.44704, windFromDeg: 165, cloudCover: 0 };
const field = computeWindField(patch, { sun, shadow, landforms: lf, weather, date, dtSec: 0 });

// Wind vector of the prevailing flow (met convention: from 165 -> blows toward 345).
const rad = 165 * Math.PI / 180;
const wx = -Math.sin(rad), wy = Math.cos(rad); // grid: x east, y south; blowing FROM 165 means toward 345

function statsFor(pred, label) {
  let n = 0, sp = 0, align = 0, up = 0;
  for (let i = 0; i < W * H; i++) {
    if (!pred(i)) continue;
    const s = Math.hypot(field.vx[i], field.vy[i]);
    n++; sp += s;
    if (s > 1e-6) align += (field.vx[i] * wx + field.vy[i] * wy) / s;
    if (field.thermalDrive[i] > 0) up++;
  }
  if (!n) { console.log(`${label}: none`); return; }
  console.log(`${label}: n=${n} mean|v|=${(sp / n).toFixed(2)} m/s along-wind=${(align / n).toFixed(2)} upslope=${(100 * up / n).toFixed(0)}%`);
}

statsFor(i => lf.classes[i] === LANDFORM.RIDGE, 'ridge crest ');
statsFor(i => lf.classes[i] === LANDFORM.DRAW, 'draw bottom ');
statsFor(i => lf.classes[i] === LANDFORM.NONE && lf.slopeDeg[i] > 10, 'open slope  ');
statsFor(i => lf.classes[i] === LANDFORM.NONE && lf.slopeDeg[i] <= 10, 'flat/open   ');

// How much of the draw bottom is shadowed from the wind by higher ground to
// the windward side (165 deg => wind comes from SSE, travels toward NNW)?
// Walk upstream along the wind direction; if we hit ground higher than the
// pixel by >15 m within 400 m, the bottom is in the ridge's lee.
const mpp = patch.metersPerPixel;
const stepPx = 400 / mpp;
let lee = 0, tot = 0;
for (let i = 0; i < W * H; i++) {
  if (lf.classes[i] !== LANDFORM.DRAW) continue;
  tot++;
  const x = i % W, y = (i / W) | 0;
  let sheltered = false;
  for (let s = 1; s <= 10; s++) {
    const px = x - wx * stepPx * s / 10, py = y - wy * stepPx * s / 10;
    if (px < 0 || px >= W || py < 0 || py >= H) break;
    const e = patch.elevation[(py | 0) * W + (px | 0)];
    if (e > patch.elevation[i] + 15) { sheltered = true; break; }
  }
  if (sheltered) lee++;
}
console.log(`draw bottoms in ridge lee: ${lee}/${tot} = ${(100 * lee / tot).toFixed(0)}%`);
