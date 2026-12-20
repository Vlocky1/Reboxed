// "Write directly into my other DJ software's library" (experimental, off the official paths).
// That software keeps its collection in <AppData>/Pioneer/rekordbox/master.db, an SQLite database
// encrypted with SQLCipher 4 under one fixed key (public: github.com/liamcottle/pioneer-rekordbox-
// database-encryption, pyrekordbox). Reboxed adds its tracks, cues and playlists the way that
// software's own code does (rows, ids, update counters, masterPlaylists6.xml), after a full copy of
// the database put aside, never while the software is running. Existing tracks are never changed.
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { basename, extname, join } from 'node:path';
import { normalizeKeyText, parseKey, toCamelot, toMusical } from '../shared/keys.js';
import { HOT_CUE_CODES } from '../shared/cdj/anlz.js';

const TRACK_COLORS = ['Pink', 'Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple'];
const FILE_TYPES = { '.mp3': 1, '.mp4': 3, '.m4a': 4, '.aac': 4, '.flac': 5, '.wav': 11, '.aif': 12, '.aiff': 12 };
// Hot cue A..H -> Kind (that software skips 4: D is 5).
const HOT_KIND = [1, 2, 3, 5, 6, 7, 8, 9];
export const FOLDER_NAME = 'Reboxed';
// djmdContent.ContentLink: bit flags of the analysis data a track has (read from a real library: 1 300
// tracks). 0xE: not analysed; 0xC060E: analysed with .DAT, .EXT and .2EX (what Reboxed writes); 0x2C060E
// adds the .3EX. With any other value the software ignores the colour waveforms (blue only).
export const LINK_NOT_ANALYSED = 0xe;
export const LINK_ANALYSED = 0xc060e;
const BACKUPS = 'reboxed-backups';
const FILES = ['master.db', 'master.db-wal', 'master.db-shm', 'masterPlaylists6.xml'];

// The database key, kept scrambled so it is not a plain string in the files.
const SCRAMBLED = 'bmtuOzprWFMBUFxdV1ALWl8NCgxWCRYTShBDEU9ESU1JGUtJRxq35bGyseHgsOmxu7y/v+++9vemoKKlrqOhrg==';
export const databaseKey = () => Buffer.from(SCRAMBLED, 'base64').map((b, i) => b ^ (0x5a + i) & 0xff).toString('utf8');

/** Where the library lives. */
export function libraryPaths(appData) {
  const dir = join(appData, 'Pioneer', 'rekordbox');
  return { dir, db: join(dir, 'master.db'), xml: join(dir, 'masterPlaylists6.xml'), backups: join(dir, BACKUPS) };
}

/** Open the encrypted database (Database: better-sqlite3-multiple-ciphers). key null: a plain test file. */
export function openLibrary(Database, file, { key = databaseKey(), readonly = false } = {}) {
  const db = new Database(file, { readonly, fileMustExist: true });
  if (key) { db.pragma("cipher='sqlcipher'"); db.pragma('legacy=4'); db.pragma(`key='${key.replace(/'/g, "''")}'`); }
  const ok = db.pragma('quick_check', { simple: true });
  if (ok !== 'ok') { db.close(); throw new Error(`The library failed its own check (${ok}): nothing was changed`); }
  return db;
}

/** A full copy of the library (database and playlist file), put aside before any change. */
export async function backupLibrary(paths, now = new Date()) {
  const dir = join(paths.backups, now.toISOString().replace(/[:.]/g, '-'));
  await mkdir(dir, { recursive: true });
  for (const f of FILES) if (existsSync(join(paths.dir, f))) await copyFile(join(paths.dir, f), join(dir, f));
  // keep the 10 latest copies
  const all = (await readdir(paths.backups)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - 10))) await rm(join(paths.backups, old), { recursive: true, force: true });
  return dir;
}

export async function listBackups(paths) {
  try { return (await readdir(paths.backups)).filter((n) => existsSync(join(paths.backups, n, 'master.db'))).sort().reverse(); } catch { return []; }
}

