// Library model: collection, playlist tree (folders/playlists), histories, settings.
// Persisted through the main process (library.json); tracks are replaced immutably on update
// so per-track caches (search index) can key on object identity.
import { isFake320 } from '../shared/quality.js';
import { normalizeKeyText } from '../shared/keys.js';
import { evaluateSmartList } from '../shared/smartlist.js';
import { DEFAULT_RELATED } from '../shared/related.js';
import { selectPlaylists, playlistPaths, remapPath, trackPatch } from '../shared/rekordbox-import.js';
import { pickedPatch } from '../shared/merge-fields.js';
import { fromTheirClock, onTheirClock } from '../shared/mp3-lead.js';
import { countPlaylists, mergeNodes, remapNodes } from '../shared/rbxd.js';
import { addGenres } from '../shared/genre-tags.js';
import { DEFAULT_TARGET } from '../shared/normalize.js';

export const DEFAULT_SETTINGS = {
  keyNotation: 'camelot',      // 'camelot' | 'musical'
  bpmRange: null,              // tempos to count in [min, max]; null: as heard
  autoAnalyze: true,
  lowMemory: 'auto',           // decks keep tracks in 16 bits: 'auto' (8 GB of RAM or less) | 'on' | 'off'
  waveformColor: '3band',      // '3band' | 'rgb' | 'blue'
  defaultTempoRange: 10,
  crossfaderCurve: 'smooth',
  faderCurve: 'linear',
  normalize: 'lufs',           // volume of each track on its deck: 'off' | 'peak' | 'rms' | 'lufs' (shared/normalize.js)
  normalizeTarget: DEFAULT_TARGET, // LUFS
  normalizeSafe: true,         // a quiet track is never turned up past its peaks
  masterDevice: '',
  phonesDevice: '',
  soundBuffer: 'short',        // 'short' | 'medium' | 'long': see shared/recovery.js
  masterCopyDevice: '',        // the master also on this device ('default' = the computer's own output), e.g. with a controller
  theme: 'dark', themeAccent: null, uiScale: 1, topbarLabels: 'full',
  columns: ['color', 'artwork', 'title', 'artist', 'album', 'genre', 'bpm', 'key', 'preview', 'duration', 'stems', 'rating', 'bitrate', 'dateAdded'],
  bitrateColumn: true,         // the Bitrate column was added once (1.61.5); hiding it afterwards sticks
  previewColumn: true,         // the Preview column was added once (1.18); hiding it afterwards sticks
  deckCount: 2,                // 2 | 4
  syncMode: 'beat',            // 'beat' (tempo + phase) | 'bpm' (tempo only)
  syncDoubleHalf: true,
  loadOnPlaying: false,        // allow loading a track onto a playing deck (load lock off)
  gridQuick: ['downbeat'],     // beatgrid actions pinned as icons on the deck bars (drag from the beatgrid menu)
  related: DEFAULT_RELATED,
  relatedSeed: 'master',       // 'master' | 'deck1'..'deck4' | 'selected'
  colorFx: 'FILTER',
  midiMappings: [],
  analysisMode: 'normal',      // 'normal' (constant grid) | 'dynamic' (variable tempo)
  autoCues: false,             // create cues from phrases after analysis
  showMixPoint: false,         // Mix Point Link available (top bar button, deck menu entries)
  mixPointLink: false,
  stemsProvider: 'auto',       // 'auto' (fastest measured) | 'cpu' | 'webgpu' | 'dml' (GPU engines)
  stemsBench: null,            // {fast: {cpu, webgpu, dml}, hq: {...}, date}: x real time, or 'crash'
  stemsQuality: 'auto',        // 'fast' (Spleeter) | 'hq' (HT-Demucs) | 'auto' (FAST now, HQ upgrade in background)
  stemsOnLoad: false,          // separate stems as soon as a track is loaded
  stemsWaitDecks: false,       // the stems of the whole list wait while a deck plays (stemsBatch: the run under way)
  stemWaveform: 'muted',       // stem-coloured waveform: 'off' | 'muted' (while a part is muted) | 'always'
  outputLayout: 'stereo',      // 'stereo' | 'quad' (controller sound card: master 1/2, phones 3/4)
  controllerAudioAuto: true,   // use a recognised controller's sound card automatically
  controllerTempoInvert: false,
  // CLASSIC: play freely, nothing is written in the history (nor in play counts); PERFORMANCE: every
  // track played (as in a set) goes into the day's history.
  playMode: 'classic',
  // Interface choices kept between sessions (pad pages, sort of each list, waveform zoom, Beat
  // FX…): defaults first, then whatever the user changes stays (ui-memory.js).
  rememberUi: true,
  ui: {},
  // Track downloader (yt-dlp, as used by Stacher): folder '' = <Music>/Reboxed Downloads.
  // lists: Spotify / Deezer playlists followed (★): their new tracks show in New releases.
  downloads: { folder: '', format: 'mp3', realSize: true, platform: 'youtube', cleanNames: true, cleanKeywords: '', toolsDir: '', playlist: true, subs: [], lists: [], seen: [], ignored: [], done: {}, maxMinutes: 12, checkOnStart: true, stems: false },
};

