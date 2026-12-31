// Headless verification of the aloft canopy layer on the Kettle Crest patch:
// getAloftField -> stepAloft -> clearance / curvature / impact census.
// Scenes: 2026-10-15 20:00 Clear 9 mph 165┬░ (valley bridging + wall impact)
// and 00:00 Clear 0 mph (calm: zero velocity, zero active particles).
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
const ROOT = 'file:///F:/Documents/Default Project/Real Therm/src';
const { tilesForBounds, stitchTilesToPatch } = await import(`${ROOT}/data/terrarium.js`);
const { getAloftField } = await import(`${ROOT}/core/aloft-wind.js`);
const { createAloftPool, stepAloft, readAloftTrail, ALOFT_BASE, ALOFT_TRAIL } =
  await import(`${ROOT}/core/aloft-advect.js`);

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
const MPH = 0.44704;

// Valley cells: elevation below the 5th percentile of VALID cells ΓÇö the deep
// creek floor and draws. The 220 m envelope window bridges gaps narrower than
// ~440 m above their rim and follows wider floors with the smoothing lift, so
// the census targets the floor proper: clearance stays off the rock but never
// sinks into it. Terrarium stitching leaves -32768 no-data sentinels at the
// patch edges, so they must not drag the percentile down.
const valid = [];
for (const v of patch.elevation) if (v > -30000) valid.push(v);
valid.sort((a, b) => a - b);
const p5 = valid[Math.floor(valid.length * 0.05)];
const mask = new Uint8Array(patch.width * patch.height);
for (let i = 0; i < mask.length; i++) {
  mask[i] = patch.elevation[i] > -30000 && patch.elevation[i] < p5 ? 1 : 0;
}

const trail = new Float32Array(ALOFT_TRAIL * 3);
function scene(label, hour, mph) {
  const weather = {
    windSpeedMs: mph * MPH, windFromDeg: 165, cloudCover: 0.05,
    precipMmHr: 0, tempC: 12, dewpointC: 5,
  };
  const aloft = getAloftField(patch, weather);
  // Envelope following over the valley floor.
  let envMin = Infinity, envMax = -Infinity;
  for (let i = 0; i < aloft.envelopeZ.length; i++) {
    if (mask[i]) {
      const c = aloft.envelopeZ[i] - patch.elevation[i];
      envMin = Math.min(envMin, c);
      envMax = Math.max(envMax, c);
    }
  }
  const pool = createAloftPool(ALOFT_BASE, 17);
  const valleyClear = [];
  let maxImpact = 0, maxTurn = 0, samples = 0;
  const STEPS = 400;
  for (let s = 0; s < STEPS; s++) {
    stepAloft(pool, aloft, 0.25, { speedScale: 150, trailEvery: 3, activeCount: ALOFT_BASE });
    for (let i = 0; i < ALOFT_BASE; i++) {
      if (pool.trailCount[i] === 0) continue;
      samples++;
      const cx = Math.round(pool.x[i] * (patch.width - 1));
      const cy = Math.round(pool.y[i] * (patch.height - 1));
      if (mask[cy * patch.width + cx]) valleyClear.push(pool.z[i] - pool.ground[i]);
      maxImpact = Math.max(maxImpact, pool.impact[i]);
      // Curvature: largest turn between consecutive trail segments.
      const n = readAloftTrail(pool, i, trail);
      for (let k = 1; k < n - 1; k++) {
        const a1 = Math.atan2(trail[k * 3 + 1] - trail[(k - 1) * 3 + 1], trail[k * 3] - trail[(k - 1) * 3]);
        const a2 = Math.atan2(trail[(k + 1) * 3 + 1] - trail[k * 3 + 1], trail[(k + 1) * 3] - trail[k * 3]);
        let d = Math.abs(a2 - a1);
        if (d > Math.PI) d = 2 * Math.PI - d;
        maxTurn = Math.max(maxTurn, d);
      }
    }
  }
  valleyClear.sort((a, b) => a - b);
  const vcMin = valleyClear.length ? valleyClear[0] : 0;
  const vcP5 = valleyClear.length ? valleyClear[Math.floor(valleyClear.length * 0.05)] : 0;
  const vcP50 = valleyClear.length ? valleyClear[Math.floor(valleyClear.length * 0.5)] : 0;
  console.log(`--- ${label}`);
  console.log(`envelope : valley-floor follow min ${envMin.toFixed(1)} / max ${envMax.toFixed(1)} m AGL (floor < ${p5.toFixed(0)} m)`);
  console.log(`particles: ${samples} samples  valley clearance min ${vcMin.toFixed(0)}  p5 ${vcP5.toFixed(0)}  p50 ${vcP50.toFixed(0)} m`);
  console.log(`          max impact ${maxImpact.toFixed(2)}  max turn ${(maxTurn * 180 / Math.PI).toFixed(1)}┬░`);
  if (mph > 0) {
    assert.ok(envMin > 1, `valley envelope stays off the rock: ${envMin.toFixed(1)} m > 1 m`);
    // Ridge-riding envelope: over narrow valley cells the 220 m window bridges
    // above the rim; over wide floors it follows with the smoothing lift. Both
    // stay under the bridging-rim band — never floating at saddle height.
    assert.ok(envMax < 250, `valley envelope bridges or follows: ${envMax.toFixed(1)} m < 250 m`);
    // No dive-and-pop: the ridge-line surface is continuous in both axes.
    let maxStep = 0;
    for (let y = 0; y < patch.height; y++) {
      for (let x = 0; x < patch.width; x++) {
        const i = y * patch.width + x;
        if (x > 0) maxStep = Math.max(maxStep, Math.abs(aloft.envelopeZ[i] - aloft.envelopeZ[i - 1]));
        if (y > 0) maxStep = Math.max(maxStep, Math.abs(aloft.envelopeZ[i] - aloft.envelopeZ[i - patch.width]));
      }
    }
    assert.ok(maxStep < 60, `envelope continuous: max step ${maxStep.toFixed(1)} m < 60 m`);
    assert.ok(vcP5 > 1.5, `valley streamers ride ${vcP5.toFixed(0)} m > 1.5 m AGL (p5)`);
    assert.ok(vcP5 < 250, `valley streamers bridge or follow: ${vcP5.toFixed(0)} m < 250 m (p5)`);
    assert.ok(maxTurn > 0.087, `streamlines curve: max turn ${(maxTurn * 180 / Math.PI).toFixed(1)}┬░ > 5┬░`);
    assert.ok(maxImpact > 0.35, `wall impact ${maxImpact.toFixed(2)} > 0.35`);
  } else {
    assert.equal(pool._active, 0, 'calm air activates nothing');
    for (let i = 0; i < aloft.avx.length; i++) {
      assert.equal(aloft.avx[i], 0);
      assert.equal(aloft.avy[i], 0);
    }
    for (let i = 0; i < ALOFT_BASE; i++) assert.equal(pool.trailCount[i], 0);
    console.log('calm     : zero velocity, zero particles Γ£ô');
  }
}

scene('night flow  20:00 Clear 9 mph 165┬░', 20, 9);
scene('calm        00:00 Clear 0 mph', 0, 0);
console.log('diag-aloft: all assertions passed');
