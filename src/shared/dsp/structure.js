// The first beat of the bar and the phrases of a track, both read from its table of beats (beatmap.js).
//   - at each beat, how much the sound changes there (levels, attacks, harmony, colour, over 4 to 32
//     beats) says how likely a phrase line is;
//   - the first beat of the bar is the one of the four on which the bars repeat, the harmony moves, the
//     music starts and the phrase lines fall;
//   - the phrases are the best cut of the whole track: likely lines, and usual lengths (8 bars, 4, 16…).
// The weights were learnt on 1000 real tracks (weights.js).
import { ATTACK, CHROMA, COLOUR, DIM } from './beatmap.js';
import { weigh } from './tempo.js';
import { BAR, CLUB, CLUB_BIAS, FIRST_COST, LENGTH_COST, LINE, LINE_BIAS, NAMES_CLUB, NAMES_SONG, PHRASE, PHRASE_BIAS } from './weights.js';

const SPANS = [4, 8, 16, 32];
/** Values per beat: 9 per span, 3 patterns, 6 of the moment; then the same against the rest of the track. */
export const CLUES = 90;
const RAW = CLUES / 2;
// a track that hardly moves (a loop) must not turn a tiny change into a huge one
const FLOOR = 0.02; const MOST = 8;
const SURE = 5; // and no line is ever surer than 99 %: a loop that stops would be cut twice in a row

/** Sums of the table from its start: the mean over any stretch in one step. */
function sums(map, count) {
  const s = new Float64Array((count + 1) * DIM);
  for (let i = 0; i < count; i++) for (let k = 0; k < DIM; k++) s[(i + 1) * DIM + k] = s[i * DIM + k] + map[i * DIM + k];
  return s;
}

/**
 * How much the sound changes at each beat.
 * @param {Float32Array} map table of the beats @param {number} count beats
 * @returns {Float32Array} count × CLUES
 */
export function changes(map, count) {
  const S = sums(map, count); const out = new Float32Array(count * CLUES); const a = new Float64Array(DIM); const b = new Float64Array(DIM);
  const clip = (i) => Math.max(0, Math.min(count, i));
  const mean = (from, to, o) => { const x = clip(from); const y = clip(to); const n = Math.max(1, y - x); for (let k = 0; k < DIM; k++) o[k] = (S[y * DIM + k] - S[x * DIM + k]) / n; return o; };
  const band = (from, to, k) => { const x = clip(from); const y = clip(to); return (S[y * DIM + k] - S[x * DIM + k]) / Math.max(1, y - x); };
  const hits = (from, to) => { let s = 0; for (let k = ATTACK; k < CHROMA; k++) s += band(from, to, k); return s / 12; };
  const cell = (i, k) => map[Math.max(0, Math.min(count - 1, i)) * DIM + k];
  for (let i = 0; i < count; i++) {
    let at = i * CLUES;
    for (const w of SPANS) {
      mean(i - w, i, a); mean(i, i + w, b);
      for (let k = 0; k < 3; k++) { out[at++] = b[k] - a[k]; out[at++] = Math.abs(b[k] - a[k]); }
      let s = 0; for (let k = ATTACK; k < CHROMA; k++) s += Math.abs(b[k] - a[k]); out[at++] = s / 12;
      let dot = 0; let na = 0; let nb = 0; for (let k = CHROMA; k < COLOUR; k++) { dot += a[k] * b[k]; na += a[k] * a[k]; nb += b[k] * b[k]; } out[at++] = 1 - dot / (Math.sqrt(na * nb) + 1e-6);
      s = 0; for (let k = COLOUR; k < DIM; k++) s += Math.abs(b[k] - a[k]); out[at++] = s / 8;
    }
    // the pattern of the bar (which sixteenth each band hits on each beat), before and after
    for (const w of [8, 16, 32]) {
      const n = w / 4; let s = 0;
      for (let q = 0; q < 4; q++) for (let k = ATTACK; k < CHROMA; k++) { let d = 0; for (let j = 0; j < n; j++) d += cell(i + q + 4 * j, k) - cell(i - w + q + 4 * j, k); s += Math.abs(d / n); }
      out[at++] = s / 48;
    }
    out[at++] = cell(i, 2) - band(i + 1, i + 4, 2); // a crash
    out[at++] = cell(i, 1) - band(i + 1, i + 4, 1);
    out[at++] = cell(i - 1, 0) - band(i - 8, i - 1, 0); // the kick stops just before
    out[at++] = band(i - 4, i, 0) - band(i - 8, i - 4, 0);
    out[at++] = hits(i - 4, i) - hits(i - 8, i - 4); // a fill
    out[at++] = hits(i - 2, i) - hits(i - 8, i - 2);
  }
  // against the other beats of the same track: a quiet arrangement has quiet changes
  const col = new Float32Array(count);
  for (let k = 0; k < RAW; k++) {
    for (let i = 0; i < count; i++) col[i] = Math.abs(out[i * CLUES + k]);
    const top = Float32Array.from(col).sort()[Math.floor(0.9 * (count - 1))] + FLOOR;
    for (let i = 0; i < count; i++) out[i * CLUES + RAW + k] = Math.max(-MOST, Math.min(MOST, out[i * CLUES + k] / top));
  }
  return out;
}

