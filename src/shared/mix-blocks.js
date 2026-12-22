// The blocks of a track, as a DJ counts them: 32 beats, counted again from the start of each phrase. The
// Automix mixes on their lines (mix-plan.js). The lines come from the phrases of the analysis; for a
// track the new engine has not seen yet, from the best cut of its waveform. How loud each beat is (lows,
// mids, highs, kick) is read from the waveform too: it says which blocks are drops, breaks, build-ups.
import { Beatgrid, toBeatgrid } from './beatgrid.js';

export const BLOCK = 32; // beats

const mean = (a, i, j) => { let s = 0; let n = 0; for (let k = Math.max(0, i); k < Math.min(a.length, j); k++) { s += a[k]; n++; } return n ? s / n : 0; };
const pct = (a, p) => { const s = Float32Array.from(a).sort(); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : 0; };
const r2 = (x) => Math.round(x * 100) / 100;
const BANDS = ['low', 'mid', 'high', 'kick'];

/** A waveform band as bytes (the analysis keeps them in base64). */
function bytes(x) {
  if (typeof x !== 'string') return x ?? null;
  const s = atob(x); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out;
}

/** The same grid with twice as many beats (a 75 BPM track next to a 150 BPM one). */
function doubled(grid) {
  const g = toBeatgrid(grid);
  const beats = g.beats ? g.beats.flatMap((t, i) => (i + 1 < g.beats.length ? [t, (t + g.beats[i + 1]) / 2] : [t])) : null;
  return new Beatgrid({ bpm: g.bpm * 2, firstBeat: g.firstBeat, beat: ((g.beat - 1) * 2) % 4 + 1, ...(beats ? { beats } : {}) });
}

/** Each beat from the first bar line: {n, i0 (its number on the grid), low[], mid[], high[], kick[]}, 0..1 of the loud parts. */
export function beatProfile(g, w, shift = 0) {
  const { pps, low, mid, high } = w; const end = low.length / pps;
  let i0 = Math.ceil(g.indexAt(0) - 0.02); while (g.barPos(i0) !== 0) i0++;
  i0 += shift;
  const n = Math.floor(g.indexAt(end) - i0); if (n < 32) return null;
  const out = { n, i0, low: new Float32Array(n), mid: new Float32Array(n), high: new Float32Array(n), kick: new Float32Array(n) };
  for (let k = 0; k < n; k++) {
    const a = Math.max(0, Math.round(g.timeOf(i0 + k) * pps)); const z = Math.max(a + 1, Math.round(g.timeOf(i0 + k + 1) * pps));
    out.low[k] = mean(low, a, z); out.mid[k] = mean(mid, a, z); out.high[k] = mean(high, a, z);
    // a kick: the lows jump up at the beat (from just before it to just after)
    let before = 255; for (let i = Math.max(0, a - 6); i <= a; i++) before = Math.min(before, low[i] ?? 0);
    let after = 0; for (let i = a; i < a + 12; i++) after = Math.max(after, low[i] ?? 0);
    out.kick[k] = Math.max(0, after - before);
  }
  for (const b of BANDS) { const ref = pct(out[b], 0.92) || 1; for (let k = 0; k < n; k++) out[b][k] = Math.min(1.25, out[b][k] / ref); }
  return out;
}

/** Block lines (beat numbers of the profile) from phrases [{start (s)}]: each one cut every 32 beats from its start. */
export function linesOfPhrases(g, p, phrases) {
  const at = [...new Set(phrases.map((x) => Math.round(g.indexAt(x.start)) - p.i0))].filter((k) => k >= 0 && k < p.n - 4).sort((a, b) => a - b);
  let last = phrases.length ? Math.min(p.n, Math.round(g.indexAt(phrases.at(-1).end)) - p.i0) : p.n;
  // the last sound dies away a bar before or after the end of its block: the line is where the block ends
  const from = at.at(-1) ?? 0; const whole = from + 16 * Math.round((last - from) / 16);
  if (whole > from && whole <= p.n && Math.abs(whole - last) < 8) last = whole;
  const lines = [];
  // the first phrase may start before the first bar line, or after a silence: what is before it is cut the same way, backwards
  for (let k = at[0] - BLOCK; k > -BLOCK; k -= BLOCK) lines.unshift(Math.max(0, k));
  at.forEach((k, i) => {
    const z = at[i + 1] ?? last; lines.push(k);
    for (let q = k + BLOCK; q <= z - 8; q += BLOCK) lines.push(q); // no block under 2 bars
  });
  lines.push(last);
  return [...new Set(lines)];
}

// what a block shorter than 32 beats costs (index: bars). 16 beats happens; 8 is a pick-up; the rest is rare
const PEN = [0, 1.5, 0.95, 1.5, 0.42, 1.5, 0.95, 1.5, 0];
/** Block lines from the waveform alone: where the music changes, in blocks of 32 beats whenever it fits. */
export function linesOfWave(p) {
  const bars = Math.floor(p.n / 4); if (bars < 8) return null;
  const F = BANDS.map((b) => Float32Array.from({ length: bars }, (_, j) => mean(p[b], 4 * j, 4 * j + 4)));
  const W = [0.35, 0.2, 0.15, 0.3];
  const jump = (j, w) => { if (j < 1 || j > bars - 1) return 0; let s = 0; for (let b = 0; b < 4; b++) s += W[b] * Math.abs(mean(F[b], j, j + w) - mean(F[b], j - w, j)); return s; };
  const N = Float32Array.from({ length: bars + 1 }, (_, j) => 0.45 * jump(j, 4) + 0.35 * jump(j, 2) + 0.2 * jump(j, 1));
  const ref = Math.max(0.12, pct(N, 0.985)); for (let j = 0; j <= bars; j++) N[j] = Math.min(1.2, N[j] / ref);
  const best = new Float32Array(bars + 1).fill(-1e9); const prev = new Int32Array(bars + 1).fill(-1);
  for (let j = 0; j <= Math.min(8, bars); j++) { best[j] = j === 0 ? 0 : N[j] - PEN[j] * 0.5; prev[j] = j === 0 ? -1 : 0; } // the first block may be cut anywhere
  for (let j = 1; j <= bars; j++) for (let L = 1; L <= 8 && L <= j; L++) { const s = best[j - L] + N[j] - PEN[L]; if (s > best[j]) { best[j] = s; prev[j] = j - L; } }
  const cuts = []; let j = bars; { let e = -1e9; for (let k = Math.max(0, bars - 7); k <= bars; k++) if (best[k] > e) { e = best[k]; j = k; } }
  for (; j >= 0; j = prev[j]) { cuts.push(4 * j); if (prev[j] < 0) break; }
  return cuts.reverse();
}

