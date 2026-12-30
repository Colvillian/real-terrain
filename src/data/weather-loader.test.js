import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOpenMeteoHourly } from './weather-loader.js';
import { DEFAULT_WEATHER } from '../core/wind-field.js';

// Fixture: one day of hourly Open-Meteo data (timezone=auto local strings).
const fixture = {
  latitude: 48.655, longitude: -118.37, timezone: 'America/Los_Angeles',
  hourly: {
    time: [
      '2026-10-15T06:00', '2026-10-15T07:00', '2026-10-15T08:00',
      '2026-10-15T09:00', '2026-10-15T10:00',
    ],
    temperature_2m: [6.1, 7.4, 9.2, 11.0, 12.8],
    dew_point_2m: [4.0, 4.6, 5.1, 5.9, 6.4],
    cloud_cover: [10, 25, 40, 65, 90],
    precipitation: [0, 0, 0.2, 1.8, 3.4],
    wind_speed_10m: [1.2, 2.0, 3.1, 4.2, 5.6],
    wind_direction_10m: [190, 200, 210, 220, 230],
  },
};

test('picks the nearest hourly slot for the requested date', () => {
  const a = parseOpenMeteoHourly(fixture, new Date(2026, 9, 15, 8, 20));
  assert.equal(a.timestamp, '2026-10-15T08:00');
  const b = parseOpenMeteoHourly(fixture, new Date(2026, 9, 15, 8, 40));
  assert.equal(b.timestamp, '2026-10-15T09:00');
  const c = parseOpenMeteoHourly(fixture, new Date(2026, 9, 15, 6, 0));
  assert.equal(c.timestamp, '2026-10-15T06:00');
});

test('normalizes units into the SI weather contract', () => {
  const w = parseOpenMeteoHourly(fixture, new Date(2026, 9, 15, 9, 0));
  assert.equal(w.windSpeedMs, 4.2);          // wind_speed_unit=ms passes through
  assert.equal(w.windFromDeg, 220);           // meteorological "from" degrees
  assert.equal(w.cloudCover, 0.65);           // 0-100% -> 0..1
  assert.equal(w.precipMmHr, 1.8);
  assert.equal(w.tempC, 11.0);
  assert.equal(w.dewpointC, 5.9);
  assert.equal(w.source, 'open-meteo');
});

test('missing series fall back to documented defaults', () => {
  const sparse = {
    hourly: {
      time: ['2026-10-15T08:00'],
      temperature_2m: [8.0],
      // no dew_point_2m, cloud_cover, precipitation, wind series
    },
  };
  const w = parseOpenMeteoHourly(sparse, new Date(2026, 9, 15, 8, 0));
  assert.equal(w.tempC, 8.0);
  assert.equal(w.dewpointC, DEFAULT_WEATHER.dewpointC);
  assert.equal(w.cloudCover, DEFAULT_WEATHER.cloudCover);
  assert.equal(w.precipMmHr, DEFAULT_WEATHER.precipMmHr);
  assert.equal(w.windSpeedMs, DEFAULT_WEATHER.windSpeedMs);
  assert.equal(w.windFromDeg, DEFAULT_WEATHER.windFromDeg);
});

test('unusable payloads return null', () => {
  assert.equal(parseOpenMeteoHourly(null, new Date()), null);
  assert.equal(parseOpenMeteoHourly({}, new Date()), null);
  assert.equal(parseOpenMeteoHourly({ hourly: { time: [] } }, new Date()), null);
  assert.equal(parseOpenMeteoHourly(fixture, 'not a date'), null);
});