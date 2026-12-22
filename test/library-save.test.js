import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryStore } from '../src/main/library-store.js';
import { Library } from '../src/renderer/library.js';

/** The page and the main process, without a window: what is sent is copied, as between two processes. */
async function setup(tracks) {
  const dir = await mkdtemp(join(tmpdir(), 'reboxed-save-'));
  const store = new LibraryStore(dir);
  await store.save({ tracks, playlists: [], histories: [], tagList: [], settings: {} });
  const calls = { whole: 0, changes: [] };
  globalThis.window = { rb: {
    loadLibrary: () => store.load(),
    saveLibrary: (d) => { calls.whole++; return store.save(structuredClone(d)); },
    saveLibraryChanges: (d) => { calls.changes.push(d.tracks.length); return store.saveChanges(structuredClone(d)); },
  } };
  const lib = await Library.load();
  const file = async () => JSON.parse(await readFile(join(dir, 'library.json'), 'utf8'));
  return { dir, store, lib, calls, file, end: async () => { clearTimeout(lib.saveTimer); await rm(dir, { recursive: true, force: true }); } };
}
const track = (i) => ({ id: `t${i}`, path: `C:\\Music\\${i}.mp3`, title: `Track ${i} "é"`, cues: [], rating: 0 });

test('library: only the changed tracks travel, the file is the whole collection', async () => {
  const s = await setup([0, 1, 2, 3].map(track));
  s.lib.update('t2', { rating: 5 });
  await s.lib.saveNow();
  s.lib.addScanned([{ path: 'C:\\Music\\new.mp3', title: 'New' }]);
  s.lib.removeTracks(['t0']);
  await s.lib.saveNow();
  assert.deepEqual(s.calls, { whole: 0, changes: [1, 1] });
  const f = await s.file();
  assert.deepEqual(f.tracks, JSON.parse(JSON.stringify(s.lib.all())));
  assert.deepEqual(f.tracks.map((t) => t.title), ['Track 1 "é"', 'Track 2 "é"', 'Track 3 "é"', 'New']);
  assert.equal(f.tracks[1].rating, 5);
  assert.equal(f.version, 1);
  assert.equal(f.dbDir, s.dir);
  await s.end();
});

test('library: the main process no longer knows the collection, or a save failed: it is sent whole', async () => {
  const s = await setup([0, 1].map(track));
  s.store.texts.delete('t1'); // not the same collection any more
  s.lib.update('t0', { rating: 3 });
  await s.lib.saveNow();
  assert.equal(s.calls.whole, 1);
  assert.equal((await s.file()).tracks.length, 2);
  const { saveLibraryChanges } = window.rb;
  window.rb.saveLibraryChanges = async () => { throw new Error('disk full'); };
  s.lib.update('t1', { rating: 4 });
  await assert.rejects(s.lib.saveNow());
  window.rb.saveLibraryChanges = saveLibraryChanges;
  await s.lib.saveNow();
  assert.equal(s.calls.whole, 2);
  assert.equal((await s.file()).tracks[1].rating, 4);
  await s.end();
});

test('library: closing writes everything once, nothing after it', async () => {
  const s = await setup([0].map(track));
  s.lib.update('t0', { rating: 1 });
  await s.lib.saveNow({ whole: true });
  s.lib.closed = true;
  s.lib.update('t0', { rating: 2 });
  await s.lib.saveNow();
  assert.equal(s.lib.saveTimer._destroyed ?? true, true);
  assert.deepEqual(s.calls, { whole: 1, changes: [] });
  await s.end();
});

test('library: temporary files of old saves are cleaned up, recent ones and the rest are left alone', async () => {
  const s = await setup([0].map(track));
  const old = new Date(Date.now() - 2 * 3600e3);
  for (const name of ['library.json.12-3.tmp', 'library.json.99-1.tmp', 'library.before-grid-shift.json', 'notes.tmp']) await writeFile(join(s.dir, name), 'x');
  for (const name of ['library.json.12-3.tmp', 'library.before-grid-shift.json', 'notes.tmp']) await utimes(join(s.dir, name), old, old);
  await s.store.load();
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual((await readdir(s.dir)).sort(), ['library.before-grid-shift.json', 'library.json', 'library.json.99-1.tmp', 'notes.tmp']);
  await s.end();
});
