// The tempo of a track, from how sharply each band rises (attacks.js), in three steps:
//   1. the spacings at which the attacks come back, up to 16 beats away (autocorrelation);
//   2. which of them is the beat, from what the kicks do at each one. The weights were learnt on 1000
//      real tracks of every kind and on plain drum patterns (weights.js): a rule of thumb takes a slow
//      rap for a fast hard track;
//   3. the exact tempo: passages of the track laid on top of each other, whose beats must fall together
//      from the first to the last.
import { fft } from './fft.js';
import { quantile, rises } from './attacks.js';
import { TEMPO } from './weights.js';

/** Tempos looked for (BPM) when no range is given. */
export const SLOWEST = 55; export const FASTEST = 262;
const LONGEST = 17.5; // seconds: 16 beats at 55 BPM
const KEPT = 14; // candidates
const mod1 = (x) => x - Math.floor(x);

/** Attacks of a band added 4 by 4 (8 ms), a little smoothed, around zero. */
function coarse(r) {
  const n = Math.floor(r.length / 4); const o = new Float32Array(n); const s = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = r[4 * i] + r[4 * i + 1] + r[4 * i + 2] + r[4 * i + 3];
  let mean = 0;
  for (let i = 1; i < n - 1; i++) { s[i] = 0.25 * o[i - 1] + 0.5 * o[i] + 0.25 * o[i + 1]; mean += s[i] / n; }
  for (let i = 0; i < n; i++) s[i] -= mean;
  return s;
}

/** How much two curves look like themselves `lag` steps later (1 = the same), for every lag up to `most`. */
function selfLikeness(a, b, most) {
  const len = a.length; let n = 1; while (n < len + most + 2) n *= 2;
  const re = new Float64Array(n); const im = new Float64Array(n);
  re.set(a); im.set(b);
  fft(re, im);
  // the spectra of both curves are in the one transform; their powers go back together the same way
  const pa = new Float64Array(n); const pb = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const m = (n - k) % n;
    const ar = (re[k] + re[m]) / 2; const ai = (im[k] - im[m]) / 2;
    const br = (im[k] + im[m]) / 2; const bi = (re[m] - re[k]) / 2;
    pa[k] = ar * ar + ai * ai; pb[k] = br * br + bi * bi;
  }
  fft(pa, pb);
  const out = [pa, pb].map((p) => {
    const l = new Float32Array(most + 2);
    if (p[0] > 0) for (let i = 0; i <= Math.min(most, len - 1); i++) l[i] = (p[i] / p[0]) * (len / (len - i));
    return l;
  });
  return out;
}

const AT = [0.5, 2 / 3, 0.75, 1, 4 / 3, 1.5, 2, 3, 4, 6, 8, 12, 16];
const LEVELS = [60, 76, 96, 120, 140, 160, 180, 205, 235].map(Math.log2);
const ZONES = [75, 110, 150, 200].map(Math.log2);
const PACE = [-1.5, -1, -0.5, 0, 0.5, 1];
const bell = (x, c, w) => Math.exp(-0.5 * ((x - c) / w) ** 2);

/**
 * Attacks as the tempo needs them: against the 36 ms before. A held chord or a very low bass wavers in
 * loudness (every 24 ms for three notes), and against 12 ms only it seemed to attack all the time.
 */
export const clearRises = (env) => [env.low, env.mid, env.high].map((e) => rises(e, { back: 18 }));

/** The three bands as one curve: what the exact tempo is read on. */
export const asOne = ([low, mid, high]) => low.map((v, k) => 0.35 * v + 0.25 * mid[k] + 0.4 * high[k]);

/** The clear attacks of each band (s): local peaks at least 70 ms apart, against the strongest ones. */
export function clearAttacks(R, rate) {
  const gap = Math.round(0.07 * rate);
  return R.map((r) => {
    const at = []; const v = [];
    for (let i = 1; i < r.length - 1; i++) {
      if (!(r[i] > 0.4 && r[i] >= r[i - 1] && r[i] > r[i + 1])) continue;
      const l = at.length - 1;
      if (l >= 0 && i - at[l] < gap) { if (r[i] > v[l]) { at[l] = i; v[l] = r[i]; } } else { at.push(i); v.push(r[i]); }
    }
    const loud = quantile(Float32Array.from(v), 0.75) || 1;
    return at.filter((_, k) => v[k] > 0.45 * loud).map((i) => i / rate);
  });
}

/** Kicks per second where a band plays: the middle and the high side of its 4-second windows. */
function pace(times, dur) {
  const c = new Float32Array(Math.ceil(dur / 4) + 1);
  for (const t of times) c[Math.floor(t / 4)] += 0.25;
  const on = c.filter((v) => v >= 0.5);
  return [quantile(on, 0.5), quantile(on, 0.85)];
}

