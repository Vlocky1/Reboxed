import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkMashup, checkSet, readMashups, readSets } from '../src/main/remashed.js';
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

// ---- exported mashups -------------------------------------------------------------------------------
const good = (o = {}) => ({ app: 'Remashed', kind: 'mashup', v: 1, id: 'm-1', file: 'My mashup.mp3', updated: 5, title: 'My mashup', artist: 'A x B', genre: 'House', key: '8A', grid: { bpm: 128, firstBeat: 0.012, beat: 1 }, cues: [{ name: 'Start', start: 0.012 }, { name: 'Drop', start: 30 }], project: 'C:\\sets\\x.rmshd', ...o });

test('a mashup: only a sound file of its own folder, values that make sense', () => {
  assert.deepEqual(checkMashup(good()), { id: 'm-1', file: 'My mashup.mp3', updated: 5, title: 'My mashup', artist: 'A x B', genre: 'House', key: '8A', project: 'C:\\sets\\x.rmshd', cues: [{ name: 'Start', start: 0.012 }, { name: 'Drop', start: 30 }], beatgrid: { bpm: 128, firstBeat: 0.012, beat: 1 } });
  for (const file of ['../x.mp3', '..\\x.mp3', 'C:\\x.mp3', 'a/b.mp3', 'x.exe', '', null]) assert.equal(checkMashup(good({ file })), null, String(file));
  assert.equal(checkMashup(good({ id: '../x' })), null); assert.equal(checkMashup(good({ app: 'Other' })), null); assert.equal(checkMashup(good({ kind: 'set' })), null); assert.equal(checkMashup(null), null);
  const odd = checkMashup(good({ grid: { bpm: 9999, firstBeat: 0 }, key: 'zz', cues: [{ start: -4 }, { start: 3, name: 7 }], title: '' }));
  assert.equal(odd.beatgrid, null); assert.equal(odd.key, ''); assert.deepEqual(odd.cues, [{ name: '', start: 3 }]); assert.equal(odd.title, 'My mashup');
});

test('mashups of the folder: the ones whose sound is there, oldest first', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rmx-m-')); assert.deepEqual(await readMashups(join(dir, 'none')), []);
  const put = (name, m) => writeFile(join(dir, name), JSON.stringify(m)); await writeFile(join(dir, 'My mashup.mp3'), Buffer.alloc(4000)); await writeFile(join(dir, 'late.mp3'), Buffer.alloc(4000)); await writeFile(join(dir, 'half.mp3'), Buffer.alloc(10));
  await put('m-1.json', good({ updated: 9 })); await put('m-2.json', good({ id: 'm-2', file: 'late.mp3', updated: 7 })); await put('m-3.json', good({ id: 'm-3', file: 'gone.mp3' })); await put('m-4.json', good({ id: 'm-4', file: 'half.mp3' })); await writeFile(join(dir, 'broken.json'), '{');
  const list = await readMashups(dir); assert.deepEqual(list.map((m) => m.id), ['m-2', 'm-1']); assert.equal(list[1].path, join(dir, 'My mashup.mp3')); assert.equal('file' in list[0], false);
});
