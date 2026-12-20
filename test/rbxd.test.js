import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectForRbxd, mapIds, mergeNodes, pathCandidates, pickExisting, remapNodes, sameFile, topFolders, trackCandidates } from '../src/shared/rbxd.js';
import { readRbxd, unpackRbxd, writeRbxd } from '../src/main/rbxd.js';

const T = (id, o = {}) => ({ id, path: `J:\\Tracks\\${id}.mp3`, title: `Edited ${id}`, fileSize: 100, cues: [{ kind: 'hot', slot: 0, start: 1.5, name: 'Drop', color: '#f00' }], beatgrid: { bpm: 150, firstBeat: 0.1, beat: 1 }, myTags: ['peak'], rating: 4, analyzed: true, ...o });
const tree = [{ id: 'f', type: 'folder', name: 'Sets', children: [{ id: 'p', type: 'playlist', name: 'Hard', trackIds: ['a', 'b'], mix: { transitions: { 'a>b': { beats: 32 } } } }] }, { id: 's', type: 'smart', name: 'Fast', rules: { conditions: [] } }];
const manifest = (tracks = [T('a'), T('b')]) => ({ format: 'rbxd', v: 1, file: 'J:\\Col.rbxd', tracks, playlists: tree, histories: [], tagList: ['a'] });

