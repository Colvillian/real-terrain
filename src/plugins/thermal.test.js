import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch, synthElevation } from '../core/terrain.js';
import { computeShadowMask } from '../core/shadow-cast.js';
import { thermalPlugin, smoothDrive, THERMAL_DEAD } from './thermal.js';
import { getLandformAnalysis } from './landforms.js';
import { resetColdPool } from '../core/cold-pool.js';

const patch = makeTerrainPatch({
  bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
  width: 16, height: 16, metersPerPixel: 30,
  elevation: synthElevation(16, 16, 11),
});

test('thermalPlugin returns the documented shape', () => {
  const out = thermalPlugin(patch, { date: new Date(), weather: {} });
  assert.equal(out.id, 'thermal');
  assert.ok(out.overlayRGBA instanceof Uint8ClampedArray);
  assert.equal(out.overlayRGBA.length, patch.width * patch.height * 4);
});

test('thermalPlugin is deterministic for the same inputs', () => {
  const args = { date: new Date('2026-01-01'), weather: { sunAzimuth: 200, sunAltitude: 50, cloudCover: 0.2 }, dtSec: 0 };
  resetColdPool();
  const a = thermalPlugin(patch, args);
  resetColdPool();
  const b = thermalPlugin(patch, args);
  assert.deepEqual(a.overlayRGBA, b.overlayRGBA);
});

test('alpha stays within 0..255 everywhere', () => {
  const out = thermalPlugin(patch, { date: new Date(), weather: { cloudCover: 1 } });
  for (let i = 3; i < out.overlayRGBA.length; i += 4) {
    assert.ok(out.overlayRGBA[i] >= 0 && out.overlayRGBA[i] <= 255);
  }
});

test('output carries vectorField and weather/wind summary meta', () => {
  const out = thermalPlugin(patch, {
    date: new Date('2026-10-15T13:30'),
    weather: { windSpeedMs: 4, windFromDeg: 210, cloudCover: 0.3 },
  });
  const f = out.vectorField;
  assert.equal(f.width, patch.width);
  assert.equal(f.height, patch.height);
  for (const k of ['vx', 'vy', 'speed', 'thermalDrive']) {
    assert.ok(f[k] instanceof Float32Array && f[k].length === 256, k);
  }
  assert.ok(out.meta.stats.meanSpeedMs >= 0);
  assert.ok(out.meta.stats.maxSpeedMs >= out.meta.stats.meanSpeedMs);
  assert.equal(out.meta.weather.windSpeedMs, 4);
  assert.equal(out.meta.weather.windFromDeg, 210);
  assert.equal(out.meta.weather.cloudCover, 0.3);
  assert.equal(out.meta.weather.tempC, 12); // documented default fills gaps
  assert.ok(out.meta.sun.altitudeDeg !== undefined);
});

test('daytime sunlit pixels drive warm upslope; night drains cool', () => {
  const day = thermalPlugin(patch, {
    date: new Date('2026-10-15T13:30'),
    weather: { sunAzimuth: 180, sunAltitude: 60, cloudCover: 0.05, windSpeedMs: 0 },
  });
  let warm = 0, posDrive = 0;
  const daySmooth = smoothDrive(day.vectorField.thermalDrive, 16, 16);
  for (let i = 0; i < 256; i++) {
    const d = daySmooth[i];
    if (d > 0.06) {
      posDrive++;
      const j = i * 4;
      if (day.overlayRGBA[j] > day.overlayRGBA[j + 2]) warm++; // R > B = warm
    }
  }
  assert.ok(posDrive > 0 && warm === posDrive, 'positive drive renders amber/red');

  const night = thermalPlugin(patch, {
    date: new Date('2026-10-15T23:00'),
    weather: { cloudCover: 0.05, windSpeedMs: 0 },
  });
  let cool = 0, negDrive = 0;
  const nightSmooth = smoothDrive(night.vectorField.thermalDrive, 16, 16);
  for (let i = 0; i < 256; i++) {
    const d = nightSmooth[i];
    if (d < -0.06) {
      negDrive++;
      const j = i * 4;
      if (night.overlayRGBA[j + 2] > night.overlayRGBA[j]) cool++; // B > R = cool
    }
  }
  assert.ok(negDrive > 0 && cool === negDrive, 'negative drive renders cyan/indigo');
});

