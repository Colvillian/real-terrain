// src/core/saddle-bridge.js — merge ridge-skeleton chain endpoints across
// short saddle gaps. Sample the smoothed elevation along the straight bridge
// path; accept when the saddle stays within tolM of both endpoints and both
// chains head into the bridge (direction cosine >= cos). Closest pairs
// first; callers merge before length pruning so valid spurs survive.
// Pure math: no DOM, no MapLibre, no window.

export function bridgeSaddles(chains, field, width, height, cfg) {
  const px = (i) => i % width, py = (i) => (i - (i % width)) / width;
  const at = (ia, ib, k) => { const t = k / cfg.steps;
    return Math.round(py(ia) + t * (py(ib) - py(ia))) * width +
      Math.round(px(ia) + t * (px(ib) - px(ia))); };
  const ends = [];
  chains.forEach((c, ci) => { ends.push([ci, 0]); if (c.length > 1) ends.push([ci, c.length - 1]); });
  const pairs = [];
  for (let a = 0; a < ends.length; a++)
    for (let b = a + 1; b < ends.length; b++)
      if (ends[a][0] !== ends[b][0]) {
        const ia = chains[ends[a][0]][ends[a][1]], ib = chains[ends[b][0]][ends[b][1]];
        const d = Math.hypot(px(ia) - px(ib), py(ia) - py(ib));
        if (d >= 0.5 && d <= cfg.maxGap) pairs.push([d, a, b]);
      }
  pairs.sort((p, q) => p[0] - q[0]);
  const alive = chains.map(() => true);
  const used = chains.map(() => false); // each chain merges at most once
  for (const [, a, b] of pairs) {
    const [ca, ea] = ends[a], [cb, eb] = ends[b];
    if (!alive[ca] || !alive[cb] || used[ca] || used[cb]) continue;
    const A = chains[ca], B = chains[cb], ia = A[ea], ib = B[eb];
    let minE = Infinity;
    for (let k = 1; k < cfg.steps; k++) minE = Math.min(minE, field[at(ia, ib, k)]);
    if (minE < Math.min(field[ia], field[ib]) - cfg.tolM) continue;
    const ux = px(ib) - px(ia), uy = py(ib) - py(ia), uL = Math.hypot(ux, uy) || 1;
    const dot = (C, e, s) => { const nb = C[e === 0 ? 1 : C.length - 2];
      return ((px(C[e]) - px(nb)) * ux + (py(C[e]) - py(nb)) * uy) * s / uL; };
    if (dot(A, ea, 1) < cfg.cos || dot(B, eb, -1) < cfg.cos) continue;
    const mid = [];
    let last = ia;
    for (let k = 1; k < cfg.steps; k++) {
      const p = at(ia, ib, k);
      if (p !== last && p !== ib) { mid.push(p); last = p; }
    }
    chains[ca] = (ea === 0 ? A.slice().reverse() : A).concat(mid,
      eb === B.length - 1 ? B.slice().reverse() : B);
    alive[cb] = false; used[ca] = true; used[cb] = true;
  }
  return chains.filter((_, ci) => alive[ci]);
}