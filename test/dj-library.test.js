// Writing into the other DJ software's library: tracks, names, keys, cues (hot A-H, memory), playlists in
// a "Reboxed" folder, update counters, playlist XML; tracks already there untouched; a second send
// replaces a playlist without duplicates; the copy put aside comes back on a failure; encrypted file.
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addXmlNodes, databaseKey, deleteBackup, libraryPaths, listBackups, openLibrary, restoreBackup, sendToLibrary, writeToLibrary } from '../src/main/dj-library.js';

const Database = createRequire(import.meta.url)('better-sqlite3-multiple-ciphers');
const SCHEMA = readFileSync(new URL('./fixtures/dj-library-schema.sql', import.meta.url), 'utf8');
const NOW = new Date('2026-11-28T18:00:00.000Z');
const AT = '2026-01-01 00:00:00.000 +00:00';

/** A small library like the software makes: its device, menu, counter, one track with a cue, one key. */
function makeLibrary(file, key = null) {
  const db = new Database(file);
  if (key) { db.pragma("cipher='sqlcipher'"); db.pragma('legacy=4'); db.pragma(`key='${key}'`); }
  db.exec(SCHEMA);
  db.prepare("insert into agentRegistry (registry_id, int_1, created_at, updated_at) values ('localUpdateCount', 500, ?, ?)").run(AT, AT);
  db.prepare("insert into djmdDevice (ID, MasterDBID, Name, created_at, updated_at) values ('dev-1', '1896974636', 'PC', ?, ?)").run(AT, AT);
  db.prepare("insert into djmdMenuItems (ID, Class, Name, rb_local_usn, created_at, updated_at) values ('4', -125, 'TRACK', 13, ?, ?)").run(AT, AT);
  db.prepare("insert into djmdKey (ID, ScaleName, created_at, updated_at) values ('k1', '8A', ?, ?)").run(AT, AT);
  db.prepare("insert into djmdContent (ID, FolderPath, Title, KeyID, created_at, updated_at, rb_local_deleted) values ('111', 'J:/Tracks/Old.mp3', 'Old', 'k1', ?, ?, 0)").run(AT, AT);
  db.prepare("insert into djmdCue (ID, ContentID, InMsec, Kind, created_at, updated_at) values ('c1', '111', 1000, 1, ?, ?)").run(AT, AT);
  db.close();
}

const track = (id, path, extra = {}) => ({ id, path, title: id, artist: 'DJ Test', album: 'LP', genre: 'Techno', key: '8A', bpm: 128.5, duration: 301.4, rating: 4, color: 'Blue', comments: 'hi', dateAdded: '2026-11-01', ...extra });

