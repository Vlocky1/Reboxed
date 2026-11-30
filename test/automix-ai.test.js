// AI Automix: what is sent (beat grid, structure, cues, points on bars; no audio, no path), and the
// plan checked before the Automix plays it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { automixPrompt, parseAutomixPlan, trackSummary, mixPoints, snapBar, STYLES } from '../src/shared/automix-ai.js';
import { toBeatgrid } from '../src/shared/beatgrid.js';

// 120 BPM: a beat = 0.5 s, a bar = 2 s; bar 1 starts at 0.25 s
const grid = { bpm: 120, firstBeat: 0.25, beat: 1 };
const T = [
  { id: 'a', title: 'Intro', artist: 'A', bpm: 120, key: '8A', duration: 300, genre: 'House', path: 'C:\\secret\\a.mp3', beatgrid: grid,
    features: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.5, 0.82],
    cues: [{ kind: 'hot', slot: 0, start: 32.3, name: 'Drop' }, { kind: 'mixout', start: 256.1 }] },
  { id: 'b', title: 'Peak', artist: 'B', bpm: 120, key: '9A', duration: 240, beatgrid: grid },
  { id: 'c', title: 'Close', artist: 'C', bpm: 125, key: '8B', duration: 200 },
];
const PH = [
  { label: 'INTRO', start: 0.25, end: 32.25, bars: 16 }, { label: 'CHORUS', start: 32.25, end: 224.25, bars: 96 },
  { label: 'OUTRO', start: 224.25, end: 288.25, bars: 32 },
];
const analyses = [{ phrases: PH }, { phrases: [{ label: 'INTRO', start: 0.25, end: 64.25, bars: 32 }, { label: 'UP', start: 64.25, end: 200, bars: 68 }] }, {}];

test('points to mix: on bars, at phrases and cues, exits late and entries early', () => {
  const g = toBeatgrid(grid);
  assert.equal(snapBar(g, 33.1), 32.25);
  const p = mixPoints(T[0], PH);
  assert.deepEqual(p.out.map((x) => [x.id, x.at, x.bar]), [['o1', 224.25, 113], ['o2', 240.25, 121], ['o3', 256.25, 129], ['o4', 272.25, 137]]);
  assert.match(p.out[0].what, /OUTRO starts \(32 bars\)/);
  assert.match(p.out[2].what, /mixout cue/);
  assert.match(p.out[3].what, /start of the last 32-beat phrase/);
  assert.ok(p.out.every((x) => (x.bar - 1) % 8 === 0), 'every exit starts an 8-bar phrase');
  assert.deepEqual(p.in.map((x) => [x.id, x.at]), [['i1', 0.25], ['i2', 32.25]], 'first bar, then the drop cue / chorus on the same bar');
  assert.deepEqual(mixPoints(T[2]).in.map((x) => x.at), [0], 'no grid: the start');
});

test('the request: grid, structure, cues with bars, energy, points; never the file path', () => {
  const p = automixPrompt(T, { analyses });
  const s = trackSummary(T[0], 0, analyses[0]);
  assert.deepEqual(s.grid, { firstBar: 0.3, barSeconds: 2 });
  assert.equal(s.energy, 0.82);
  assert.deepEqual(s.structure, ['INTRO@0.3s/bar 1 16 bars', 'CHORUS@32.3s/bar 17 96 bars', 'OUTRO@224.3s/bar 113 32 bars']);
  assert.deepEqual(s.cues, ['A "Drop"@32.3s/bar 17', 'mixout@256.1s/bar 129']);
  assert.match(s.exits[0], /^o1: 224.3s bar 113, OUTRO starts/);
  assert.match(p, /"title":"Intro"/);
  assert.doesNotMatch(p, /secret|a\.mp3/);
  for (const k of Object.keys(STYLES)) assert.match(p, new RegExp(`"${k}"`));
  assert.match(automixPrompt(T, { keepOrder: true }), /Keep the order of the list/);
});

test('the plan: order without repeats, exits / entries from the ids, lengths that fit, known styles', () => {
  const answer = JSON.stringify({ order: [1, 0, 1, 7], transitions: [
    { from: 1, to: 0, out: 'o9', outAt: 151.1, in: 'i1', beats: 32, style: 'bass_swap', why: 'same key family' },
    { from: 0, to: 2, out: 'o4', in: 'i1', beats: 64, style: 'scratch' },
  ] });
  const plan = parseAutomixPlan(answer, T, { beats: 16, analyses });
  assert.deepEqual(plan.order, [1, 0, 2]);
  assert.deepEqual(plan.transitions.get('1>0'), { outAt: 150.25, inAt: 0.25, beats: 32, style: 'bass_swap', why: 'same key family' }, 'an unknown id: the time given, on a bar');
  assert.deepEqual(plan.transitions.get('0>2'), { outAt: 256.25, inAt: 0, beats: 64, style: 'fade', why: '' }, 'the music ends at 288 s: the exit moves back one phrase so the 64 beats asked fit');
  assert.equal(plan.understood, true);
  const late = parseAutomixPlan(JSON.stringify({ order: [1, 0, 2], transitions: [{ from: 1, to: 0, outAt: 201.1 }] }), T, { analyses });
  assert.equal(late.transitions.get('1>0').outAt, null, 'after the end of the music (200 s): the Automix decides');
  // a transition given for another pair keeps its exit for the same outgoing track; 8 beats become one 32-beat phrase
  const other = parseAutomixPlan(JSON.stringify({ order: [0, 1, 2], transitions: [{ from: 0, to: 2, out: 'o1', in: 'i1', beats: 8, style: 'fade' }] }), T, { analyses, beats: 32 });
  assert.deepEqual(other.transitions.get('0>1'), { outAt: 224.25, inAt: null, beats: 32, style: 'fade', why: '' });
  assert.equal(other.transitions.get('1>2').beats, 32, 'nothing given: one 32-beat phrase');
});

test('keep the order, or an answer that is not JSON: the list order and plain blends', () => {
  assert.deepEqual(parseAutomixPlan(JSON.stringify({ order: [2, 1, 0] }), T, { keepOrder: true }).order, [0, 1, 2]);
  const junk = parseAutomixPlan('sorry, no idea', T);
  assert.equal(junk.understood, false);
  assert.deepEqual(junk.order, [0, 1, 2]);
  assert.deepEqual([...junk.transitions.values()].map((x) => [x.style, x.outAt]), [['fade', null], ['fade', null]]);
  assert.equal(parseAutomixPlan('```json\n{"order":[1,0,2]}\n```', T).order.join(), '1,0,2', 'code fences are accepted');
});
