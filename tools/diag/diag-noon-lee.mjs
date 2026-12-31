// Headless verification of the daytime ridge-barrier pipeline on the Kettle
// Crest patch: wind-shadow wake, the ascent field's cross-creek suction, the
// rotor/parting diagnostics and the puff sim that spawns only from them.
// Scenes: 2026-10-15 Clear 205 deg SW — 12:00/5 mph (split census + puffs),
// 12:00/3 vs 8 mph (rotor centroid shifts with wind), 09:30 vs 12:00/5 mph
// (parting seam migrates with the sun). Print-only contract.
import zlib from 'node:zlib';
const ROOT = 'file:///F:/Documents/Default Project/Real Therm/src';
const { tilesForBounds, stitchTilesToPatch } = await import(`${ROOT}/data/terrarium.js`);
const { computeWindField } = await import(`${ROOT}/core/wind-field.js`);
const { analyzeLandforms } = await import(`${ROOT}/core/landforms.js`);
const { sunPosition } = await import(`${ROOT}/core/sun-ephemeris.js`);
const { computeShadowMask } = await import(`${ROOT}/core/shadow-cast.js`);
const { resetColdPool } = await import(`${ROOT}/core/cold-pool.js`);
const { computeFlowDiagnostics } = await import(`${ROOT}/core/flow-diagnostics.js`);
const { computeAscentField } = await import(`${ROOT}/core/ascent-field.js`);
const { createPuffPool, stepPuffs, PUFF_BASE } = await import(`${ROOT}/core/turbulence-puffs.js`);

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
const lf = analyzeLandforms(patch);
const MPH = 0.44704;
const W = patch.width, H = patch.height;
const px2lon = (x) => BOUNDS.west + ((x + 0.5) / W) * (BOUNDS.east - BOUNDS.west);
const py2lat = (y) => BOUNDS.north - ((y + 0.5) / H) * (BOUNDS.north - BOUNDS.south);

// Census + puff census for one scene. Returns the printed stats.
function scene(label, hour, minute, mph) {
  resetColdPool();
  const date = new Date(2026, 9, 15, hour, minute, 0);
  const sun = sunPosition(date, lat, lon);
  const shadow = computeShadowMask(patch, sun.vector);
  const weather = {
    windSpeedMs: mph * MPH, windFromDeg: 205, cloudCover: 0.05,
    precipMmHr: 0, tempC: 12, dewpointC: 5,
  };
  const field = computeWindField(patch, { sun, shadow, landforms: lf, weather, date });
  const diag = computeFlowDiagnostics(field);
  const ascent = computeAscentField(patch, field.thermalDrive, 1);

  // Split census: sunlit-heated pixels should run upslope, shaded-cooled
  // pixels downslope with cross-creek suction toward the heat. Also census
  // the north-face (shaded) speed — the lee side the barrier protects.
  let litUp = 0, litN = 0, shDn = 0, shN = 0, suctSum = 0, shSpd = 0, shMax = 0;
  for (let i = 0; i < W * H; i++) {
    if (shadow.lit[i] && field.thermalDrive[i] > 0.05) {
      litN++; if (-field.vy[i] > 0) litUp++;
    } else if (!shadow.lit[i] && field.thermalDrive[i] < -0.02) {
      // North face: downhill is north (vy < 0), so drainage runs vy < 0.
      shN++; if (field.vy[i] < 0) shDn++;
      suctSum += Math.hypot(ascent.suctX[i], ascent.suctY[i]);
      const sp = field.speed[i]; shSpd += sp; if (sp > shMax) shMax = sp;
    }
  }

  // Puff census: step the pool 6 s and locate the living eddies.
  const pool = createPuffPool(PUFF_BASE * 2, 7);
  const env = { ...patch, rotor: diag.rotor, parting: diag.parting, vx: field.vx, vy: field.vy };
  for (let s = 0; s < 60; s++) stepPuffs(pool, env, 0.1, { activeCount: PUFF_BASE });
  let rN = 0, qN = 0, rx = 0, ry = 0, qx = 0, qy = 0;
  for (let i = 0; i < pool._active; i++) {
    if (!pool.alive[i]) continue;
    if (pool.type[i] === 0) { rN++; rx += px2lon(pool.x[i] * W); ry += py2lat(pool.y[i] * H); }
    else { qN++; qx += px2lon(pool.x[i] * W); qy += py2lat(pool.y[i] * H); }
  }
  // Parting seam centroid: where the split map lives.
  let sx = 0, sy = 0, sn = 0;
  for (let i = 0; i < W * H; i++) {
    if (diag.parting[i] > 0.25) { sx += px2lon(i % W); sy += py2lat((i / W) | 0); sn++; }
  }

  const s = diag.stats;
  console.log(`--- ${label}`);
  console.log(`field   : mean=${(field.stats.meanSpeedMs / MPH).toFixed(2)} max=${(field.stats.maxSpeedMs / MPH).toFixed(2)} mph`);
  console.log(`split   : sunlit upslope ${litN ? (litUp / litN * 100).toFixed(1) : 0}% of ${litN}  |  shaded downslope ${shN ? (shDn / shN * 100).toFixed(1) : 0}% of ${shN}  |  mean|suct| shaded ${(shN ? suctSum / shN : 0).toFixed(3)}`);
  console.log(`northface: mean=${shN ? (shSpd / shN / MPH).toFixed(2) : 0} max=${(shMax / MPH).toFixed(2)} mph over ${shN} shaded px`);
  console.log(`diag    : rotor ${s.meanRotor.toFixed(3)}/${s.maxRotor.toFixed(2)}  parting ${s.meanParting.toFixed(3)}/${s.maxParting.toFixed(2)}`);
  console.log(`puffs   : rotor ${rN} @ ${rN ? (rx / rN).toFixed(5) + ',' + (ry / rN).toFixed(5) : '-'}  |  parting ${qN} @ ${qN ? (qx / qN).toFixed(5) + ',' + (qy / qN).toFixed(5) : '-'}`);
  console.log(`seam    : parting>0.25 covers ${sn} px @ ${sn ? (sx / sn).toFixed(5) + ',' + (sy / sn).toFixed(5) : '-'}`);
  return { rotorLon: rN ? rx / rN : NaN, partingLon: qN ? qx / qN : NaN, seamLon: sn ? sx / sn : NaN };
}

const a = scene('noon split   12:00 Clear 5 mph 205°', 12, 0, 5);
const b3 = scene('light wind   12:00 Clear 3 mph 205°', 12, 0, 3);
const b8 = scene('strong wind  12:00 Clear 8 mph 205°', 12, 0, 8);
const c9 = scene('morning sun  09:30 Clear 5 mph 205°', 9, 30, 5);
console.log(`shift    : rotor centroid 3->8 mph ${(b8.rotorLon - b3.rotorLon).toFixed(5)} lon  |  seam+parting 09:30->12:00 seam ${(a.seamLon - c9.seamLon).toFixed(5)} parting ${(a.partingLon - c9.partingLon).toFixed(5)} lon`);