test('new tracks with their names, key, cues; the existing one untouched; playlists in the "Reboxed" folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rbx-djlib-'));
  const file = join(dir, 'master.db');
  makeLibrary(file);
  const db = openLibrary(Database, file, { key: null });
  const tracks = [
    track('new1', 'J:\\Tracks\\New 1.mp3', { cues: [{ kind: 'hot', slot: 0, start: 1.5, name: 'Drop' }, { kind: 'hot', slot: 3, start: 10, end: 14 }, { kind: 'mixout', start: 250 }, { kind: 'hot', slot: 9, start: 3 }] }),
    track('old', 'J:\\Tracks\\Old.mp3', { cues: [{ kind: 'hot', slot: 1, start: 2 }] }),
    track('gone', 'J:\\Tracks\\Gone.mp3'),
    track('new2', 'J:\\Tracks\\New 2.flac', { artist: 'DJ Test', key: 'Am' }),
  ];
  const xml = '<?xml version="1.0"?>\n<MASTER_PLAYLIST>\n  <PLAYLISTS>\n    <NODE Id="1" ParentId="0"/>\n  </PLAYLISTS>\n</MASTER_PLAYLIST>\n';
  const { stats, xml: newXml } = writeToLibrary(db, {
    tracks, now: NOW, xml,
    playlists: [{ type: 'folder', name: 'Sets', children: [{ type: 'playlist', name: 'Friday', trackIds: ['new2', 'old', 'new1', 'gone'] }] }],
    fileInfo: (p) => (/Gone/.test(p) ? null : { size: 1234 }),
  });
  assert.deepEqual(stats, { added: 2, existing: 1, missing: 1, cues: 3, playlists: 1, analysed: 0 });
  const row = db.prepare("select * from djmdContent where FolderPath = 'J:/Tracks/New 1.mp3'").get();
  assert.equal(row.BPM, 12850);
  assert.equal(row.Length, 301);
  assert.equal(row.FileType, 1);
  assert.equal(row.Rating, 4);
  assert.equal(row.ColorID, '7');
  assert.equal(row.StockDate, '2026-11-01');
  assert.equal(row.MasterSongID, row.ID);
  assert.equal(row.DeviceID, 'dev-1');
  assert.equal(row.ContentLink, 0xe, 'not analysed: the flags of a track not analysed');
  assert.equal(row.Analysed, 0, 'the software analyses it itself');
  assert.equal(db.prepare('select FileType from djmdContent where FolderPath like ?').get('%New 2.flac').FileType, 5);
  assert.equal(db.prepare('select count(*) n from djmdArtist where Name = ?').get('DJ Test').n, 1, 'one artist for both tracks');
  // keys written in the notation the library uses (Camelot here): "Am" -> the existing "8A"
  assert.equal(db.prepare('select k.ScaleName s from djmdContent c join djmdKey k on k.ID = c.KeyID where c.FolderPath like ?').get('%New 2.flac').s, '8A');
  assert.equal(db.prepare('select count(*) n from djmdKey').get().n, 1);
  const cues = db.prepare('select Kind, InMsec, InFrame, OutMsec, Comment from djmdCue where ContentID = ? order by InMsec').all(row.ID);
  assert.deepEqual(cues.map((c) => [c.Kind, c.InMsec, c.OutMsec, c.Comment]), [[1, 1500, -1, 'Drop'], [5, 10000, 14000, ''], [0, 250000, -1, 'MIX OUT']], 'A=1, D=5 (4 is skipped), slots past H left out');
  assert.equal(cues[0].InFrame, 225, '150 frames a second');
  const cc = db.prepare('select * from contentCue where ContentID = ?').get(row.ID);
  assert.equal(cc.ID, row.UUID);
  assert.equal(JSON.parse(cc.Cues).length, 3);
  assert.equal(db.prepare("select count(*) n from djmdCue where ContentID = '111'").get().n, 1, 'a track already there keeps its own cues');
  const folder = db.prepare("select * from djmdPlaylist where Name = 'Reboxed'").get();
  assert.equal(folder.ParentID, 'root');
  assert.equal(folder.Attribute, 1);
  const sets = db.prepare('select * from djmdPlaylist where ParentID = ?').get(folder.ID);
  assert.equal(sets.Name, 'Sets');
  const friday = db.prepare('select * from djmdPlaylist where ParentID = ?').get(sets.ID);
  const songs = db.prepare('select ContentID, TrackNo from djmdSongPlaylist where PlaylistID = ? order by TrackNo').all(friday.ID);
  assert.equal(songs.length, 3, 'the missing file is left out');
  assert.equal(songs[1].ContentID, '111', 'the track already there is used');
  // update counters: every row gets the next number, the library counter ends on the last one
  const counter = db.prepare("select int_1 from agentRegistry where registry_id = 'localUpdateCount'").get().int_1;
  const max = Math.max(...['djmdContent', 'djmdCue', 'djmdPlaylist', 'djmdSongPlaylist', 'djmdArtist', 'contentCue'].map((t) => db.prepare(`select max(rb_local_usn) m from ${t}`).get().m ?? 0));
  assert.ok(counter > 500 && counter === max, `${counter} / ${max}`);
  assert.match(newXml, /<NODE Id="1" ParentId="0"\/>\n {4}<NODE Id="[0-9A-F]+" ParentId="0" Attribute="1"/);
  assert.equal((newXml.match(/<NODE/g) ?? []).length, 4, 'folder Reboxed, Sets, Friday added');
  assert.match(newXml, /\n {2}<\/PLAYLISTS>/);

  // sent again: no new track, the playlist content replaced, no second folder
  const again = writeToLibrary(db, { tracks, now: NOW, xml: newXml, playlists: [{ type: 'folder', name: 'Sets', children: [{ type: 'playlist', name: 'Friday', trackIds: ['new1'] }] }], fileInfo: () => ({ size: 1 }) });
  assert.equal(again.stats.added, 1, 'only the file found this time');
  assert.equal(again.xml, newXml, 'no new playlist node');
  assert.equal(db.prepare("select count(*) n from djmdPlaylist where Name = 'Reboxed'").get().n, 1);
  assert.equal(db.prepare('select count(*) n from djmdSongPlaylist where PlaylistID = ?').get(friday.ID).n, 1);
  db.close();
});

