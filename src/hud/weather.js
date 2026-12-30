// src/hud/weather.js — Weather & Wind drawer: sliders, presets, live fetch.
// Owns the SI-state <-> UI sync and the drawer toggle. The app keeps the
// weather object; this module mutates it and re-renders via schedule().

import { fetchWeatherForPatch } from '../data/weather-loader.js';

export const MPH = 0.44704; // 1 mph in m/s
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

const PRESETS = {
  clear: { cloudCover: 0.05, precipMmHr: 0 },
  broken: { cloudCover: 0.5, precipMmHr: 0 },
  overcast: { cloudCover: 1, precipMmHr: 0 },
  fog: { cloudCover: 0.1, precipMmHr: 0, tempC: 12, dewpointC: 10.5, windSpeedMs: 2.0 },
  rain: { cloudCover: 0.9, precipMmHr: 5 },
};

export function wireWeather(hud, weather, { patch, getDate, schedule }) {
  const compassLabel = (deg) =>
    `${Math.round(deg)}° ${COMPASS[Math.round(deg / 45) % 8]}`;

  function sync() {
    hud.wind.value = Math.round(weather.windSpeedMs / MPH);
    hud.windLabel.textContent = `${hud.wind.value} mph`;
    hud.windFrom.value = weather.windFromDeg;
    hud.windFromLabel.textContent = compassLabel(weather.windFromDeg);
    hud.clouds.value = Math.round(weather.cloudCover * 100);
    hud.cloudsLabel.textContent = `${hud.clouds.value}%`;
    hud.rain.value = weather.precipMmHr;
    hud.rainLabel.textContent = weather.precipMmHr.toFixed(1);
    hud.wxBadge.textContent = weather.source;
  }

  async function fetchLive() {
    hud.wxBadge.textContent = 'loading…';
    try {
      const w = await fetchWeatherForPatch(patch, getDate());
      for (const k of ['windSpeedMs', 'windFromDeg', 'cloudCover', 'precipMmHr', 'tempC', 'dewpointC']) {
        weather[k] = w[k];
      }
      weather.source = w.source;
      sync();
      schedule();
    } catch (err) {
      // Keep the last known state; sync() restores the badge from source.
      console.warn('Live weather fetch failed, keeping current state:', err);
      sync();
    }
  }

  for (const el of [hud.wind, hud.windFrom, hud.clouds, hud.rain]) {
    el.addEventListener('input', () => {
      weather.windSpeedMs = Number(hud.wind.value) * MPH;
      weather.windFromDeg = Number(hud.windFrom.value);
      weather.cloudCover = Number(hud.clouds.value) / 100;
      weather.precipMmHr = Number(hud.rain.value);
      sync();
      schedule();
    });
  }

  for (const btn of hud.wxPresets.querySelectorAll('button')) {
    btn.addEventListener('click', () => {
      if (btn.dataset.preset === 'live') { fetchLive(); return; }
      Object.assign(weather, PRESETS[btn.dataset.preset]);
      sync();
      schedule();
    });
  }

  hud.wxToggle.addEventListener('click', () => {
    const open = hud.wx.hidden;
    hud.wx.hidden = !open;
    hud.wxToggle.textContent = `${open ? '▾' : '▸'} Weather & Wind`;
    hud.wxToggle.setAttribute('aria-expanded', String(open));
  });

  sync();
  return { sync };
}