test('landform analysis is WeakMap-cached across calls', () => {
  thermalPlugin(patch, { date: new Date('2026-10-15T08:30') });
  const second = thermalPlugin(patch, { date: new Date('2026-10-15T09:00') });
  assert.equal(second.meta.analysisMs, 0, 'cached landforms cost nothing');
});

test('explicit env.shadow matches the lazy shadow path exactly', () => {
  const date = new Date('2026-10-15T08:30');
  const weather = { cloudCover: 0.4 };
  const sunAzimuth = 160, sunAltitude = 45;
  const shadow = computeShadowMask(patch, [
    Math.cos(sunAltitude * Math.PI / 180) * Math.sin(sunAzimuth * Math.PI / 180),
    Math.cos(sunAltitude * Math.PI / 180) * Math.cos(sunAzimuth * Math.PI / 180),
    Math.sin(sunAltitude * Math.PI / 180),
  ]);
  resetColdPool();
  const a = thermalPlugin(patch, { date, weather: { ...weather, sunAzimuth, sunAltitude }, shadow, dtSec: 0 });
  resetColdPool();
  const b = thermalPlugin(patch, { date, weather: { ...weather, sunAzimuth, sunAltitude }, dtSec: 0 });
  assert.deepEqual(a.vectorField.vx, b.vectorField.vx);
  assert.deepEqual(a.vectorField.vy, b.vectorField.vy);
  assert.deepEqual(a.overlayRGBA, b.overlayRGBA);
});

test('near-zero thermal drive renders fully transparent', () => {
  // Sweep the whole day: every pixel whose |smoothed drive| sits inside the
  // deadband must paint alpha exactly 0, and the dawn/dusk terminator must
  // exercise it. The wash colorizes the blurred field, so the deadband test
  // must read the same blurred values.
  let neutral = 0;
  for (let slot = 0; slot <= 95; slot++) {
    const date = new Date(2026, 9, 15, Math.floor(slot / 4), (slot % 4) * 15);
    const out = thermalPlugin(patch, { date, weather: { cloudCover: 0.1, windSpeedMs: 0 } });
    const smooth = smoothDrive(out.vectorField.thermalDrive, 16, 16);
    for (let i = 0; i < 256; i++) {
      if (Math.abs(smooth[i]) <= THERMAL_DEAD) {
        assert.equal(out.overlayRGBA[i * 4 + 3], 0, `slot ${slot} pixel ${i}`);
        neutral++;
      }
    }
  }
  assert.ok(neutral > 0, 'the deadband is exercised by the dawn/dusk sweep');
});

test('strong sunlit drive paints warm; strong night drainage paints cool', () => {
  const day = thermalPlugin(patch, {
    date: new Date('2026-10-15T13:30'),
    weather: { sunAzimuth: 180, sunAltitude: 60, cloudCover: 0.05, windSpeedMs: 0 },
  });
  let warm = 0;
  const daySmooth = smoothDrive(day.vectorField.thermalDrive, 16, 16);
  for (let i = 0; i < 256; i++) {
    if (daySmooth[i] > 0.3) {
      const j = i * 4;
      assert.ok(day.overlayRGBA[j] > day.overlayRGBA[j + 2], 'warm paint is R > B');
      assert.ok(day.overlayRGBA[j + 3] > 0, 'warm paint has non-zero alpha');
      warm++;
    }
  }
  assert.ok(warm > 0, 'strong positive drive exists at sunlit midday');

  const night = thermalPlugin(patch, {
    date: new Date('2026-10-15T23:00'),
    weather: { sunAzimuth: 180, sunAltitude: -15, cloudCover: 0.05, windSpeedMs: 0 },
  });
  let cool = 0;
  const nightSmooth = smoothDrive(night.vectorField.thermalDrive, 16, 16);
  for (let i = 0; i < 256; i++) {
    if (nightSmooth[i] < -0.3) {
      const j = i * 4;
      assert.ok(night.overlayRGBA[j + 2] > night.overlayRGBA[j], 'cool paint is B > R');
      assert.ok(night.overlayRGBA[j + 3] > 0, 'cool paint has non-zero alpha');
      cool++;
    }
  }
  assert.ok(cool > 0, 'strong negative drive exists on a clear night');
});

