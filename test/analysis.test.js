import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findGrid, listen, tableOf, tidyBpm } from '../src/shared/dsp/grid.js';
import { findPhrases } from '../src/shared/dsp/phrase.js';
import { timesInto } from '../src/shared/dsp/tempo.js';
import { cutBars } from '../src/shared/dsp/structure.js';
import { Beatgrid, bar1Index } from '../src/shared/beatgrid.js';

// ---- a small studio: tracks made of kicks, claps, hats, bass and pads at known places ------------

const SR = 22050;
const noise = (() => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1; })();

/** Second-order filter, as the browser's. */
function biquad(x, type, f) {
  const w = (2 * Math.PI * f) / SR; const al = Math.sin(w) / (2 * 10 ** (1 / 20)); const c = Math.cos(w); const a0 = 1 + al;
  const [b0, b1, b2] = (type === 'low' ? [(1 - c) / 2, 1 - c, (1 - c) / 2] : [(1 + c) / 2, -1 - c, (1 + c) / 2]).map((v) => v / a0);
  const a1 = (-2 * c) / a0; const a2 = (1 - al) / a0; const y = new Float32Array(x.length); let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
  for (let i = 0; i < x.length; i++) { const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v; }
  return y;
}

/** What the analysis gets from a track: its bands, and the mono at 11025 Hz. */
function heard(x) {
  const mono = new Float32Array(x.length >> 1); for (let i = 0; i < mono.length; i++) mono[i] = (x[2 * i] + x[2 * i + 1]) / 2;
  return { sound: listen([biquad(x, 'low', 200), biquad(biquad(x, 'high', 200), 'low', 2000), biquad(x, 'high', 2000)], SR), mono };
}

const put = (out, t, len, f) => { const s = Math.round(t * SR); for (let j = 0; j < len * SR && s + j < out.length; j++) if (s + j >= 0) out[s + j] += f(j / SR); };
const kick = (out, t, g = 0.9) => put(out, t, 0.2, (u) => g * Math.exp(-u / 0.06) * Math.sin(2 * Math.PI * (48 * u + 6 * (1 - Math.exp(-u / 0.012)))) + (u < 0.004 ? 0.3 * g * noise() : 0));
const clap = (out, t, g = 0.35) => put(out, t, 0.12, (u) => g * noise() * Math.exp(-u / 0.03));
const hat = (out, t, g = 0.18) => put(out, t, 0.04, (u) => g * (noise() - noise()) * 0.7 * Math.exp(-u / 0.01));
const tone = (out, t, len, f, g) => put(out, t, len, (u) => g * Math.min(1, u / 0.01, (len - u) / 0.01) * (Math.sin(2 * Math.PI * f * u) + 0.4 * Math.sin(4 * Math.PI * f * u)));
const CHORDS = [[220, 261.6, 329.6], [174.6, 220, 261.6], [261.6, 329.6, 392], [196, 246.9, 293.7]];

/**
 * A club track. parts: [name, bars][]; `start`: silence before (s); `pickup`: bars of voice alone first.
 * name: 'intro' kicks and hats · 'break' chords only · 'drop' everything · 'outro' kicks
 */
function club(bpm, parts, { start = 0, pickup = 0 } = {}) {
  const p = 60 / bpm; const bars = pickup + parts.reduce((s, x) => s + x[1], 0); const out = new Float32Array(Math.ceil((start + bars * 4 * p + 0.5) * SR));
  for (let i = 0; i < out.length; i++) out[i] = 0.0005 * noise();
  let b = 0; for (; b < pickup; b++) for (let k = 0; k < 4; k++) tone(out, start + (4 * b + k) * p, p * 0.8, 500 + 60 * k, 0.12);
  for (const [name, n] of parts) for (let q = 0; q < n; q++, b++) {
    const t0 = start + b * 4 * p; const chord = CHORDS[Math.floor(q / 1) % 4];
    for (let k = 0; k < 4; k++) {
      const t = t0 + k * p;
      if (name !== 'break') kick(out, t, name === 'drop' ? 0.95 : 0.7);
      if (name === 'drop' && k % 2) clap(out, t);
      if (name === 'drop' || name === 'intro') hat(out, t + p / 2, name === 'drop' ? 0.25 : 0.12);
      if (name === 'drop') tone(out, t + p / 2, p * 0.45, chord[0] / 4, 0.35);
    }
    if (name === 'drop' || name === 'break') for (const f of chord) tone(out, t0, 4 * p, f, name === 'drop' ? 0.07 : 0.05);
  }
  return out;
}
const PARTS = [['intro', 16], ['break', 16], ['drop', 32], ['break', 8], ['drop', 16], ['outro', 16]];
const gridOf = (x, o) => { const { sound, mono } = heard(x); return { ...findGrid(sound, mono, SR / 2, o), sound, mono }; };
function phrasesOf({ sound, mono }, grid) {
  const g = new Beatgrid(grid); const b0 = Math.ceil(g.indexAt(-0.05)); const count = Math.floor(g.indexAt(mono.length / (SR / 2) + 0.05)) - b0; const at = (i) => g.timeOf(b0 + i);
  return findPhrases(tableOf(sound, mono, SR / 2, at, count), (4 - g.barPos(b0)) % 4, at);
}

