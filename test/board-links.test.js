// Links between tracks on the PLANNER free board, with a comment each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPairLink, removePairLink, setPairNote, prunePairLinks } from '../src/shared/planner.js';

test('board links: no self link, no duplicate either way, comment, removed, pruned', () => {
  let l = addPairLink([], 'a', 'b', 'drop on the break');
  l = addPairLink(l, 'b', 'a');
  l = addPairLink(l, 'a', 'a');
  l = addPairLink(l, 'b', 'c');
  assert.deepEqual(l, [{ a: 'a', b: 'b', note: 'drop on the break' }, { a: 'b', b: 'c', note: '' }]);
  l = setPairNote(l, 'c', 'b', 'filter out');
  assert.equal(l[1].note, 'filter out');
  assert.deepEqual(removePairLink(l, 'b', 'a').map((x) => x.b), ['c']);
  assert.equal(prunePairLinks(l, (id) => id !== 'c').length, 1);
  assert.deepEqual(addPairLink(undefined, 'x', 'y'), [{ a: 'x', b: 'y', note: '' }]);
});
