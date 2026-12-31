// src/viewports/proj3.js — shared true-3D world->screen projection for the
// suspended layers (aloft streamers, thermal plumes). Every point is a real
// world coordinate (lon, lat, z metres ASL) pushed through MapLibre's live 3D
// camera matrix, so the canopy floats above the terrain and parallaxes under
// pitch. Projection (verified vs map.project): x = (lon+180)/360, y = mercator
// lat, z = alt / (2*pi*R*cos(lat)); clip = mercatorMatrix*[x,y,z,1]/w; screen
// y flips. MapLibre-specific, so it lives here and nowhere in core/plugins.

const CIRC = 2 * Math.PI * 6371008.8; // MapLibre's MercatorCoordinate z reference

// World (lon, lat, z metres ASL) -> screen pixels in a width×height viewport.
// z is absolute (metres ASL). MapLibre's mercatorMatrix is referenced to the
// camera's own terrain height (transform.elevation), so the z passed in must
// be made RELATIVE to it first; feeding absolute z double-counts the camera
// elevation and floats every suspended layer ~1 km above the rock.
export function project3(map, width, height, lon, lat, z, out) {
  const cx = (lon + 180) / 360;
  const cy = (180 - 180 / Math.PI * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))) / 360;
  const cz = (z - map.transform.elevation) / (CIRC * Math.cos(lat * Math.PI / 180));
  const m = map.transform.mercatorMatrix;
  const ax = m[0] * cx + m[4] * cy + m[8] * cz + m[12];
  const ay = m[1] * cx + m[5] * cy + m[9] * cz + m[13];
  const aw = m[3] * cx + m[7] * cy + m[11] * cz + m[15];
  out[0] = (ax / aw * 0.5 + 0.5) * width;
  out[1] = (0.5 - ay / aw * 0.5) * height;
}