// ---- tests -----------------------------------------------------------------------------------------

test('tempo, place of the beat and first beat of the bar', () => {
  for (const [bpm, start] of [[100, 0.35], [128, 0], [150, 0.713], [174, 0.2]]) {
    const { grid } = gridOf(club(bpm, [['intro', 8], ['break', 8], ['drop', 16], ['outro', 8]], { start }));
    assert.equal(grid.bpm, bpm); const g = new Beatgrid(grid);
    for (const bar of [0, 20, 38]) { // from one end of the track to the other
      const t = start + (bar * 240) / bpm; const i = Math.round(g.indexAt(t));
      assert.ok(Math.abs(g.timeOf(i) - t) < 0.006, `${bpm} BPM, bar ${bar}: ${((g.timeOf(i) - t) * 1000).toFixed(1)} ms off`);
      assert.equal(g.barPos(i), 0, `${bpm} BPM: first beat of the bar`);
    }
  }
});

test('a tempo that is not whole keeps its hundredths; the others are whole', () => {
  assert.equal(gridOf(club(127.4, [['intro', 16], ['drop', 32], ['outro', 8]])).grid.bpm, 127.4);
  assert.equal(tidyBpm(127.996, 300), 128);
  assert.equal(tidyBpm(127.985, 300), 127.99);
  assert.equal(tidyBpm(174.985, 200, 0.5), 175); // not steady: measured less finely
});

test('a range counts twice as fast or twice as slow, still from the first beat of the bar', () => {
  assert.deepEqual([timesInto(101, { min: 118, max: 235 }), timesInto(200, { min: 78, max: 155 }), timesInto(128, { min: 78, max: 155 }), timesInto(120, { min: 130, max: 150 })], [2, 0.5, 1, null]);
  const x = club(128, [['intro', 8], ['break', 8], ['drop', 16], ['outro', 8]], { start: 0.4 });
  for (const [range, bpm] of [[{ min: 48, max: 95 }, 64], [{ min: 198, max: 390 }, 256]]) {
    const { grid } = gridOf(x, { range }); assert.equal(grid.bpm, bpm); const g = new Beatgrid(grid); const i = Math.round(g.indexAt(0.4));
    assert.ok(Math.abs(g.timeOf(i) - 0.4) < 0.006); assert.equal(g.barPos(i), 0);
  }
});

test('phrases fall on their bars, and bar 1.1 on the first one', () => {
  const made = gridOf(club(128, PARTS, { start: 1.2 })); const r = phrasesOf(made, made.grid); const bar = 240 / 128;
  const lines = r.phrases.map((p) => Math.round((p.start - 1.2) / bar)); for (const b of [0, 16, 32, 64, 72, 88]) assert.ok(lines.includes(b), `a phrase starts at bar ${b} (${lines})`);
  assert.ok(r.phrases.every((p) => Math.abs((p.start - 1.2) / bar - Math.round((p.start - 1.2) / bar)) < 0.01));
  assert.ok(Math.abs(r.bar1 - 1.2) < 0.006); assert.equal(r.phrases[0].label, 'INTRO'); assert.equal(r.phrases.at(-1).label, 'OUTRO');
  assert.equal(r.phrases.find((p) => Math.round((p.start - 1.2) / bar) === 32).label, 'CHORUS');
  assert.equal(r.phrases[0].startBar, 0); assert.ok(r.phrases.every((p, i) => !i || p.startBar === r.phrases[i - 1].startBar + r.phrases[i - 1].bars));
});

test('bar 1.1 waits for the phrases when a bar or two of voice come first', () => {
  for (const pickup of [1, 2]) {
    const made = gridOf(club(128, PARTS, { start: 0.3, pickup })); const r = phrasesOf(made, made.grid); const at = 0.3 + (pickup * 240) / 128;
    assert.ok(Math.abs(r.bar1 - at) < 0.006, `${pickup} bar(s) first: 1.1 at ${r.bar1}, expected ${at}`);
    const g = new Beatgrid(made.grid); assert.equal(g.barPos(bar1Index(made.grid, r.bar1)), 0);
  }
});

