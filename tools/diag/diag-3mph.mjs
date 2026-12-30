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
const sun = sunPosition(new Date(2026, 9, 15, 20, 0, 0), lat, lon);
const shadow = computeShadowMask(patch, sun.vector);
const lf = analyzeLandforms(patch);
const W = patch.width, H = patch.height, mpp = patch.metersPerPixel;

function sample(grid, px, py) {
  const cx = px < 0 ? 0 : px > W - 1 ? W - 1 : px;
  const cy = py < 0 ? 0 : py > H - 1 ? H - 1 : py;
  const x0 = Math.floor(cx), y0 = Math.floor(cy);
  const x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1);
  const fx = cx - x0, fy = cy - y0;
  const r0 = y0 * W, r1 = y1 * W;
  const top = grid[r0 + x0] * (1 - fx) + grid[r0 + x1] * fx;
  const bot = grid[r1 + x0] * (1 - fx) + grid[r1 + x1] * fx;
  return top * (1 - fy) + bot * fy;
}

function trace(mph, mode) {
  resetColdPool();
  const weather = { windSpeedMs: mph * 0.44704, windFromDeg: 165, cloudCover: 0, precipMmHr: 0, tempC: 12, dewpointC: 5 };
  const field = computeWindField(patch, { sun, shadow, landforms: lf, weather, date: new Date(2026, 9, 15, 20, 0, 0) });
  console.log(`${mph} mph field: mean=${field.stats.meanSpeedMs.toFixed(2)} max=${field.stats.maxSpeedMs.toFixed(2)} up=${field.stats.upslopePct.toFixed(0)}% down=${field.stats.downslopePct.toFixed(0)}%`);
  const speedScale = 2, dt = 0.25, steps = 240; // 60 s sim
  let seeds = 0, climbed100 = 0, maxClimb = 0;
  const climbs = [];
  for (let y = 2; y < H - 2; y += 6) {
    for (let x = 2; x < W - 2; x += 6) {
      const i = y * W + x;
      const isDraw = lf.classes[i] === LANDFORM.DRAW;
      if (mode === 'draw' && !isDraw) continue;
      if (mode === 'open' && (isDraw || lf.slopeDeg[i] < 10)) continue;
      seeds++;
      let px = x, py = y;
      const e0 = patch.elevation[i];
      let eMax = e0;
      for (let s = 0; s < steps; s++) {
        const vx = sample(field.vx, px, py), vy = sample(field.vy, px, py);
        const mx = px + vx * dt * speedScale / mpp;
        const my = py + vy * dt * speedScale / mpp;
        const vx2 = sample(field.vx, mx, my), vy2 = sample(field.vy, mx, my);
        px += (vx + vx2) * 0.5 * dt * speedScale / mpp;
        py += (vy + vy2) * 0.5 * dt * speedScale / mpp;
        if (px < 0 || px > W - 1 || py < 0 || py > H - 1) break;
        const e = sample(patch.elevation, px, py);
        if (e > eMax) eMax = e;
      }
      const climb = eMax - e0;
      climbs.push(climb);
      if (climb > 100) climbed100++;
      if (climb > maxClimb) maxClimb = climb;
    }
  }
  climbs.sort((a, b) => a - b);
  const med = climbs[climbs.length >> 1];
  console.log(`${mph} mph ${mode}: seeds=${seeds} median climb=${med.toFixed(0)}m p90=${climbs[Math.floor(climbs.length * 0.9)].toFixed(0)}m max=${maxClimb.toFixed(0)}m climbed>100m=${(100 * climbed100 / seeds).toFixed(0)}%`);
}

trace(3, 'draw');
trace(9, 'draw');
trace(3, 'open');
trace(9, 'open');
