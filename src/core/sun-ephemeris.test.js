import test from 'node:test';
import assert from 'node:assert/strict';
import { sunPosition } from './sun-ephemeris.js';

// Kettle Crest, NE WA.
const LAT = 48.655;
const LON = -118.37;

test('summer solstice solar noon: altitude ~64.8°, azimuth ~180°', () => {
  const s = sunPosition(new Date('2026-06-21T19:53:00Z'), LAT, LON);
  assert.ok(Math.abs(s.altitudeDeg - 64.8) <= 1.5, `altitude ${s.altitudeDeg}`);
  assert.ok(Math.abs(s.azimuthDeg - 180) <= 5, `azimuth ${s.azimuthDeg}`);
});

test('winter solstice solar noon: altitude ~17.9°, azimuth ~180°', () => {
  const s = sunPosition(new Date('2026-12-21T19:53:00Z'), LAT, LON);
  assert.ok(Math.abs(s.altitudeDeg - 17.9) <= 1.5, `altitude ${s.altitudeDeg}`);
  assert.ok(Math.abs(s.azimuthDeg - 180) <= 5, `azimuth ${s.azimuthDeg}`);
});

test('local midnight: sun below the horizon', () => {
  const s = sunPosition(new Date('2026-06-21T07:53:00Z'), LAT, LON);
  assert.ok(s.altitudeDeg < 0, `altitude ${s.altitudeDeg}`);
});

test('morning sun is above the horizon and east of south', () => {
  const s = sunPosition(new Date('2026-06-21T15:00:00Z'), LAT, LON);
  assert.ok(s.altitudeDeg > 0, `altitude ${s.altitudeDeg}`);
  assert.ok(s.azimuthDeg < 180, `azimuth ${s.azimuthDeg}`);
});

test('afternoon sun is above the horizon and west of south', () => {
  const s = sunPosition(new Date('2026-06-22T00:00:00Z'), LAT, LON);
  assert.ok(s.altitudeDeg > 0, `altitude ${s.altitudeDeg}`);
  assert.ok(s.azimuthDeg > 180, `azimuth ${s.azimuthDeg}`);
});

test('vector follows the strict east/north/up convention and is unit length', () => {
  const s = sunPosition(new Date('2026-10-15T15:30:00Z'), LAT, LON);
  const [east, north, up] = s.vector;
  const cosAlt = Math.cos(s.altitudeRad);
  assert.ok(Math.abs(east - cosAlt * Math.sin(s.azimuthRad)) < 1e-12);
  assert.ok(Math.abs(north - cosAlt * Math.cos(s.azimuthRad)) < 1e-12);
  assert.ok(Math.abs(up - Math.sin(s.altitudeRad)) < 1e-12);
  const len = Math.hypot(east, north, up);
  assert.ok(Math.abs(len - 1) < 1e-9, `length ${len}`);
});