/** How likely a phrase line is at each beat (log-odds); with `first`, only at the start of each whole bar from there. */
export function lineOdds(found, count, first = null) {
  const [w, bias] = first === null ? [LINE, LINE_BIAS] : [PHRASE, PHRASE_BIAS]; const step = first === null ? 1 : 4;
  const z = [];
  for (let i = first ?? 0; i + step <= count; i += step) { let s = bias; for (let k = 0; k < CLUES; k++) s += w[k] * found[i * CLUES + k]; z.push(s); }
  return z;
}

/**
 * The best cut of a row of bars into phrases.
 * @param {ArrayLike<number>} z likelihood of a line at the start of each bar
 * @returns {{lines: number[], score: number}} lines: bars where a phrase starts, the first one (0) left out
 */
export function cutBars(z) {
  const n = z.length; const most = LENGTH_COST.length - 1; const best = new Float64Array(n + 1).fill(-1e9); const from = new Int32Array(n + 1).fill(-1);
  best[0] = 0;
  for (let j = 1; j <= n; j++) {
    const gain = j < n ? Math.min(SURE, z[j]) : 0;
    for (let l = 1; l <= Math.min(most, j); l++) {
      const s = best[j - l] - (j === l ? FIRST_COST[l] : LENGTH_COST[l]) + gain;
      if (s > best[j]) { best[j] = s; from[j] = j - l; }
    }
  }
  const lines = []; let j = n > 0 ? from[n] : 0;
  while (j > 0) { lines.unshift(j); j = from[j]; }
  return { lines, score: best[n] };
}

/**
 * What the sound says of each of the 4 beats as the first one of the bar.
 * @param {Float32Array} map @param {number} count @param {number[]} z lineOdds
 * @returns {Float32Array[]} 4 lists: beat 0, 1, 2 or 3 of the table starts a bar
 */