/** Delete a copy put aside (only a folder of the copies). */
export async function deleteBackup(paths, name) {
  const dir = join(paths.backups, basename(String(name)));
  if (!existsSync(join(dir, 'master.db'))) throw new Error('This copy is not complete');
  await rm(dir, { recursive: true, force: true });
}

/** Put a copy back (the files that were there at that time; a -wal / -shm made since is removed). */
export async function restoreBackup(paths, name) {
  const dir = join(paths.backups, basename(name));
  if (!existsSync(join(dir, 'master.db'))) throw new Error('This copy is not complete');
  for (const f of FILES) {
    if (existsSync(join(dir, f))) await copyFile(join(dir, f), join(paths.dir, f));
    else if (f !== 'masterPlaylists6.xml') await rm(join(paths.dir, f), { force: true });
  }
}

const stamp = (d) => d.toISOString().replace('T', ' ').replace('Z', ' +00:00');
const day = (d) => d.toISOString().slice(0, 10);
const slash = (p) => String(p).replace(/\\/g, '/');

/**
 * Add Reboxed's tracks and playlists. tracks: Reboxed tracks (path, title…, cues); playlists: a tree of
 * {type: 'folder', name, children} / {type: 'playlist', name, trackIds} (intelligent ones made plain).
 * Playlists go into a "Reboxed" folder; one sent again replaces its content. Returns counts.
 */