/**
 * What the clear attacks say of a beat of T seconds: per band, the share of the beats with one, how many
 * fall half way and on the thirds, whether every other beat differs, whether the 4 beats of the bar do.
 * Window after window of whole bars, each with its own place of the beat: a break does not matter.
 */
function clues(times, dur, T) {
  const W = 8 * T * Math.max(1, Math.round(1 / T)); const beats = Math.round(W / T);
  const tol = Math.min(0.03, 0.1 * T); const BINS = 60;
  const hit = [0, 0, 0]; const half = [0, 0, 0]; const third = [0, 0, 0]; const alt = [0, 0, 0]; const bar = [0, 0, 0];
  const from = [0, 0, 0]; let seen = 0;
  for (let w = 0; w + W <= dur; w += W) {
    const x = times.map((l, b) => {
      let k = from[b]; while (k < l.length && l[k] < w) k++;
      from[b] = k; const o = [];
      for (; k < l.length && l[k] < w + W; k++) o.push(l[k] - w);
      return o;
    });
    if (x[0].length + x[2].length < 6) continue;
    seen++;
    const fold = new Float32Array(BINS);
    for (const [b, g] of [[0, 1], [1, 0.4], [2, 0.6]]) for (const v of x[b]) {
      const p = Math.floor(mod1(v / T) * BINS);
      for (let q = -2; q <= 2; q++) fold[(p + q + BINS) % BINS] += g * (3 - Math.abs(q));
    }
    let top = 0; for (let k = 0; k < BINS; k++) if (fold[k] > fold[top]) top = k;
    const phase = ((top + 0.5) / BINS) * T;
    for (let b = 0; b < 3; b++) {
      const on = new Uint8Array(beats); let h = 0; let t3 = 0;
      for (const v of x[b]) {
        const u = (v - phase) / T; const k = Math.round(u); const y = mod1(u);
        if (Math.abs(u - k) * T < tol) on[((k % beats) + beats) % beats] = 1;
        if (Math.abs(y - 0.5) * T < tol) h++;
        if (Math.min(Math.abs(y - 1 / 3), Math.abs(y - 2 / 3)) * T < tol) t3++;
      }
      let hits = 0; const two = [0, 0]; const four = [0, 0, 0, 0];
      for (let k = 0; k < beats; k++) if (on[k]) { hits++; two[k % 2]++; four[k % 4]++; }
      hit[b] += hits / beats; half[b] += h / beats; third[b] += t3 / beats;
      alt[b] += Math.abs(two[0] - two[1]) / Math.max(1, hits);
      bar[b] += (Math.max(...four) - Math.min(...four)) / Math.max(1, hits);
    }
  }
  const mean = (l) => l.map((v) => v / Math.max(1, seen));
  return { hit: mean(hit), half: mean(half), third: mean(third), alt: mean(alt), bar: mean(bar) };
}

/**
 * The tempos a track could have, and what the sound says of each one.
 * @param {Float32Array[]} R attacks of the low, mid and high bands (clearRises)
 * @param {number} rate their steps per second
 * @returns {{T: number, x: Float32Array}[]} T: length of a beat (s), x: the values weighed by the choice
 */
export function tempoCandidates(R, rate) {
  const r = rate / 4; const dur = R[0].length / rate;
  const s = R.map(coarse); const most = Math.min(s[0].length - 1, Math.ceil(LONGEST * r));
  if (most < r * 4) return [];
  const [low, high] = selfLikeness(s[0], s[2], most); const [mid] = selfLikeness(s[1], new Float32Array(s[1].length), most);
  const all = low.map((v, i) => 0.35 * v + 0.25 * mid[i] + 0.4 * high[i]);
  const read = (l, t) => { const x = t * r; const i = Math.floor(x); return i + 1 >= l.length ? 0 : l[i] + (x - i) * (l[i + 1] - l[i]); };
  const grid = [];
  for (let T = 60 / FASTEST; T < 60 / SLOWEST; T *= 1.0015) grid.push([T, read(all, T) + read(all, 2 * T) + read(all, 4 * T) + read(all, 8 * T) + read(all, 16 * T)]);
  const tops = grid.filter((g, k) => k && k < grid.length - 1 && g[1] >= grid[k - 1][1] && g[1] > grid[k + 1][1]).sort((a, b) => b[1] - a[1]);
  const pick = [];
  for (const p of tops) { if (pick.length >= KEPT) break; if (!pick.some((q) => Math.abs(q[0] / p[0] - 1) < 0.012)) pick.push(p); }
  const times = clearAttacks(R, rate); const [kick, , hat] = times.map((l) => pace(l, dur));
  return pick.map(([T, score]) => {
    const b = Math.log2(60 / T); const c = clues(times, dur, T); const x = [];
    for (const [l, n] of [[all, 13], [low, 13], [high, 7]]) {
      const m = Math.max(1e-3, read(l, T), read(l, 2 * T), read(l, 4 * T), read(l, 8 * T));
      for (let k = 0; k < n; k++) x.push(read(l, AT[k] * T) / m);
    }
    for (const l of LEVELS) x.push(bell(b, l, 0.16));
    x.push(...c.hit, ...c.half, ...c.third, ...c.alt, ...c.bar);
    for (const v of [kick[0], kick[1], hat[0]]) for (const p of PACE) x.push(bell(Math.log2(Math.max(0.05, v) * T), p, 0.3));
    const z = ZONES.map((v) => bell(b, v, 0.3));
    for (const v of [c.hit[0], c.half[0], c.alt[0], c.hit[2]]) for (const q of z) x.push(q * v);
    x.push(score / 3);
    // one attack on every beat and none between them: that is the beat, whatever else is there or not
    const plain = (k) => (c.hit[k] > 0.75 && c.half[k] < 0.15 && c.third[k] < 0.15 && c.alt[k] < 0.12 ? 1 : 0);
    x.push(plain(0), kick[0] ? 0 : Math.max(plain(1), plain(2)));
    return { T, x: Float32Array.from(x) };
  });
}