/** Local date YYYY-MM-DD (the "Date Added" day; the exact moment is in addedAt, ms). */
export const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const newId = () => crypto.randomUUID();
const pathKey = (p) => (/^[A-Za-z]:\\/.test(p) ? p.toLowerCase() : p);

export class Library extends EventTarget {
  constructor(data) {
    super();
    /** @type {Map<string, object>} */
    this.tracks = new Map((data.tracks ?? []).map((t) => [t.id, t]));
    this.playlists = data.playlists ?? [];
    this.histories = data.histories ?? [];
    this.tagList = data.tagList ?? [];
    this.settings = { ...DEFAULT_SETTINGS, ...(data.settings ?? {}) };
    // "Auto gain" off (until 1.58) is normalisation off
    if (data.settings?.autoGain === false && data.settings.normalize === undefined) this.settings.normalize = 'off';
    delete this.settings.autoGain;
    // 78-155 was there from the start until 1.58: never chosen, it becomes automatic
    if (String(data.settings?.bpmRange) === '78,155' && !data.settings.rangeChosen) this.settings.bpmRange = null;
    // M4A was the default until 1.18: a format never picked by hand becomes MP3 320.
    const dl = this.settings.downloads;
    if (dl?.format === 'm4a' && !dl.formatChosen) this.settings.downloads = { ...dl, format: 'mp3' };
    // Libraries from before 1.18 get the waveform Preview column once, before Time.
    if (!data.settings?.previewColumn && data.settings?.columns && !this.settings.columns.includes('preview')) {
      const cols = [...this.settings.columns];
      const at = cols.indexOf('duration');
      cols.splice(at < 0 ? cols.length : at, 0, 'preview');
      this.settings = { ...this.settings, columns: cols, previewColumn: true };
    }
    // Libraries from before 1.61.5 get the Bitrate column (real quality) once, before Date Added.
    if (!data.settings?.bitrateColumn && data.settings?.columns && !this.settings.columns.includes('bitrate')) {
      const cols = [...this.settings.columns];
      const at = cols.indexOf('dateAdded');
      cols.splice(at < 0 ? cols.length : at, 0, 'bitrate');
      this.settings = { ...this.settings, columns: cols, bitrateColumn: true };
    }
    this.byPath = new Map([...this.tracks.values()].map((t) => [pathKey(t.path), t.id]));
    this.saveTimer = null;
    this.savedAt = -Infinity;
    this.sent = new Map(this.tracks); // the tracks as the file has them (a change always makes a new object)
    this.closed = false;
  }

  static async load() {
    return new Library(await window.rb.loadLibrary());
  }

  emit(kind, extra = {}) {
    this.dispatchEvent(new CustomEvent('change', { detail: { kind, ...extra } }));
    this.scheduleSave();
  }

