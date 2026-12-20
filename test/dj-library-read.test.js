// Reading the other DJ software's library: what Reboxed writes there comes back the same (fields, key,
// cues, grid from the analysis file, playlists); streaming tracks and deleted rows are left out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gridMarkers, readFromLibrary, writeToLibrary } from '../src/main/dj-library.js';
import { buildAnlz } from '../src/shared/cdj/anlz.js';

const Database = createRequire(import.meta.url)('better-sqlite3-multiple-ciphers');
const AT = '2026-01-01 00:00:00.000 +00:00';

test('written then read: same tracks, cues and playlists', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rbx-read-'));
  const db = new Database(join(dir, 'm.db'));
  try {
    db.exec(readFileSync(new URL('./fixtures/dj-library-schema.sql', import.meta.url), 'utf8'));
    db.exec("create table djmdMyTag (ID, Name); create table djmdSongMyTag (ID, MyTagID, ContentID, rb_local_deleted); insert into djmdMyTag values ('t1', 'peak')");
    db.prepare("insert into agentRegistry (registry_id, int_1, created_at, updated_at) values ('localUpdateCount', 500, ?, ?)").run(AT, AT);
    db.prepare("insert into djmdDevice (ID, MasterDBID, Name, created_at, updated_at) values ('dev-1', '18', 'PC', ?, ?)").run(AT, AT);
    db.prepare("insert into djmdContent (ID, FolderPath, Title, created_at, updated_at, rb_local_deleted) values ('1', 'spotify:track:x', 'Stream', ?, ?, 0), ('2', 'C:/gone.mp3', 'Deleted', ?, ?, 1)").run(AT, AT, AT, AT);
    const t = { id: 'a', path: 'J:\\T\\A.mp3', title: 'A', artist: 'X', album: 'LP', genre: 'Techno', label: 'L', key: '8A', bpm: 150.5, duration: 300, rating: 4, color: 'Blue', comments: 'c', dateAdded: '2026-11-01',
      cues: [{ kind: 'hot', slot: 3, start: 10, end: 14, name: 'Loop' }, { kind: 'memory', start: 2.5, name: 'In' }] };
    writeToLibrary(db, { tracks: [t], playlists: [{ type: 'folder', name: 'Sets', children: [{ type: 'playlist', name: 'P', trackIds: ['a'] }] }], fileInfo: () => ({ size: 99 }) });
    db.exec("insert into djmdSongMyTag select 's1', 't1', ID, 0 from djmdContent where Title = 'A'");
    const r = readFromLibrary(db);
    assert.equal(r.streaming, 1); assert.equal(r.tracks.length, 1);
    const g = r.tracks[0];
    for (const k of ['path', 'title', 'artist', 'album', 'genre', 'label', 'key', 'bpm', 'duration', 'rating', 'color', 'comments', 'dateAdded']) assert.equal(g[k], t[k], k);
    assert.equal(g.fileSize, 99); assert.deepEqual(g.myTags, ['peak']);
    assert.deepEqual(g.cues.map(({ kind, slot, start, end, name }) => [kind, slot, start, end, name]), [['memory', undefined, 2.5, undefined, 'In'], ['hot', 3, 10, 14, 'Loop']]);
    assert.deepEqual(r.playlists, [{ type: 'folder', name: 'Reboxed', children: [{ type: 'folder', name: 'Sets', children: [{ type: 'playlist', name: 'P', paths: ['J:\\T\\A.mp3'] }] }] }]);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('grid of an analysis file: one marker per tempo', () => {
  const beats = Array.from({ length: 16 }, (_, i) => ({ time: 0.5 + i * 0.4, bpm: i < 8 ? 150 : 151, beatInBar: (i + 2) % 4 + 1 }));
  const { dat } = buildAnlz({ path: '/a.mp3', beats, cues: [], waveform: null });
  assert.deepEqual(gridMarkers(Buffer.from(dat)), [{ start: 0.5, bpm: 150, beat: 3 }, { start: 3.7, bpm: 151, beat: 3 }]);
  assert.deepEqual(gridMarkers(Buffer.from('not an analysis file, really not')), []);
});