/**
 * Share of the belief each choice gets (0..1, they add up to 1), from its values.
 * @param {ArrayLike<number>[]} list the values of each choice
 * @param {ArrayLike<number>} w one weight for each value; and for a small network, behind them, the weights
 *   of each of its neurons, their thresholds, and what each neuron counts for
 */
export function weigh(list, w) {
  const n = list[0].length; const neurons = (w.length - n) / (n + 2); const ends = n + neurons * n;
  const sum1 = (x, at) => { let v = 0; for (let k = 0; k < n; k++) v += w[at + k] * x[k]; return v; };
  const s = list.map((x) => {
    let v = sum1(x, 0);
    for (let q = 0; q < neurons; q++) v += w[ends + neurons + q] * Math.tanh(sum1(x, n + q * n) + w[ends + q]);
    return v;
  });
  const top = Math.max(...s); const e = s.map((v) => Math.exp(v - top)); const sum = e.reduce((a, b) => a + b, 0);
  return e.map((v) => v / sum);
}

/** How many times faster (2, 4) or slower (½, ¼) a tempo is counted to be inside a range; null: it cannot be. */
export function timesInto(bpm, { min, max }) {
  let k = 1; while (bpm * k < min * 0.999) k *= 2; while (bpm * k > max * 1.001) k /= 2;
  return bpm * k >= min * 0.999 ? k : null;
}

/**
 * The tempo of the beat among the candidates.
 * @param {{min: number, max: number}|null} range BPM the DJ counts in (twice as fast, half as fast…); null: as heard
 * @returns {{T: number, times: number, sure: number}|null} T: the beat as heard (s); times: how many times
 *   faster it is counted in the range; sure: 0..1
 */
export function chooseTempo(cands, range = null) {
  if (!cands.length) return null;
  const p = weigh(cands.map((c) => c.x), TEMPO); const top = p.indexOf(Math.max(...p));
  if (!range) return { T: cands[top].T, times: 1, sure: p[top] };
  // the same pulse counted twice as fast or twice as slow is one answer here: their shares add up
  const l = cands.map((c, i) => { const times = timesInto(60 / c.T, range); return { T: c.T, times, U: c.T / (times ?? 1), p: p[i] }; }).filter((c) => c.times);
  let best = null;
  for (const c of l) {
    const sure = l.reduce((s, d) => s + (Math.abs(d.U / c.U - 1) < 0.012 ? d.p : 0), 0);
    if (!best || sure > best.sure + 1e-9 || (sure > best.sure - 1e-9 && c.p > best.p)) best = { ...c, sure };
  }
  return best ? { T: best.T, times: best.times, sure: Math.min(1, best.sure) } : { T: cands[top].T, times: 1, sure: 0 };
}

const BINS = 128;

