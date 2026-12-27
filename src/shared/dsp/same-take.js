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
  let best = -1; let coarse = 0;
  for (let lag = -RANGE * HOP; lag <= RANGE * HOP; lag++) {
    const from = Math.max(0, -lag); const to = Math.min(ea.length, eb.length - lag);
    if (to - from < ea.length * 0.5) continue;
    let ab = 0; let aa = 0; let bb = 0;
    for (let i = from; i < to; i++) { const u = ea[i]; const v = eb[i + lag]; ab += u * v; aa += u * u; bb += v * v; }
    const s = aa && bb ? ab / Math.sqrt(aa * bb) : 0;
    if (s > best) { best = s; coarse = lag; }
  }
  // the new file holds the whole track (a few seconds of silence less at the end do not matter)
  const from = Math.max(0, -coarse / HOP); const to = Math.min(a.length / rate, b.length / rate - coarse / HOP);
  if (from > 3 || to < (a.length / rate) * 0.95) return { ...no, score: best };
  const len = 2 * rate; const reach = Math.round(0.03 * rate); const mid = Math.round((coarse * rate) / HOP);
  const found = [];
  for (let w = 0; w < WINDOWS; w++) {
    const at = Math.round((from + ((to - from - 3) * (w + 0.5)) / WINDOWS) * rate);
    let e = 0; for (let i = at; i < at + len; i += 8) e += a[i] * a[i];
    if (e / (len / 8) < 1e-6) continue; // silence says nothing
    let lag = 0; let r = 0;
    for (let d = -reach; d <= reach; d++) { const s = alike(a, b, at, len, mid + d, 2); if (s > r) { r = s; lag = mid + d; } }
    found.push({ r, lag });
  }
  if (found.length < 5) return { ...no, score: best };
  const middle = found.map((f) => f.lag).sort((x, y) => x - y)[found.length >> 1];
  const good = found.filter((f) => f.r >= 0.6 && Math.abs(f.lag - middle) <= rate * 0.004);
  const score = good.length / found.length;
  return { same: score >= 0.75, shift: middle / rate, score };
}
