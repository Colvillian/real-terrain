// src/viewports/flow-ribbons.test.js — shadeBoost ribbon-lift contracts:
// knob off is bit-identical, knob on lifts negative-drive cyan toward the
// white-hot part core, positive drive is untouched, sub-1 clamps to off.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ribbonRgb, setShadeBoost } from './flow-ribbons.js';

test('shadeBoost off is bit-identical; on lifts negative-drive cyan only', () => {
  setShadeBoost(1);
  const offNeg = ribbonRgb(-0.3);
  const offPos = ribbonRgb(0.5);
  setShadeBoost(3);
  const onNeg = ribbonRgb(-0.3);
  const onPos = ribbonRgb(0.5);
  setShadeBoost(1);
  assert.deepEqual(ribbonRgb(-0.3), offNeg, 'knob off restores the baseline colour');
  assert.ok(onNeg[0] > offNeg[0] && onNeg[2] > offNeg[2],
    `negative drive lifted toward white-hot cyan: ${offNeg} -> ${onNeg}`);
  assert.deepEqual(onPos, offPos, 'positive (anabatic) drive untouched');
  setShadeBoost(0.5);
  assert.deepEqual(ribbonRgb(-0.3), offNeg, 'sub-1 clamps to off');
});