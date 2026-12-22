// How the Automix goes from one track to the next, the way a DJ does it: on the blocks of 32 beats
// (mix-blocks.js). One line of the outgoing track (where a part ends) meets one line of the incoming one
// (where a part starts, its drop most of the time): the bass changes hands there. Every pair of lines
// and every kind of transition is tried on paper, beat by beat (how loud, two kicks or two voices at
// once, a hole), and the best one is played. A transition is only data: curves over the beats around
// the line, read at the place of the outgoing track.
import { compatibleKeys } from './keys.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const r3 = (x) => Math.round(x * 1000) / 1000;
const plain = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const singing = (ranges, t) => (ranges ?? []).some(([x, y]) => t >= x && t < y);

// ---- kinds of music: how long two tracks may play together, how much of a kick is above the bass ------
const HARD = /hardstyle|raw|hardcore|frenchcore|uptempo|gabber|terror|frapcore|speedcore|happy ?core|krach|hard ?dance|jump/;
const TECHNO = /techno|schranz|tech ?trance|hardtech|hard ?te[ck]|te[kc]no|tribe|acid|trance|psy|industrial|drum ?(and|&|n) ?bass|dnb/;
const HOUSE = /house|disco|garage|edm|dance|electro|bounce|club/;
const SONG = /rap|hip ?hop|pop|vari[e]te|rock|chanson|r ?(n|&) ?b|soul|funk|reggae|drill|trap|metal|latin|jazz|folk/;
/** hard | techno | house | song: from the genre, else from the sound (a kick on every beat, the tempo). */
export function family(t, s) {
  const g = plain(t?.genre);
  if (HARD.test(g)) return 'hard';
  if (TECHNO.test(g)) return 'techno';
  if (HOUSE.test(g)) return 'house';
  if (SONG.test(g)) return 'song';
  if (s && steadyKick(s) < 0.6) return 'song';
  const bpm = s?.bpm ?? t?.bpm; return bpm >= 165 ? 'hard' : bpm >= 134 ? 'techno' : 'house';
}
/** Share of the beats of the loud parts that have a kick. */
function steadyKick(s) { let n = 0; let k = 0; for (const b of s.blocks) if (b.what === 'drop') for (let i = b.k; i < b.k + b.beats; i++) { n++; if (s.profile.kick[i] > 0.45) k++; } return n ? k / n : 0; }
const KICK_MID = { hard: 0.5, techno: 0.28, house: 0.15, song: 0.2 }; // what is left of a kick once its bass is cut

// ---- the transitions: curves [[beat from the line, value], …], straight between points -----------------
// gain: the fader (equal power), low / mid / high: the EQ, hp: a high-pass that opens, echo: a tail in
// time, vox: the voice (stems). free: each track at its own speed.
export const SHAPES = {
  // B's build-up under A's last block; A empties on the last bar, B drops on the line
  drop: (n) => ({ pre: n, post: 0,
    a: { gain: [[-4, 1], [-0.5, 0.35], [0, 0]], low: [[-4.02, 1], [-3.9, 0]], mid: [[-n * 0.6, 1], [-4, 0.75]], hp: [[-4, 0], [0, 0.45]], echo: [[-1.05, 0], [-1, 0.5], [0, 0.5], [0.05, 0]] },
    b: { gain: [[-n, 0], [-n * 0.45, 0.85], [-4, 1]], low: [[-0.06, 0], [0, 1]], mid: [[-n, 0.7], [-4, 1]], high: [[-n, 0.45], [-n * 0.4, 0.8], [-1, 1]] } }),
  // A's build-up, but the drop is B's
  swap: () => ({ pre: 0, post: 0,
    a: { gain: [[-0.08, 1], [0, 0]], echo: [[-1.05, 0], [-1, 0.45], [0, 0.45], [0.05, 0]] },
    b: { gain: [[0, 1]] } }),
  // kick over kick: B comes in without bass, the basses change hands on the line, A leaves
  blend: (n, m) => ({ pre: n, post: m,
    a: { gain: [[0, 1], [m * 0.5, 0.75], [m, 0]], low: [[-0.06, 1], [0.06, 0]], mid: [[-n * 0.25, 1], [m * 0.5, 0.55], [m, 0.3]], high: [[-n * 0.25, 1], [0, 0.7], [m * 0.6, 0.3]] },
    b: { gain: [[-n, 0], [-n * 0.4, 0.85], [-1, 1]], low: [[-0.06, 0], [0.06, 1]], mid: [[-n, 0.6], [-n * 0.25, 0.85], [0, 1]], high: [[-n, 0.3], [-n * 0.4, 0.6], [0, 1]] } }),
  // A's part is over: its tail goes away over the start of B's break
  break: (n, m) => ({ pre: n, post: m,
    a: { gain: [[-0.1, 1], [0.1, 0.7], [m, 0]], low: [[-0.1, 1], [0, 0]], hp: [[-0.5, 0], [m, 0.6]], echo: [[-1.05, 0], [-1, 0.55], [0, 0.55], [0.05, 0]] },
    b: { gain: n ? [[-n, 0], [0, 1]] : [[0, 1]], low: n ? [[-0.1, 0], [0, 1]] : [] } }),
  // tempos too far apart: A stops on its line in an echo, B starts at its own speed
  echo: () => ({ pre: 0, post: 0, free: true,
    a: { gain: [[-0.05, 1], [0, 0]], echo: [[-2.05, 0], [-2, 0.6], [0, 0.7], [0.05, 0]] },
    b: { gain: [[0, 1]] } }),
};
/** A curve's value at beat x (`rest` where the curve says nothing). */
export function at(curve, x, rest = 1) {
  if (!curve?.length) return rest;
  if (x <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) if (x < curve[i][0]) { const [x0, v0] = curve[i - 1]; const [x1, v1] = curve[i]; return v0 + ((v1 - v0) * (x - x0)) / (x1 - x0); }
  return curve.at(-1)[1];
}
export const fader = (v) => Math.sin((clamp(v, 0, 1) * Math.PI) / 2);