/**
 * Where the real bar lines are on a grid the old engine made: 0 (it is right), 1, 2 or 3 beats later.
 * Music changes on the first beat of a bar: when its biggest changes all fall on another beat of the
 * grid, that one is the first. One beat early (3) is most often a pick-up: the melody must agree.
 */
export function barShift(p) {
  const S = BANDS.map((b) => { const f = p[b]; const c = new Float32Array(p.n + 1); for (let i = 0; i < p.n; i++) c[i + 1] = c[i] + f[i]; return c; });
  const count = (W) => {
    const N = new Float32Array(p.n); for (let k = 4; k < p.n - 4; k++) for (let b = 0; b < 4; b++) N[k] += (W[b] * Math.abs(S[b][k + 4] - 2 * S[b][k] + S[b][k - 4])) / 4;
    const top = [];
    for (let k = 4; k < p.n - 4; k++) { let peak = N[k] > 0.12; for (let q = -6; peak && q <= 6; q++) if (N[k + q] > N[k] || (N[k + q] === N[k] && q < 0)) peak = false; if (peak) top.push([k, N[k]]); }
    const best = top.sort((a, b) => b[1] - a[1]).slice(0, 16); const w = [0, 0, 0, 0]; for (const [k, v] of best) w[k % 4] += v;
    const s = w[0] + w[1] + w[2] + w[3] || 1; return { w: w.map((v) => v / s), n: best.length };
  };
  const all = count([0.35, 0.2, 0.15, 0.3]); const b = all.w.indexOf(Math.max(...all.w));
  if (b === 0 || all.n < 4 || all.w[b] < 0.5 || all.w[b] < 1.8 * all.w[0]) return 0;
  const tune = count([0.05, 0.5, 0.45, 0]); return tune.w[b] > (b === 3 ? 0.5 : 0.35) && tune.w[b] > 1.3 * tune.w[0] ? b : 0;
}

/**
 * What the Automix knows of a track: {blocks: [{at, end (s), k (beat number), beats, low, mid, high, kick,
 * level, what}], profile, grid, bpm, vocals}. what: drop (all of it plays), groove (a kick, not at full
 * strength), break (no kick), build (the last block without a kick before a drop).
 * @param {object} t track @param {object} a its analysis {waveform, phrases, beatgrid, vocals}
 * @returns {object|null} null: no grid or no waveform
 */
export function blocksOf(t, a, { twice = false } = {}) {
  const grid = t?.beatgrid ?? a?.beatgrid; const w = a?.waveform; if (!grid || !w?.low) return null;
  const g = twice ? doubled(grid) : toBeatgrid(grid); const wave = { pps: w.pps, low: bytes(w.low), mid: bytes(w.mid), high: bytes(w.high) };
  let p = beatProfile(g, wave); if (!p) return null;
  const ph = a.phrases; let lines;
  if (ph?.phrases?.length && (ph.v >= 3 || ph.edited)) lines = linesOfPhrases(g, p, ph.phrases);
  else { const shift = barShift(p); if (shift) p = beatProfile(g, wave, shift) ?? p; lines = linesOfWave(p); }
  if (!lines || lines.length < 2) return null;
  const out = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    const [k, z] = [lines[i], lines[i + 1]]; const b = { k, beats: z - k, at: g.timeOf(p.i0 + k), end: g.timeOf(p.i0 + z) };
    for (const f of BANDS) b[f] = r2(mean(p[f], k, z));
    b.level = r2(0.45 * b.low + 0.35 * b.mid + 0.2 * b.high);
    out.push(b);
  }
  const top = pct(out.map((b) => b.level), 0.85) || 1;
  for (const b of out) {
    const loud = b.level >= 0.8 * top && b.low >= 0.6; const kick = b.kick >= 0.42;
    // in hard music the tail of a kick fills the whole beat: lows as loud as the loudest parts are kicks too
    b.what = b.low < 0.38 ? 'break' : loud && (kick || b.low >= (g.bpm >= 145 ? 0.6 : 0.72)) ? 'drop' : kick ? 'groove' : 'break';
  }
  for (let i = 0; i + 1 < out.length; i++) if (out[i].what === 'break' && out[i + 1].what === 'drop') out[i].what = 'build';
  const v = a.vocals ?? null; const sung = v?.length === 1 && v[0][0] < 0.3 && v[0][1] > (t?.duration ?? Infinity) - 1 ? null : v; // sung from end to end: says nothing
  return { blocks: out, profile: p, grid: g, bpm: g.bpm, vocals: sung, twice: () => (twice ? null : blocksOf(t, a, { twice: true })) };
}