export function writeToLibrary(db, { tracks, playlists = [], now = new Date(), fileInfo = () => null, xml = null, analysis = () => null, shareDir = null, writeFile: put = () => {} }) {
  const at = stamp(now);
  let usn = db.prepare("select int_1 from agentRegistry where registry_id = 'localUpdateCount'").get()?.int_1;
  if (!Number.isInteger(usn)) throw new Error('This library is not in the expected format: nothing was changed');
  const nextUsn = () => ++usn;
  const device = db.prepare('select ID, MasterDBID from djmdDevice limit 1').get();
  if (!device) throw new Error('This library is not in the expected format: nothing was changed');
  const cols = (t) => new Set(db.prepare(`pragma table_info(${t})`).all().map((c) => c.name));
  const known = { djmdContent: cols('djmdContent'), contentCue: cols('contentCue') };
  const used = (table, field = 'ID') => { const q = db.prepare(`select 1 from ${table} where ${field} = ? limit 1`); return (id) => !!q.get(String(id)); };
  const newId = (table, field = 'ID') => {
    const taken = used(table, field);
    for (;;) { const id = randomBytes(4).readUInt32BE(0) >>> 4; if (id >= 100 && !taken(id)) return String(id); }
  };
  const insert = (table, row) => {
    const keys = Object.keys(row).filter((k) => !known[table] || known[table].has(k));
    db.prepare(`insert into ${table} (${keys.map((k) => `\`${k}\``).join(',')}) values (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => row[k]));
  };
  const base = () => ({ UUID: randomUUID(), rb_data_status: 0, rb_local_data_status: 0, rb_local_deleted: 0, rb_local_synced: 0, usn: null, rb_local_usn: nextUsn(), created_at: at, updated_at: at });

  // named lookups (artist, album, genre, label, key), found or created
  const lookup = (table, field, extra = {}) => {
    const find = db.prepare(`select ID from ${table} where ${field} = ? and rb_local_deleted = 0 limit 1`);
    return (name) => {
      const n = String(name ?? '').trim();
      if (!n) return null;
      const got = find.get(n);
      if (got) return got.ID;
      const id = newId(table);
      insert(table, { ID: id, [field]: n, ...extra, ...base() });
      return id;
    };
  };
  const artist = lookup('djmdArtist', 'Name');
  const album = lookup('djmdAlbum', 'Name', { Compilation: 0 });
  const genre = lookup('djmdGenre', 'Name');
  const label = lookup('djmdLabel', 'Name');
  const keyOf = lookup('djmdKey', 'ScaleName');
  // keys written in the notation the library already uses most (Camelot "8A" or musical "Am")
  const notation = db.prepare("select sum(k.ScaleName glob '[0-9]*') camelot, sum(k.ScaleName not glob '[0-9]*') musical from djmdContent c join djmdKey k on k.ID = c.KeyID").get();
  const keyName = (k) => ((notation?.camelot ?? 0) > (notation?.musical ?? 0) ? toCamelot(k) : toMusical(k));

  const stats = { added: 0, existing: 0, missing: 0, cues: 0, playlists: 0, analysed: 0 };
  /** A track's cues: hot cues A-H and memory cues (MIX IN / MIX OUT become named memory cues). */
  const writeCues = (t, id, uuid) => {
    const cues = [];
    for (const c of t.cues ?? []) {
      const hot = c.kind === 'hot' && c.slot >= 0 && c.slot < 8;
      if (c.kind === 'hot' && !hot) continue;
      const loop = c.end !== undefined && c.end > c.start;
      const ms = (s) => Math.round(s * 1000);
      const name = c.name || (c.kind === 'mixin' ? 'MIX IN' : c.kind === 'mixout' ? 'MIX OUT' : '');
      const cue = {
        ID: newId('djmdCue'), ContentID: id, ContentUUID: uuid, InMsec: ms(c.start), InFrame: Math.round(c.start * 150), InMpegFrame: 0, InMpegAbs: 0,
        OutMsec: loop ? ms(c.end) : -1, OutFrame: loop ? Math.round(c.end * 150) : 0, OutMpegFrame: 0, OutMpegAbs: 0, Kind: hot ? HOT_KIND[c.slot] : 0,
        Color: -1, ColorTableIndex: 0, ActiveLoop: 0, Comment: name, BeatLoopSize: 0, CueMicrosec: 0,
      };
      insert('djmdCue', { ...cue, ...base(), UUID: randomUUID() });
      cues.push(cue);
    }
    if (cues.length && known.contentCue.size) {
      const json = cues.map(({ ID, ContentID, ContentUUID, InMsec, InFrame, InMpegFrame, InMpegAbs, OutMsec, OutFrame, OutMpegFrame, OutMpegAbs, Kind, Color, ColorTableIndex, ActiveLoop, Comment, BeatLoopSize, CueMicrosec }) => ({
        ID, ContentID, ContentUUID, InMsec, InFrame, InMpegFrame, InMpegAbs, OutMsec, OutFrame, OutMpegFrame, OutMpegAbs, Kind, Color, ColorTableIndex, ActiveLoop, Comment, BeatLoopSize, CueMicrosec,
        UUID: randomUUID(), created_at: now.toISOString().replace('Z', '+00:00'), updated_at: now.toISOString().replace('Z', '+00:00'),
      }));
      insert('contentCue', { ...base(), ID: uuid, ContentID: id, Cues: JSON.stringify(json), rb_cue_count: cues.length });
    }
    return cues.length;
  };

  /** Reboxed's analysis (grid, waveforms, cues) as the software's own analysis files: no new analysis there. */
  const writeAnalysis = (t, id, uuid) => {
    const files = shareDir ? analysis(t, slash(t.path).replace(/^[A-Za-z]:/, '')) : null;
    if (!files) return;
    const rel = `/PIONEER/USBANLZ/${uuid.slice(0, 3)}/${uuid.slice(3)}`;
    for (const [name, data] of [['ANLZ0000.DAT', files.dat], ['ANLZ0000.EXT', files.ext], ['ANLZ0000.2EX', files.ex2]]) {
      if (!data) continue;
      const local = join(shareDir, ...rel.split('/').filter(Boolean), name);
      put(local, data);
      const fileId = `${uuid}_${encodeURIComponent(`${rel}/${name}`)}`;
      db.prepare('delete from contentFile where ID = ?').run(fileId);
      insert('contentFile', {
        ...base(), ID: fileId, ContentID: id, Path: `${rel}/${name}`,
        Hash: createHash('md5').update(data).digest('hex'), Size: data.length, rb_local_path: local,
        rb_insync_hash: null, rb_insync_local_usn: null, rb_file_hash_dirty: 0, rb_local_file_status: 0, rb_in_progress: 0, rb_process_type: 0, rb_temp_path: null, rb_priority: 50, rb_file_size_dirty: 0,
      });
    }
    // AnalysisUpdated: set on every track the software analysed itself (1 = analysed once)
    db.prepare("update djmdContent set AnalysisDataPath = ?, Analysed = 105, AnalysisUpdated = '1', ContentLink = ?, rb_local_usn = ?, updated_at = ? where ID = ?").run(`${rel}/ANLZ0000.DAT`, LINK_ANALYSED, nextUsn(), at, id);
    stats.analysed++;
  };

  const byPath = db.prepare('select ID, UUID, Analysed, AnalysisDataPath, AnalysisUpdated, ContentLink from djmdContent where FolderPath = ? and rb_local_deleted = 0 limit 1');
  const cueCount = db.prepare('select count(*) n from djmdCue where ContentID = ? and rb_local_deleted = 0');
  const contentId = new Map(); // Reboxed id -> content ID
  for (const t of tracks) {
    const path = slash(t.path);
    const old = byPath.get(path);
    if (old) {
      // already there: never changed, except Reboxed's cues and analysis added when it has none there
      if (!cueCount.get(old.ID).n) stats.cues += writeCues(t, old.ID, old.UUID);
      if (!old.Analysed && !old.AnalysisDataPath) writeAnalysis(t, old.ID, old.UUID);
      // analysed by Reboxed 1.36.1-1.36.2: the update mark the software sets on every analysed track
      // (and the analysis flags they wrote wrong: 13, not a flag value, kept the colour waveforms hidden)
      else if (old.AnalysisDataPath && (old.AnalysisUpdated == null || old.ContentLink === 13)) db.prepare("update djmdContent set AnalysisUpdated = coalesce(AnalysisUpdated, '1'), ContentLink = ?, rb_local_usn = ?, updated_at = ? where ID = ?").run(LINK_ANALYSED, nextUsn(), at, old.ID);
      contentId.set(t.id, old.ID); stats.existing++; continue;
    }
    const info = fileInfo(t.path);
    const type = FILE_TYPES[extname(t.path).toLowerCase()];
    if (!info || !type) { stats.missing++; continue; }
    const id = newId('djmdContent');
    const uuid = randomUUID();
    const k = parseKey(t.key);
    insert('djmdContent', {
      ...base(), ID: id, UUID: uuid, FolderPath: path, FileNameL: basename(t.path), FileNameS: '', Title: t.title || basename(t.path, extname(t.path)),
      ArtistID: artist(t.artist), AlbumID: album(t.album), GenreID: genre(t.genre), LabelID: label(t.label), RemixerID: artist(t.remixer), ComposerID: artist(t.composer),
      OrgArtistID: artist(t.originalArtist), KeyID: k ? keyOf(keyName(k)) : null,
      BPM: t.bpm ? Math.round(t.bpm * 100) : 0, Length: Math.round(t.duration ?? 0), TrackNo: t.trackNumber || null, DiscNo: t.discNumber || null,
      BitRate: t.bitrate || 0, SampleRate: t.sampleRate || 0, BitDepth: 16, Commnt: t.comments ?? '', FileType: type, Rating: Math.max(0, Math.min(5, t.rating ?? 0)),
      ReleaseYear: t.year || null, ColorID: String(TRACK_COLORS.indexOf(t.color) + 1), DJPlayCount: 0, ImagePath: '', MasterDBID: device.MasterDBID, MasterSongID: id,
      AnalysisDataPath: '', FileSize: info.size, Analysed: 0, ReleaseDate: '', DateCreated: day(now), StockDate: (t.dateAdded || day(now)).slice(0, 10),
      ContentLink: LINK_NOT_ANALYSED, HotCueAutoLoad: 'on', OrgFolderPath: '', ExtInfo: 'null', ServiceID: 0, DeviceID: device.ID,
      rb_file_id: newId('djmdContent', 'rb_file_id'), Subtitle: t.mixName || null,
    });
    stats.cues += writeCues(t, id, uuid);
    writeAnalysis(t, id, uuid);
    contentId.set(t.id, id);
    stats.added++;
  }

  // playlists, inside the "Reboxed" folder
  const xmlNodes = [];
  const childOf = db.prepare('select ID, Attribute from djmdPlaylist where ParentID = ? and Name = ? and rb_local_deleted = 0 limit 1');
  const countIn = db.prepare('select count(*) n from djmdPlaylist where ParentID = ? and rb_local_deleted = 0');
  const node = (parent, name, attribute) => {
    const got = childOf.get(parent, name);
    if (got && got.Attribute === attribute) return got.ID;
    const id = newId('djmdPlaylist');
    insert('djmdPlaylist', { ID: id, Seq: countIn.get(parent).n + 1, Name: name, ImagePath: null, Attribute: attribute, ParentID: parent, SmartList: null, ...base() });
    xmlNodes.push({ id, parent, attribute });
    return id;
  };
  const walk = (list, parent) => {
    for (const n of list) {
      if (n.type === 'folder') { walk(n.children ?? [], node(parent, n.name, 1)); continue; }
      const pid = node(parent, n.name, 0);
      db.prepare('delete from djmdSongPlaylist where PlaylistID = ?').run(pid); // sent again: its content is replaced
      let no = 0;
      for (const tid of n.trackIds ?? []) {
        const cid = contentId.get(tid);
        if (!cid) continue;
        insert('djmdSongPlaylist', { ID: randomUUID(), PlaylistID: pid, ContentID: cid, TrackNo: ++no, ...base() });
      }
      db.prepare('update djmdPlaylist set updated_at = ?, rb_local_usn = ? where ID = ?').run(at, nextUsn(), pid);
      stats.playlists++;
    }
  };
  if (playlists.length) walk(playlists, node('root', FOLDER_NAME, 1));

  db.prepare("update agentRegistry set int_1 = ?, updated_at = ? where registry_id = 'localUpdateCount'").run(usn, at);
  return { stats, xml: xml == null ? null : addXmlNodes(xml, xmlNodes, now) };
}

