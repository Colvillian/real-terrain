// Probe: how high does the aloft envelope ride above the ground, and where?
// Reports clearance (envelopeZ - elevation) percentiles plus the location of
// the largest clearances, to find regions where streamers float too high.
import zlib from 'node:zlib';
const ROOT = 'file:///F:/Documents/Default Project/Real Therm/src';
const { tilesForBounds, stitchTilesToPatch } = await import(`${ROOT}/data/terrarium.js`);
const { getAloftField } = await import(`${ROOT}/core/aloft-wind.js`);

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

const weather = {
  windSpeedMs: 8 * 0.44704, windFromDeg: 165, cloudCover: 0.05,
  precipMmHr: 0, tempC: 12, dewpointC: 5,
};
const aloft = getAloftField(patch, weather);

const { width, height } = patch;
const lonAt = (x) => BOUNDS.west + (x / (width - 1)) * (BOUNDS.east - BOUNDS.west);
const latAt = (y) => BOUNDS.north - (y / (height - 1)) * (BOUNDS.north - BOUNDS.south);

const clear = [];
for (let i = 0; i < aloft.envelopeZ.length; i++) {
  if (patch.elevation[i] > -30000) clear.push(aloft.envelopeZ[i] - patch.elevation[i]);
}
clear.sort((a, b) => a - b);
const q = (f) => clear[Math.floor(clear.length * f)];
console.log(`envelope clearance: p50 ${q(0.5).toFixed(0)}  p90 ${q(0.9).toFixed(0)}  p99 ${q(0.99).toFixed(0)}  max ${clear[clear.length - 1].toFixed(0)} m`);

// Largest-clearance locations (top 12 cells, deduped by rough area).
const idx = [];
for (let i = 0; i < aloft.envelopeZ.length; i++) {
  if (patch.elevation[i] > -30000) idx.push([aloft.envelopeZ[i] - patch.elevation[i], i]);
}
idx.sort((a, b) => b[0] - a[0]);
const seen = [];
let shown = 0;
for (const [c, i] of idx) {
  if (shown >= 12) break;
  const x = i % width, y = Math.floor(i / width);
  if (seen.some(([sx, sy]) => Math.abs(sx - x) < 20 && Math.abs(sy - y) < 20)) continue;
  seen.push([x, y]);
  console.log(`  clearance ${c.toFixed(0)} m at lon ${lonAt(x).toFixed(4)} lat ${latAt(y).toFixed(4)} (ground ${patch.elevation[i].toFixed(0)} m)`);
  shown++;
}