export function barClues(map, count, z) {
  const v = (i, k) => map[i * DIM + k]; const S = sums(map, count);
  const band = (from, to, k) => { const x = Math.max(0, Math.min(count, from)); const y = Math.max(0, Math.min(count, to)); return (S[y * DIM + k] - S[x * DIM + k]) / Math.max(1, y - x); };
  // each kind of beat against the four together
  const P = [0, 1, 2, 3].map(() => new Float64Array(DIM)); const n = [0, 0, 0, 0];
  for (let i = 0; i < count; i++) { n[i % 4]++; for (let k = 0; k < DIM; k++) P[i % 4][k] += v(i, k); }
  for (let q = 0; q < 4; q++) for (let k = 0; k < DIM; k++) P[q][k] /= n[q] || 1;
  const wide = new Float64Array(DIM);
  for (let k = 0; k < DIM; k++) { const m = (P[0][k] + P[1][k] + P[2][k] + P[3][k]) / 4; for (let q = 0; q < 4; q++) { P[q][k] -= m; wide[k] = Math.max(wide[k], Math.abs(P[q][k])); } wide[k] += 0.02; }
  // harmony and lows that move on this beat
  const move = new Float64Array(4); const drop = new Float64Array(4); const jump = new Float64Array(4); let all = 1e-6;
  const j4 = new Float64Array(count);
  for (let i = 4; i < count - 4; i++) j4[i] = Math.abs(band(i, i + 4, 0) - band(i - 4, i, 0)) + 0.6 * Math.abs(band(i, i + 4, 1) - band(i - 4, i, 1)) + 0.4 * Math.abs(band(i, i + 4, 2) - band(i - 4, i, 2));
  for (let i = 1; i < count; i++) {
    let dot = 0; for (let k = CHROMA; k < COLOUR; k++) dot += v(i, k) * v(i - 1, k);
    move[i % 4] += 1 - dot; drop[i % 4] += Math.abs(v(i, 0) - v(i - 1, 0));
    let top = true; for (let q = Math.max(0, i - 3); q <= Math.min(count - 1, i + 3); q++) if (j4[q] > j4[i]) top = false;
    if (top) { jump[i % 4] += j4[i] ** 2; all += j4[i] ** 2; }
  }
  // where the sound, the kicks and the loud part start and end
  const level = (i) => Math.max(v(i, 0), v(i, 1), v(i, 2)); const kick = (i) => (v(i, 0) > -0.35 ? v(i, ATTACK) : 0);
  const ends = (f) => { let a = -1; let b = -1; for (let i = 0; i < count; i++) if (f(i)) { if (a < 0) a = i; b = i + 1; } return [a, b]; };
  const sound = ends((i) => level(i) > -0.75); if (sound[0] < 0) { sound[0] = 0; sound[1] = count; }
  const kicks = ends((i) => kick(i) > 0.55); if (kicks[0] < 0) { kicks[0] = sound[0]; kicks[1] = sound[1]; }
  const loud = ends((i) => level(i) > -0.25); if (loud[0] < 0) { loud[0] = sound[0]; loud[1] = sound[1]; }
  // how well the phrases fall when the bars start there
  const cuts = [0, 1, 2, 3].map((o) => {
    const l = []; for (let i = o; i < count; i += 4) l.push(z[i]);
    const { lines, score } = cutBars(l); const sorted = l.slice().sort((a, b) => a - b); const m = Math.max(3, Math.floor(l.length / 12)); const tail = sorted.slice(-m);
    return [score / (count / 32), lines.length ? lines.reduce((a, j) => a + l[j], 0) / lines.length : -3, tail.reduce((a, x) => a + x, 0) / tail.length];
  });
  const usual = [0, 1, 2].map((k) => (cuts[0][k] + cuts[1][k] + cuts[2][k] + cuts[3][k]) / 4);
  const on = (i, o) => (((i - o) % 4) + 4) % 4;
  return [0, 1, 2, 3].map((o) => {
    const x = []; const row = (q) => P[(o + q) % 4];
    for (let q = 0; q < 4; q++) for (let k = 0; k < CHROMA; k++) x.push(row(q)[k]);
    for (let q = 0; q < 4; q++) for (let k = 0; k < CHROMA; k++) x.push(row(q)[k] / wide[k]);
    for (let q = 0; q < 4; q++) for (let k = COLOUR; k < DIM; k++) x.push(row(q)[k]);
    x.push((move[o] / (n[o] || 1)) * 4, (drop[o] / (n[o] || 1)) * 4, (jump[o] / all) * 2);
    x.push(+(on(sound[0], o) === 0), +(on(sound[0], o) === 3), +(on(sound[1], o) === 0), +(on(kicks[0], o) === 0), +(on(kicks[0], o) === 3), +(on(kicks[1], o) === 0), +(on(loud[0], o) === 0), +(on(loud[1], o) === 0));
    x.push(+(on(0, o) === 0), +(on(0, o) === 0 && sound[0] <= 1), +(on(0, o) === 0 && kicks[0] <= 1));
    x.push(cuts[o][0] - usual[0], cuts[o][1] - usual[1], cuts[o][2] - usual[2]);
    return Float32Array.from(x);
  });
}