const KINDS = [['drop', 32], ['drop', 16], ['drop', 8], ['swap'], ['blend', 64, 32], ['blend', 32, 32], ['blend', 32, 16], ['blend', 16, 16], ['break', 0, 16], ['break', 0, 8]];
const TASTE = { // what suits each kind of music
  hard: { drop: 0.42, swap: 0.36, blend: -0.1, break: 0.02 },
  techno: { drop: 0.3, swap: 0.18, blend: 0.34, break: -0.05 },
  house: { drop: 0.26, swap: 0.05, blend: 0.4, break: -0.05 },
  song: { drop: 0.22, swap: 0.1, blend: 0.0, break: 0.2 },
};
// a longer way in is more of a mix, when nothing clashes
const LONG = { hard: { 32: 0.26, 16: 0.18, 8: 0 }, techno: { 64: 0.2, 32: 0.3, 16: 0.16, 8: 0 }, house: { 64: 0.22, 32: 0.3, 16: 0.14, 8: 0 }, song: { 32: 0.12, 16: 0.14, 8: 0.04 } };

// ---- the lines --------------------------------------------------------------------------------------
/** Block lines of a track: [{k, at, before, after, i}], `after` null at the end of the music. */
export function linesOf(s) {
  const out = s.blocks.map((b, i) => ({ i, k: b.k, at: b.at, before: s.blocks[i - 1] ?? null, after: b }));
  const z = s.blocks.at(-1); if (z) out.push({ i: s.blocks.length, k: z.k + z.beats, at: z.end, before: z, after: null });
  return out;
}
const isLoud = (b) => b?.what === 'drop';
const hasKick = (b) => b?.what === 'drop' || b?.what === 'groove';
const mean = (a, i, j) => { let x = 0; let n = 0; for (let k = Math.max(0, i); k < Math.min(a.length, j); k++) { x += a[k]; n++; } return n ? x / n : 0; };
/** Beats from k until the lows of what starts there are really in (24 at most): a drop that comes late leaves a hole. */
function lateBy({ low }, k) {
  const ref = 0.75 * ([...low.subarray(k, k + 32)].sort((x, y) => x - y)[Math.floor(Math.min(32, low.length - k) * 0.6)] ?? 0);
  for (let q = 0; q < 24; q++) if (mean(low, k + q, k + q + 4) >= ref) return q;
  return 24;
}
const drops = new WeakMap(); // profile -> the bars where the lows come back at once after a part without: the real drops
function dropBars(p) {
  if (!drops.has(p)) {
    const { low, n } = p; const out = []; const jump = (k) => mean(low, k, k + 4) - mean(low, k - 4, k);
    for (let k = 4; k + 16 <= n; k++) {
      const j = jump(k); if (j < 0.4 || mean(low, k, k + 16) < 0.7 || mean(low, k - 8, k) > 0.5 * mean(low, k, k + 8)) continue;
      if ([-3, -2, -1].some((q) => jump(k + q) >= j) || [1, 2, 3].some((q) => jump(k + q) > j)) continue;
      out.push(4 * Math.round((k + 0.4) / 4)); // a kick or two may come just before the bar
    }
    drops.set(p, out);
  }
  return drops.get(p);
}
/** Where a track may come in: its block lines, and its real drops when the lows come back a bar or two into a block. */
function entriesOf(S) {
  const out = linesOf(S); const on = new Set(out.map((l) => l.k));
  for (const k of dropBars(S.profile)) {
    const i = S.blocks.findIndex((b) => b.k < k && k < b.k + b.beats); if (i < 0 || on.has(k)) continue;
    const b = S.blocks[i]; const loud = b.what === 'drop' || (b.what !== 'groove' && S.blocks[i + 1]?.what === 'drop'); on.add(k);
    out.push({ i, k, at: S.grid.timeOf(S.profile.i0 + k), before: { ...b, what: 'build' }, after: { ...b, k, beats: b.k + b.beats - k, what: loud ? 'drop' : b.what }, late: true });
  }
  return out.sort((x, y) => x.k - y.k);
}

