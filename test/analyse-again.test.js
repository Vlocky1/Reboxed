import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GRID_ENGINE, gridOwner, sameGrid, toAnalyse } from '../src/shared/analyse-again.js';
import { constantFromBeats, doubleGrid, shiftGrid } from '../src/shared/beatgrid.js';

const g = { bpm: 128, firstBeat: 0.213, beat: 1 };

test('the same grid: same beats, same bars', () => {
  assert.ok(sameGrid(g, { ...g })); assert.ok(sameGrid(g, { bpm: 128, firstBeat: 0.213 + 60 / 128, beat: 2 })); // counted from another beat
  assert.ok(!sameGrid(g, { ...g, beat: 2 })); assert.ok(!sameGrid(g, shiftGrid(g, 0.01))); assert.ok(!sameGrid(g, { ...g, bpm: 128.02 })); assert.ok(!sameGrid(g, doubleGrid(g)));
  assert.ok(sameGrid(shiftGrid(g, -0.025), g, 0.025)); assert.ok(!sameGrid(g, null));
});

test('whose is a grid', () => {
  const made = { beatgrid: g, bpmConfidence: 0.8 };
  assert.equal(gridOwner({}, null), 'none');
  assert.equal(gridOwner({ beatgrid: g, gridLocked: true }, made), 'locked');
  assert.equal(gridOwner({ beatgrid: g, gridEngine: GRID_ENGINE }, made), 'new');
  assert.equal(gridOwner({ beatgrid: g }, made), 'old');
  assert.equal(gridOwner({ beatgrid: g }, { ...made, bpmConfidence: 1 }), 'old'); // analysed a second time on its own grid
  assert.equal(gridOwner({ beatgrid: shiftGrid(g, 0.01) }, made), 'moved');
  assert.equal(gridOwner({ beatgrid: { ...g, beat: 3 } }, made), 'moved');
  assert.equal(gridOwner({ beatgrid: g, source: 'rekordbox' }, { ...made, bpmConfidence: 1 }), 'imported');
  assert.equal(gridOwner({ beatgrid: g, source: 'rekordbox' }, null), 'imported');
  assert.equal(gridOwner({ beatgrid: g, source: 'rekordbox' }, made), 'old'); // imported without a grid: made here
  assert.equal(gridOwner({ beatgrid: shiftGrid(g, -0.025), rbLead: 0.025, source: 'rekordbox' }, { ...made, bpmConfidence: 1 }), 'imported'); // put on the clock of the sound
  const moving = { bpm: 128, firstBeat: 0, beat: 1, beats: Array.from({ length: 400 }, (_, i) => i * 0.46875 + 0.004 * Math.sin(i / 40)) };
  assert.equal(gridOwner({ beatgrid: constantFromBeats(moving).grid }, { beatgrid: moving, bpmConfidence: 0.7 }), 'old'); // made constant by the setting
});

test('what is analysed again: never the locked, moved and done ones; the imported ones when asked', () => {
  const l = ['none', 'locked', 'new', 'moved', 'imported', 'old'].map((owner) => ({ id: owner, owner }));
  assert.deepEqual(toAnalyse(l), ['none', 'old']); assert.deepEqual(toAnalyse(l, { imported: true }), ['none', 'imported', 'old']);
});