test('the encrypted file: opened with the key, refused without it; a send puts a copy aside first, a failure puts it back', async () => {
  const appData = mkdtempSync(join(tmpdir(), 'rbx-djlib-app-'));
  const paths = libraryPaths(appData);
  mkdirSync(paths.dir, { recursive: true });
  makeLibrary(paths.db, databaseKey());
  writeFileSync(paths.xml, '<MASTER_PLAYLIST>\n  <PLAYLISTS>\n  </PLAYLISTS>\n</MASTER_PLAYLIST>\n');
  assert.throws(() => openLibrary(Database, paths.db, { key: null }), 'not readable without the key');
  const song = join(appData, 'Song.mp3');
  writeFileSync(song, 'ID3');
  await assert.rejects(sendToLibrary({ appData, Database, running: async () => true, tracks: [], playlists: [] }), /Close your other DJ software/);
  assert.equal((await listBackups(paths)).length, 0, 'nothing done while it is open');
  const r = await sendToLibrary({ appData, Database, running: async () => false, now: NOW, tracks: [track('s', song)], playlists: [{ type: 'playlist', name: 'P', trackIds: ['s'] }] });
  assert.equal(r.added, 1);
  assert.equal((await listBackups(paths)).length, 1);
  const db = openLibrary(Database, paths.db);
  assert.equal(db.prepare('select count(*) n from djmdContent').get().n, 2);
  db.close();
  assert.match(readFileSync(paths.xml, 'utf8'), /Attribute="0"/);
  // a library in another format: nothing changed, the copy put back
  const broken = new Database(paths.db);
  broken.pragma("cipher='sqlcipher'"); broken.pragma('legacy=4'); broken.pragma(`key='${databaseKey()}'`);
  broken.exec("delete from agentRegistry");
  broken.close();
  await assert.rejects(sendToLibrary({ appData, Database, running: async () => false, now: new Date(NOW.getTime() + 1000), tracks: [track('t', song)], playlists: [] }), /Nothing was changed/);
  // restoring the first copy brings back the library as it was before the first send
  await restoreBackup(paths, (await listBackups(paths)).at(-1));
  const back = openLibrary(Database, paths.db);
  assert.equal(back.prepare('select count(*) n from djmdContent').get().n, 1);
  back.close();
  assert.ok(existsSync(paths.db));
});

test("Reboxed's analysis goes along as the software's own analysis files: no new analysis there", () => {
  const dir = mkdtempSync(join(tmpdir(), 'rbx-djlib-anlz-'));
  const file = join(dir, 'master.db');
  makeLibrary(file);
  const db = openLibrary(Database, file, { key: null });
  const written = new Map();
  const seen = [];
  const { stats } = writeToLibrary(db, {
    tracks: [track('a', 'J:\\Tracks\\A.mp3'), track('b', 'J:\\Tracks\\B.mp3')], now: NOW, shareDir: 'C:\\share',
    fileInfo: () => ({ size: 10 }),
    analysis: (t, drivePath) => { seen.push(drivePath); return t.id === 'a' ? { dat: Buffer.from('dat'), ext: Buffer.from('ext'), ex2: null } : null; },
    writeFile: (f, data) => written.set(f, data),
  });
  assert.equal(stats.analysed, 1);
  assert.deepEqual(seen, ['/Tracks/A.mp3', '/Tracks/B.mp3'], 'the path inside the files has no drive letter, as the software writes it');
  const a = db.prepare("select * from djmdContent where FolderPath = 'J:/Tracks/A.mp3'").get();
  assert.equal(a.Analysed, 105);
  assert.equal(a.AnalysisUpdated, '1', 'like every track the software analysed');
  assert.equal(a.ContentLink, 0xc060e, 'analysed with .DAT, .EXT and .2EX: the flags that show the colour waveforms');
  assert.equal(a.AnalysisDataPath, `/PIONEER/USBANLZ/${a.UUID.slice(0, 3)}/${a.UUID.slice(3)}/ANLZ0000.DAT`);
  assert.deepEqual([...written.keys()], ['DAT', 'EXT'].map((x) => join('C:\\share', 'PIONEER', 'USBANLZ', a.UUID.slice(0, 3), a.UUID.slice(3), `ANLZ0000.${x}`)));
  const rows = db.prepare('select * from contentFile where ContentID = ? order by Path').all(a.ID);
  assert.deepEqual(rows.map((r) => [r.Path.split('/').pop(), r.Size, r.Hash]), [['ANLZ0000.DAT', 3, createHash('md5').update('dat').digest('hex')], ['ANLZ0000.EXT', 3, createHash('md5').update('ext').digest('hex')]]);
  assert.match(rows[0].Hash, /^[0-9a-f]{32}$/);
  assert.equal(rows[0].ID, `${a.UUID}_${encodeURIComponent(rows[0].Path)}`);
  assert.equal(db.prepare("select Analysed from djmdContent where FolderPath = 'J:/Tracks/B.mp3'").get().Analysed, 0, 'not analysed in Reboxed: left to the software');
  // sent again once B is analysed in Reboxed: the track already there, not analysed there, gets it;
  // A (analysed there now) is left alone
  written.clear();
  const again = writeToLibrary(db, {
    tracks: [track('a', 'J:\\Tracks\\A.mp3'), track('b', 'J:\\Tracks\\B.mp3')], now: NOW, shareDir: 'C:\\share', fileInfo: () => ({ size: 10 }),
    analysis: () => ({ dat: Buffer.from('dat2'), ext: Buffer.from('ext2'), ex2: null }), writeFile: (f, data) => written.set(f, data),
  });
  assert.equal(again.stats.analysed, 1);
  const b = db.prepare("select * from djmdContent where FolderPath = 'J:/Tracks/B.mp3'").get();
  assert.equal(b.Analysed, 105);
  assert.ok([...written.keys()].every((k) => k.includes(b.UUID.slice(3))));
  assert.equal(db.prepare('select Hash from contentFile where ContentID = ? and Path like ?').get(a.ID, '%DAT').Hash, createHash('md5').update('dat').digest('hex'), 'A untouched');
  db.close();
});

