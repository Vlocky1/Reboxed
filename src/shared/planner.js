// PLANNER: prepare a set ahead of time. Tracks are placed on a map (sound map, tempo × energy or
// key wheel), a plan is a list of tracks with an energy curve, transitions are rated (key, tempo,
// energy) and the next track is suggested from the library. Pure functions, no DOM.
import { compatibleKeys } from './keys.js';
import { featureSimilarity, FEATURE_DIM } from './dsp/features.js';

/** Target energy shapes for a plan: energy 1..10 at position p in 0..1 (null: no target). */
export const CURVES = {
  free: null,
  warmup: (p) => 3 + 4 * p,
  peak: (p) => (p < 0.6 ? 4 + 5.5 * (p / 0.6) : 9.5 - 3.5 * ((p - 0.6) / 0.4)),
  wave: (p) => 6 + 2.5 * Math.sin(p * Math.PI * 4 - Math.PI / 2),
  closing: (p) => 8 - 5 * p,
};
export const CURVE_IDS = Object.keys(CURVES);

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Raw energy of a track from its audio fingerprint and tempo (null when not analysed). */
export function rawEnergy(t) {
  const f = t?.features;
  if (!f || f.length !== FEATURE_DIM) return null;
  const bpm = t.bpm > 0 ? clamp((t.bpm - 80) / 70, 0, 1) : 0.5;
  // attacks per beat, loudness, brightness, high end, tempo
  return 0.35 * f[16] + 0.25 * f[13] + 0.15 * f[12] + 0.1 * f[15] + 0.15 * bpm;
}

/**
 * Energy 1..10 of each track, ranked within the tracks given (so a calm library still spreads
 * from 1 to 10). Tracks without analysis are left out.
 * @returns {Map<string, number>}
 */
export function energyScale(tracks) {
  const raw = tracks.map((t) => [t.id, rawEnergy(t)]).filter(([, e]) => e != null).sort((a, b) => a[1] - b[1]);
  const out = new Map();
  const n = raw.length;
  raw.forEach(([id], i) => out.set(id, n > 1 ? 1 + Math.round((9 * i) / (n - 1)) : 5));
  return out;
}

/** Harmonic relation of two Camelot keys: 'same' | 'good' (±1, relative) | 'boost' (+2) | 'clash' | null (unknown). */
export function keyRelation(a, b) {
  if (!a || !b) return null;
  if (a === b) return 'same';
  if (compatibleKeys(a).includes(b)) return 'good';
  const ma = /^(\d{1,2})([AB])$/.exec(a); const mb = /^(\d{1,2})([AB])$/.exec(b);
  if (ma && mb && ma[2] === mb[2] && ((Number(ma[1]) + 1) % 12) + 1 === Number(mb[1])) return 'boost';
  return 'clash';
}

/** Tempo gap in % between two tracks, allowing double / half time. */
export function bpmGap(a, b) {
  if (!(a > 0 && b > 0)) return null;
  const r = Math.log2(b / a);
  const off = r - Math.round(r);
  return Math.abs(2 ** off - 1) * 100;
}

/**
 * How well track b follows track a.
 * @returns {{score: number, key: string|null, bpm: number|null, energy: number|null}} score 0..1
 */
export function transition(a, b, energy = new Map()) {
  const key = keyRelation(a.key, b.key);
  const bpm = bpmGap(a.bpm, b.bpm);
  const ea = energy.get(a.id); const eb = energy.get(b.id);
  const de = ea != null && eb != null ? eb - ea : null;
  const keyS = { same: 1, good: 0.9, boost: 0.7, clash: 0.15 }[key] ?? 0.5;
  const bpmS = bpm == null ? 0.5 : bpm <= 2 ? 1 : bpm <= 6 ? 1 - (bpm - 2) / 8 : Math.max(0, 0.5 - (bpm - 6) / 12);
  const enS = de == null ? 0.6 : Math.max(0, 1 - Math.max(0, Math.abs(de) - 1) / 4);
  const sound = a.features && b.features ? featureSimilarity(a.features, b.features) : 0.5;
  return { score: 0.3 * keyS + 0.3 * bpmS + 0.2 * enS + 0.2 * sound, key, bpm, energy: de };
}