/** masterPlaylists6.xml: one NODE per new playlist / folder (ids in hexadecimal, root = 0). */
export function addXmlNodes(xml, nodes, now = new Date()) {
  if (!nodes.length) return xml;
  const hex = (id) => (id === 'root' ? '0' : Number(id).toString(16).toUpperCase());
  const lines = nodes.map((n) => `    <NODE Id="${hex(n.id)}" ParentId="${hex(n.parent)}" Attribute="${n.attribute}" Timestamp="${now.getTime()}" Lib_Type="0" CheckType="0"/>\n`).join('');
  if (!xml.includes('</PLAYLISTS>')) throw new Error('The playlist file of the library is not in the expected format');
  return xml.replace(/\n?([ \t]*)<\/PLAYLISTS>/, (_m, indent) => `\n${lines.trimEnd()}\n${indent}</PLAYLISTS>`);
}

/**
 * The whole send: checks, copy put aside, write in one transaction, check again. Database: the
 * SQLCipher driver; running(): is the other software open.
 */
export async function sendToLibrary({ appData, Database, running, tracks, playlists, now = new Date(), key, analysis = async () => null }) {
  const paths = libraryPaths(appData);
  if (!existsSync(paths.db)) throw new Error('Your other DJ software\'s library was not found on this computer');
  if (await running()) throw new Error('Close your other DJ software first: nothing was changed');
  const backup = await backupLibrary(paths, now);
  const sizes = new Map();
  await Promise.all(tracks.map(async (t) => { try { sizes.set(t.path, (await stat(t.path)).size); } catch { /* missing */ } }));
  // the analysis files of each track, made before the database is opened
  const anlz = new Map();
  for (const t of tracks) { try { const f = await analysis(t); if (f) anlz.set(t.id, f); } catch { /* left to the software */ } }
  const db = openLibrary(Database, paths.db, { key });
  const shareDir = db.prepare("select str_1 from agentRegistry where registry_id = 'SyncAnalysisDataRootPath'").get()?.str_1 || join(paths.dir, 'share');
  let result;
  try {
    const xml = existsSync(paths.xml) ? await readFile(paths.xml, 'utf8') : null;
    result = db.transaction(() => writeToLibrary(db, {
      tracks, playlists, now, xml, shareDir, fileInfo: (p) => (sizes.has(p) ? { size: sizes.get(p) } : null),
      analysis: (t, drivePath) => anlz.get(t.id)?.(drivePath) ?? null,
      writeFile: (file, data) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, data); },
    }))();
    const ok = db.pragma('quick_check', { simple: true });
    if (ok !== 'ok') throw new Error(`check after writing: ${ok}`);
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch (err) {
    db.close();
    await restoreBackup(paths, backup).catch(() => {});
    throw new Error(`Nothing was changed (the copy was put back): ${err.message}`);
  }
  db.close();
  if (result.xml != null) await writeFile(paths.xml, result.xml);
  return { ...result.stats, backup: basename(backup) };
}

