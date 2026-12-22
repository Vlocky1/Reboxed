// Which attack is the beat. All the beats of the track are laid on top of each other: what comes back at
// the same place on each of them stands out. A kick has several attacks (click, body, tail), a bass often
// answers half a beat later, and the loudest one is not always the beat: the choice between them was
// learnt on 1000 real tracks (weights.js).
import { quantile } from './attacks.js';
import { clearAttacks, weigh } from './tempo.js';
import { BEAT } from './weights.js';

const SLICES = 100;
/** From the middle of an attack, as measured here, to the place DJ software puts the beat (s). */
export const BEAT_LAG = 0.0;
const mod1 = (x) => x - Math.floor(x);

/** Where the lows play (their level over 2 s): the beats of the breaks would only blur the picture. */
function playing(low, rate) {
  const w = Math.round(rate); const n = low.length; const on = new Uint8Array(n); const lim = (0.35 * (quantile(low, 0.95) || 1)) ** 2;
  let s = 0; let any = 0;
  for (let k = 0; k < n; k++) {
    s += low[k] * low[k]; if (k >= 2 * w) s -= low[k - 2 * w] ** 2;
    if (k >= w && s / (2 * w) > lim) { on[k - w] = 1; any++; }
  }
  return any > 8 * rate ? on : on.fill(1);
}

/** A tempo that is not quite constant: how far (s) the beats around t are from the constant one. */
export function wander(path) {
  const l = path.filter((p) => p.w > 0.15);
  if (l.length < 3) return () => 0;
  let k = 0;
  return (t) => {
    if (t <= l[0].t) return l[0].x;
    if (t >= l[l.length - 1].t) return l[l.length - 1].x;
    if (l[k].t > t) k = 0;
    while (l[k + 1].t < t) k++;
    const a = l[k]; const b = l[k + 1];
    return Math.abs(b.x - a.x) > 0.03 ? (t - a.t < b.t - t ? a.x : b.x) : a.x + ((b.x - a.x) * (t - a.t)) / (b.t - a.t);
  };
}

/** Attacks and level of each band by place in the beat, over `slices` slices. */
function laid(curves, on, rate, T, off, slices) {
  const out = curves.map(() => new Float32Array(slices)); const c = new Float32Array(slices); const n = curves[0].length;
  // the drift is slow: read every 0.1 s
  const step = Math.max(1, Math.round(rate / 10));
  for (let a = 0; a < n; a += step) {
    const d = off((a + step / 2) / rate);
    for (let k = a; k < Math.min(n, a + step); k++) {
      if (!on[k]) continue;
      const b = Math.min(slices - 1, Math.floor(mod1(((k + 0.5) / rate - d) / T) * slices)); c[b]++;
      for (let q = 0; q < curves.length; q++) out[q][b] += curves[q][k];
    }
  }
  return out.map((o) => o.map((v, k) => v / Math.max(1, c[k])));
}

const round3 = (a) => a.map((_, k) => (a[(k + a.length - 1) % a.length] + 2 * a[k] + a[(k + 1) % a.length]) / 4);

/**
 * The attacks that come back on every beat, each a possible place for it, and what the sound says of it.
 * @param {ReturnType<import('./attacks.js').envelopes>} env @param {Float32Array[]} R attacks (rises) of its bands
 * @param {number} T length of a beat (s) @param {{t: number, x: number, w: number}[]} [path] from exactTempo
 * @returns {{at: number, x: Float32Array}[]} at: seconds after a multiple of T
 */
