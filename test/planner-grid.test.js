// PLANNER: danceability, chains of linked tracks, grid filters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { danceability, linkChain, gridFilter } from '../src/shared/planner.js';

// 12 chroma, brightness, rms, low ratio, high, onsets per beat / 4, dynamics
const feat = ({ rms = 0.6, low = 0.4, onsets = 0.4, dyn = 0.2 } = {}) => [...new Array(12).fill(0.28), 0.6, rms, low, 0.3, onsets, dyn];

test('danceability: a steady 124 BPM groove beats a slow, sparse, uneven track', () => {
  const groove = danceability({ bpm: 124, features: feat() });
  const ballad = danceability({ bpm: 70, features: feat({ low: 0.08, onsets: 0.05, dyn: 0.8, rms: 0.3 }) });
  assert.ok(groove >= 85, `groove ${groove}`);
  assert.ok(ballad <= 45, `ballad ${ballad}`);
  assert.ok(danceability({ bpm: 62, features: feat() }) > 80, 'half time counts as its double');
  assert.equal(danceability({ bpm: 124 }), null);
});

test('a chain of linked tracks comes out in playing order, from one end', () => {
  const links = [{ a: 'b', b: 'c' }, { a: 'a', b: 'b' }, { a: 'c', b: 'd' }, { a: 'x', b: 'y' }];
  assert.deepEqual(linkChain(links, 'c'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(linkChain(links, 'y'), ['x', 'y']);
  assert.deepEqual(linkChain(links, 'z'), ['z']);
  // a branch follows the main line
  assert.deepEqual(linkChain([...links, { a: 'b', b: 'e' }], 'a').slice(0, 2), ['a', 'b']);
  assert.equal(linkChain([...links, { a: 'b', b: 'e' }], 'a').length, 5);
});

test('grid filters: danceability and energy ranges, BPM (double / half time), keys', () => {
  const tracks = [
    { id: 't1', bpm: 124, key: '8A', features: feat() },
    { id: 't2', bpm: 64, key: '9A', features: feat() },
    { id: 't3', bpm: 140, key: '3B', features: feat({ low: 0.05, onsets: 0.05, dyn: 0.9 }) },
    { id: 't4', bpm: 0, key: '', features: null },
  ];
  const energy = new Map([['t1', 8], ['t2', 4], ['t3', 6]]);
  assert.equal(gridFilter(tracks, {}, energy).length, 4);
  assert.deepEqual(gridFilter(tracks, { dance: [70, 100] }, energy).map((t) => t.id), ['t1', 't2']);
  assert.deepEqual(gridFilter(tracks, { energy: [5, 10] }, energy).map((t) => t.id), ['t1', 't3']);
  assert.deepEqual(gridFilter(tracks, { bpm: [120, 130] }, energy).map((t) => t.id), ['t1', 't2']);
  assert.deepEqual(gridFilter(tracks, { keys: ['8A', '3B'] }, energy).map((t) => t.id), ['t1', 't3']);
});
