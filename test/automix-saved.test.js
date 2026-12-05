import test from 'node:test';
import assert from 'node:assert/strict';
import { mixToJson, mixFromJson, mixCoverage } from '../src/shared/automix-ai.js';

test('a saved AI set comes back as the same plan', () => {
  const plan = new Map([['a>b', { outAt: 300.5, inAt: 0.1, beats: 32, style: 'bass_swap', why: 'outro on intro' }], ['b>c', { outAt: 280, inAt: 15, beats: 16, style: 'filter' }]]);
  const json = JSON.parse(JSON.stringify({ transitions: mixToJson(plan) }));
  const back = mixFromJson(json);
  assert.deepEqual(back.get('a>b'), { outAt: 300.5, inAt: 0.1, beats: 32, style: 'bass_swap', why: 'outro on intro' });
  assert.equal(back.get('b>c').style, 'filter');
  assert.equal(mixFromJson(null), null);
  assert.equal(mixFromJson({ transitions: {} }), null);
});

test('coverage tells which transitions survive a reorder', () => {
  const plan = mixFromJson({ transitions: { 'a>b': { beats: 32 }, 'b>c': { beats: 16 } } });
  assert.deepEqual(mixCoverage(['a', 'b', 'c'], plan), { kept: 2, pairs: 2 });
  assert.deepEqual(mixCoverage(['b', 'a', 'c'], plan), { kept: 0, pairs: 2 });
  assert.deepEqual(mixCoverage(['a', 'b', 'd', 'c'], plan), { kept: 1, pairs: 3 });
});