export function beatPlaces(env, R, T, path = []) {
  const { rate } = env; const E = [env.low, env.mid, env.high]; const off = wander(path); const on = playing(env.low, rate);
  const loud = E.map((e) => quantile(e, 0.95) || 1);
  const f = laid([...R, ...E], on, rate, T, off, SLICES);
  const att = f.slice(0, 3).map(round3); const lev = f.slice(3).map((l, b) => l.map((v) => v / loud[b]));
  const even = att.map((a) => { const m = Math.max(...a) + 1e-6; return a.map((v) => v / m); }); // each band against its own strongest
  const sum = round3(att[0].map((v, k) => v + att[1][k] + att[2][k])); const top = Math.max(...sum) || 1;
  const w = (k) => ((k % SLICES) + SLICES) % SLICES;
  const near = (a, k) => Math.max(a[w(k - 2)], a[w(k - 1)], a[w(k)], a[w(k + 1)], a[w(k + 2)]);
  const mean = (a, from, to) => { let s = 0; for (let k = from; k < to; k++) s += a[w(k)]; return s / (to - from); };
  let list = []; for (let k = 0; k < SLICES; k++) if (sum[k] >= sum[w(k - 1)] && sum[k] > sum[w(k + 1)] && sum[k] > 0.12 * top) list.push(k);
  list = list.sort((a, b) => sum[b] - sum[a]).slice(0, 8);
  // how many beats have a clear attack there, and where the sound comes back after a silence of its lows
  const hits = clearAttacks(R, rate).map((l) => { const c = new Float32Array(SLICES); for (const t of l) c[Math.min(SLICES - 1, Math.floor(mod1((t - off(t)) / T) * SLICES))]++; return { l, c }; });
  const beats = Math.max(1, on.reduce((a, v) => a + v, 0) / rate / T);
  const share = (c, k) => { const r = Math.max(1, Math.round((0.016 / T) * SLICES)); let s = 0; for (let q = -r; q <= r; q++) s += c[w(k + q)]; return Math.min(1.5, s / beats); };
  const back = []; { const l = hits[0].l; for (let k = 0; k < l.length; k++) if (k === 0 || l[k] - l[k - 1] > 2.6 * T) back.push(mod1((l[k] - off(l[k])) / T)); }
  const first = R.map((r, b) => { const t = hits[b].l[0]; return t === undefined ? -1 : mod1((t - off(t)) / T); });
  const by = (p, k) => { if (p < 0) return 0; const d = Math.abs(p - (k + 0.5) / SLICES); return Math.min(d, 1 - d) * T < 0.03 ? 1 : 0; };
  const fast = T < 0.42 ? 1 : 0;
  // the exact middle of an attack, on slices of 2 ms
  const N = Math.max(60, Math.round(T * 500)); const g = laid(R, on, rate, T, off, N); const c = round3(g[0].map((v, k) => v + g[1][k] + g[2][k]));
  const middle = (k) => {
    const z = Math.round(((k + 0.5) / SLICES) * N); const r = Math.ceil((1.6 / SLICES) * N); let m = z; for (let q = z - r; q <= z + r; q++) if (c[((q % N) + N) % N] > c[((m % N) + N) % N]) m = q;
    const v = c[((m % N) + N) % N]; let s = 0; let sw = 0; for (let q = m - 4; q <= m + 4; q++) { const y = c[((q % N) + N) % N]; if (y > 0.4 * v) { s += y * (q + 0.5); sw += y; } }
    return mod1((sw ? s / sw : m + 0.5) / N) * T;
  };
  return list.map((k) => {
    const x = [near(att[0], k), near(att[1], k), near(att[2], k), near(even[0], k), near(even[1], k), near(even[2], k), sum[k] / top];
    for (const l of lev) { const after = mean(l, k + 1, k + 12); x.push(after - mean(l, k - 11, k), mean(l, k + 1, k + 30) - mean(l, k - 29, k), after, mean(l, k - 5, k)); }
    x.push(near(att[0], k + 50), near(att[2], k + 50), near(even[0], k + 50), near(even[2], k + 50), near(even[1], k + 50));
    x.push(fast * mean(lev[0], k + 1, k + 25), fast * (mean(lev[0], k + 1, k + 12) - mean(lev[0], k - 11, k)), fast * near(even[2], k), fast * near(even[0], k));
    for (const { c: h } of hits) x.push(share(h, k), share(h, k) - share(h, k + 50));
    x.push(back.length ? back.reduce((a, p) => a + by(p, k), 0) / back.length : 0, by(first[0], k), by(first[2], k), hits[0].l.length && hits[0].l[0] > 1.5 * T ? by(first[0], k) : 0);
    return { at: middle(k), x: Float32Array.from(x) };
  });
}

/** @returns {{at: number, sure: number}} at: a beat (s, 0 … T) */
export function chooseBeat(places, T) {
  if (!places.length) return { at: 0, sure: 0 };
  const p = weigh(places.map((c) => c.x), BEAT); const k = p.indexOf(Math.max(...p));
  return { at: mod1((places[k].at + BEAT_LAG) / T) * T, sure: p[k] };
}
