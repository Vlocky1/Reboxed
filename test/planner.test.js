// PLANNER: energy scale, transitions, suggestions, sorting and map positions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { energyScale, keyRelation, bpmGap, transition, suggestNext, suggestMatching, magicSort, planStats, mapPositions, inZone, targetAt, CURVE_IDS, keyColor } from '../src/shared/planner.js';

/** A track with a fingerprint: chroma peak at `note`, then brightness, loudness, lows, highs, attacks, dynamics. */
function track(id, { bpm = 124, key = '8A', note = 0, attacks = 0.5, loud = 0.8, bright = 0.6, duration = 360, artist = id } = {}) {
  const chroma = Array.from({ length: 12 }, (_, i) => (i === note ? 0.9 : 0.2));
  return { id, title: id, artist, bpm, key, duration, features: [...chroma, bright, loud, 0.4, 0.3, attacks, 0.4] };
}

test('energy: 1 to 10 ranked within the library, unanalysed tracks left out', () => {
  const calm = track('calm', { attacks: 0.1, loud: 0.4, bright: 0.3, bpm: 95 });
  const mid = track('mid', { attacks: 0.5 });
  const hard = track('hard', { attacks: 0.95, loud: 1, bright: 0.9, bpm: 140 });
  const e = energyScale([hard, mid, calm, { id: 'raw', bpm: 120 }]);
  assert.equal(e.get('calm'), 1);
  assert.equal(e.get('hard'), 10);
  assert.ok(e.get('mid') > 1 && e.get('mid') < 10);
  assert.equal(e.has('raw'), false);
});

test('keys and tempo: harmonic relations and the gap with double / half time', () => {
  assert.equal(keyRelation('8A', '8A'), 'same');
  assert.equal(keyRelation('8A', '9A'), 'good');
  assert.equal(keyRelation('8A', '8B'), 'good');
  assert.equal(keyRelation('8A', '10A'), 'boost');
  assert.equal(keyRelation('12A', '2A'), 'boost');
  assert.equal(keyRelation('8A', '3B'), 'clash');
  assert.equal(keyRelation('', '3B'), null);
  assert.ok(bpmGap(124, 124) < 0.01);
  assert.ok(Math.abs(bpmGap(120, 126) - 5) < 0.01);
  assert.ok(bpmGap(70, 140) < 0.01, 'half time');
  assert.equal(bpmGap(0, 120), null);
});

test('transition: compatible key and tempo score above a clash', () => {
  const a = track('a', { key: '8A', bpm: 124 });
  const good = transition(a, track('b', { key: '9A', bpm: 125 }));
  const bad = transition(a, track('c', { key: '3B', bpm: 140, note: 6 }));
  assert.ok(good.score > bad.score + 0.3, `${good.score} vs ${bad.score}`);
  assert.equal(bad.key, 'clash');
});

test('suggestions: Next follows the last track, Matching the whole plan, never a track already in it', () => {
  const plan = [track('p1', { key: '8A', bpm: 124 }), track('p2', { key: '9A', bpm: 125 })];
  const pool = [...plan, track('fit', { key: '9A', bpm: 125 }), track('far', { key: '2B', bpm: 90, note: 7, attacks: 0.1 })];
  const next = suggestNext(plan, pool);
  assert.equal(next[0].track.id, 'fit');
  assert.ok(next.every((s) => !['p1', 'p2'].includes(s.track.id)));
  assert.equal(suggestMatching(plan, pool)[0].track.id, 'fit');
  assert.ok(suggestNext([], pool).length, 'an empty plan still gets suggestions');
});

test('magic sort: the first track stays, clashing jumps are avoided', () => {
  const plan = [track('s', { key: '8A', bpm: 120 }), track('far', { key: '2B', bpm: 132, note: 6 }), track('n1', { key: '9A', bpm: 121 }), track('n2', { key: '10A', bpm: 123 }), track('n3', { key: '1B', bpm: 130, note: 5 })];
  const sorted = magicSort(plan);
  assert.equal(sorted[0].id, 's');
  assert.equal(sorted.length, plan.length);
  assert.deepEqual(new Set(sorted.map((t) => t.id)), new Set(plan.map((t) => t.id)));
  assert.equal(sorted[1].id, 'n1');
  assert.deepEqual(magicSort(plan.slice(0, 2)).map((t) => t.id), ['s', 'far']);
});

test('stats: counts, mixed duration, BPM range and clashes', () => {
  const plan = [track('a', { bpm: 122, artist: 'X' }), track('b', { bpm: 126, artist: 'x ' }), track('c', { bpm: 128, key: '3B', artist: 'Y' })];
  const s = planStats(plan, energyScale(plan));
  assert.equal(s.tracks, 3);
  assert.equal(s.artists, 2);
  assert.equal(s.seconds, 1080);
  assert.deepEqual(s.bpm, [122, 128]);
  assert.equal(s.clashes, 1);
});

test('curves: every target stays within 1..10, free has none', () => {
  for (const c of CURVE_IDS) for (let i = 0; i < 12; i++) { const v = targetAt(c, i, 12); assert.ok(v == null || (v >= 1 && v <= 10), `${c} ${v}`); }
  assert.equal(targetAt('free', 2, 10), null);
  assert.ok(targetAt('warmup', 9, 10) > targetAt('warmup', 0, 10));
});

test('map: every mode places tracks in 0..1, sound map keeps alike tracks closer', () => {
  const tracks = [
    ...[0, 1, 2, 3].map((i) => track(`house${i}`, { note: 0, bpm: 124 + i * 0.3, attacks: 0.5 + i * 0.01 })),
    ...[0, 1, 2, 3].map((i) => track(`dnb${i}`, { note: 7, bpm: 172 + i, attacks: 0.95, bright: 0.9, key: '3B' })),
    { id: 'nokey', bpm: 120 },
  ];
  for (const mode of ['sound', 'tempo', 'key']) {
    const pos = mapPositions(tracks, mode);
    assert.ok(pos.size >= 8, mode);
    for (const p of pos.values()) assert.ok(p.x >= -0.02 && p.x <= 1.02 && p.y >= -0.02 && p.y <= 1.02, `${mode} ${p.x},${p.y}`);
    assert.equal(pos.has('nokey'), false);
  }
  const pos = mapPositions(tracks, 'sound');
  const dist = (a, b) => Math.hypot(pos.get(a).x - pos.get(b).x, pos.get(a).y - pos.get(b).y);
  assert.ok(dist('house0', 'house1') < dist('house0', 'dnb0'));
  const zone = inZone(pos, pos.get('house0').x - 0.01, pos.get('house0').y - 0.01, pos.get('house0').x + 0.01, pos.get('house0').y + 0.01);
  assert.ok(zone.includes('house0'));
  assert.notEqual(keyColor('8A'), keyColor('8B'));
});
