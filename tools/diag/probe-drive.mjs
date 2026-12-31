// Probe: thermalDrive census across the day on the real Kettle Crest patch.
// Answers "can any cell ever reach the plume seed threshold (0.18)?"
import zlib from 'node:zlib';
const ROOT = 'file:///F:/Documents/Default Project/Real Therm/src';
const { tilesForBounds, stitchTilesToPatch } = await import(`${ROOT}/data/terrarium.js`);
const { computeWindField } = await import(`${ROOT}/core/wind-field.js`);
const { sunPosition } = await import(`${ROOT}/core/sun-ephemeris.js`);
const { computeShadowMask } = await import(`${ROOT}/core/shadow-cast.js`);
const { patchCenter } = await import(`${ROOT}/core/terrain.js`);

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

for (const hour of [8, 10, 12, 13, 14, 16, 18]) {
  const date = new Date(2026, 11, 30, hour, 0, 0);
  const c = patchCenter(patch.bounds);
  const sun = sunPosition(date, c.lat, c.lon);
  const shadow = computeShadowMask(patch, sun.vector);
  const field = computeWindField(patch, { date, weather, sun, shadow });
  const pos = [];
  for (const v of field.thermalDrive) if (v > 0) pos.push(v);
  pos.sort((a, b) => a - b);
  const max = pos.length ? pos[pos.length - 1] : 0;
  const p99 = pos.length ? pos[Math.floor(pos.length * 0.99)] : 0;
  const p90 = pos.length ? pos[Math.floor(pos.length * 0.90)] : 0;
  const above = pos.filter((v) => v >= 0.18).length;
  console.log(
    `${String(hour).padStart(2, '0')}:00  alt ${sun.altitudeDeg.toFixed(1)}°  ` +
    `drive max ${max.toFixed(3)}  p99 ${p99.toFixed(3)}  p90 ${p90.toFixed(3)}  ` +
    `cells>=0.18: ${above}/${pos.length}`,
  );
}