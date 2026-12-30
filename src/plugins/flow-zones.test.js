// Tests for the flow-zones overlay: output contract, transparent dead calm,
// amber-magenta glow on opposed flow, crisp cyan-white separation seam,
// determinism, and vectorField reuse (the plugin never re-solves the wind).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTerrainPatch } from '../core/terrain.js';
import { flowZonesPlugin } from './flow-zones.js';
import { computeFlowDiagnostics } from '../core/flow-diagnostics.js';

const W = 32, H = 32;
const patch = makeTerrainPatch({
  bounds: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
  width: W, height: H, metersPerPixel: 10,
  elevation: new Float32Array(W * H).fill(400),
});

function makeField(fill) {
  const n = W * H;
  const vx = new Float32Array(n), vy = new Float32Array(n);
  const thermVx = new Float32Array(n), thermVy = new Float32Array(n);
  const synVx = new Float32Array(n), synVy = new Float32Array(n);
  const speed = new Float32Array(n);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const [tvx, tvy, svx, svy] = fill(x, y);
      thermVx[i] = tvx; thermVy[i] = tvy; synVx[i] = svx; synVy[i] = svy;
      vx[i] = tvx + svx; vy[i] = tvy + svy;
      speed[i] = Math.hypot(vx[i], vy[i]);
    }
  }
  return {
    width: W, height: H, metersPerPixel: 10,
    vx, vy, speed, thermVx, thermVy, synVx, synVy,
    thermalDrive: new Float32Array(n),
  };
}

const px = (rgba, x, y) => {
  const j = (y * W + x) * 4;
  return [rgba[j], rgba[j + 1], rgba[j + 2], rgba[j + 3]];
};

test('output contract: id, RGBA buffer, diagnostics; requires vectorField', () => {
  const field = makeField(() => [0, 0, 0, 0]);
  const out = flowZonesPlugin(patch, { vectorField: field });
  assert.equal(out.id, 'flow-zones');
  assert.ok(out.overlayRGBA instanceof Uint8ClampedArray);
  assert.equal(out.overlayRGBA.length, W * H * 4);
  for (const k of ['clash', 'shear', 'turbulence', 'convergence', 'separation']) {
    assert.ok(out.diagnostics[k] instanceof Float32Array, k);
    assert.equal(out.diagnostics[k].length, W * H, k);
  }
  assert.throws(() => flowZonesPlugin(patch, {}), /vectorField/);
});

test('dead calm renders fully transparent', () => {
  const out = flowZonesPlugin(patch, { vectorField: makeField(() => [0, 0, 0, 0]) });
  for (let i = 3; i < out.overlayRGBA.length; i += 4) {
    assert.equal(out.overlayRGBA[i], 0, `alpha @${i}`);
  }
});

test('opposed streams glow amber-magenta above the deadband', () => {
  // Uniform opposed 2 m/s streams: turbulence 0.65 — above the 0.48 deadband,
  // so a faint magenta-family glow appears, well under the 100 peak alpha.
  const out = flowZonesPlugin(patch, { vectorField: makeField(() => [2, 0, -2, 0]) });
  const [r, g, b, a] = px(out.overlayRGBA, 16, 16);
  assert.ok(a > 5 && a < 60, `faint glow alpha ${a}`);
  assert.ok(r > 150, `glow stays in the amber-magenta family, r=${r}`);
  assert.ok(b > 80, `magenta side rises, b=${b}`);
  assert.ok(g < r, 'magenta keeps red dominant over green');
  // Moderate clash (turbulence 0.42) sits inside the deadband: fully clear.
  const moderate = flowZonesPlugin(patch, { vectorField: makeField(() => [1, 0, -1, 0]) });
  assert.equal(px(moderate.overlayRGBA, 16, 16)[3], 0, 'deadband transparent');
  // Weak flow inside the deadband stays transparent.
  const weak = flowZonesPlugin(patch, { vectorField: makeField(() => [0.2, 0, -0.2, 0]) });
  assert.equal(px(weak.overlayRGBA, 16, 16)[3], 0, 'deadband transparent');
  // Clash + sharp shear seam in one pocket: turbulence saturates, glow near peak.
  const strong = flowZonesPlugin(patch, { vectorField: makeField(
    (x) => (x < W / 2 ? [2, x < W / 4 ? 0 : 3, -2, 0] : [0, 0, 0, 0]),
  ) });
  assert.ok(px(strong.overlayRGBA, 8, 16)[3] > 60, 'strong pocket glows near peak');
});

test('separation seam reads crisp cyan-white over the glow', () => {
  // Flow away from the vertical seam: separation saturates along it.
  const out = flowZonesPlugin(patch, { vectorField: makeField(
    (x) => [x < W / 2 ? -1.5 : 1.5, 0, 0, 0],
  ) });
  const [r, g, b, a] = px(out.overlayRGBA, 15, 16);
  assert.ok(a > 120, `seam alpha ${a}`);
  assert.ok(g > 140 && b > 150, `cyan-white seam, g=${g} b=${b}`);
  // Far from the seam, with no turbulence either, the pixel stays clear.
  const [r2, g2, b2, a2] = px(out.overlayRGBA, 2, 2);
  assert.ok(a2 < 40, `off-seam alpha ${a2}`);
});

test('deterministic and reuses the supplied field without re-solving', () => {
  const field = makeField((x, y) => (x < W / 2 ? [1.5, 0, -1.5, 0] : [0, 0, 0, 0]));
  const vxBefore = Float32Array.from(field.vx);
  const a = flowZonesPlugin(patch, { vectorField: field });
  const b = flowZonesPlugin(patch, { vectorField: field });
  assert.deepEqual(a.overlayRGBA, b.overlayRGBA);
  assert.deepEqual(field.vx, vxBefore, 'vectorField untouched');
  const direct = computeFlowDiagnostics(field);
  assert.deepEqual(a.diagnostics.turbulence, direct.turbulence);
  assert.deepEqual(a.diagnostics.separation, direct.separation);
});