test('tracks analysed by Reboxed 1.36.1-1.36.3 (ContentLink 13) get the flags that show the colour waveforms', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rbx-djlib-link-'));
  const file = join(dir, 'master.db');
  makeLibrary(file);
  const db = openLibrary(Database, file, { key: null });
  db.prepare("insert into djmdContent (ID, UUID, FolderPath, Title, Analysed, AnalysisDataPath, AnalysisUpdated, ContentLink, created_at, updated_at, rb_local_deleted) values ('222', 'u-222', 'J:/Tracks/Sent.mp3', 'Sent', 105, '/PIONEER/USBANLZ/x/y/ANLZ0000.DAT', '1', 13, ?, ?, 0)").run(AT, AT);
  db.prepare("insert into djmdContent (ID, UUID, FolderPath, Title, Analysed, AnalysisDataPath, AnalysisUpdated, ContentLink, created_at, updated_at, rb_local_deleted) values ('333', 'u-333', 'J:/Tracks/Own.mp3', 'Own', 105, '/PIONEER/USBANLZ/a/b/ANLZ0000.DAT', '2', 2885134, ?, ?, 0)").run(AT, AT);
  writeToLibrary(db, { tracks: [track('s', 'J:\\Tracks\\Sent.mp3'), track('o', 'J:\\Tracks\\Own.mp3')], now: NOW, fileInfo: () => ({ size: 1 }) });
  assert.equal(db.prepare("select ContentLink from djmdContent where ID = '222'").get().ContentLink, 0xc060e);
  assert.equal(db.prepare("select ContentLink, AnalysisUpdated from djmdContent where ID = '333'").get().ContentLink, 2885134, "the software's own tracks untouched");
  db.close();
});

test('a copy put aside can be deleted (only a copy folder)', async () => {
  const appData = mkdtempSync(join(tmpdir(), 'rbx-djlib-del-'));
  const paths = libraryPaths(appData);
  mkdirSync(join(paths.backups, '2026-11-28T10-00-00-000Z'), { recursive: true });
  writeFileSync(join(paths.backups, '2026-11-28T10-00-00-000Z', 'master.db'), 'x');
  mkdirSync(join(paths.backups, 'not-a-copy'), { recursive: true });
  assert.deepEqual(await listBackups(paths), ['2026-11-28T10-00-00-000Z']);
  await deleteBackup(paths, '..\\..\\2026-11-28T10-00-00-000Z');
  assert.deepEqual(await listBackups(paths), []);
  await assert.rejects(deleteBackup(paths, 'not-a-copy'), /not complete/);
  await assert.rejects(deleteBackup(paths, '..'), /not complete/);
});

test('playlist XML: nodes in hexadecimal, root = 0', () => {
  const out = addXmlNodes('<A>\n  <PLAYLISTS>\n  </PLAYLISTS>\n</A>', [{ id: '255', parent: 'root', attribute: 1 }, { id: '4096', parent: '255', attribute: 0 }], NOW);
  assert.match(out, /<NODE Id="FF" ParentId="0" Attribute="1" Timestamp="1795888800000" Lib_Type="0" CheckType="0"\/>/);
  assert.match(out, /<NODE Id="1000" ParentId="FF" Attribute="0"/);
  assert.equal(addXmlNodes('<x/>', []), '<x/>');
});
