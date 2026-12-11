import test from 'node:test';
import assert from 'node:assert/strict';
import { bar1Index, barBeatAt, remapPhrases, shiftGrid, setDownbeatAt, doubleGrid } from '../src/shared/beatgrid.js';

const grid = { bpm: 120, firstBeat: 0.25, beat: 3 }; // beat 0 at 0.25 s is the 3rd of its bar

test('bar 1.1 is the first downbeat from the start, or the downbeat nearest the one the DJ set', () => {
  assert.equal(bar1Index(grid), 2); // beats 0,1 = 3rd and 4th of a bar: beat 2 is a downbeat
  assert.equal(bar1Index(grid, 0.25 + 6 * 0.5), 6); // beat 6 is a downbeat
  assert.equal(bar1Index(grid, 0.25 + 7 * 0.5), 6); // beat 7 (2nd of its bar) → back to 6
  assert.equal(bar1Index(grid, 0.25 + 9 * 0.5), 10); // beat 9 (4th) → next downbeat
});

test('bars and beats count from 1.1, negative before it', () => {
  const t = (i) => 0.25 + i * 0.5 + 0.01;
  assert.deepEqual(barBeatAt(grid, t(2)), { bar: 1, beat: 1 });
  assert.deepEqual(barBeatAt(grid, t(7)), { bar: 2, beat: 2 });
  assert.deepEqual(barBeatAt(grid, t(1)), { bar: -1, beat: 4 });
  assert.deepEqual(barBeatAt(grid, t(-2)), { bar: -1, beat: 1 });
  assert.deepEqual(barBeatAt(grid, t(-3)), { bar: -2, beat: 4 });
  assert.deepEqual(barBeatAt(grid, t(10), 0.25 + 10 * 0.5), { bar: 1, beat: 1 });
});

test('phrases follow a grid nudge and a new downbeat; a big tempo change asks for a new analysis', () => {
  const g = { bpm: 120, firstBeat: 0, beat: 1 };
  const phrases = [{ start: 0, end: 16, bars: 8, label: 'INTRO' }, { start: 16, end: 32, bars: 8, label: 'UP' }];
  const nudged = remapPhrases(phrases, g, shiftGrid(g, 0.02));
  assert.deepEqual(nudged.map((p) => [p.start, p.end, p.bars, p.label]), [[0.02, 16.02, 8, 'INTRO'], [16.02, 32.02, 8, 'UP']]);
  const down = setDownbeatAt(g, 0.5); // beat 1 becomes a downbeat: phrases move one beat
  const moved = remapPhrases(phrases, g, down);
  assert.deepEqual(moved.map((p) => [p.start, p.end]), [[0.5, 16.5], [16.5, 32.5]]);
  assert.equal(remapPhrases(phrases, g, doubleGrid(g)), null);
  assert.ok(remapPhrases(phrases, g, { ...g, bpm: 121 }));
});
