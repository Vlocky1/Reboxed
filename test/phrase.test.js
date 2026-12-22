import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCues } from '../src/shared/autocues.js';
import { Beatgrid } from '../src/shared/beatgrid.js';

const BPM = 128;
const P = 60 / BPM;

test('intelligent cues from phrases', () => {
  const grid = new Beatgrid({ bpm: BPM, firstBeat: 0, beat: 1 });
  const phrases = { phrases: [
    { start: 0, end: 30, label: 'INTRO', num: 1, bars: 16 },
    { start: 30, end: 45, label: 'DOWN', num: 1, bars: 8 },
    { start: 45, end: 75, label: 'CHORUS', num: 1, bars: 16 },
    { start: 75, end: 90, label: 'OUTRO', num: 1, bars: 8 },
  ] };
  const cues = createCues(phrases, grid, [{ kind: 'hot', slot: 0, start: 1.5, name: 'mine' }]);
  const hot = cues.filter((c) => c.kind === 'hot').sort((a, b) => a.slot - b.slot);
  assert.deepEqual(hot.map((c) => [c.slot, c.name]), [[0, 'mine'], [1, 'CHORUS'], [2, 'DOWN'], [3, 'OUTRO'], [4, 'INTRO LOOP']]);
  assert.equal(hot[4].end, 32 * P);
  assert.deepEqual(cues.filter((c) => c.kind === 'memory').map((c) => c.name), ['INTRO 1', 'DOWN 1', 'CHORUS 1', 'OUTRO 1']);
  const over = createCues(phrases, grid, [{ kind: 'hot', slot: 0, start: 1.5 }], { overwrite: true, introLoop: false });
  assert.equal(over.find((c) => c.slot === 0).name, 'INTRO');
  assert.equal(createCues(phrases, grid, cues).length, cues.length); // idempotent
});