/** Is this a good place to leave A? Beats of its loud parts already played count (a track must have dropped). */
function exitScore(l, played) {
  let s = 0; const [b, a] = [l.before, l.after];
  if (isLoud(b) && !isLoud(a)) s += 0.55; // its part ends here by itself
  else if (isLoud(b) && isLoud(a)) s += (b.level - a.level > 0.08 ? 0.35 : 0.2);
  else if (b?.what === 'groove') s += hasKick(a) ? 0.2 : 0.35;
  else if (b?.what === 'build') s += 0.1; // only for the swap (see below)
  else s -= 0.35;
  s += played >= 64 ? 0.3 : played >= 32 ? 0.15 : -0.5;
  return s;
}
/** Is this a good place for B to take over? */
function entryScore(l, lines, p) {
  const [b, a] = [l.before, l.after]; if (!a) return -9;
  let s = 0; const firstDrop = lines.find((x) => isLoud(x.after) && x.k >= 8 && lateBy(p, x.k) < 2) ?? lines.find((x) => isLoud(x.after) && x.k >= 8);
  if (isLoud(a)) s += b?.what === 'build' ? 0.7 : b?.what === 'break' ? 0.6 : b ? 0.3 : 0.15; else if (a.what === 'groove') s += 0.1; else s -= 0.15;
  if (firstDrop && l.k === firstDrop.k) s += 0.15; else if (firstDrop && l.k > firstDrop.k) s -= 0.25 + Math.min(0.5, (l.k - firstDrop.k) / 256); // its first drop would be lost
  s -= Math.min(0.35, Math.max(0, l.at - 50) / 240); // a long intro skipped is a pity, not a problem
  return s;
}
/** B's break taken from its start: good when its drop comes 32 or 64 beats later. */
function rise(l, lines) { const d = lines.find((x) => x.k > l.k && isLoud(x.after)); const n = d ? d.k - l.k : 999; return n <= 32 ? 0.3 : n <= 64 ? 0.12 : -0.35; }
const sungAt = (S, k) => (S.vocals && k >= 0 ? singing(S.vocals, S.grid.timeOf(S.profile.i0 + k) + 0.05) : false);

