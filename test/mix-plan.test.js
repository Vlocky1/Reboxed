// Transitions on the blocks of 32 beats: the blocks of a track, and the way chosen from one to the next.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blocksOf } from '../src/shared/mix-blocks.js';
import { linesOf, planMix, playFor } from '../src/shared/mix-plan.js';

const FORM = [['INTRO', 12, 1, 0.3], ['UP', 8, 0, 0.6], ['CHORUS', 16, 1, 1], ['DOWN', 8, 0, 0.6], ['CHORUS', 16, 1, 1], ['OUTRO', 16, 1, 0.2]]; // [name, bars, kick, music]

/** A track as its analysis keeps it: waveform and phrases, from its form. */
export function made(id, { bpm = 128, key = '8A', genre = 'House', form = FORM, first = 0, beat = 1, v = 3, vocals = null } = {}) {
  const P = 60 / bpm; const pps = 150; const bars = form.reduce((s, f) => s + f[1], 0); const duration = first + bars * 4 * P + 1;
  const [low, mid, high] = [0, 1, 2].map(() => new Uint8Array(Math.ceil(duration * pps))); const phrases = []; let bar = 0;
  for (const [label, n, kick, music] of form) {
    const start = first + bar * 4 * P; phrases.push({ label, start, end: start + n * 4 * P, bars: n });
    for (let k = 0; k < n * 4; k++) {
      const a = Math.round((start + k * P) * pps); const z = Math.round((start + (k + 1) * P) * pps);
      for (let i = a; i < z; i++) { const u = (i - a) / pps; low[i] = kick ? 255 * Math.exp(-u / 0.3) : 12; mid[i] = 40 + 200 * music; high[i] = (kick ? 90 : 30) + 120 * music * Math.exp(-u / 0.1); }
    }
    bar += n;
  }
  const t = { id, title: id, genre, bpm, key, duration, beatgrid: { bpm, firstBeat: first, beat } };
  const a = { waveform: { pps, low, mid, high }, phrases: { v, phrases }, vocals };
  return { t, a, S: blocksOf(t, a) };
}
const A = made('a'); const B = made('b', { bpm: 126, key: '9A' });
const beatOf = (S, t) => Math.round(S.grid.indexAt(t));

test('the blocks: 32 beats, counted again from each phrase, named by what plays', () => {
  assert.deepEqual(A.S.blocks.map((b) => [b.k, b.beats, b.what]), [[0, 32, 'groove'], [32, 16, 'groove'], [48, 32, 'build'], [80, 32, 'drop'], [112, 32, 'drop'], [144, 32, 'build'], [176, 32, 'drop'], [208, 32, 'drop'], [240, 32, 'groove'], [272, 32, 'groove']]);
  assert.ok(Math.abs(A.S.blocks[3].at - (80 * 60) / 128) < 1e-6);
  // a track that starts late, with a pick-up before its first bar: still the lines of its phrases
  const late = made('late', { first: 1.3, beat: 1 }); assert.deepEqual(late.S.blocks.map((b) => b.beats), A.S.blocks.map((b) => b.beats)); assert.ok(Math.abs(late.S.blocks[3].at - A.S.blocks[3].at - 1.3) < 1e-6);
  assert.equal(blocksOf(A.t, { phrases: A.a.phrases }), null); assert.equal(blocksOf({ ...A.t, beatgrid: null }, A.a), null);
});

test('phrases of the engine before: the lines come from the waveform, on the real bars', () => {
  const old = made('old', { v: 2, beat: 3 }); // a grid whose first beat of the bar is wrong
  assert.ok(old.S.blocks.some((b) => b.what === 'drop' && Math.abs(b.at - (80 * 60) / 128) < 1e-6), JSON.stringify(old.S.blocks.map((b) => [b.at, b.what])));
});

test('a transition leaves on a line, after the last drop, and lands on a drop', () => {
  const p = planMix(A.t, B.t, A.S, B.S, playFor(A.S)); const lines = (S) => linesOf(S).map((l) => l.at);
  assert.ok(lines(A.S).includes(p.line.a) && lines(B.S).includes(p.line.b));
  assert.equal(beatOf(A.S, p.line.a), 240, 'where its last drop ends'); assert.equal(beatOf(B.S, p.line.b), 80, 'on the first drop of the other');
  assert.ok(Math.abs(p.outAt - (p.line.a - (p.pre * 60) / 128)) < 0.002);
  for (const c of [...Object.values(p.a), ...Object.values(p.b)]) for (let i = 1; i < c.length; i++) assert.ok(c[i][0] > c[i - 1][0], JSON.stringify(c)); // curves go forward
});

test('shorter: about that long; late in the track: still a transition ahead', () => {
  const long = made('long', { form: [...FORM.slice(0, 5), ...FORM.slice(1, 5), ...FORM.slice(1)] }); const p = planMix(long.t, B.t, long.S, B.S, playFor(long.S, 90));
  assert.ok(p.line.a >= 50 && p.line.a <= 153, String(p.line.a)); assert.ok(planMix(long.t, B.t, long.S, B.S, playFor(long.S)).line.a > 200);
  for (const now of [100, 125, 140]) { const q = planMix(A.t, B.t, A.S, B.S, { ...playFor(A.S), now, margin: 2 }); assert.ok(q && q.outAt >= now + 1.4, `${now}: ${q?.outAt}`); }
});

test('tempos: half time counted the same way; too far apart: an echo, each at its own speed', () => {
  const slow = made('slow', { bpm: 75, genre: 'Rap' }); const fast = made('fast', { bpm: 150, genre: 'Rap' });
  const p = planMix(fast.t, slow.t, fast.S, slow.S, playFor(fast.S)); assert.notEqual(p.kind, 'echo'); assert.equal(p.per, 1);
  const q = planMix(slow.t, fast.t, slow.S, fast.S, playFor(slow.S)); assert.notEqual(q.kind, 'echo'); assert.equal(q.per, 2);
  assert.equal(planMix(slow.t, fast.t, slow.S, fast.S, { ...playFor(slow.S), halves: false }).kind, 'echo');
  const far = planMix(A.t, fast.t, A.S, fast.S, playFor(A.S)); assert.equal(far.kind, 'echo'); assert.equal(far.free, true);
});

test('a kick from end to end: kick over kick, the basses change hands; a voice taken away when two would sing', () => {
  const flat = [['INTRO', 16, 1, 0.3], ['CHORUS', 16, 1, 0.8], ['CHORUS', 32, 1, 0.8], ['OUTRO', 16, 1, 0.3]]; const [m, n] = ['m', 'n'].map((id) => made(id, { genre: 'Techno', form: flat }));
  const q = planMix(m.t, n.t, m.S, n.S, playFor(m.S)); assert.ok(q.pre >= 16, `${q.kind} ${q.pre}`); assert.equal(q.b.low[0][1], 0); assert.equal(q.a.low.at(-1)[1], 0); // never two basses
  const [x, y] = ['x', 'y'].map((id) => made(id, { vocals: [[0, 40], [60, 140]] })); const o = { ...playFor(x.S), mute: true }; const p = planMix(x.t, y.t, x.S, y.S, o);
  if (p.voices > 2) { assert.equal(p.mute, true); assert.equal(p.a.vox.at(-1)[1], 0); } else assert.equal(p.mute, false);
});