// ---- reading it (import into Reboxed) ------------------------------------------------------------

/** Beat grid markers of an analysis file (.DAT, big-endian "PQTZ" section): one per tempo change. */
export function gridMarkers(buf) {
  if (buf.length < 28 || buf.toString('latin1', 0, 4) !== 'PMAI') return [];
  for (let pos = buf.readUInt32BE(4); pos + 12 <= buf.length;) {
    const tag = buf.toString('latin1', pos, pos + 4); const head = buf.readUInt32BE(pos + 4); const len = buf.readUInt32BE(pos + 8);
    if (len < 12) return [];
    if (tag === 'PQTZ') {
      const out = [];
      for (let p = pos + head; p + 8 <= Math.min(pos + len, buf.length); p += 8) {
        const bpm = buf.readUInt16BE(p + 2) / 100;
        if (bpm > 0 && out.at(-1)?.bpm !== bpm) out.push({ start: buf.readUInt32BE(p + 4) / 1000, bpm, beat: buf.readUInt16BE(p) || 1 });
      }
      return out;
    }
    pos += len;
  }
  return [];
}

const cueColour = (index) => {
  const rgb = index > 0 ? HOT_CUE_CODES.find(([code]) => code === index)?.[1] ?? HOT_CUE_CODES.reduce((a, b) => (Math.abs(b[0] - index) < Math.abs(a[0] - index) ? b : a))[1] : null;
  return rgb ? `#${rgb.map((x) => x.toString(16).padStart(2, '0')).join('')}` : undefined;
};