/** The transition on paper: how it sounds over the beats around the line. Returns {score, voices}. */
function simulate(shape, A, kA, B, kB, o) {
  const pa = A.profile; const pb = B.profile; const res = KICK_MID[o.famA]; const resB = KICK_MID[o.famB];
  let kicks = 0; let mel = 0; let voices = 0; let both = 0; let hole = 0; let after = 0; let cut = 0;
  for (let x = -shape.pre; x < 48; x++) {
    const i = kA + x; const j = kB + x; const inA = i >= 0 && i < pa.n && x < shape.post; const inB = j >= 0 && j < pb.n;
    const c = x + 0.5; const ga = inA ? fader(at(shape.a.gain, c)) : 0; const gb = inB ? fader(at(shape.b.gain, c)) : 0;
    const la = ga * at(shape.a.low, c) * (1 - clamp(at(shape.a.hp, c, 0) * 3, 0, 1)); const ma = ga * at(shape.a.mid, c) * (1 - at(shape.a.hp, c, 0) * 0.6); const ha = ga * at(shape.a.high, c);
    const lb = gb * at(shape.b.low, c); const mb = gb * at(shape.b.mid, c); const hb = gb * at(shape.b.high, c);
    const L = Math.hypot(inA ? la * pa.low[i] : 0, inB ? lb * pb.low[j] : 0); const M = Math.hypot(inA ? ma * pa.mid[i] : 0, inB ? mb * pb.mid[j] : 0); const H = Math.hypot(inA ? ha * pa.high[i] : 0, inB ? hb * pb.high[j] : 0);
    const level = 0.45 * L + 0.35 * M + 0.2 * H;
    if (x >= 0 && x < 32) after += level / 32;
    if (!(shape.pre && x >= -4 && x < 0)) hole += Math.max(0, 0.5 - level) * (x < 0 ? 1 : x < 16 ? 1.2 : 0.6);
    if (inA && inB) {
      both++;
      kicks += Math.min(pa.kick[i] * (la * (1 - res) + ma * res), pb.kick[j] * (lb * (1 - resB) + mb * resB));
      mel += Math.min(ma * pa.mid[i], mb * pb.mid[j]);
      if (ga > 0.4 && gb > 0.4 && ma > 0.3 && mb > 0.3 && sungAt(B, j) && sungAt(A, i)) voices++;
    }
    if (x >= 0 && x < 4 && !inA && sungAt(A, i) && sungAt(A, i - 2)) cut++; // A's singer cut in the middle of a line
  }
  const n = Math.max(1, both);
  return { voices, score: -1.6 * (kicks / n) * Math.min(1, both / 16) - (o.inKey ? 0.35 : 1.1) * (mel / n) * Math.min(1, both / 16) - 0.045 * voices - 0.055 * hole + 0.9 * (clamp(after, 0, 0.95) - 0.55) - 0.05 * cut };
}

/** How long a track plays before the Automix looks for a way out (s of it): 'whole' (to its last loud part) or a number of seconds. */
export function playFor(A, length = 'whole') {
  if (length !== 'whole') return { target: length, minPlay: length * 0.55, maxPlay: length * 1.7 };
  const last = A.blocks.filter((b) => b.what === 'drop').at(-1) ?? A.blocks.filter(hasKick).at(-1) ?? A.blocks.at(-1);
  return { target: last.end, minPlay: last.end * 0.6, maxPlay: Infinity };
}

/**
 * How to go from a to b (tracks). A, B: what is known of them (blocksOf).
 * @param {{from?: number, now?: number, bpm?: number, minPlay?: number, maxPlay?: number, target?: number,
 *   last?: string[], margin?: number, mute?: boolean, halves?: boolean}} [o] from: where a came in (s), now:
 *   where it is, bpm: its tempo then; target: seconds of a to play; last: the kinds played before; margin:
 *   the soonest it may start (s); mute: a has stems (its voice can be taken away); halves: a tempo may be
 *   counted twice (SYNC does it too)
 * @returns {object|null} {kind, line: {a, b} (s, on the grids), pre, post (beats), a, b (curves), free,
 *   outAt, inAt (s, where it starts), mute, per (beats counted in one beat of a's grid: 1, or 2)}
 */
