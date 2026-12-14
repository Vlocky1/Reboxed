import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkSet, readSets } from '../src/main/remashed.js';
import { parseAutomixPlan, MASHUP_STYLES, STYLES, automixPrompt, mixFromJson } from '../src/shared/automix-ai.js';

test('a Remashed set file is checked before it becomes a playlist', () => {
  assert.equal(checkSet({ app: 'Other', id: 'a' }), null);
  assert.equal(checkSet({ app: 'Remashed', id: '../x' }), null);
  const s = checkSet({ app: 'Remashed', id: 'set1', name: 'Friday', updated: 5, trackIds: ['a', 'b', 3], transitions: { 'a>b': { outAt: '120.5', inAt: 30, beats: 32, style: 'mashup', why: 'keys fit' }, bad: {}, 'b>c': { style: 'laser' } } });
  assert.deepEqual(s.trackIds, ['a', 'b']);
  assert.deepEqual(s.transitions['a>b'], { outAt: 120.5, inAt: 30, beats: 32, style: 'mashup', why: 'keys fit' });
  assert.equal(s.transitions['b>c'].style, 'fade');
  assert.equal(s.transitions.bad, undefined);
  assert.ok(mixFromJson({ transitions: s.transitions }).get('a>b'));
});

test('the sets folder is read, unreadable files skipped', async () => {
  const dir = join(await mkdtemp(join(tmpdir(), 'rmx-')), 'remashed');
  assert.deepEqual(await readSets(dir), []);
  await mkdir(dir);
  await writeFile(join(dir, 'b.json'), JSON.stringify({ app: 'Remashed', id: 'b', name: 'B set', trackIds: [] }));
  await writeFile(join(dir, 'a.json'), JSON.stringify({ app: 'Remashed', id: 'a', name: 'A set', trackIds: [] }));
  await writeFile(join(dir, 'broken.json'), '{nope');
  assert.deepEqual((await readSets(dir)).map((s) => s.name), ['A set', 'B set']);
});

test('mashup is a style only when asked for (Remashed), with entries where the vocals start', () => {
  const grid = { bpm: 120, firstBeat: 0, beat: 1 };
  const tracks = [{ id: 'a', duration: 240, bpm: 120, key: '8A', beatgrid: grid }, { id: 'b', duration: 200, bpm: 120, key: '8A', beatgrid: grid }];
  const answer = JSON.stringify({ order: [0, 1], transitions: [{ from: 0, to: 1, out: 'o1', in: 'v1', beats: 32, style: 'mashup' }] });
  const plain = parseAutomixPlan(answer, tracks);
  assert.equal(plain.transitions.get('0>1').style, 'fade');
  assert.ok(!automixPrompt(tracks).includes('"mashup"'));
  const extraIn = [[], [{ id: 'v1', at: 128 }]];
  const mash = parseAutomixPlan(answer, tracks, { styles: MASHUP_STYLES, extraIn });
  const t = mash.transitions.get('0>1');
  assert.equal(t.style, 'mashup');
  assert.equal(t.inAt, 128); // past the first half: allowed for a mashup (the vocals come in later)
  assert.ok(automixPrompt(tracks, { styles: MASHUP_STYLES }).includes('"mashup"'));
  assert.ok(!Object.hasOwn(STYLES, 'mashup'));
});
