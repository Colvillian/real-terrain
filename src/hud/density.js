// src/hud/density.js — Flow density slider: 0.5×–2.0× of the particle
// baseline with a live readout. Pure DOM glue; the app scales the active
// particle count through the callback.

export function wireDensity(hud, { onChange }) {
  const apply = () => {
    const d = Number(hud.density.value);
    hud.densityLabel.textContent = `${d.toFixed(1)}×`;
    onChange(d);
  };
  hud.density.addEventListener('input', apply);
  apply(); // align the pool with the initial slider value
  return { apply };
}