export function planMix(a, b, A, B, o = {}) {
  if (!A?.blocks?.length || !B?.blocks?.length) return null;
  const { minPlay = 60 } = o; const r = B.bpm / (o.bpm ?? A.bpm); let per = 1; // one written at half the other's tempo: counted the same way
  if (o.halves !== false) {
    if (r > 0.47 && r < 0.53) B = B.twice() ?? B;
    else if (r > 1.88 && r < 2.13) { const two = A.twice(); if (two) { A = two; per = 2; if (o.bpm) o = { ...o, bpm: o.bpm * 2 }; } }
  }
  const p = search(a, b, A, B, o) ?? search(a, b, A, B, { ...o, minPlay: minPlay / 2 }) ?? search(a, b, A, B, { ...o, soon: true }) ?? lastWay(A, B, o);
  return p && { ...p, per };
}
function search(a, b, A, B, o) {
  const { from = 0, now = from, minPlay = 60, maxPlay = 190, target = 115, last = [], soon = false, margin = 8 } = o;
  const bpm = o.bpm ?? A.bpm; const matched = Math.abs(bpm / B.bpm - 1) <= 0.06;
  const famA = family(a, A); const famB = family(b, B); const inKey = compatibleKeys(a.key).includes(b.key);
  const linesA = linesOf(A); const linesB = entriesOf(B); const durB = B.blocks.at(-1).end;
  const beatA = 60 / A.bpm; const lead = soon ? Math.min(margin, 1.5) : margin;
  const topA = Math.max(...A.blocks.map((x) => x.level));
  const loudBeats = (t) => A.blocks.reduce((s, x) => s + (isLoud(x) ? Math.max(0, Math.min(x.end, t) - Math.max(x.at, from)) / beatA : 0), 0);
  let rush = 0; for (let i = last.length - 1; i >= 0 && last[i] !== 'break'; i--) rush++;
  let best = null;
  const pool = linesB.filter((l) => l.after && l.at <= Math.max(100, durB * 0.4)).map((l) => ({ ...l, wait: lateBy(B.profile, l.k), good: entryScore(l, linesB, B.profile) }));
  for (const la of linesA) {
    const heard = la.at - from;
    if (la.at < now + lead) continue;
    if (!soon && (heard < minPlay || heard > maxPlay)) continue;
    const played = loudBeats(la.at);
    for (const [kind, n = 0, m = 0] of matched ? KINDS : [['echo']]) {
      if (la.at - Math.max(1, n) * beatA < now + lead) continue;
      // A's build-up is what makes a swap: loud enough, or B's drop would come out of nowhere
      if (kind === 'swap' && !(la.before?.what === 'build' && la.before.level >= 0.42 * topA)) continue;
      if (kind !== 'swap' && la.before?.what === 'build') continue; // never take A's drop away without giving one
      if (kind === 'break' && isLoud(la.after)) continue;
      if (kind === 'blend' && !la.after && m > 8) continue;
      if (kind === 'blend' && isLoud(la.after) && famA === 'hard') continue;
      const shape = SHAPES[kind](n, m);
      for (const lb of pool) {
        if (lb.k < n) continue;
        if ((kind === 'drop' || kind === 'swap') && !isLoud(lb.after)) continue;
        if (kind === 'break' && (isLoud(lb.after) || lb.late)) continue;
        if (kind === 'blend' && !(hasKick(lb.after) && hasKick(lb.before))) continue;
        let extra = isLoud(lb.after) && kind !== 'blend' ? -0.05 * Math.max(0, lb.wait - 1) : 0; // its drop comes late: a hole
        const s = simulate(shape, A, la.k, B, lb.k, { famA, famB, inKey });
        if (o.mute && s.voices > 2) extra += 0.045 * s.voices - 0.06; // A's voice taken away: nothing clashes
        const taste = (TASTE[famA][kind] ?? 0) * 0.5 + (TASTE[famB][kind] ?? 0) * 0.5;
        const time = soon ? -(la.at - now) / 14 : -Math.abs(heard - target) / (heard > target ? 150 : 130);
        const again = kind === 'break' ? 0.17 * Math.min(4, rush) + rise(lb, linesB) - 0.1 : last.at(-1) === kind ? -0.12 : 0; const long = LONG[famB][n] ?? 0;
        const score = s.score + exitScore(la, played) + (kind === 'swap' ? 0.35 : 0) + lb.good + taste + long + time + again + extra;
        if (!best || score > best.score) best = { kind, la, lb, shape, score, voices: s.voices };
      }
    }
  }
  return best && finish(best, A, B, o);
}

/** Nothing fits (the end of A is near): B starts on A's next line, or bar, in an echo. */
function lastWay(A, B, o) {
  const now = o.now ?? o.from ?? 0; const t = now + Math.min(o.margin ?? 8, 1.5);
  let la = linesOf(A).find((l) => l.at >= t);
  if (!la) { const k = Math.ceil((A.grid.indexAt(t) - A.profile.i0) / 4) * 4; la = { k, at: A.grid.timeOf(A.profile.i0 + k) }; }
  const lb = linesOf(B).find((l) => l.after && hasKick(l.after)) ?? linesOf(B)[0];
  return finish({ kind: 'echo', la, lb, shape: SHAPES.echo(), score: 0, voices: 0 }, A, B, o);
}
function finish({ kind, la, lb, shape, score, voices }, A, B, o) {
  const mute = !!o.mute && voices > 2;
  return {
    kind, line: { a: la.at, b: lb.at }, pre: shape.pre, post: shape.post, free: !!shape.free, mute,
    a: mute ? { ...shape.a, vox: [[-shape.pre, 1], [-shape.pre + 1, 0]] } : shape.a, b: shape.b,
    outAt: r3(la.at - (shape.pre * 60) / A.bpm), inAt: r3(lb.at - (shape.pre * 60) / B.bpm), score: Math.round(score * 100) / 100, voices,
    from: la.before?.what ?? null, into: lb.after?.what ?? null,
  };
}