test('a .rbxd gives back every field, the analyses and the covers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rbxd-'));
  try {
    const jpg = Buffer.from([0xff, 0xd8, 1, 2, 3]); const cover = join(dir, `${'a'.repeat(20)}.jpg`); await writeFile(cover, jpg);
    const file = join(dir, 'c.rbxd');
    const m = manifest([T('a', { artwork: cover, somethingNew: { x: [1, 2] } }), T('b')]);
    const analysis = { a: { waveform: { low: 'x'.repeat(5000) }, phrases: { edited: true } } };
    assert.deepEqual(await writeRbxd(file, m, { analysis: async (id) => analysis[id] ?? null }), { tracks: 2, analyses: 1, covers: 1 });
    const r = await readRbxd(file);
    assert.deepEqual(r.manifest, { ...m, tracks: [{ ...m.tracks[0], artwork: `${'a'.repeat(20)}.jpg` }, m.tracks[1]] });
    assert.ok(!JSON.stringify(r.manifest).includes(dir.replace(/\\/g, '\\\\')), 'no path of the artwork folder');
    const got = {};
    const u = await unpackRbxd(file, { a: 'here' }, { putAnalysis: async (id, d) => { got[id] = d; }, artworkDir: join(dir, 'art') });
    assert.deepEqual(got, { here: analysis.a }); assert.deepEqual(u.analysed, ['here']);
    assert.deepEqual(await readFile(Object.values(u.covers)[0]), jpg);
    // cut short, or another file: refused
    const all = await readFile(file);
    await writeFile(file, all.subarray(0, all.length - 30)); await assert.rejects(readRbxd(file), /cut short/);
    await writeFile(file, 'hello, not a collection'); await assert.rejects(readRbxd(file), /not a Reboxed/);
    assert.ok(!(await readdir(dir)).some((n) => n.endsWith('.part')));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a hostile cover name never leaves the artwork folder, a newer or odd file is refused', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rbxd-'));
  try {
    const src = join(dir, 'evil.exe'); await writeFile(src, Buffer.from([0xff, 0xd8, 9]));
    const file = join(dir, 'c.rbxd');
    await writeRbxd(file, manifest([T('a', { artwork: src })]), { analysis: async () => null });
    const u = await unpackRbxd(file, {}, { putAnalysis: async () => {}, artworkDir: join(dir, 'art') });
    assert.match(Object.values(u.covers)[0], /art[\\/][0-9a-f]{20}\.jpg$/);
    await writeRbxd(file, { ...manifest(), v: 99 }, { analysis: async () => null }); await assert.rejects(readRbxd(file), /newer Reboxed/);
    await writeRbxd(file, { ...manifest(), tracks: [{ id: 'a' }] }, { analysis: async () => null }); await assert.rejects(readRbxd(file), /damaged/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('the music is found where it is: already here, the drive with another letter, the folder moved', () => {
  assert.deepEqual(pathCandidates('J:\\Tracks\\a.mp3', 'J:\\Col.rbxd', 'E:\\Col.rbxd'), ['E:\\Tracks\\a.mp3', 'J:\\Tracks\\a.mp3']);
  assert.deepEqual(pathCandidates('J:\\x\\Reboxed Music\\a.mp3', 'J:\\x\\Col.rbxd', 'C:\\dl\\Col.rbxd'), ['C:\\dl\\Reboxed Music\\a.mp3', 'C:\\x\\Reboxed Music\\a.mp3', 'J:\\x\\Reboxed Music\\a.mp3']);
  assert.deepEqual(pathCandidates('C:\\Music\\a.mp3', 'J:\\Col.rbxd', 'E:\\Col.rbxd'), ['C:\\Music\\a.mp3']);
  const c = trackCandidates(manifest(), 'E:\\Col.rbxd', [{ id: 'zz', path: 'C:\\Mine\\A.mp3', fileSize: 100 }]);
  assert.equal(c.get('a')[0], 'C:\\Mine\\A.mp3', 'the copy this collection already has comes first');
  const flat = [...c.values()].flat();
  const found = pickExisting(c, flat.map((p) => p.startsWith('C:') || p === 'E:\\Tracks\\b.mp3'));
  assert.deepEqual([...found], [['a', 'C:\\Mine\\A.mp3'], ['b', 'E:\\Tracks\\b.mp3']]);
  assert.equal(sameFile({ fileSize: 5 }, [{ path: 'x', size: 4 }, { path: 'y', size: 5 }]), 'y');
  assert.equal(sameFile({ fileSize: 5 }, [{ path: 'x', size: 4 }]), null);
  assert.deepEqual(topFolders(['J:\\T\\a\\1.mp3', 'J:\\T\\b\\1.mp3', 'J:\\T\\c\\1.mp3'], 2), [{ dir: 'J:\\T', count: 3 }]);
});

test('playlists follow the ids here; importing twice doubles nothing, own playlists stay', () => {
  const lib = { get: (id) => (id === 'b' ? {} : undefined), idForPath: (p) => (p === 'C:\\Mine\\a.mp3' ? 'mine-a' : undefined) };
  const ids = mapIds(manifest(), new Map([['a', 'C:\\Mine\\a.mp3']]), lib);
  assert.deepEqual([...ids], [['a', 'mine-a'], ['b', 'b']]);
  const theirs = remapNodes(tree, ids);
  assert.deepEqual(theirs[0].children[0].trackIds, ['mine-a', 'b']);
  assert.deepEqual(Object.keys(theirs[0].children[0].mix.transitions), ['mine-a>b']);
  const own = [{ id: 'f2', type: 'folder', name: 'Sets', children: [{ id: 'o', type: 'playlist', name: 'Own', trackIds: [] }] }];
  const once = mergeNodes(own, theirs); const twice = mergeNodes(once, theirs);
  assert.deepEqual(once[0].children.map((n) => n.name), ['Own', 'Hard']); assert.equal(once[1].type, 'smart');
  assert.deepEqual(twice, once);
});

test('a few playlists: only their tracks, an intelligent one as it is now', () => {
  const all = { a: T('a'), b: T('b'), c: T('c') };
  const lib = { playlists: tree, histories: [1], tagList: ['c'], all: () => Object.values(all), get: (id) => all[id], rowsFor: () => [{ track: all.c }] };
  assert.equal(collectForRbxd(lib).tracks.length, 3); assert.equal(collectForRbxd(lib).playlists[1].type, 'smart');
  const some = collectForRbxd(lib, new Set(['s']));
  assert.deepEqual(some.tracks.map((t) => t.id), ['c']); assert.equal(some.playlists[0].type, 'playlist'); assert.deepEqual(some.histories, []);
});