/**
 * The library as Reboxed's import tool reads it (same shape as importRekordboxXml). Streaming tracks
 * (no file) are left out. grid(AnalysisDataPath): markers of that track.
 */
export function readFromLibrary(db, { grid = () => [] } = {}) {
  const name = (t, f = 'Name') => new Map(db.prepare(`select ID, ${f} v from ${t}`).all().map((r) => [r.ID, r.v ?? '']));
  const artists = name('djmdArtist'); const albums = name('djmdAlbum'); const genres = name('djmdGenre');
  const labels = name('djmdLabel'); const keys = name('djmdKey', 'ScaleName');
  const group = (rows, key) => { const m = new Map(); for (const r of rows) (m.get(r[key]) ?? m.set(r[key], []).get(r[key])).push(r); return m; };
  const cues = group(db.prepare('select ContentID, InMsec, OutMsec, Kind, ColorTableIndex, Comment from djmdCue where coalesce(rb_local_deleted, 0) = 0 order by Kind, InMsec').all(), 'ContentID');
  const tags = group(db.prepare('select s.ContentID, t.Name from djmdSongMyTag s join djmdMyTag t on t.ID = s.MyTagID where coalesce(s.rb_local_deleted, 0) = 0').all(), 'ContentID');
  const paths = new Map(); const tracks = []; let streaming = 0;
  for (const c of db.prepare('select * from djmdContent where coalesce(rb_local_deleted, 0) = 0').all()) {
    if (!/^[A-Za-z]:\//.test(c.FolderPath ?? '')) { streaming++; continue; }
    const path = c.FolderPath.replace(/\//g, '\\');
    paths.set(c.ID, path);
    tracks.push({
      path, title: c.Title ?? '', artist: artists.get(c.ArtistID) ?? '', album: albums.get(c.AlbumID) ?? '', genre: genres.get(c.GenreID) ?? '',
      label: labels.get(c.LabelID) ?? '', remixer: artists.get(c.RemixerID) ?? '', composer: artists.get(c.ComposerID) ?? '', originalArtist: artists.get(c.OrgArtistID) ?? '',
      mixName: c.Subtitle ?? '', comments: c.Commnt ?? '', key: normalizeKeyText(keys.get(c.KeyID)), bpm: (c.BPM ?? 0) / 100, duration: c.Length ?? 0,
      trackNumber: c.TrackNo ?? 0, discNumber: c.DiscNo ?? 0, year: c.ReleaseYear ?? 0, bitrate: c.BitRate ?? 0, sampleRate: c.SampleRate ?? 0, fileSize: c.FileSize ?? 0,
      rating: c.Rating ?? 0, color: TRACK_COLORS[Number(c.ColorID) - 1] ?? '', playCount: c.DJPlayCount ?? 0, dateAdded: String(c.StockDate || c.DateCreated || '').slice(0, 10),
      ...(tags.has(c.ID) ? { myTags: tags.get(c.ID).map((t) => t.Name) } : {}),
      source: 'rekordbox', xmlId: c.ID, markers: c.AnalysisDataPath ? grid(c.AnalysisDataPath) : [],
      cues: (cues.get(c.ID) ?? []).filter((q) => q.Kind === 0 || HOT_KIND.includes(q.Kind)).map((q) => ({
        kind: q.Kind ? 'hot' : 'memory', slot: q.Kind ? HOT_KIND.indexOf(q.Kind) : undefined, start: q.InMsec / 1000,
        end: q.OutMsec > q.InMsec ? q.OutMsec / 1000 : undefined, name: q.Comment ?? '', color: q.Kind ? cueColour(q.ColorTableIndex) : undefined,
      })),
    });
  }
  const songs = group(db.prepare('select PlaylistID, ContentID from djmdSongPlaylist where coalesce(rb_local_deleted, 0) = 0 order by TrackNo').all(), 'PlaylistID');
  const nodes = group(db.prepare('select ID, Name, Attribute, ParentID from djmdPlaylist where coalesce(rb_local_deleted, 0) = 0 order by Seq').all(), 'ParentID');
  // its intelligent playlists keep their rules there: they are not read
  const tree = (parent, depth = 0) => (depth > 30 ? [] : (nodes.get(parent) ?? []).filter((n) => n.Attribute === 0 || n.Attribute === 1).map((n) => (n.Attribute === 1
    ? { type: 'folder', name: n.Name ?? '', children: tree(n.ID, depth + 1) }
    : { type: 'playlist', name: n.Name ?? '', paths: (songs.get(n.ID) ?? []).map((s) => paths.get(s.ContentID)).filter(Boolean) })));
  return { tracks, playlists: tree('root'), product: 'rekordbox', streaming };
}

/** Read the library of this computer, from a copy: the original is never opened (it may be in use). */
export async function readLibrary({ appData, Database, key }) {
  const paths = libraryPaths(appData);
  if (!existsSync(paths.db)) throw new Error('Your other DJ software\'s library was not found on this computer');
  const tmp = await mkdtemp(join(tmpdir(), 'reboxed-read-'));
  try {
    for (const f of ['master.db', 'master.db-wal']) if (existsSync(join(paths.dir, f))) await copyFile(join(paths.dir, f), join(tmp, f));
    const db = openLibrary(Database, join(tmp, 'master.db'), { key });
    try {
      const share = db.prepare("select str_1 from agentRegistry where registry_id = 'SyncAnalysisDataRootPath'").get()?.str_1 || join(paths.dir, 'share');
      return readFromLibrary(db, { grid: (p) => { try { return gridMarkers(readFileSync(join(share, ...p.split('/').filter((x) => x && x !== '..')))); } catch { return []; } } });
    } finally { db.close(); }
  } finally { await rm(tmp, { recursive: true, force: true }).catch(() => {}); }
}
