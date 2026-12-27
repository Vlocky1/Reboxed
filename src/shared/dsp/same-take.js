// Is a new file the same recording as the one it replaces, and how much later does its sound start?
// Everything a DJ set by hand (cues, grid, phrases) is moved by that time. Another edit, a sped-up
// or a live version does not follow the old sound from start to end: refused.

const HOP = 100;        // envelope steps per second
const RANGE = 20;       // s: silence or an intro logo added before the music
const WINDOWS = 9;

/** Rises of the level, 100 per second, centred on zero. */
function rises(x, rate) {
  const n = Math.floor((x.length / rate) * HOP); const e = new Float32Array(n); let before = 0; let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * rate) / HOP); const z = Math.floor(((i + 1) * rate) / HOP); let p = 0;
    for (let k = a; k < z; k++) p += x[k] * x[k];
    const l = Math.log10(1e-6 + p / (z - a));
    e[i] = i ? Math.max(0, l - before) : 0; before = l; sum += e[i];
  }
  for (let i = 0; i < n; i++) e[i] -= sum / n;
  return e;
}

/** How alike a[from..from+len] and b (lag samples later) are, 0..1 (a sound turned upside down is the same). */
function alike(a, b, from, len, lag, step = 1) {
  let ab = 0; let aa = 0; let bb = 0;
  for (let i = from; i < from + len; i += step) { const u = a[i]; const v = b[i + lag] ?? 0; ab += u * v; aa += u * u; bb += v * v; }
  return aa && bb ? Math.abs(ab) / Math.sqrt(aa * bb) : 0;
}

/**
 * @param {Float32Array} a the sound now @param {Float32Array} b the new file's, same rate (11 kHz is plenty)
 * @returns {{same: boolean, shift: number, score: number}} shift: seconds to add to a time in a
 */
export function sameTake(a, b, rate) {
  const no = { same: false, shift: 0, score: 0 };
  if (a.length < rate * 20 || b.length < rate * 20) return no;
  const ea = rises(a, rate); const eb = rises(b, rate);
  const by = []; // how well the two follow each other, by lag
  for (let lag = -RANGE * HOP; lag <= RANGE * HOP; lag++) {
    const from = Math.max(0, -lag); const to = Math.min(ea.length, eb.length - lag);
    if (to - from < ea.length * 0.5) continue;
    let ab = 0; let aa = 0; let bb = 0;
    for (let i = from; i < to; i++) { const u = ea[i]; const v = eb[i + lag]; ab += u * v; aa += u * u; bb += v * v; }
    by.push({ lag, s: aa && bb ? ab / Math.sqrt(aa * bb) : 0 });
  }
  const top = by.reduce((m, x) => Math.max(m, x.s), 0);
  // a steady beat follows itself one beat later as well: every such lag is a candidate, the sound itself decides
  const peaks = by.filter((x, i) => x.s > 0 && x.s >= top * 0.6 && x.s >= (by[i - 1]?.s ?? -1) && x.s > (by[i + 1]?.s ?? -1));
  const len = 2 * rate; const reach = Math.round(0.03 * rate);
  const span = (lag) => ({ from: Math.max(0, -lag / HOP), to: Math.min(a.length / rate, b.length / rate - lag / HOP) });
  /** Best match of one window of a around a lag. */
  const match = (lag, at, step) => {
    const mid = Math.round((lag * rate) / HOP); const start = Math.round(at * rate); let best = { r: 0, lag: mid };
    for (let d = -reach; d <= reach; d++) { const r = alike(a, b, start, len, mid + d, step); if (r > best.r) best = { r, lag: mid + d }; }
    return best;
  };
  for (const p of peaks) { const { from, to } = span(p.lag); p.first = [0.3, 0.62].reduce((v, f) => v + match(p.lag, from + (to - from - 3) * f, 5).r, p.s); }
  peaks.sort((x, y) => y.first - x.first);
  let best = no;
  for (const { lag } of peaks.slice(0, 4)) {
    // the new file holds the whole track (a few seconds of silence less at the end do not matter)
    const { from, to } = span(lag);
    if (from > 3 || to < (a.length / rate) * 0.95) continue;
    const found = [];
    for (let w = 0; w < WINDOWS; w++) {
      const at = from + ((to - from - 3) * (w + 0.5)) / WINDOWS; const start = Math.round(at * rate);
      let e = 0; for (let i = start; i < start + len; i += 8) e += a[i] * a[i];
      if (e / (len / 8) >= 1e-6) found.push(match(lag, at, 2)); // silence says nothing
    }
    if (found.length < 5) continue;
    const middle = found.map((f) => f.lag).sort((x, y) => x - y)[found.length >> 1];
    const good = found.filter((f) => f.r >= 0.6 && Math.abs(f.lag - middle) <= rate * 0.004);
    const score = good.length / found.length; const sum = good.reduce((v, f) => v + f.r, 0) / found.length;
    if (sum > (best.sum ?? 0)) best = { same: score >= 0.75, shift: middle / rate, score, sum };
  }
  const { same, shift, score } = best;
  return { same, shift, score };
}
