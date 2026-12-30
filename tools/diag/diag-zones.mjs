// Headless verification of the flow-zones pipeline on the Kettle Crest patch,
// mirroring app.js render(): one wind solve -> computeFlowDiagnostics ->
// flowZonesPlugin -> overlay RGBA stats, plus the particle wobble check.
// Scenes: 2026-10-15 08:30 Clear 6 mph 165° (morning split) and
// 20:00 Clear 9 mph 165° (night shear).
import zlib from 'node:zlib';
const ROOT = 'file:///F:/Documents/Default Project/Real Therm/src';
const { tilesForBounds, stitchTilesToPatch } = await import(`${ROOT}/data/terrarium.js`);
const { computeWindField } = await import(`${ROOT}/core/wind-field.js`);
const { analyzeLandforms } = await import(`${ROOT}/core/landforms.js`);
const { sunPosition } = await import(`${ROOT}/core/sun-ephemeris.js`);
const { computeShadowMask } = await import(`${ROOT}/core/shadow-cast.js`);
const { resetColdPool } = await import(`${ROOT}/core/cold-pool.js`);
const { computeFlowDiagnostics } = await import(`${ROOT}/core/flow-diagnostics.js`);
const { flowZonesPlugin } = await import(`${ROOT}/plugins/flow-zones.js`);
const { createParticlePool, stepParticles } = await import(`${ROOT}/core/particle-advect.js`);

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

function scene(label, hour, minute, mph) {
  resetColdPool();
  const date = new Date(2026, 9, 15, hour, minute, 0);
  const sun = sunPosition(date, lat, lon);
  const shadow = computeShadowMask(patch, sun.vector);
  const weather = {
    windSpeedMs: mph * MPH, windFromDeg: 165, cloudCover: 0.05,
    precipMmHr: 0, tempC: 12, dewpointC: 5,
  };
  const field = computeWindField(patch, { sun, shadow, landforms: lf, weather, date });
  const diag = computeFlowDiagnostics(field);
  field.turbulence = diag.turbulence;
  const out = flowZonesPlugin(patch, { vectorField: field, diagnostics: diag });

  // Overlay alpha/color census.
  const rgba = out.overlayRGBA;
  let painted = 0, glow = 0, seam = 0, aSum = 0, aMax = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 0) continue;
    painted++;
    aSum += a;
    if (a > aMax) aMax = a;
    if (rgba[i] > rgba[i + 1]) glow++; else seam++;
  }
  const s = diag.stats;
  console.log(`--- ${label}`);
  console.log(`field   : mean=${field.stats.meanSpeedMs.toFixed(2)} max=${field.stats.maxSpeedMs.toFixed(2)} m/s`);
  console.log(`diag    : clash ${s.meanClash.toFixed(3)}/${s.maxClash.toFixed(2)}  shear ${s.meanShear.toFixed(3)}/${s.maxShear.toFixed(2)}  turb ${s.meanTurbulence.toFixed(3)}/${s.maxTurbulence.toFixed(2)} (${s.turbulentPct.toFixed(1)}% > ${0.35})`);
  console.log(`          conv ${s.meanConvergence.toFixed(3)}/${s.maxConvergence.toFixed(2)}  sep ${s.meanSeparation.toFixed(3)}/${s.maxSeparation.toFixed(2)}`);
  console.log(`overlay : painted ${(painted / (patch.width * patch.height) * 100).toFixed(1)}%  meanA ${(painted ? aSum / painted : 0).toFixed(0)}  maxA ${aMax}  glow ${glow}  seam ${seam}`);

  // Wobble: same pool/seed with and without the turbulence map.
  const mk = (withTurb) => {
    const p = createParticlePool(256, 11);
    const f = withTurb ? field : { ...field, turbulence: null };
    for (let s2 = 0; s2 < 120; s2++) stepParticles(p, f, 0.25, { speedScale: 2, maxAgeSec: 100, trailEvery: 6 });
    return p;
  };
  const wt = mk(true), wo = mk(false);
  let maxDev = 0, sumDev = 0;
  for (let i = 0; i < 256; i++) {
    const d = wt.y[i] - wo.y[i];
    maxDev = Math.max(maxDev, Math.abs(d));
    sumDev += d;
  }
  console.log(`wobble   : maxDev ${maxDev.toExponential(2)}  meanDev ${(sumDev / 256).toExponential(2)}`);
}

scene('morning split  08:30 Clear 6 mph 165°', 8, 30, 6);
scene('night shear    20:00 Clear 9 mph 165°', 20, 0, 9);