test('overcast, rain, and fog all cool the heat map vs clear midday', () => {
  const midday = new Date('2026-10-15T13:30');
  const peakAlpha = (out) => {
    let m = 0;
    for (let i = 3; i < out.overlayRGBA.length; i += 4) m = Math.max(m, out.overlayRGBA[i]);
    return m;
  };
  const clear = thermalPlugin(patch, {
    date: midday, weather: { sunAzimuth: 170, sunAltitude: 55, cloudCover: 0.02, windSpeedMs: 0 },
  });
  const overcast = thermalPlugin(patch, {
    date: midday, weather: { sunAzimuth: 170, sunAltitude: 55, cloudCover: 0.95, windSpeedMs: 0 },
  });
  assert.ok(peakAlpha(overcast) < peakAlpha(clear), 'overcast reduces peak heat alpha');

  // Midday rain flips hot faces cool (evaporative negative injection).
  const rain = thermalPlugin(patch, {
    date: midday, weather: { sunAzimuth: 170, sunAltitude: 55, cloudCover: 0.3, precipMmHr: 4, windSpeedMs: 0 },
  });
  let flipped = 0;
  for (let i = 0; i < 256; i++) {
    if (clear.vectorField.thermalDrive[i] > 0.3 && rain.vectorField.thermalDrive[i] < 0) flipped++;
  }
  assert.ok(flipped > 0, 'midday rain flips hot faces cool');

  // Valley fog damps the lower draws while upper ridges stay warm.
  const { rsp } = getLandformAnalysis(patch).analysis;
  const fog = thermalPlugin(patch, {
    date: midday, weather: { sunAzimuth: 170, sunAltitude: 55, cloudCover: 0.02, windSpeedMs: 0, tempC: 12, dewpointC: 11 },
  });
  let damped = 0, ridgeWarm = 0;
  for (let i = 0; i < 256; i++) {
    const cd = clear.vectorField.thermalDrive[i];
    const fd = fog.vectorField.thermalDrive[i];
    if (rsp[i] < 0.25 && cd > 0.3) {
      assert.ok(fd < cd, 'fog damps the valley draw');
      damped++;
    }
    if (rsp[i] >= 0.25 && cd > 0.3 && fd > 0.3) ridgeWarm++;
  }
  assert.ok(damped > 0, 'fog has valley pixels to damp');
  assert.ok(ridgeWarm > 0, 'upper ridges stay warm under fog');
});

test('sunlit drive has no saturation plateau', () => {
  // The old min(1, insolation*gain) clamp pinned every lit pixel to exactly
  // 1.0 — a flat plate. Smooth saturation keeps distinct pixels distinct.
  const day = thermalPlugin(patch, {
    date: new Date('2026-10-15T13:30'),
    weather: { sunAzimuth: 180, sunAltitude: 60, cloudCover: 0.02, windSpeedMs: 0 },
  });
  const drive = day.vectorField.thermalDrive;
  const distinct = new Set();
  let max = -Infinity;
  for (const d of drive) {
    if (d > 0.2) distinct.add(d.toFixed(4));
    if (d > max) max = d;
  }
  assert.ok(distinct.size > 20, `lit drives stay distinct (got ${distinct.size})`);
  assert.ok(max < 0.999, `no pixel pins to the clamp (max ${max})`);
});

test('the wash gradients instead of banding into discrete plates', () => {
  // Banded output collapses into a handful of RGBA values; the smoothed field
  // colorized through the ramp yields hundreds.
  const day = thermalPlugin(patch, {
    date: new Date('2026-10-15T13:30'),
    weather: { sunAzimuth: 180, sunAltitude: 60, cloudCover: 0.05, windSpeedMs: 0 },
  });
  const colors = new Set();
  for (let i = 0; i < day.overlayRGBA.length; i += 4) {
    colors.add(`${day.overlayRGBA[i]},${day.overlayRGBA[i + 1]},${day.overlayRGBA[i + 2]},${day.overlayRGBA[i + 3]}`);
  }
  assert.ok(colors.size > 60, `overlay shows a continuous gradient (got ${colors.size} distinct colors)`);

  // Low-sun morning: shade and weak light must blend, not snap between plates.
  const dawn = thermalPlugin(patch, {
    date: new Date('2026-10-15T07:30'),
    weather: { sunAzimuth: 100, sunAltitude: 8, cloudCover: 0.05, windSpeedMs: 0 },
  });
  const dawnColors = new Set();
  for (let i = 0; i < dawn.overlayRGBA.length; i += 4) {
    dawnColors.add(`${dawn.overlayRGBA[i]},${dawn.overlayRGBA[i + 1]},${dawn.overlayRGBA[i + 2]},${dawn.overlayRGBA[i + 3]}`);
  }
  assert.ok(dawnColors.size > 30, `dawn wash blends shade into light (got ${dawnColors.size})`);
});