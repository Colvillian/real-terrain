// src/core/ridge-trace.js — trace one accumulation tier's ridge chains with a
// lateral-exclusion buffer. Headwaters are walked in DESCENDING accumulation
// order, so the strongest spine claims its neighborhood first; every accepted
// chain dilates its pixels into `claimed`, and any lower-accumulation parallel
// sibling that enters the buffer is skipped (or terminated mid-walk) instead of
// hatching 1–2 px beside the spine. An optional relief gate (field <= 0) drops
// headwaters: fine-convexity deficit (plus tpiBroad for the relief tier), so
// planar slopes and valley floors never light up a tier. Pure math, no DOM.

const NB8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];

// Walk every headwater of one tier, strongest first. Returns raw pixel-index
// chains (each >= 2 px). `claimed` (when given) is dilated in place by
// `dilateRad` around every traced chain, blocking later parallel siblings.
export function traceTierChains(acc, dir, width, height, th,
  tierOf, suppress, claimed, reliefGate, dilateRad) {
  const n = width * height;
  const active = new Uint8Array(n);
  for (let i = 0; i < n; i++)
    active[i] = acc[i] >= th && !(suppress && suppress[i]) ? 1 : 0;
  const heads = [];
  for (let s = 0; s < n; s++) {
    if (!active[s]) continue;
    const sx = s % width, sy = (s - sx) / width;
    let feeder = false;
    for (const [ox, oy] of NB8) {
      const px = sx + ox, py = sy + oy;
      if (px < 0 || px >= width || py < 0 || py >= height) continue;
      const j = py * width + px;
      if (active[j] && dir[j] === s) { feeder = true; break; }
    }
    if (!feeder) heads.push(s);
  }
  heads.sort((a, b) => acc[b] - acc[a]);
  const seen = new Uint8Array(n);
  const chains = [];
  for (const s of heads) {
    if ((claimed && claimed[s]) || (reliefGate && reliefGate[s] <= 0)) continue;
    const pts = [s];
    seen[s] = 1;
    for (;;) {
      const d = dir[pts[pts.length - 1]];
      if (d < 0) break; // peak/sink: the walk ends here
      if (tierOf && tierOf[d] > 0) { pts.push(d); break; } // snap to junction
      if (seen[d] || !active[d] || (claimed && claimed[d])) break;
      seen[d] = 1;
      pts.push(d);
    }
    if (pts.length < 2) continue;
    chains.push(pts);
    if (claimed && dilateRad > 0) {
      for (const p of pts) {
        const x = p % width, y = (p - (p % width)) / width;
        for (let dy = -dilateRad; dy <= dilateRad; dy++) {
          const py = y + dy;
          if (py < 0 || py >= height) continue;
          for (let dx = -dilateRad; dx <= dilateRad; dx++) {
            const px = x + dx;
            if (px >= 0 && px < width) claimed[py * width + px] = 1;
          }
        }
      }
    }
  }
  return chains;
}