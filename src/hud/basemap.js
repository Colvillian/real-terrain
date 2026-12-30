// src/hud/basemap.js — segmented basemap selector. Pure DOM wiring; the
// viewport does the actual layer toggling via viewport.setBasemap(id).

export function wireBasemapControls(container, onSelect) {
  const buttons = Array.from(container.querySelectorAll('button'));
  const setActive = (id) => {
    for (const b of buttons) b.classList.toggle('on', b.dataset.basemap === id);
  };
  for (const btn of buttons) {
    btn.addEventListener('click', () => {
      setActive(btn.dataset.basemap);
      onSelect(btn.dataset.basemap);
    });
  }
  return { setActive };
}
