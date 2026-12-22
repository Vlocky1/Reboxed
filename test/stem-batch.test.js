import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsStems, stemsBytes, newestFirst, longTime, Pace, LONGEST } from '../src/shared/stem-batch.js';

test('what is left to do: by quality, without the missing files and the long mixes', () => {
  const t = (o) => ({ duration: 200, ...o });
  assert.equal(needsStems(t({}), 'hq'), true);
  assert.equal(needsStems(t({ stems: 'fast' }), 'hq'), true, 'FAST stems are made again in HQ');
  assert.equal(needsStems(t({ stems: 'fast' }), 'fast'), false);
  assert.equal(needsStems(t({ stems: 'hq' }), 'fast'), false, 'HQ stems are never replaced by FAST ones');
  assert.equal(needsStems(t({ missing: true }), 'hq'), false);
  assert.equal(needsStems(t({ duration: LONGEST + 1 }), 'hq'), false);
  assert.equal(needsStems({}, 'fast'), true, 'a track whose length is not known yet');
});

test('room and time', () => {
  assert.equal(Math.round(stemsBytes(240, { format: 'mp3', kbps: 320 }) / 1e6), 38);
  assert.equal(Math.round(stemsBytes(300, { format: 'wav' }) / 1e6), 212);
  assert.deepEqual([5, 61, 45 * 60, 3600, 3 * 3600 + 7 * 60, 11.4 * 3600].map(longTime), ['1 min', '1 min', '45 min', '1 h', '3 h 05', '11 h 30']);
  assert.deepEqual(newestFirst([{ id: 1, dateAdded: '2024-01-01' }, { id: 2 }, { id: 3, dateAdded: '2026-05-01' }]).map((t) => t.id), [3, 1, 2]);
});

test('pace: over the last tracks, pauses left out', () => {
  const p = new Pace(3);
  p.reset(100);
  assert.equal(p.speed, null);
  p.add(110, 200);
  assert.equal(p.speed, 20);
  p.add(120, 200); // paused at 120, going on at 5000
  p.reset(5000);
  assert.equal(p.speed, 20);
  p.add(5010, 400);
  assert.equal(Math.round(p.speed * 10) / 10, 26.7);
  for (let i = 1; i <= 5; i++) p.add(5010 + i * 10, 100);
  assert.equal(p.speed, 10, 'the last three only');
});
