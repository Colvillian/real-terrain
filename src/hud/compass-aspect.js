// src/hud/compass-aspect.js — pure compass-aspect math for the floating
// sun-aspect compass. No DOM, no window: the dial module (sun-compass.js)
// imports these helpers and paints their results into the SVG widget.

const DEG = Math.PI / 180;

// Standard 8-point compass aspects, clockwise from north.
export const ASPECTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

// 8-point aspect label for a clockwise-from-north azimuth (deg, any range).
export function aspectLabel(azimuthDeg) {
  const az = ((azimuthDeg % 360) + 360) % 360;
  return ASPECTS[Math.round(az / 45) % 8];
}

// Beam strength 0..1 from sun altitude: a gentle raking wash at the horizon,
// a bright full wash near noon. 0 below the horizon (night).
export function beamStrength(altitudeDeg) {
  if (altitudeDeg <= 0) return 0;
  return 0.45 + 0.4 * Math.min(1, altitudeDeg / 60);
}

// Cone half-angle (deg) at the beam's inner end: narrow raking wedge at
// dawn/dusk, fuller illumination near solar noon.
export function beamSpread(altitudeDeg) {
  return 24 + 16 * Math.min(1, Math.max(0, altitudeDeg) / 60);
}

// Beam inner reach (dial px): a low sun rakes deeper toward the hub, noon
// light pools shorter and wider.
export function beamReach(altitudeDeg) {
  return 12 - 5 * Math.min(1, Math.max(0, altitudeDeg) / 60);
}

// Warmth 0..1: 1 = deep amber (low sun), 0 = bright gold (high sun).
export function beamWarmth(altitudeDeg) {
  return 1 - Math.min(1, Math.max(0, altitudeDeg) / 45);
}

// Beam colour as an rgb() string: gold #ffd166 at warmth 0, amber at 1.
export function beamColor(warmth) {
  const lerp = (a, b) => Math.round(a + (b - a) * warmth);
  return `rgb(${lerp(255, 255)}, ${lerp(209, 141)}, ${lerp(102, 42)})`;
}

// Beam wedge path in dial-local coords, pointing up (north) from the sun
// rim radius r0 toward the hub. Half-angle w1 at the sun end, `spreadDeg`
// at the inner end, rounded inner cap. Pure string math.
export function beamPath(spreadDeg, reach, r0 = 42) {
  const w1 = 9;
  const p = (a, r) =>
    `${(r * Math.sin(a * DEG)).toFixed(2)} ${(-r * Math.cos(a * DEG)).toFixed(2)}`;
  return `M ${p(-w1, r0)} L ${p(w1, r0)} L ${p(spreadDeg, reach)} ` +
    `Q 0 ${-(reach - 3)} ${p(-spreadDeg, reach)} Z`;
}

// One-line readout under the dial: "SE 130° · 19°↑" by day, "Night" below
// the horizon.
export function readoutText(azimuthDeg, altitudeDeg) {
  if (altitudeDeg <= 0) return 'Night';
  const az = Math.round(((azimuthDeg % 360) + 360) % 360) % 360;
  return `${aspectLabel(az)} ${az}° · ${Math.round(altitudeDeg)}°↑`;
}
