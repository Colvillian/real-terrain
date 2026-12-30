// src/hud/wash.js — ground-wash controls: the mutually exclusive Shadows/Heat
// pill pair, the shared opacity slider, and the Heat micro-legend. Flow is
// wired here too but stays a fully independent visibility toggle. Pure DOM
// glue: the app owns the layers state and re-renders through the callbacks.

export function wireWashControls(hud, layers, { onWash, onFlow, onOpacity }) {
  const setPill = (btn, on) => {
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  };
  const sync = () => {
    setPill(hud.shadows, layers.shadows);
    setPill(hud.heat, layers.heat);
    setPill(hud.flow, layers.flow);
    hud.opacityRow.hidden = !(layers.shadows || layers.heat);
    hud.heatLegend.hidden = !layers.heat;
  };
  hud.shadows.addEventListener('click', () => {
    layers.shadows = !layers.shadows;
    if (layers.shadows) layers.heat = false;
    sync();
    onWash();
  });
  hud.heat.addEventListener('click', () => {
    layers.heat = !layers.heat;
    if (layers.heat) layers.shadows = false;
    sync();
    onWash();
  });
  hud.flow.addEventListener('click', () => {
    layers.flow = !layers.flow;
    sync();
    onFlow(layers.flow);
  });
  // Opacity routes to whichever ground wash is active — 0..100% paint-only.
  hud.opacity.addEventListener('input', () => {
    hud.opacityLabel.textContent = `${hud.opacity.value}%`;
    onOpacity();
  });
  sync();
  return { sync };
}