/** Passages of whole bars (about 8 s, every 4 s) laid on a beat of T: each one's attacks, by place in the beat. */
function passages(on, rate, T) {
  const beats = 4 * Math.max(1, Math.round(2 / T)); const W = Math.round(beats * T * rate); const hop = W >> 1; const out = [];
  for (let a = 0; a + W <= on.length; a += hop) {
    const f = new Float32Array(BINS); let sum = 0;
    for (let i = a; i < a + W; i++) {
      const v = on[i]; if (v <= 0) continue;
      const x = mod1((i + 0.5) / rate / T) * BINS; const k = Math.floor(x); const u = x - k;
      f[k % BINS] += v * (1 - u); f[(k + 1) % BINS] += v * u; sum += v;
    }
    if (sum <= 0) continue;
    const s = new Float32Array(BINS); let m = 0;
    for (let k = 0; k < BINS; k++) { s[k] = f[(k + BINS - 1) % BINS] + 2 * f[k] + f[(k + 1) % BINS]; m += s[k] / BINS; }
    let e = 0; for (let k = 0; k < BINS; k++) { s[k] -= m; e += s[k] * s[k]; }
    e = Math.sqrt(e) || 1; for (let k = 0; k < BINS; k++) s[k] /= e;
    out.push({ t: (a + W / 2) / rate, f: s, w: sum });
  }
  // a quiet passage says less than a loud one
  const loud = quantile(Float32Array.from(out, (p) => p.w), 0.8) || 1;
  for (const p of out) p.w = Math.min(1, p.w / loud);
  return out;
}

/** The change of T (relative, within ±span) that lays every passage on the same beat best. */
function together(list, T, span, step) {
  const mid = list[list.length >> 1].t; const near = list.filter((p) => Math.abs(p.t - mid) < 240); // a long mix: its middle
  let best = 0; let top = -1; const g = new Float32Array(BINS);
  for (let e = -span; e <= span + 1e-9; e += step) {
    g.fill(0);
    for (const { t, f, w } of near) {
      // with beats of T (1 + e), those of this passage have moved by this much since the start
      const n = t / T; const by = mod1(n - n / (1 + e)) * BINS; const k = Math.floor(by); const u = (by - k) * w; const v = w - u;
      for (let i = 0; i < BINS; i++) g[i] += f[(i + k) % BINS] * v + f[(i + k + 1) % BINS] * u;
    }
    let v = 0; for (let i = 0; i < BINS; i++) v += g[i] * g[i];
    if (v > top) { top = v; best = e; }
  }
  return best;
}

/** How far (beats, -¼ … ¼) a passage falls from the common shape, and how alike they are (0..1). */
function apart(f, shape, size) {
  const at = (q) => { let v = 0; for (let i = 0; i < BINS; i++) v += shape[i] * f[(i + q + BINS) % BINS]; return v; };
  const m = BINS >> 2; let top = 0; let v = -Infinity; const c = [];
  for (let q = -m - 1; q <= m + 1; q++) { const y = at(q); c.push(y); if (y > v && Math.abs(q) <= m) { v = y; top = q; } }
  const k = top + m + 1; const d = c[k - 1] - 2 * c[k] + c[k + 1];
  return { x: (top + (d < 0 ? (0.5 * (c[k - 1] - c[k + 1])) / d : 0)) / BINS, like: Math.max(0, v / size) };
}

/**
 * The exact length of a beat, near T (±1.2 %).
 * @param {Float32Array} on attacks of the three bands together, `rate` steps per second
 * @returns {{T: number, steady: number, path: {t: number, x: number, w: number}[]}} steady: share of the
 *   track that a constant tempo follows (within 20 ms); path: how far (s) each passage falls from it
 */
export function exactTempo(on, rate, T) {
  let list = passages(on, rate, T);
  if (list.length < 3) return { T, steady: 1, path: [] };
  T *= 1 + together(list, T, 0.012, 0.0001);
  list = passages(on, rate, T);
  T *= 1 + together(list, T, 0.00016, 0.000003);
  list = passages(on, rate, T);
  const g = new Float32Array(BINS); for (const p of list) for (let k = 0; k < BINS; k++) g[k] += p.w * p.f[k];
  const size = Math.sqrt(g.reduce((a, v) => a + v * v, 0)) || 1;
  const path = list.map((p) => { const { x, like } = apart(p.f, g, size); return { t: p.t, x: x * T, w: like * like * p.w }; });
  // a straight line through the passages, that the odd ones do not pull
  let a = 0; let b = 0;
  for (let turnNo = 0; turnNo < 12; turnNo++) {
    let sw = 0; let st = 0; let sx = 0; let stt = 0; let stx = 0;
    for (const p of path) {
      const r = (p.x - a - b * p.t) / 0.012; const w = p.w * (turnNo ? 1 / (1 + r * r) : 1);
      sw += w; st += w * p.t; sx += w * p.x; stt += w * p.t * p.t; stx += w * p.t * p.x;
    }
    const den = sw * stt - st * st; if (!(den > 1e-9)) break;
    b = (sw * stx - st * sx) / den; a = (sx - b * st) / sw;
  }
  // a beat lasts T, and each passage falls b seconds later per second: the true beat is that much longer
  const exact = T * (1 + b);
  let good = 0; let sum = 0;
  for (const p of path) { const left = p.x - a - b * p.t; if (Math.abs(left) < 0.02) good += p.w; sum += p.w; p.x = left; }
  return { T: exact, steady: sum ? good / sum : 1, path };
}
