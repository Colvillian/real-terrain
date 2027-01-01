// src/hud/shade-boost.js — live cycle control for the ?shadeBoost knob.
// Clicking the pill steps the boost 1× → 2× → 3× → 4× → 1× (a URL-seeded
// value like 2.5× jumps to the next whole step) and reports the new value;
// the app re-solves the wind field and re-tints the ribbons without reload.

const STEPS = [1, 2, 3, 4];

export function wireShadeBoost(hud, { initial, onChange }) {
  let current = initial;
  const sync = () => {
    const on = current > 1;
    hud.shadeBoost.textContent = `${current}×`;
    hud.shadeBoost.title = `Shade-flow boost ${current}× — click to cycle 1× → 4×`;
    hud.shadeBoost.classList.toggle('on', on);
    hud.shadeBoost.setAttribute('aria-pressed', String(on));
  };
  hud.shadeBoost.addEventListener('click', () => {
    const next = STEPS.find((s) => s > current);
    current = next === undefined ? STEPS[0] : next;
    sync();
    onChange(current);
  });
  sync();
  return { get value() { return current; } };
}