/** @returns {{first: number, sure: number}} first: beat of the table (0 to 3) that starts a bar */
export function firstBeat(map, count, z) {
  if (count < 16) return { first: 0, sure: 0 };
  const p = weigh(barClues(map, count, z), BAR); const first = p.indexOf(Math.max(...p));
  return { first, sure: p[first] };
}

/** The beats that sound: from the first to the one after the last (30 dB under the loud part and above). */
export function heard(map, count) {
  const on = (i) => Math.max(map[i * DIM], map[i * DIM + 1], map[i * DIM + 2]) > -0.75;
  let a = 0; let z = count; while (a < count && !on(a)) a++; while (z > a && !on(z - 1)) z--;
  return a < z ? [a, z] : [0, count];
}

/** The first bar with sound: beats played before a bar line (a pick-up of one or two) are not a bar. */
export function openingBar(map, count, first) {
  const [a] = heard(map, count);
  return Math.max(first % 4, first + 4 * Math.ceil((a - 1 - first) / 4));
}

/**
 * Bar 1.1: the first bar with sound, or the bar the phrases are counted from when they clearly start one
 * or two bars later (one track in six: a bar of effects or of voice, then phrases of 8 bars). Counted
 * from there, every drop falls on a bar 17, 33, 49…
 * @returns {number} beat of the table
 */
export function firstBar(map, found, count, first) {
  const at = openingBar(map, count, first); const z = lineOdds(found, count, at); const { lines } = cutBars(z);
  if (lines.length < 3) return at;
  const w = [0, 0, 0, 0]; let sum = 0;
  for (const l of lines) { const v = 1 / (1 + Math.exp(-z[l])); w[l % 4] += v; sum += v; }
  for (const r of [1, 2]) if (w[r] >= 0.7 * sum && w[0] <= 0.15 * sum) return at + 4 * r;
  return at;
}

const PACES = [75, 95, 115, 135, 155, 175, 200].map(Math.log2);
const near = (T, at) => Math.exp(-0.5 * ((Math.log2(60 / T) - at) / 0.13) ** 2);

/** What a whole track says of its kind: club music or a song. */
export function trackClues(map, count, T) {
  const S = sums(map, count); const x = []; const low = new Float32Array(count); let four = 0;
  for (let k = 0; k < CHROMA; k++) x.push(S[count * DIM + k] / count);
  for (let k = COLOUR; k < DIM; k++) x.push(S[count * DIM + k] / count);
  for (let i = 0; i < count; i++) { low[i] = map[i * DIM]; if (map[i * DIM] > -0.35 && map[i * DIM + ATTACK] > 0.5) four++; }
  low.sort();
  x.push(low[Math.floor(0.1 * count)], low[Math.floor(0.3 * count)], low[Math.floor(0.5 * count)], four / count);
  for (const p of PACES) x.push(near(T, p));
  return Float32Array.from(x);
}

/**
 * What each phrase sounds like inside its track, to name it: its levels and attacks against the loudest
 * phrase and its neighbours, how it moves, where it stands.
 * @param {number[]} cuts first beat of each phrase, then the end of the last one
 * @returns {Float32Array[]} one list per phrase
 */
