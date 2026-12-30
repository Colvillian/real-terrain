// src/hud/sun-compass.js — floating bearing-synced sun-aspect compass.
// Lives outside the collapsible HUD panel (bottom-right over the map) so it
// survives panel collapse. The N/E/S/W rose counter-rotates with the MapLibre
// camera bearing; the golden sun icon rides the ring at the sun's true
// azimuth and casts a gradient light beam inward across the dial face, its
// strength/colour/reach modulated by solar altitude. Below the horizon the
// icon swaps to a muted crescent moon with no beam. Clicking resets bearing
// to north. All aspect math lives in the pure compass-aspect.js module.

import {
  beamStrength, beamSpread, beamReach, beamWarmth, beamColor,
  beamPath, readoutText,
} from './compass-aspect.js';

export class SunCompass {
  constructor({ root, ring, sun, beam, stops, moon, readout, onResetNorth }) {
    this.root = root;
    this.ring = ring;
    this.sun = sun;
    this.beam = beam;
    this.stops = stops;      // [near, mid, far] gradient stops
    this.moon = moon;
    this.readout = readout;
    root.addEventListener('click', () => onResetNorth?.());
  }

  // Rose + sun counter-rotate with the camera so north stays true on screen.
  setBearing(bearingDeg) {
    this.ring.setAttribute('transform', `rotate(${(-bearingDeg).toFixed(1)})`);
  }

  setSun(azimuthDeg, altitudeDeg) {
    const night = altitudeDeg <= 0;
    this.root.classList.toggle('night', night);
    this.sun.setAttribute('transform', `rotate(${azimuthDeg.toFixed(1)})`);
    this.moon.style.display = night ? '' : 'none';
    this.beam.style.display = night ? 'none' : '';
    if (!night) {
      const strength = beamStrength(altitudeDeg);
      const colour = beamColor(beamWarmth(altitudeDeg));
      this.beam.setAttribute('d', beamPath(beamSpread(altitudeDeg), beamReach(altitudeDeg)));
      this.beam.style.opacity = strength.toFixed(2);
      this.stops[0].setAttribute('stop-color', colour);
      this.stops[1].setAttribute('stop-color', colour);
      this.stops[2].setAttribute('stop-color', colour);
    }
    this.readout.textContent = readoutText(azimuthDeg, altitudeDeg);
  }
}
