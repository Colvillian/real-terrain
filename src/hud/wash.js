// src/hud/wash.js — ground-wash controls: the mutually exclusive Shadows/Heat
// pill pair, the shared opacity slider, the Heat micro-legend and the
// Flow/Aloft ribbon-colour legend. Flow and
// Zones are wired here too but stay fully independent visibility toggles;
// Zones shares the opacity slider with the ground washes. Pure DOM glue: the
// app owns the layers state and re-renders through the callbacks.

export function wireWashControls(hud, layers, { onWash, onFlow, onAloft, onEnv, onTherm, onZones, onRidges, onOpacity }) {
  const setPill = (btn, on) => {
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  };
  const sync = () => {
    setPill(hud.shadows, layers.shadows);
    setPill(hud.heat, layers.heat);
    setPill(hud.flow, layers.flow);
    setPill(hud.aloft, layers.aloft);
    setPill(hud.env, layers.env);
    setPill(hud.therm, layers.therm);
    setPill(hud.zones, layers.zones);
    setPill(hud.ridges, layers.ridges);
    hud.opacityRow.hidden = !(layers.shadows || layers.heat || layers.zones || layers.ridges);
    hud.heatLegend.hidden = !layers.heat;
    // Ribbon-colour legend rides with whichever particle layer is visible.
    hud.flowLegend.hidden = !(layers.flow || layers.aloft);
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
  hud.aloft.addEventListener('click', () => {
    layers.aloft = !layers.aloft;
    sync();
    onAloft(layers.aloft);
  });
  hud.env.addEventListener('click', () => {
    layers.env = !layers.env;
    sync();
    onEnv(layers.env);
  });
  hud.therm.addEventListener('click', () => {
    layers.therm = !layers.therm;
    sync();
    onTherm(layers.therm);
  });
  hud.zones.addEventListener('click', () => {
    layers.zones = !layers.zones;
    sync();
    onZones(layers.zones);
  });
  // Ridges is a fully independent visibility toggle; it only shares the
  // opacity slider (the row stays visible so the slider is reachable).
  hud.ridges.addEventListener('click', () => {
    layers.ridges = !layers.ridges;
    sync();
    onRidges(layers.ridges);
  });
  // Opacity routes to whichever ground wash is active — 0..100% paint-only.
  hud.opacity.addEventListener('input', () => {
    hud.opacityLabel.textContent = `${hud.opacity.value}%`;
    onOpacity();
  });
  sync();
  return { sync };
}
