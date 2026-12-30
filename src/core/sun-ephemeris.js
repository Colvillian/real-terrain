// src/core/sun-ephemeris.js — NOAA-grade solar position. Pure math only:
// no DOM, no MapLibre, no window. Node-testable.
//
// Conventions (strict):
//   - Compass azimuth: 0° = North, 90° = East, 180° = South, 270° = West.
//   - Unit vector toward the sun:
//       east  = cos(alt) * sin(az)
//       north = cos(alt) * cos(az)
//       up    = sin(alt)
//   - `date` is an absolute instant (JS Date); longitude is degrees East
//     (negative for West). No timezone needed: the hour angle is derived
//     from UTC minutes + equation of time + 4 min/degree of longitude.

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const MS_PER_DAY = 86400000;

function julianDay(date) {
  return date.getTime() / MS_PER_DAY + 2440587.5;
}

// NOAA solar position equations (ESRL "Solar Calculations" spreadsheet).
// Returns { altitudeDeg, azimuthDeg } for the instant `date` at (lat, lon).
export function sunPosition(date, latDeg, lonDeg) {
  const jd = julianDay(date);
  const t = (jd - 2451545.0) / 36525.0; // Julian centuries since J2000.0

  // Geometric mean longitude and mean anomaly of the Sun (degrees).
  const l0 = (280.46646 + 36000.76983 * t + 0.0003032 * t * t) % 360;
  const m = (357.52911 + 35999.05029 * t - 0.0001537 * t * t) % 360;
  const mRad = m * DEG;
  const l0Rad = l0 * DEG;

  // Eccentricity of Earth's orbit and equation of center.
  const e = 0.016708634 - 0.000042037 * t - 0.0000001267 * t * t;
  const c =
    Math.sin(mRad) * (1.914602 - 0.004817 * t - 0.000014 * t * t) +
    Math.sin(2 * mRad) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * mRad) * 0.000289;

  // True and apparent longitude of the Sun.
  const trueLong = l0 + c;
  const omega = 125.04 - 1934.136 * t;
  const appLong = trueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG);

  // Mean and corrected obliquity of the ecliptic.
  const eps0 =
    23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * DEG);

  // Solar declination.
  const sinDec = Math.sin(eps * DEG) * Math.sin(appLong * DEG);
  const dec = Math.asin(sinDec) * RAD;

  // Equation of time (minutes of time).
  const y = Math.tan((eps / 2) * DEG) ** 2;
  const eot =
    4 *
    RAD *
    (y * Math.sin(2 * l0Rad) -
      2 * e * Math.sin(mRad) +
      4 * e * y * Math.sin(mRad) * Math.cos(2 * l0Rad) -
      0.5 * y * y * Math.sin(4 * l0Rad) -
      1.25 * e * e * Math.sin(2 * mRad));

  // Hour angle: local solar time (minutes since local solar midnight)
  // = UTC minutes + equation of time + 4 minutes per degree of longitude.
  const utcMin =
    date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  const lstMin = utcMin + eot + 4 * lonDeg;
  let ha = (lstMin - 720) / 4; // degrees; 0 at local solar noon
  if (ha > 180) ha -= 360;
  if (ha < -180) ha += 360;

  // Zenith angle and geometric altitude.
  const latRad = latDeg * DEG;
  const decRad = dec * DEG;
  const haRad = ha * DEG;
  const cosZen =
    Math.sin(latRad) * Math.sin(decRad) +
    Math.cos(latRad) * Math.cos(decRad) * Math.cos(haRad);
  const zen = Math.acos(Math.min(1, Math.max(-1, cosZen))) * RAD;
  let alt = 90 - zen;

  // Atmospheric refraction correction (NOAA), applied to the apparent altitude.
  if (zen < 85) {
    const te = Math.tan(zen * DEG);
    alt +=
      te *
      (0.000296704 +
        te * (-0.0000000822 + te * 0.000000242)) *
      RAD;
  }

  // Compass azimuth from true solar time: 0° = North, clockwise through East.
  const cosAz =
    (Math.sin(decRad) - Math.sin(alt * DEG) * Math.sin(latRad)) /
    (Math.cos(alt * DEG) * Math.cos(latRad));
  let az = Math.acos(Math.min(1, Math.max(-1, cosAz))) * RAD;
  if (ha > 0) az = 360 - az; // afternoon: sun west of the meridian
  if (az >= 360) az -= 360;

  const altitudeRad = alt * DEG;
  const azimuthRad = az * DEG;
  const cosAlt = Math.cos(altitudeRad);
  return {
    altitudeRad,
    azimuthRad,
    altitudeDeg: alt,
    azimuthDeg: az,
    vector: [
      cosAlt * Math.sin(azimuthRad), // east
      cosAlt * Math.cos(azimuthRad), // north
      Math.sin(altitudeRad),         // up
    ],
  };
}