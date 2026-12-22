// The phrases of a track, on its bars, and what the DJ can do with them by hand. How they are found and
// named is in structure.js. Mood "high" (club music): INTRO / UP / CHORUS / DOWN / OUTRO; "mid" (a song):
// INTRO / VERSE / CHORUS / BRIDGE / OUTRO.
import { cutBars, firstBar, heard, isClub, lineOdds, nameThem, openingBar } from './structure.js';

export const PHRASE_COLORS = {
  INTRO: '#3d7dff', UP: '#ff9a1f', CHORUS: '#ff3f6c', DOWN: '#25e6d6', OUTRO: '#5b6cff',
  VERSE: '#3fdc5a', BRIDGE: '#a24dff',
};

/**
 * Version of the phrase analysis stored with each track: 3 = learnt on real tracks, with bar 1.1 (1.59).
 * Older phrases, not edited by hand, are redone when the track is loaded.
 */
export const PHRASES_VERSION = 3;

/** Every phrase type, in the order the editing menu shows them. */
export const PHRASE_LABELS = ['INTRO', 'UP', 'VERSE', 'CHORUS', 'BRIDGE', 'DOWN', 'OUTRO'];

/** Number the phrases of each type in order (CHORUS 1, CHORUS 2…), as the analysis does. */
export function renumberPhrases(phrases) {
  const counts = {};
  return phrases.map((p) => { counts[p.label] = (counts[p.label] ?? 0) + 1; return { ...p, num: counts[p.label] }; });
}

/** Index of the phrase playing at time t, or -1. */
export const phraseAt = (phrases, t) => phrases.findIndex((p) => t >= p.start && t < p.end);

/** Give phrase i another type (hand correction). */
export function relabelPhrase(phrases, i, label) {
  return renumberPhrases(phrases.map((p, k) => (k === i ? { ...p, label } : p)));
}

/**
 * Cut phrase i in two at the bar nearest to time t (the second half keeps its type). Unchanged if
 * the cut would leave an empty part.
 */
export function splitPhrase(phrases, i, t) {
  const p = phrases[i];
  if (!p || !(p.bars > 1)) return phrases;
  const barLen = (p.end - p.start) / p.bars;
  const k = Math.round((t - p.start) / barLen);
  if (k <= 0 || k >= p.bars) return phrases;
  const cut = Math.round((p.start + k * barLen) * 1000) / 1000;
  const a = { ...p, end: cut, bars: k };
  const b = { ...p, start: cut, startBar: p.startBar + k, bars: p.bars - k };
  return renumberPhrases([...phrases.slice(0, i), a, b, ...phrases.slice(i + 1)]);
}

/** Join phrase i with the next one (the first one's type is kept). */
export function mergePhrase(phrases, i) {
  const a = phrases[i]; const b = phrases[i + 1];
  if (!a || !b) return phrases;
  return renumberPhrases([...phrases.slice(0, i), { ...a, end: b.end, bars: a.bars + b.bars }, ...phrases.slice(i + 2)]);
}

const r3 = (x) => Math.round(x * 1000) / 1000;

/**
 * Move the start of phrase i to time t (the previous phrase ends there). Bar counts follow the
 * phrases' own bar length. Unchanged when t would leave a phrase shorter than a beat.
 */
export function moveBoundary(phrases, i, t) {
  const p = phrases[i]; const prev = phrases[i - 1];
  if (!p || !prev) return phrases;
  const barOf = (x) => (x.end - x.start) / (x.bars || 1);
  if (t <= prev.start + barOf(prev) / 4 || t >= p.end - barOf(p) / 4) return phrases;
  const a = { ...prev, end: r3(t), bars: Math.max(1, Math.round((t - prev.start) / barOf(prev))) };
  const b = { ...p, start: r3(t), bars: Math.max(1, Math.round((p.end - t) / barOf(p))), startBar: a.startBar + a.bars };
  return [...phrases.slice(0, i - 1), a, b, ...phrases.slice(i + 1)];
}

/**
 * Shift every boundary between phrases by dt seconds (a beat, a bar…): the analysis put the sections
 * a bit off. The first phrase keeps its start and the last its end (no hole at the start of the track,
 * nothing past its end); bar counts follow.
 */
export function shiftPhrases(phrases, dt) {
  if (phrases.length < 2) return phrases;
  const lens = phrases.map((p) => (p.end - p.start) / (p.bars || 1)).sort((a, b) => a - b);
  const bar = lens[lens.length >> 1] || 1;
  const last = phrases.length - 1;
  const moved = phrases.map((p, i) => ({ ...p, start: i === 0 ? p.start : r3(p.start + dt), end: i === last ? p.end : r3(p.end + dt) }))
    .filter((p) => p.end - p.start > bar / 8);
  let startBar = moved[0]?.startBar ?? 0;
  return moved.map((p) => { const bars = Math.max(1, Math.round((p.end - p.start) / bar)); const q = { ...p, bars, startBar }; startBar += bars; return q; });
}

const NAMES = { high: ['INTRO', 'UP', 'CHORUS', 'DOWN', 'OUTRO'], mid: ['INTRO', 'VERSE', 'CHORUS', 'BRIDGE', 'OUTRO'] };

/**
 * The phrases of a track, on the bars of its grid.
 * @param {{map: Float32Array, count: number, found: Float32Array}} table the beats (grid.js tableOf)
 * @param {number} first beat of the table that starts a bar
 * @param {(i: number) => number} timeOf time (s) of a beat of the table
 * @returns {{mood: 'high'|'mid', phrases: {start: number, end: number, startBar: number, bars: number, label: string, num: number}[], bar1?: number}}
 *   bar1: where bar 1.1 is (s)
 */
export function findPhrases({ map, count, found }, first, timeOf) {
  const from = openingBar(map, count, first); const [, end] = heard(map, count);
  const bars = Math.min(Math.ceil((end - from) / 4), Math.floor((count - from) / 4));
  if (!(bars >= 8)) return { mood: 'mid', phrases: [] };
  const { lines } = cutBars(lineOdds(found, from + 4 * bars, from));
  const T = (timeOf(from + 4 * bars) - timeOf(from)) / (4 * bars);
  const cuts = [0, ...lines, bars]; const beats = cuts.map((b) => from + 4 * b);
  const mood = isClub(map, count, T) ? 'high' : 'mid'; const names = nameThem(map, count, beats, T, mood === 'high');
  const phrases = names.map((k, i) => ({ start: r3(Math.max(0, timeOf(beats[i]))), end: r3(timeOf(beats[i + 1])), startBar: cuts[i], bars: cuts[i + 1] - cuts[i], label: NAMES[mood][k], num: 1 }));
  return { mood, phrases: renumberPhrases(phrases), bar1: r3(timeOf(firstBar(map, found, count, first))) };
}