  /** Shortly after a change; when they keep coming (analysis, stems), every few seconds. */
  scheduleSave() {
    if (this.closed) return;
    const now = performance.now();
    this.changedAt ??= now;
    const at = Math.min(Math.max(now + 400, this.savedAt + 3000), this.changedAt + 4000);
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow().catch((err) => console.warn('save', err)), Math.max(0, at - now));
  }

  /** Only the tracks that changed go to the file, unless `whole` (when Reboxed closes). */
  async saveNow({ whole = false } = {}) {
    clearTimeout(this.saveTimer);
    if (this.closed) return;
    this.savedAt = performance.now(); this.changedAt = null;
    const rest = { playlists: this.playlists, histories: this.histories, tagList: this.tagList, settings: this.settings };
    const known = this.sent; const now = new Map(this.tracks);
    this.sent = now;
    try {
      if (known && !whole) {
        const tracks = []; const gone = [];
        for (const [id, t] of now) if (known.get(id) !== t) tracks.push(t);
        for (const id of known.keys()) if (!now.has(id)) gone.push(id);
        if (await window.rb.saveLibraryChanges({ ...rest, tracks, gone, count: now.size })) return;
      }
      await window.rb.saveLibrary({ ...rest, tracks: [...now.values()] });
    } catch (err) {
      this.sent = null; // not sure what the file holds: the next save is whole
      throw err;
    }
  }

  // ---- tracks --------------------------------------------------------------------------------

  get(id) { return this.tracks.get(id); }
  all() { return [...this.tracks.values()]; }
  idForPath(path) { return this.byPath.get(pathKey(path)); }

  /** The track whose file was replaced by a better one (ui/fake320.js), from its old file. */
  replacedFrom(path) {
    const k = pathKey(path);
    for (const t of this.tracks.values()) if (t.replacedPath && pathKey(t.replacedPath) === k) return t.id;
    return undefined;
  }

  /** Add tag-scan results; existing paths are kept. Returns the ids of new tracks. */
  addScanned(results) {
    const added = []; const old = new Set(this.all().filter((t) => t.replacedPath).map((t) => pathKey(t.replacedPath)));
    for (const r of results) {
      if (this.byPath.has(pathKey(r.path)) || old.has(pathKey(r.path))) continue;
      const t = {
        id: newId(), dateAdded: today(), addedAt: Date.now(), rating: 0, color: '', myTags: [], cues: [], playCount: 0, analyzed: false,
        ...r, key: normalizeKeyText(r.key),
      };
      delete t.error;
      this.tracks.set(t.id, t);
      this.byPath.set(pathKey(t.path), t.id);
      added.push(t.id);
    }
    if (added.length) this.emit('tracks', { added });
    return added;
  }

  update(id, patch, { silent = false } = {}) {
    const t = this.tracks.get(id);
    if (!t) return null;
    const next = { ...t, ...patch };
    this.tracks.set(id, next);
    if (!silent) this.emit('track', { id });
    else this.scheduleSave();
    return next;
  }

  /** The same music now lives at another path (e.g. linked to the copy on a USB drive). */
  relink(id, path) {
    const t = this.tracks.get(id);
    if (!t) return null;
    this.byPath.delete(pathKey(t.path));
    const next = { ...t, path, missing: false };
    this.tracks.set(id, next);
    this.byPath.set(pathKey(path), id);
    this.emit('track', { id });
    return next;
  }

  removeTracks(ids) {
    const set = new Set(ids);
    for (const id of set) {
      const t = this.tracks.get(id);
      if (t) this.byPath.delete(pathKey(t.path));
      this.tracks.delete(id);
    }
    const strip = (nodes) => nodes.forEach((n) => {
      if (n.type === 'folder') strip(n.children);
      else if (n.trackIds) n.trackIds = n.trackIds.filter((id) => !set.has(id));
    });
    strip(this.playlists);
    this.tagList = this.tagList.filter((id) => !set.has(id));
    this.histories.forEach((h) => { h.trackIds = h.trackIds.filter((id) => !set.has(id)); });
    this.emit('tracks', { removed: ids });
  }

  /**
   * Duplicates: `keepId` replaces `dropIds` in every playlist, the Tag List and the histories (a
   * playlist holding both keeps one entry), takes what it lacks from them (cues, grid, tags, rating,
   * colour, comments, plays), and they leave the collection (their files are not touched).
   */
  mergeDuplicates(keepId, dropIds, { picks = null } = {}) {
    const keep = this.tracks.get(keepId);
    const drops = dropIds.map((id) => this.tracks.get(id)).filter((t) => t && t.id !== keepId);
    if (!keep || !drops.length) return null;
    const gone = new Set(drops.map((t) => t.id));
    // picks (field by field, chosen by the user): exactly what was ticked; else the kept track
    // takes what it lacks from the others
    const patch = picks ? pickedPatch(keep, [keep, ...drops], picks) : {};
    for (const d of picks ? [] : drops) {
      if (!(keep.cues?.length || patch.cues?.length) && d.cues?.length) patch.cues = d.cues;
      if (!keep.beatgrid && !patch.beatgrid && d.beatgrid) patch.beatgrid = d.beatgrid;
      for (const k of ['color', 'comments', 'label', 'album']) if (!keep[k] && !patch[k] && d[k]) patch[k] = d[k];
      if (d.genre) patch.genre = addGenres(patch.genre ?? keep.genre, d.genre);
      patch.rating = Math.max(patch.rating ?? keep.rating ?? 0, d.rating ?? 0);
      patch.playCount = (patch.playCount ?? keep.playCount ?? 0) + (d.playCount ?? 0);
      patch.myTags = [...new Set([...(patch.myTags ?? keep.myTags ?? []), ...(d.myTags ?? [])])];
    }
    const swap = (ids) => {
      const out = [];
      for (const id of ids) {
        const to = gone.has(id) ? keepId : id;
        if (gone.has(id) && ids.includes(keepId)) continue; // already in the list: one entry
        if (gone.has(id) && out.includes(keepId)) continue;
        out.push(to);
      }
      return out;
    };
    const walk = (nodes) => nodes.forEach((n) => { if (n.type === 'folder') walk(n.children); else if (n.trackIds) n.trackIds = swap(n.trackIds); });
    walk(this.playlists);
    this.tagList = swap(this.tagList);
    this.histories.forEach((x) => { x.trackIds = x.trackIds.map((id) => (gone.has(id) ? keepId : id)); });
    this.tracks.set(keepId, { ...keep, ...patch });
    this.removeTracks([...gone]);
    this.emit('playlists');
    return { kept: keepId, removed: [...gone] };
  }

  /**
   * Merge a parsed rekordbox.xml ({tracks with path, playlists with paths}).
   * Existing tracks get metadata/cues/grid updated; playlists go under a dated folder.
   */
  /** Old entry point (drag & drop, tests): import everything with the default rules. */
  importXml(parsed) { return this.importRekordbox(parsed); }

  /**
   * Bring a parsed rekordbox.xml in: tracks with their metadata, cues, grids, and the playlist tree.
   * @param {{tracks: object[], playlists: object[]}} parsed from importRekordboxXml
   * @param {{selected?: Set<string>|null, scope?: 'all'|'playlists', metadata?: 'overwrite'|'fill',
   *          cues?: 'replace'|'merge'|'keep', beatgrid?: boolean, placement?: 'sync'|'new'|'root',
   *          relocated?: Map<string,string>, rules?: [string,string][], missing?: Set<string>,
   *          leads?: Map<string,number>}} opts
   *   leads: per file (path as in byPath), how far its times are from the sound here (mp3-lead.js). Without
   *   one (file away) the track keeps the times of the import until its file is there again.
   *   placement 'sync' replaces the previous "rekordbox" folder, 'new' adds a dated folder, 'root' puts
   *   the playlists at the top level (replacing earlier top-level imports).
   */
  importRekordbox(parsed, opts = {}) {
    const { selected = null, scope = 'all', placement = 'sync', relocated, rules, missing, leads } = opts;
    const where = { relocated, rules };
    const lists = selectPlaylists(parsed.playlists, selected);
    const wanted = scope === 'playlists' ? playlistPaths(lists) : null;
    const report = { added: 0, updated: 0, cues: 0, playlists: 0, folders: 0, missing: 0, relocated: 0 };
    for (const x of parsed.tracks) {
      if (!x.path || (wanted && !wanted.has(pathKey(x.path)))) continue;
      const path = remapPath(x.path, where);
      if (path !== x.path) report.relocated++;
      const lost = missing?.has(pathKey(x.path)) && path === x.path;
      if (lost) report.missing++;
      const id = this.idForPath(path) ?? (path !== x.path ? this.idForPath(x.path) : undefined);
      if (!id && (this.replacedFrom(path) ?? this.replacedFrom(x.path))) { report.updated++; continue; } // it has a better file here: nothing of the old one comes back
      const old = id ? this.tracks.get(id) : null;
      const lead = leads?.get(pathKey(path)) ?? old?.rbLead;
      const patch = { ...trackPatch(old, lead ? { ...x, ...fromTheirClock(x, lead) } : x, opts), path, missing: missing ? !!lost : !!old?.missing };
      if (old?.bitrateRead) delete patch.bitrate; // read in the file itself
      // nothing taken from the import: the grid and the cues there keep the clock they had
      const took = !!patch.beatgrid || (!!patch.cues?.length && opts.cues !== 'keep' && !!x.cues?.length);
      if (took ? lead !== undefined : old && !onTheirClock(old)) patch.rbLead = lead ?? 0;
      report.cues += (patch.cues ?? old?.cues ?? []).length;
      if (old) {
        if (old.path !== path) { this.byPath.delete(pathKey(old.path)); this.byPath.set(pathKey(path), id); }
        this.tracks.set(id, { ...old, ...patch });
        report.updated++;
      } else {
        // rekordbox only knows the day a track was added: the time is kept only when it is today.
        const t = { id: newId(), dateAdded: today(), addedAt: Date.now(), rating: 0, color: '', myTags: [], cues: [], playCount: 0, analyzed: false, ...patch };
        if (t.dateAdded !== today()) delete t.addedAt;
        this.tracks.set(t.id, t);
        this.byPath.set(pathKey(t.path), t.id);
        report.added++;
      }
    }
    const convert = (n) => {
      if (n.type === 'folder') { report.folders++; return { id: newId(), type: 'folder', name: n.name, children: n.children.map(convert), open: false, src: 'rekordbox' }; }
      report.playlists++;
      return { id: newId(), type: 'playlist', name: n.name, src: 'rekordbox',
        trackIds: n.paths.map((p) => this.idForPath(remapPath(p, where)) ?? this.idForPath(p) ?? this.replacedFrom(remapPath(p, where)) ?? this.replacedFrom(p)).filter(Boolean) };
    };
    const nodes = lists.map(convert);
    if (placement === 'root') {
      this.playlists = this.playlists.filter((n) => n.src !== 'rekordbox').concat(nodes);
    } else if (nodes.length) {
      const prev = placement === 'sync' ? this.playlists.find((n) => n.importSource === 'rekordbox') : null;
      if (prev) { prev.children = nodes; prev.open = true; report.folderId = prev.id; } else {
        const folder = { id: newId(), type: 'folder', name: placement === 'sync' ? 'Imported' : `Imported ${today()}`, children: nodes, open: true,
          ...(placement === 'sync' ? { importSource: 'rekordbox' } : {}) };
        this.playlists.push(folder);
        report.folderId = folder.id;
      }
    }
    this.emit('tracks', {});
    this.emit('playlists');
    return report;
  }

  /**
   * Bring a .rbxd manifest in (another Reboxed's collection): every field of every track, playlists,
   * histories, Tag List.
   * @param {{ids: Map<string, string>, music: Map<string, string>, covers: Record<string, string>, analysed: Set<string>, keep: 'file'|'mine'}} o
   *   ids: file id -> id here; music: file id -> path here; keep 'mine': tracks already here only get what they lack
   */
  importRbxd(m, { ids, music, covers = {}, analysed = new Set(), keep = 'file' }) {
    const report = { added: 0, updated: 0, missing: 0, analyses: analysed.size, playlists: countPlaylists(m.playlists) };
    const empty = (v) => v === undefined || v === null || v === '' || v === 0 || (Array.isArray(v) && !v.length);
    for (const x of m.tracks) {
      const id = ids.get(x.id); const old = this.tracks.get(id); const { stems, artwork, ...info } = x;
      let path = music.get(x.id) ?? old?.path ?? x.path;
      const owner = this.idForPath(path);
      if (owner && owner !== id) path = old?.path ?? path; // that file is another track here
      const cover = covers[artwork];
      let next;
      if (!old) next = { ...info, ...(cover ? { artwork: cover } : {}) };
      else if (keep === 'file') next = { ...old, ...info, ...(cover ? { artwork: cover } : {}) };
      else next = { ...old, ...Object.fromEntries(Object.entries({ ...info, ...(cover ? { artwork: cover } : {}) }).filter(([k, v]) => empty(old[k]) && !empty(v))) };
      next = { ...next, id, path, missing: !music.has(x.id) && (!old || !!old.missing), analyzed: analysed.has(id) || !!old?.analyzed };
      // on which clock the grid and the cues are goes with them (mp3-lead.js)
      const clock = !old || keep === 'file' || !(old.beatgrid || old.cues?.length) ? info.rbLead : old.rbLead;
      if (clock === undefined) delete next.rbLead; else next.rbLead = clock;
      if (old) { if (pathKey(old.path) !== pathKey(path)) this.byPath.delete(pathKey(old.path)); report.updated++; } else report.added++;
      if (next.missing) report.missing++;
      this.tracks.set(id, next);
      this.byPath.set(pathKey(path), id);
    }
    const here = (list) => list.map((id) => ids.get(id)).filter(Boolean);
    this.playlists = mergeNodes(this.playlists, remapNodes(m.playlists, ids));
    for (const x of m.histories ?? []) {
      if (!x?.id || !Array.isArray(x.trackIds)) continue;
      const day = this.histories.find((y) => y.id === x.id);
      if (day) day.trackIds.push(...here(x.trackIds).filter((id) => !day.trackIds.includes(id)));
      else this.histories.push({ ...x, trackIds: here(x.trackIds) });
    }
    this.histories.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    this.tagList = [...new Set([...this.tagList, ...here(m.tagList ?? [])])];
    this.emit('tracks', {});
    this.emit('playlists');
    return report;
  }

  // ---- playlist tree -------------------------------------------------------------------------

  findNode(id, nodes = this.playlists, parent = null) {
    for (const n of nodes) {
      if (n.id === id) return { node: n, parent, siblings: nodes };
      if (n.type === 'folder') {
        const r = this.findNode(id, n.children, n);
        if (r) return r;
      }
    }
    return null;
  }

  createNode(type, name, parentId = null, rules = null) {
    const node = type === 'folder'
      ? { id: newId(), type, name, children: [], open: true }
      : type === 'smart'
        ? { id: newId(), type, name, rules: rules ?? { match: 'all', conditions: [] } }
        : { id: newId(), type, name, trackIds: [] };
    const parent = parentId ? this.findNode(parentId)?.node : null;
    (parent?.type === 'folder' ? parent.children : this.playlists).push(node);
    this.emit('playlists');
    return node;
  }

  renameNode(id, name) {
    const r = this.findNode(id);
    if (r) { r.node.name = name; this.emit('playlists'); }
  }

  deleteNode(id) {
    const r = this.findNode(id);
    if (!r) return;
    r.siblings.splice(r.siblings.indexOf(r.node), 1);
    this.emit('playlists');
  }

  /**
   * Move a playlist / intelligent playlist / folder in the tree.
   * where: 'inside' (end of a folder), 'before' or 'after' another node; targetId null = end of the top level.
   * A folder never goes inside itself or one of its subfolders.
   * @returns {boolean} moved
   */
  moveNode(id, targetId, where = 'inside') {
    const src = this.findNode(id);
    if (!src || id === targetId) return false;
    let tgt = null;
    if (targetId) {
      tgt = this.findNode(targetId);
      if (!tgt) return false;
      if (src.node.type === 'folder' && this.findNode(targetId, src.node.children)) return false;
      if (where === 'inside' && tgt.node.type !== 'folder') where = 'after';
    }
    src.siblings.splice(src.siblings.indexOf(src.node), 1);
    if (!tgt) this.playlists.push(src.node);
    else if (where === 'inside') { tgt.node.children.push(src.node); tgt.node.open = true; } else {
      const i = tgt.siblings.indexOf(tgt.node);
      tgt.siblings.splice(where === 'before' ? i : i + 1, 0, src.node);
    }
    this.emit('playlists');
    return true;
  }

  /** Folders a node may move into (not itself nor its own subfolders), with their depth. */
  folderTargets(id) {
    const out = [];
    const walk = (list, depth) => list.forEach((n) => {
      if (n.type !== 'folder' || n.id === id) return;
      out.push({ node: n, depth });
      walk(n.children, depth + 1);
    });
    walk(this.playlists, 0);
    return out;
  }

  toggleFolder(id) {
    const r = this.findNode(id);
    if (r?.node.type === 'folder') { r.node.open = !r.node.open; this.emit('playlists'); }
  }

  addToPlaylist(playlistId, trackIds) {
    const r = this.findNode(playlistId);
    if (r?.node.type !== 'playlist') return;
    r.node.trackIds.push(...trackIds.filter((id) => this.tracks.has(id)));
    this.emit('playlist', { id: playlistId });
  }

  /** Remove entries by position (a playlist may hold a track more than once). */
  /** Remove entries by position from a playlist or a history (a list may hold a track twice). */
  removeFromPlaylist(playlistId, positions) {
    const drop = new Set(positions);
    const hist = this.histories.find((x) => x.id === playlistId);
    if (hist) { hist.trackIds = hist.trackIds.filter((_, i) => !drop.has(i)); this.emit('history', { id: playlistId }); return; }
    const r = this.findNode(playlistId);
    if (r?.node.type !== 'playlist') return;
    r.node.trackIds = r.node.trackIds.filter((_, i) => !drop.has(i));
    this.emit('playlist', { id: playlistId });
  }

  movePlaylistEntries(playlistId, positions, toIndex) {
    const r = this.findNode(playlistId);
    if (r?.node.type !== 'playlist') return;
    const ids = r.node.trackIds;
    const moving = positions.sort((a, b) => a - b).map((i) => ids[i]);
    const keep = ids.filter((_, i) => !positions.includes(i));
    const before = positions.filter((i) => i < toIndex).length;
    keep.splice(toIndex - before, 0, ...moving);
    r.node.trackIds = keep;
    this.emit('playlist', { id: playlistId });
  }

  /** Flat list of playlists with their folder path, for "Add to playlist" menus. */
  playlistList(nodes = this.playlists, prefix = '') {
    return nodes.flatMap((n) => {
      if (n.type === 'folder') return this.playlistList(n.children, `${prefix}${n.name} / `);
      return n.type === 'playlist' ? [{ id: n.id, label: prefix + n.name }] : [];
    });
  }

  setSmartRules(id, rules) {
    const r = this.findNode(id);
    if (r?.node.type === 'smart') { r.node.rules = rules; this.emit('playlist', { id }); this.emit('playlists'); }
  }

  // ---- tag list (temporary crate) --------------------------------------------------------------

  addToTagList(ids) {
    this.tagList.push(...ids.filter((id) => this.tracks.has(id) && !this.tagList.includes(id)));
    this.emit('taglist');
  }

  removeFromTagList(positions) {
    const drop = new Set(positions);
    this.tagList = this.tagList.filter((_, i) => !drop.has(i));
    this.emit('taglist');
  }

  clearTagList() { this.tagList = []; this.emit('taglist'); }

  tagListToPlaylist(name) {
    const node = this.createNode('playlist', name);
    node.trackIds = [...this.tagList];
    this.emit('playlists');
    return node;
  }

  // ---- histories -----------------------------------------------------------------------------

  addToHistory(trackId) {
    const date = today();
    let h = this.histories.find((x) => x.date === date);
    if (!h) { h = { id: `history-${date}`, date, trackIds: [] }; this.histories.unshift(h); }
    if (h.trackIds.at(-1) !== trackId) h.trackIds.push(trackId);
    const un = this.settings.unplayed;
    if (un?.date === date && un.ids.includes(trackId)) this.settings = { ...this.settings, unplayed: { date, ids: un.ids.filter((x) => x !== trackId) } };
    const t = this.tracks.get(trackId);
    if (t) this.tracks.set(trackId, { ...t, playCount: (t.playCount ?? 0) + 1 });
    this.emit('history', { id: h.id });
  }

  /** Ids of the tracks played today (in today's history): marked as played in the browser. */
  playedToday() {
    const h = this.histories.find((x) => x.date === today());
    const un = this.settings.unplayed?.date === today() ? new Set(this.settings.unplayed.ids) : null;
    return new Set((h?.trackIds ?? []).filter((id) => !un?.has(id)));
  }

  /**
   * Take the "played" mark (✓, greyed row) off tracks, or off all of today's (ids omitted). The day's
   * history stays as it is; playing a track again marks it again.
   */
  resetPlayed(ids) {
    const date = today();
    const all = this.histories.find((x) => x.date === date)?.trackIds ?? [];
    const prev = this.settings.unplayed?.date === date ? this.settings.unplayed.ids : [];
    this.setSetting('unplayed', { date, ids: [...new Set([...prev, ...(ids ?? all)])] });
    this.emit('history', {});
  }

  /** Delete one day's history (the tracks stay in the collection; play counts are kept). */
  deleteHistory(historyId) {
    const before = this.histories.length;
    this.histories = this.histories.filter((x) => x.id !== historyId);
    if (this.histories.length !== before) this.emit('history', { id: historyId });
  }

  clearHistories() {
    this.histories = [];
    this.emit('history', {});
  }

  historyToPlaylist(historyId) {
    const h = this.histories.find((x) => x.id === historyId);
    if (!h) return;
    const node = this.createNode('playlist', `History ${h.date}`);
    node.trackIds = [...h.trackIds];
    this.emit('playlists');
  }

  // ---- lists ---------------------------------------------------------------------------------

  /** Tracks shown for a tree selection. Each row carries its playlist position. */
  rowsFor(source) {
    if (source === 'collection') return this.all().map((t) => ({ track: t, pos: -1 }));
    if (source === 'stems') return this.all().filter((t) => t.stems).map((t) => ({ track: t, pos: -1 }));
    if (source === 'fake320') return this.all().filter(isFake320).map((t) => ({ track: t, pos: -1 }));
    if (source === 'tag-list') return this.tagList.map((id, pos) => ({ track: this.tracks.get(id), pos })).filter((r) => r.track);
    const node = this.findNode(source)?.node;
    if (node?.type === 'smart') return evaluateSmartList(node.rules, this.all()).map((t) => ({ track: t, pos: -1 }));
    const h = this.histories.find((x) => x.id === source);
    const ids = h ? h.trackIds : node?.trackIds ?? [];
    return ids.map((id, pos) => ({ track: this.tracks.get(id), pos })).filter((r) => r.track);
  }

  setSetting(key, value) {
    this.settings = { ...this.settings, [key]: value };
    this.emit('settings', { key });
  }
}
