// src/data/weather-loader.js — Open-Meteo live weather for a TerrainPatch.
// parseOpenMeteoHourly() is pure and fully Node-testable with fixture JSON;
// fetchWeatherForPatch() is the browser-only network wrapper (5 s abort,
// graceful fallback to DEFAULT_WEATHER).

import { DEFAULT_WEATHER } from '../core/wind-field.js';

const API = 'https://api.open-meteo.com/v1/forecast';
const TIMEOUT_MS = 5000;

function patchCenter(bounds) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [lon, lat] of bounds) {
    if (lon < w) w = lon;
    if (lon > e) e = lon;
    if (lat < s) s = lat;
    if (lat > n) n = lat;
  }
  return { lat: (n + s) / 2, lon: (w + e) / 2 };
}

// Open-Meteo hourly times with timezone=auto are local wall-clock strings
// ("2026-10-15T08:00"). Parse them as local time; fall back to Date.parse
// if an offset/Z suffix is present.
function parseSlotTime(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(s);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
  return Date.parse(s);
}

function pick(series, i, fallback) {
  const v = series?.[i];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

// Find the hourly slot nearest `date` and normalize it to our SI weather
// object. Returns null when the payload has no usable hourly block.
export function parseOpenMeteoHourly(json, date) {
  const h = json?.hourly;
  if (!h || !Array.isArray(h.time) || h.time.length === 0) return null;
  const target = date instanceof Date ? date.getTime() : new Date(date).getTime();
  if (!Number.isFinite(target)) return null;

  let best = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < h.time.length; i++) {
    const t = parseSlotTime(h.time[i]);
    if (!Number.isFinite(t)) continue;
    const d = Math.abs(t - target);
    if (d < bestDiff) { bestDiff = d; best = i; }
  }

  return {
    windSpeedMs: pick(h.wind_speed_10m, best, DEFAULT_WEATHER.windSpeedMs),
    windFromDeg: pick(h.wind_direction_10m, best, DEFAULT_WEATHER.windFromDeg),
    cloudCover: pick(h.cloud_cover, best, DEFAULT_WEATHER.cloudCover * 100) / 100,
    precipMmHr: pick(h.precipitation, best, DEFAULT_WEATHER.precipMmHr),
    tempC: pick(h.temperature_2m, best, DEFAULT_WEATHER.tempC),
    dewpointC: pick(h.dew_point_2m, best, DEFAULT_WEATHER.dewpointC),
    source: 'open-meteo',
    timestamp: h.time[best],
  };
}

// Fetch live weather for the patch center at `date`. Never throws: any
// failure (network, HTTP, abort, unparseable payload) falls back to
// DEFAULT_WEATHER with source 'default'.
export async function fetchWeatherForPatch(patch, date = new Date()) {
  const c = patchCenter(patch.bounds);
  const url =
    `${API}?latitude=${c.lat}&longitude=${c.lon}` +
    '&hourly=temperature_2m,dew_point_2m,cloud_cover,precipitation,' +
    'wind_speed_10m,wind_direction_10m' +
    '&wind_speed_unit=ms&timezone=auto';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`open-meteo HTTP ${res.status}`);
    const json = await res.json();
    return parseOpenMeteoHourly(json, date) ?? { ...DEFAULT_WEATHER, source: 'default' };
  } catch {
    return { ...DEFAULT_WEATHER, source: 'default' };
  } finally {
    clearTimeout(timer);
  }
}