export function pieceClues(map, count, cuts, T) {
  const S = sums(map, count);
  const mean = (from, to, k) => { const x = Math.max(0, Math.min(count, from)); const y = Math.max(0, Math.min(count, to)); return (S[y * DIM + k] - S[x * DIM + k]) / Math.max(1, y - x); };
  const hit = (from, to, b) => { let s = 0; for (let q = 0; q < 4; q++) s += mean(from, to, ATTACK + 4 * b + q); return s / 4; };
  const P = cuts.slice(0, -1).map((a, i) => { const z = cuts[i + 1]; return { a, z, v: [mean(a, z, 0), mean(a, z, 1), mean(a, z, 2), hit(a, z, 0), hit(a, z, 1), hit(a, z, 2)] }; });
  const long = P.filter((p) => p.z - p.a >= 16); const top = [0, 1, 2, 3, 4, 5].map((k) => Math.max(...(long.length ? long : P).map((p) => p.v[k])));
  for (const p of P) { p.r = p.v.map((v, k) => v - top[k]); p.loud = 0.45 * p.r[0] + 0.3 * p.r[1] + 0.25 * p.r[2]; }
  const all = P.reduce((s, p) => s + p.z - p.a, 0) || 1; const strong = P.map((p) => p.loud > -0.07); const firstLoud = strong.indexOf(true); const lastLoud = strong.lastIndexOf(true);
  const usual = Array.from({ length: 8 }, (_, k) => mean(0, count, COLOUR + k));
  return P.map((p, i) => {
    const { a, z } = p; const half = (a + z) >> 1; const x = [...p.v, ...p.r];
    x.push(P.reduce((s, q) => s + (q.loud < p.loud ? q.z - q.a : 0), 0) / all);
    for (const q of [P[i - 1], P[i + 1]]) for (const k of [0, 1, 2, 3]) x.push(q ? q.v[k] - p.v[k] : 0);
    for (let k = 0; k < 3; k++) x.push(mean(half, z, k) - mean(a, half, k));
    x.push(hit(half, z, 0) - hit(a, half, 0), hit(half, z, 1) - hit(a, half, 1));
    x.push(mean(z - 4, z, 0) - p.v[0], hit(z - 8, z, 1) - p.v[4]); // the lows leave and the snares roll: a drop is coming
    x.push(a / count, z / count, +(i === 0), +(i === P.length - 1), +(i < firstLoud), +(i > lastLoud), Math.log2(Math.max(4, z - a) / 4) / 5);
    for (let k = 0; k < 8; k++) x.push(mean(a, z, COLOUR + k) - usual[k]);
    for (const t of [90, 130, 170]) x.push(near(T, Math.log2(t)));
    return Float32Array.from(x);
  });
}

/** Club music (INTRO, UP, CHORUS, DOWN, OUTRO) or a song (INTRO, VERSE, CHORUS, BRIDGE, OUTRO). */
export function isClub(map, count, T) {
  const x = trackClues(map, count, T); let s = CLUB_BIAS; for (let k = 0; k < CLUB.length; k++) s += CLUB[k] * x[k];
  return s > 0;
}

/** The name of each phrase: 0 intro, 1 up or verse, 2 chorus, 3 down or bridge, 4 outro. */
export function nameThem(map, count, cuts, T, club) {
  const W = club ? NAMES_CLUB : NAMES_SONG; const n = W.length / 5 - 1;
  const names = pieceClues(map, count, cuts, T).map((x) => {
    const s = [0, 1, 2, 3, 4].map((c) => { let v = W[n * 5 + c]; for (let k = 0; k < n; k++) v += x[k] * W[k * 5 + c]; return v; });
    return s;
  });
  const last = names.length - 1;
  // an intro is at the start, an outro at the end
  return names.map((s, i) => { if (i > 0 && i > last / 3) s[0] = -Infinity; if (i < last) s[4] = -Infinity; return s.indexOf(Math.max(...s)); });
}
