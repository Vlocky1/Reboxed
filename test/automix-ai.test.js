// AI Automix: what is sent (no audio), and the plan checked before the Automix plays it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { automixPrompt, parseAutomixPlan, trackSummary, STYLES } from '../src/shared/automix-ai.js';

const T = [
  { title: 'Intro', artist: 'A', bpm: 124, key: '8A', duration: 300, genre: 'House', path: 'C:\\secret\\a.mp3', cues: [{ kind: 'hot', slot: 0, start: 32, name: 'Drop' }, { kind: 'mixout', start: 260 }] },
  { title: 'Peak', artist: 'B', bpm: 126, key: '9A', duration: 240 },
  { title: 'Close', artist: 'C', bpm: 125, key: '8B', duration: 200 },
];

test('the request: names, BPM, keys, lengths and cue times; never the file path', () => {
  const p = automixPrompt(T);
  assert.match(p, /"title":"Intro"/);
  assert.match(p, /"cues":\["A \\"Drop\\"@32s","mixout@260s"\]/);
  assert.doesNotMatch(p, /secret|a\.mp3/);
  for (const s of Object.keys(STYLES)) assert.match(p, new RegExp(`"${s}"`));
  assert.match(automixPrompt(T, { keepOrder: true }), /Keep the order of the list/);
  assert.deepEqual(Object.keys(trackSummary(T[1], 1)), ['i', 'title', 'artist', 'genre', 'bpm', 'key', 'seconds']);
});

test('the plan: order without repeats (missing tracks appended), times inside the tracks, known lengths and styles', () => {
  const answer = JSON.stringify({ order: [2, 0, 2, 7], transitions: [
    { from: 2, to: 0, outAt: 150, inAt: 16, beats: 32, style: 'bass_swap', why: 'same key family' },
    { from: 0, to: 1, outAt: 10, inAt: 999, beats: 12, style: 'scratch' },
  ] });
  const plan = parseAutomixPlan(answer, T, { beats: 16 });
  assert.deepEqual(plan.order, [2, 0, 1]);
  assert.deepEqual(plan.transitions.get('2>0'), { outAt: 150, inAt: 16, beats: 32, style: 'bass_swap', why: 'same key family' });
  assert.deepEqual(plan.transitions.get('0>1'), { outAt: null, inAt: null, beats: 16, style: 'fade', why: '' }, 'out of range: the Automix decides');
  assert.equal(plan.transitions.size, 2);
  assert.equal(plan.understood, true);
});

test('keep the order, or an answer that is not JSON: the list order and plain blends', () => {
  const kept = parseAutomixPlan(JSON.stringify({ order: [2, 1, 0] }), T, { keepOrder: true });
  assert.deepEqual(kept.order, [0, 1, 2]);
  const junk = parseAutomixPlan('sorry, no idea', T);
  assert.equal(junk.understood, false);
  assert.deepEqual(junk.order, [0, 1, 2]);
  assert.deepEqual([...junk.transitions.values()].map((x) => x.style), ['fade', 'fade']);
  assert.equal(parseAutomixPlan('```json\n{"order":[1,0,2]}\n```', T).order.join(), '1,0,2', 'code fences are accepted');
});