test('the best cut goes through the likely lines and usual lengths', () => {
  const z = new Float32Array(64).fill(-4); for (const b of [16, 24, 40, 56]) z[b] = 3; z[33] = 0.5;
  assert.deepEqual(cutBars(z).lines, [16, 24, 40, 56]); assert.deepEqual(cutBars([]).lines, []);
});

test('a tempo that moves: followed beat by beat in dynamic, constant in normal', () => {
  const beats = []; let t = 0.3; while (t < 59) { beats.push(t); t += 60 / (120 + (12 * t) / 60); }
  const x = new Float32Array(60 * SR); beats.forEach((b, i) => { kick(x, b); if (i % 2) clap(x, b); hat(x, b + 0.23); });
  const { grid } = gridOf(x, { dynamic: true }); assert.ok(grid.beats?.length > 100); const g = new Beatgrid(grid);
  const good = beats.slice(4, -4).filter((b) => Math.abs(g.snap(b) - b) < 0.02).length / (beats.length - 8); assert.ok(good > 0.9, `${(100 * good).toFixed(0)} % of the beats within 20 ms`);
  assert.equal(gridOf(x).grid.beats, undefined); assert.equal(gridOf(club(126, [['intro', 16], ['drop', 16]]), { dynamic: true }).grid.beats, undefined);
});

test('nothing to hear: no grid, no crash', () => {
  assert.equal(gridOf(new Float32Array(3 * SR)).grid, null); const quiet = gridOf(new Float32Array(30 * SR));
  assert.ok(quiet.grid === null || quiet.grid.bpm > 0); assert.deepEqual(phrasesOf(quiet, { bpm: 120, firstBeat: 0, beat: 1 }).phrases.filter((p) => !(p.end > p.start)), []);
});

test('plain patterns: a kick alone, kicks and claps, a metronome', () => {
  const p = (bpm, f, seconds = 24) => { const x = new Float32Array(seconds * SR); for (let i = 0; i < x.length; i++) x[i] = 0.0005 * noise(); for (let b = 0, t = 0.25; t < seconds; b++, t += 60 / bpm) f(x, t, b); return gridOf(x).grid; };
  const right = (bpm, g, what) => { assert.equal(g?.bpm, bpm, what); const d = (((0.25 - g.firstBeat) * bpm) / 60 % 1 + 1.5) % 1 - 0.5; assert.ok(Math.abs(d) * (60 / bpm) < 0.006, `${what}: ${(1000 * d * 60 / bpm).toFixed(1)} ms`); };
  for (const bpm of [90, 100, 128, 140, 174]) right(bpm, p(bpm, (x, t) => kick(x, t)), `kick ${bpm}`);
  right(126, p(126, (x, t, b) => { kick(x, t); if (b % 2) clap(x, t); }), 'kick and clap');
  right(120, p(120, (x, t, b) => put(x, t, 0.03, (u) => (b % 4 ? 0.4 : 0.6) * Math.sin(2 * Math.PI * 1500 * u) * Math.exp(-u / 0.005))), 'metronome');
});

test('a held chord under the kicks does not change the tempo', () => {
  for (const bpm of [96, 120, 128, 145, 170]) { // its three notes swell together every 24 ms, as so many small attacks
    const x = new Float32Array(20 * SR); for (let t = 0.25; t < 20; t += 60 / bpm) kick(x, t);
    for (let i = 0; i < x.length; i++) for (const [f, g] of [[220, 0.1], [261.63, 0.06], [329.63, 0.06]]) x[i] += g * Math.sin((2 * Math.PI * f * i) / SR);
    assert.equal(gridOf(x).grid?.bpm, bpm);
  }
});

test('a track that starts on its first kick keeps its first bar', () => {
  const made = gridOf(club(140, PARTS, { start: 0 })); const r = phrasesOf(made, made.grid);
  assert.equal(made.grid.bpm, 140); assert.ok(Math.abs(r.bar1) < 0.006, `1.1 at ${r.bar1}`); assert.ok(Math.abs(r.phrases[0].start) < 0.006);
});

test('a simple form has its own lines and no other', () => {
  for (const [bpm, bars] of [[128, [16, 16, 16, 16]], [140, [8, 8, 8, 8]], [174, [16, 16, 32, 16]]]) {
    const made = gridOf(club(bpm, ['intro', 'break', 'drop', 'outro'].map((n, i) => [n, bars[i]]), { start: 0.3 })); const r = phrasesOf(made, made.grid); const bar = 240 / bpm;
    const want = [0, bars[0], bars[0] + bars[1], bars[0] + bars[1] + bars[2]]; assert.deepEqual(r.phrases.map((p) => Math.round((p.start - 0.3) / bar) + 0), want, `${bpm} BPM`);
  }
});
