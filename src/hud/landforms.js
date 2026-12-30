// src/hud/landforms.js — landform overlay mode buttons + legend swatches.
// Extracted from app.js to keep it small; pure DOM wiring.

const LEGENDS = {
  composite: [
    ['Ridge', 'rgb(255,190,60)'],
    ['Draw', 'rgb(64,214,224)'],
    ['Bench', 'rgb(56,232,130)'],
    ['Saddle', 'rgb(255,84,220)'],
  ],
  'slope-band': [
    ['15–45% band', 'linear-gradient(90deg, rgb(255,196,80), rgb(80,220,140))'],
  ],
  aspect: [
    ['N', 'rgb(70,130,230)'],
    ['E', 'rgb(255,190,70)'],
    ['S', 'rgb(235,90,50)'],
    ['W', 'rgb(170,90,220)'],
  ],
};

export function wireLandformControls({ row, legendRow, legend, modes }, onMode) {
  let mode = 'composite';
  const renderLegend = () => {
    legend.innerHTML = LEGENDS[mode]
      .map(([label, color]) =>
        `<span><span class="sw" style="background:${color}"></span>${label}</span>`)
      .join('');
  };
  for (const btn of modes.querySelectorAll('button')) {
    btn.addEventListener('click', () => {
      mode = btn.dataset.mode;
      for (const b of modes.querySelectorAll('button')) {
        b.classList.toggle('on', b === btn);
      }
      renderLegend();
      onMode(mode);
    });
  }
  renderLegend();
  return {
    getMode: () => mode,
    setVisible(visible) {
      row.hidden = !visible;
      legendRow.hidden = !visible;
    },
  };
}
