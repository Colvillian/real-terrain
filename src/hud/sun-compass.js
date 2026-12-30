// src/hud/sun-compass.js — bearing-synced Sun & Compass dial (HUD layer).
// Pure DOM module: the N/E/S/W ring counter-rotates with the MapLibre camera
// bearing, the amber orb + arrow point at the true sun azimuth (where the
// sunlight comes FROM across the ridges), the orb grows with sun elevation,
// and the dial dims to a muted moon state when altitudeDeg <= 0. Clicking
// the dial resets the camera to true north.

export class SunCompass {
  constructor({ svg, ring, arrow, orb, azLabel, elLabel, onResetNorth }) {
    this.svg = svg;
    this.ring = ring;
    this.arrow = arrow;
    this.orb = orb;
    this.azLabel = azLabel;
    this.elLabel = elLabel;
    svg.addEventListener('click', () => onResetNorth?.());
  }

  setBearing(bearingDeg) {
    this.ring.setAttribute('transform', `rotate(${(-bearingDeg).toFixed(1)})`);
  }

  setSun(azimuthDeg, altitudeDeg) {
    this.arrow.setAttribute('transform', `rotate(${azimuthDeg.toFixed(1)})`);
    this.azLabel.textContent = `${Math.round(azimuthDeg)}°`;
    const night = altitudeDeg <= 0;
    this.svg.classList.toggle('night', night);
    // Orb radius tracks elevation: a low sun reads as a small pip, high noon
    // as a full disc; below the horizon the pip disappears (moon state).
    this.orb.setAttribute('r', night ? '0' : (3 + Math.min(1, altitudeDeg / 60) * 4).toFixed(1));
    this.elLabel.textContent = night ? 'below horizon' : `${Math.round(altitudeDeg)}° up`;
  }
}