/** Target energy at a position of the plan (null: no target). */
export function targetAt(curve, index, count) {
  const f = CURVES[curve];
  return f ? clamp(f(count > 1 ? index / (count - 1) : 0), 1, 10) : null;
}

/**
 * "Next" suggestions: tracks that follow the plan, the last tracks weighing the most
 * (last 60 %, the one before 25 %, the one before that 15 %), nudged towards the target curve.
 * @param {object[]} plan tracks in order
 * @param {object[]} pool candidates
 * @param {{energy?: Map, curve?: string, size?: number, limit?: number}} opts size: planned length
 * @returns {{track: object, score: number, why: object}[]}
 */
export function suggestNext(plan, pool, { energy = new Map(), curve = 'free', size = 0, limit = 30 } = {}) {
  if (!plan.length) return suggestMatching(plan, pool, { energy, limit });
  const inPlan = new Set(plan.map((t) => t.id));
  const tail = plan.slice(-3).reverse();
  const w = [0.6, 0.25, 0.15].slice(0, tail.length);
  const wSum = w.reduce((a, b) => a + b, 0);
  const target = targetAt(curve, plan.length, Math.max(size, plan.length + 1));
  return pool.filter((t) => !inPlan.has(t.id)).map((t) => {
    let s = 0;
    tail.forEach((p, i) => { s += w[i] * transition(p, t, energy).score; });
    s /= wSum;
    const e = energy.get(t.id);
    if (target != null && e != null) s -= 0.06 * Math.max(0, Math.abs(e - target) - 0.5);
    return { track: t, score: s, why: transition(plan.at(-1), t, energy) };
  }).sort((a, b) => b.score - a.score).slice(0, limit);
}

/** "Matching" suggestions: tracks that fit the plan as a whole, order left aside. */
export function suggestMatching(plan, pool, { energy = new Map(), limit = 30 } = {}) {
  const inPlan = new Set(plan.map((t) => t.id));
  const withF = plan.filter((t) => t.features?.length === FEATURE_DIM);
  const centroid = withF.length ? Array.from({ length: FEATURE_DIM }, (_, i) => withF.reduce((a, t) => a + t.features[i], 0) / withF.length) : null;
  const bpms = plan.map((t) => t.bpm).filter((b) => b > 0).sort((a, b) => a - b);
  const midBpm = bpms.length ? bpms[Math.floor(bpms.length / 2)] : 0;
  const keys = new Set(plan.flatMap((t) => (t.key ? compatibleKeys(t.key) : [])));
  return pool.filter((t) => !inPlan.has(t.id)).map((t) => {
    const sound = centroid && t.features ? featureSimilarity(centroid, t.features) : 0.4;
    const gap = midBpm ? bpmGap(midBpm, t.bpm) : null;
    const bpmS = gap == null ? 0.5 : Math.max(0, 1 - gap / 8);
    const keyS = !keys.size || !t.key ? 0.5 : keys.has(t.key) ? 1 : 0.3;
    return { track: t, score: 0.45 * sound + 0.3 * bpmS + 0.25 * keyS, why: plan.length ? transition(plan.at(-1), t, energy) : null };
  }).sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * Order the plan for smooth transitions that follow the target curve. The first track stays first;
 * then each step takes the best next track (greedy), then a pass of swaps keeps any improvement.
 */
export function magicSort(plan, { energy = new Map(), curve = 'free' } = {}) {
  if (plan.length < 3) return [...plan];
  const n = plan.length;
  const fit = (t, i) => {
    const target = targetAt(curve, i, n);
    const e = energy.get(t.id);
    return target == null || e == null ? 0 : -0.08 * Math.abs(e - target);
  };
  const rest = plan.slice(1);
  const out = [plan[0]];
  while (rest.length) {
    let best = 0; let bestS = -Infinity;
    rest.forEach((t, k) => {
      const s = transition(out.at(-1), t, energy).score + fit(t, out.length);
      if (s > bestS) { bestS = s; best = k; }
    });
    out.push(rest.splice(best, 1)[0]);
  }
  const total = (list) => list.reduce((a, t, i) => a + fit(t, i) + (i ? transition(list[i - 1], t, energy).score : 0), 0);
  let cur = total(out);
  // (n³ per pass: long plans keep the greedy order)
  for (let pass = 0; pass < (n <= 80 ? 2 : 0); pass++) {
    for (let i = 1; i < n - 1; i++) {
      for (let j = i + 1; j < n; j++) {
        [out[i], out[j]] = [out[j], out[i]];
        const s = total(out);
        if (s > cur + 1e-9) cur = s; else [out[i], out[j]] = [out[j], out[i]];
      }
    }
  }
  return out;
}

/** Numbers shown above a plan. */
export function planStats(plan, energy = new Map()) {
  const bpms = plan.map((t) => t.bpm).filter((b) => b > 0);
  const ens = plan.map((t) => energy.get(t.id)).filter((e) => e != null);
  const artists = new Set(plan.map((t) => (t.artist ?? '').trim().toLowerCase()).filter(Boolean));
  const seconds = plan.reduce((a, t) => a + (t.duration || 0), 0);
  const trans = plan.slice(1).map((t, i) => transition(plan[i], t, energy));
  return {
    tracks: plan.length,
    artists: artists.size,
    seconds,
    // played in a mix, each track overlaps the next: about 70 % of its length is heard alone
    mixSeconds: Math.round(seconds * 0.7),
    bpm: bpms.length ? [Math.min(...bpms), Math.max(...bpms)] : null,
    energy: ens.length ? [Math.min(...ens), Math.max(...ens)] : null,
    clashes: trans.filter((x) => x.key === 'clash' || (x.bpm != null && x.bpm > 6)).length,
  };
}

// ---- map ---------------------------------------------------------------------------------------

/** Camelot number (1..12) and letter of a key. */
function camelot(key) {
  const m = /^(\d{1,2})([AB])$/.exec(key ?? '');
  return m ? { n: Number(m[1]), minor: m[2] === 'A' } : null;
}

/** A stable small offset per track (0..1) so tracks with the same values do not sit on one point. */
function jitter(id, salt = 0) {
  let x = 2166136261 ^ salt;
  for (let i = 0; i < id.length; i++) x = Math.imul(x ^ id.charCodeAt(i), 16777619);
  return ((x >>> 0) % 10000) / 10000;
}

/** Two main directions of a set of vectors (power iteration on the covariance, deterministic). */
function principal2(rows) {
  const d = rows[0].length;
  const cov = Array.from({ length: d }, () => new Float64Array(d));
  for (const r of rows) for (let i = 0; i < d; i++) for (let j = i; j < d; j++) cov[i][j] += r[i] * r[j];
  for (let i = 0; i < d; i++) for (let j = 0; j < i; j++) cov[i][j] = cov[j][i];
  const mul = (v) => cov.map((row) => row.reduce((a, c, j) => a + c * v[j], 0));
  const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
  const vecs = [];
  for (let k = 0; k < 2; k++) {
    let v = norm(Array.from({ length: d }, (_, i) => 1 + ((i * (k + 3)) % 5) / 7));
    for (let it = 0; it < 60; it++) {
      for (const u of vecs) { const p = v.reduce((a, x, i) => a + x * u[i], 0); v = v.map((x, i) => x - p * u[i]); }
      v = norm(mul(v));
    }
    vecs.push(v);
  }
  return vecs;
}

/**
 * Place tracks on the map, x and y in 0..1.
 *  - 'sound': tracks that sound alike sit close (fingerprint + tempo + energy, 2 main directions)
 *  - 'tempo': x = BPM, y = energy
 *  - 'key':   the Camelot wheel (minor inside, major outside), the angle is the key, energy moves
 *             a track towards the outer edge of its ring
 * Tracks that cannot be placed (no analysis, no key…) are left out.
 * @returns {Map<string, {x: number, y: number}>}
 */
export function mapPositions(tracks, mode = 'sound', energy = energyScale(tracks)) {
  const out = new Map();
  if (mode === 'tempo') {
    const placed = tracks.filter((t) => t.bpm > 0 && energy.has(t.id));
    if (!placed.length) return out;
    const lo = Math.min(...placed.map((t) => t.bpm)); const hi = Math.max(...placed.map((t) => t.bpm));
    const span = Math.max(4, hi - lo);
    for (const t of placed) {
      out.set(t.id, { x: 0.04 + 0.92 * ((t.bpm - lo) / span), y: 0.96 - 0.92 * ((energy.get(t.id) - 1 + (jitter(t.id) - 0.5) * 0.8) / 9) });
    }
    return out;
  }
  if (mode === 'key') {
    for (const t of tracks) {
      const c = camelot(t.key);
      if (!c) continue;
      const e = energy.get(t.id) ?? 5;
      const angle = ((c.n - 1) / 12) * Math.PI * 2 - Math.PI / 2 + (jitter(t.id) - 0.5) * 0.4;
      const r = (c.minor ? 0.13 : 0.3) + ((e - 1) / 9) * 0.15 + (jitter(t.id, 7) - 0.5) * 0.02;
      out.set(t.id, { x: 0.5 + r * Math.cos(angle), y: 0.5 + r * Math.sin(angle) });
    }
    return out;
  }
  // sound map
  const placed = tracks.filter((t) => t.features?.length === FEATURE_DIM);
  if (!placed.length) return out;
  const rows = placed.map((t) => [
    ...t.features.slice(0, 12).map((v) => v * 0.6),
    ...t.features.slice(12).map((v) => v * 1.4),
    t.bpm > 0 ? clamp((t.bpm - 80) / 70, 0, 1) * 2 : 1,
    ((energy.get(t.id) ?? 5) / 10) * 1.5,
  ]);
  const d = rows[0].length;
  const mean = Array.from({ length: d }, (_, i) => rows.reduce((a, r) => a + r[i], 0) / rows.length);
  const centred = rows.map((r) => r.map((v, i) => v - mean[i]));
  if (placed.length < 3) {
    placed.forEach((t, i) => out.set(t.id, { x: 0.3 + 0.4 * i, y: 0.5 }));
    return out;
  }
  const [u, v] = principal2(centred);
  const pts = centred.map((r) => [r.reduce((a, x, i) => a + x * u[i], 0), r.reduce((a, x, i) => a + x * v[i], 0)]);
  // spread by rank-blended scale so a few far tracks do not squeeze the rest into a corner
  const scaleAxis = (k) => {
    const vals = pts.map((p) => p[k]);
    const sorted = [...vals].sort((a, b) => a - b);
    const lo = sorted[Math.floor(sorted.length * 0.02)]; const hi = sorted[Math.ceil(sorted.length * 0.98) - 1];
    const span = hi - lo || 1;
    return vals.map((x) => 0.04 + 0.92 * clamp((x - lo) / span, 0, 1));
  };
  const xs = scaleAxis(0); const ys = scaleAxis(1);
  placed.forEach((t, i) => out.set(t.id, { x: xs[i] + (jitter(t.id) - 0.5) * 0.008, y: ys[i] + (jitter(t.id, 3) - 0.5) * 0.008 }));
  return out;
}

/** Colour of a Camelot key: one hue per wheel number, minor darker than major. */
export function keyColor(key) {
  const c = camelot(key);
  if (!c) return '#6b6b70';
  return `hsl(${Math.round(((c.n - 1) * 30 + 160) % 360)} ${c.minor ? 70 : 80}% ${c.minor ? 52 : 66}%)`;
}

/** Colour of an energy 1..10: blue (calm) to red (intense). */
export function energyColor(e) {
  if (e == null) return '#6b6b70';
  return `hsl(${Math.round(220 - ((clamp(e, 1, 10) - 1) / 9) * 220)} 80% 56%)`;
}

/** Track ids inside a rectangle of the map (map coordinates). */
export function inZone(positions, x0, y0, x1, y1) {
  const [ax, bx] = x0 < x1 ? [x0, x1] : [x1, x0];
  const [ay, by] = y0 < y1 ? [y0, y1] : [y1, y0];
  const ids = [];
  for (const [id, p] of positions) if (p.x >= ax && p.x <= bx && p.y >= ay && p.y <= by) ids.push(id);
  return ids;
}

// ---- links between tracks on the free board (plan.links = [{a, b, note}]) ----------------------

const samePair = (l, a, b) => (l.a === a && l.b === b) || (l.a === b && l.b === a);

/** Links with a→b added (none to itself, none twice whatever the direction). */
export function addPairLink(links, a, b, note = '') {
  if (!a || !b || a === b || (links ?? []).some((l) => samePair(l, a, b))) return links ?? [];
  return [...(links ?? []), { a, b, note }];
}

export function removePairLink(links, a, b) { return (links ?? []).filter((l) => !samePair(l, a, b)); }

export function setPairNote(links, a, b, note) { return (links ?? []).map((l) => (samePair(l, a, b) ? { ...l, note } : l)); }

/** Links whose two tracks are still on the board. */
export function prunePairLinks(links, has) { return (links ?? []).filter((l) => has(l.a) && has(l.b)); }

// ---- danceability ------------------------------------------------------------------------------

/**
 * Danceability 0..100 from the audio fingerprint and the tempo (null when not analysed): a tempo
 * in the dance range, a steady pulse (1 to 2 attacks a beat), a present low end, an even level.
 */
export function danceability(t) {
  const f = t?.features;
  if (!f || f.length !== FEATURE_DIM) return null;
  let tempo = 0.5;
  if (t.bpm > 0) {
    let b = t.bpm;
    if (b < 85) b *= 2; // half time counts as its double
    tempo = b > 150 ? 0.7 : Math.exp(-(((b - 124) / 24) ** 2));
  }
  const pulse = clamp(1 - Math.abs(f[16] - 0.4) / 0.4, 0, 1);
  const low = clamp(f[14] / 0.5, 0, 1);
  const steady = clamp(1 - f[17], 0, 1);
  const loud = clamp(f[13], 0, 1);
  return Math.round(100 * (0.3 * tempo + 0.25 * pulse + 0.25 * low + 0.15 * steady + 0.05 * loud));
}

/** Colour of a danceability value (cold to warm). */
export function danceColor(d) {
  if (d == null) return '#555';
  const p = clamp(d / 100, 0, 1);
  return `hsl(${Math.round(200 - 160 * p)}, 75%, 55%)`;
}

// ---- chains of linked tracks (free board) -----------------------------------------------------

/**
 * Every track linked to this one, directly or through others, in playing order: from one end of
 * the chain (preferably where a link starts) along the links; branches follow at the end.
 */
export function linkChain(links, id) {
  const adj = new Map();
  const starts = new Set();
  for (const l of links ?? []) {
    if (!adj.has(l.a)) adj.set(l.a, []);
    if (!adj.has(l.b)) adj.set(l.b, []);
    adj.get(l.a).push(l.b); adj.get(l.b).push(l.a);
    starts.add(l.a);
  }
  if (!adj.has(id)) return [id];
  // the whole group
  const group = new Set([id]); const todo = [id];
  while (todo.length) for (const n of adj.get(todo.pop())) if (!group.has(n)) { group.add(n); todo.push(n); }
  const ends = [...group].filter((n) => adj.get(n).length === 1);
  const first = ends.find((n) => starts.has(n)) ?? ends[0] ?? id;
  const out = []; const seen = new Set();
  const walk = (n) => {
    seen.add(n); out.push(n);
    for (const m of adj.get(n)) if (!seen.has(m)) walk(m);
  };
  walk(first);
  return out;
}

// ---- grid filters ------------------------------------------------------------------------------

/**
 * Tracks within the ranges: danceability [lo, hi] (0..100), energy [lo, hi] (1..10), BPM [lo, hi]
 * (double / half time counts), keys (Camelot, empty = all). A range left wide open keeps the
 * tracks without that value.
 */
export function gridFilter(tracks, { dance = [0, 100], energy = [1, 10], bpm = [0, 999], keys = [] } = {}, energyMap = new Map()) {
  const keySet = new Set(keys);
  const open = (r, a, b) => r[0] <= a && r[1] >= b;
  return tracks.filter((t) => {
    const d = danceability(t);
    if (!open(dance, 0, 100) && (d == null || d < dance[0] || d > dance[1])) return false;
    const e = energyMap.get(t.id);
    if (!open(energy, 1, 10) && (e == null || e < energy[0] || e > energy[1])) return false;
    if (!open(bpm, 0, 999)) {
      const b = t.bpm;
      if (!(b > 0)) return false;
      const fits = [b, b * 2, b / 2].some((x) => x >= bpm[0] && x <= bpm[1]);
      if (!fits) return false;
    }
    if (keySet.size && !keySet.has(t.key)) return false;
    return true;
  });
}
