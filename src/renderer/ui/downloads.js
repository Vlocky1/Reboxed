// Download centre: search YouTube or SoundCloud, paste a link (the platform is detected), follow
// channels for new releases, and download the audio with yt-dlp. Finished files join the
// collection, get analysed and land in a "Downloads" playlist. Quality and folder live in
// Preferences > Downloads.
import { errText, locale, tx } from '../../shared/i18n.js';
import { contextMenu, h, toast, fmtTime } from './dom.js';
import { icon } from './icons.js';
import { DEFAULT_SETTINGS } from '../library.js';
import { cleanTrackName, parseKeywords } from '../../shared/clean-name.js';
import { findOnYoutube } from '../../shared/yt-match.js';
import { needsStems } from '../../shared/stem-batch.js';
import { matchLostDownloads } from '../../shared/dl-recover.js';
import { CollectionIndex } from '../../shared/in-collection.js';
import { followEntry, newTracks, markListSeen } from '../../shared/followed-lists.js';
import { addToLinked, linkButton, openLinkFromList } from './playlist-links.js';
import { SOURCE_FOLDERS, listPlaylist, tidySourceLists } from '../../shared/source-folders.js';

const FORMAT_NAMES = { m4a: 'M4A', mp3: 'MP3 320', flac: 'FLAC', wav: 'WAV' };
const PLATFORMS = { youtube: 'YouTube', soundcloud: 'SoundCloud', spotify: 'Spotify', deezer: 'Deezer' };
// The sources' marks, drawn simply (to say where the tracks come from).
const LOGOS = {
  youtube: '<svg viewBox="0 0 24 24"><rect x="1.5" y="5" width="21" height="14" rx="4.5" fill="#ff0033"/><path d="M10 9v6l5.2-3z" fill="#fff"/></svg>',
  soundcloud: '<svg viewBox="0 0 24 24"><rect x="1" y="1" width="22" height="22" rx="6" fill="#ff5500"/><path d="M8.6 16.5V9.6c.6-.4 1.3-.6 2-.6 2.1 0 3.8 1.5 4.1 3.5.3-.1.6-.2.9-.2 1.4 0 2.4 1.1 2.4 2.1s-1 2.1-2.4 2.1zM7.4 16.5V10.4M6.2 16.5v-5.1M5 16.5v-3.6" fill="#fff" stroke="#fff" stroke-width=".9" stroke-linecap="round"/></svg>',
  spotify: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#1ed760"/><path d="M6.5 9.3c3.8-1.1 8.2-.8 11.3 1M7.2 12.6c3.1-.8 6.6-.5 9.2 1M7.9 15.7c2.4-.6 5-.4 7 .8" fill="none" stroke="#000" stroke-width="1.7" stroke-linecap="round"/></svg>',
  deezer: '<svg viewBox="0 0 24 24"><rect x="1" y="1" width="22" height="22" rx="6" fill="#a238ff"/><path d="M5 17.5h2.6M5 15h2.6M9.3 17.5h2.6M9.3 15h2.6M9.3 12.5h2.6M13.6 17.5h2.6M13.6 15h2.6M13.6 12.5h2.6M13.6 10h2.6M17.9 17.5h1.4M17.9 15h1.4M17.9 12.5h1.4M17.9 10h1.4M17.9 7.5h1.4" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/></svg>',
};
const SOURCE_HINT = {
  youtube: tx('YouTube: search, videos, playlists, channels'),
  soundcloud: tx('SoundCloud: search, tracks, sets, artist pages'),
  spotify: tx('Spotify: tracks, albums and playlists (links; search with your Spotify keys) — the audio comes from YouTube'),
  deezer: tx('Deezer: search, tracks, albums and playlists (no account needed) — the audio comes from YouTube'),
};
const PLACEHOLDER = {
  youtube: tx('Search YouTube, or paste a link (video, playlist, channel)'),
  soundcloud: tx('Search SoundCloud, or paste a link (track, set, artist)'),
  spotify: tx('Paste a Spotify link (track, album, playlist), or search with your Spotify keys'),
  deezer: tx('Search Deezer, or paste a Deezer link (track, album, playlist)'),
};
const INTRO = {
  youtube: tx('Search YouTube, or paste any YouTube link: a playlist lists its tracks, with "Download all". A link from Spotify, Deezer or SoundCloud also works here.'),
  soundcloud: tx('Search SoundCloud, or paste a track, a set or an artist page.'),
  spotify: tx('Spotify gives the tracks (no account needed for links; with your Spotify keys in Preferences > Accounts: search, and playlists of any length). Each one is found on YouTube (same title, artist and length; no live, cover or sped-up versions), then downloaded with Spotify\'s title and artist.'),
  deezer: tx('Deezer gives the tracks (search, track, album or playlist link; no account needed). Each one is found on YouTube (same title, artist and length), then downloaded with Deezer\'s title and artist.'),
};
const cleanErr = (err) => errText(err);
/** A square cover: the image, or an empty square when there is none or it does not load (rows stay aligned). */
const coverThumb = (src) => (src
  ? h('img.dlc-thumb.sq', { src, loading: 'lazy', alt: '', onerror: (e) => e.target.replaceWith(h('div.dlc-thumb.sq.none')) })
  : h('div.dlc-thumb.sq.none'));
// Download sizes of the tools (MB, see src/main/tools.js), shown on the install button.
const TOOL_MB = { 'yt-dlp': 17, ffmpeg: 87, deno: 41 };

/** Source of a pasted link: 'youtube', 'soundcloud', 'spotify', 'deezer' or null. */
export function platformOf(url) {
  const s = String(url ?? '').trim();
  if (/^spotify:(track|album|playlist):/i.test(s)) return 'spotify';
  let host = '';
  try { host = new URL(s).hostname.toLowerCase(); } catch { return null; }
  if (/(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(host)) return 'youtube';
  if (/(^|\.)(soundcloud\.com|snd\.sc)$/.test(host)) return 'soundcloud';
  if (/(^|\.)(spotify\.com|spotify\.link)$/.test(host)) return 'spotify';
  if (/(^|\.)(deezer\.com|deezer\.page\.link|dzr\.page\.link)$/.test(host)) return 'deezer';
  return null;
}
const ACTIVE = new Set(['queued', 'starting', 'downloading', 'converting']);
/** A pasted list downloads by itself up to this many tracks; a longer one waits for "Download all". */
export const AUTO_MAX = 100;
/** A pasted link: something to read (and download), not words to search. */
const isLink = (v) => /^https?:\/\/|^spotify:/i.test(v ?? '');

const ago = (ts) => {
  if (!ts) return '';
  const d = (Date.now() / 1000 - ts) / 86400;
  if (d < 1) return 'today';
  if (d < 2) return 'yesterday';
  if (d < 31) return tx`${Math.floor(d)} days ago`;
  if (d < 365) return tx`${Math.floor(d / 30)} months ago`;
  return tx`${Math.floor(d / 365)} years ago`;
};

export class DownloadCenter {
  /** @param {object} app Reboxed app */
  constructor(app) {
    this.app = app;
    /** key -> {item, state, pct, speed, eta, file, error} */
    this.jobs = new Map();
    this.feedItems = null;     // last "New releases" result
    this.newCount = 0;
    this.listeners = new Set();
    window.rb.dl.onProgress((key, p) => this.onProgress(key, p));
    // lists downloaded before the Spotify / Deezer / SoundCloud folders existed go into them
    try { tidySourceLists(app.library); } catch (err) { console.warn('source folders', err); }
  }

  get cfg() { return { ...DEFAULT_SETTINGS.downloads, ...(this.app.library.settings.downloads ?? {}) }; }
  save(patch) { this.app.library.setSetting('downloads', { ...this.cfg, ...patch }); }
  /** full: rebuild the open tab; otherwise only progress / counters change. */
  changed(full = false) { this.listeners.forEach((f) => f(full)); this.app.refreshDownloadStatus?.(); }

  async folder() {
    if (this.cfg.folder) return this.cfg.folder;
    const { music } = await window.rb.paths();
    return `${music}\\Reboxed Downloads`;
  }

  tools() { return window.rb.dl.tools(this.cfg.toolsDir); }

  /**
   * Tools status with actions: install the missing tools from their official releases, update
   * yt-dlp, or choose a folder. Used by the download window and Preferences > Downloads.
   * @param {() => void} [onChange] called after tools were installed or a folder chosen
   */
  toolsPanel(onChange) {
    const el = h('div.tools-panel');
    const status = h('span.dim');
    const busy = (text) => { el.classList.add('busy'); status.textContent = text; };
    const run = async (task) => {
      const off = window.rb.dl.onToolsProgress((name, rec, total, phase) => {
        busy(phase === 'extract' ? tx`${name}: unpacking…` : phase === 'done' ? `${name} ✓` : total ? tx`${name}: ${Math.round((rec / total) * 100)}% of ${Math.round(total / 1048576)} MB` : tx`${name}: starting…`);
      });
      try { await task(); onChange?.(); } catch (err) { toast(tx`Tools: ${errText(err)}`, 6000); } finally { off(); el.classList.remove('busy'); render(); }
    };
    const render = async () => {
      const t = await this.tools();
      const missing = [!t.ytdlp && 'yt-dlp', !t.ffmpeg && 'ffmpeg', !t.deno && 'deno'].filter(Boolean);
      const mb = missing.reduce((a, n) => a + TOOL_MB[n], 0);
      status.textContent = t.ytdlp
        ? `yt-dlp ${t.version ?? ''} · ffmpeg ${t.ffmpeg ? '✓' : tx('✗ (needed for MP3/FLAC/WAV and covers)')} · deno ${t.deno ? '✓' : tx('✗ (YouTube may refuse some videos)')}`
        : tx`Missing: ${missing.join(', ')}`;
      status.className = t.ytdlp ? 'dim' : 'rbi-error';
      el.replaceChildren(status,
        missing.length ? h('button.dbtn.small.primary', { title: tx('Downloads them from their official releases into Reboxed\'s tools folder'),
          onclick: () => run(() => window.rb.dl.installTools(missing)) }, tx`Install ${missing.join(' + ')} (${mb} MB)`) : '',
        t.ytdlp ? h('button.dbtn.small', { title: tx('YouTube changes often: a newer yt-dlp fixes most download errors'),
          onclick: () => run(async () => { busy(tx('yt-dlp: updating…')); const r = await window.rb.dl.updateYtdlp(); toast(r.installed ? tx`yt-dlp ${r.tools.version ?? ''} installed in Reboxed's tools folder` : (r.output || tx('yt-dlp is up to date')), 5000); }) }, tx('Update yt-dlp')) : '',
        h('button.dbtn.small', { onclick: async () => { const [d] = await window.rb.openFolder(); if (d) { this.save({ toolsDir: d }); render(); onChange?.(); } } }, tx('Choose folder…')));
    };
    render();
    return el;
  }

  /** Files deleted by the user: they can be downloaded again. */
  forget(paths) {
    const gone = new Set(paths);
    const done = Object.entries(this.cfg.done);
    const left = done.filter(([, p]) => !gone.has(p));
    if (left.length < done.length) { this.save({ done: Object.fromEntries(left) }); this.changed(); }
  }

  isDone(id) { return !!this.cfg.done[id]; }

  /** The collection, as compared with what is offered for download (rebuilt after any change). */
  get collection() {
    const lib = this.app.library;
    if (!this.colWatch) { this.colWatch = true; lib.addEventListener?.('change', () => { this.colIndex = null; }); }
    return (this.colIndex ??= new CollectionIndex(lib.all(), { keywords: parseKeywords(this.cfg.cleanKeywords) }));
  }

  /**
   * The collection track a video / upload already is: {sure: true} same names and length, {sure:
   * false} same names, another length (null when it is not there, or was downloaded from here).
   */
  ownedUpload(item) {
    if (!item?.title || this.isDone(item.id)) return null;
    return this.collection.find({ title: item.title, artist: item.channel, duration: item.duration }, { upload: true });
  }

  /** The collection track a Spotify / Deezer track already is (kept on the track). */
  ownedCatalog(t) {
    if (t.own === undefined) t.own = this.collection.find({ title: t.title, artist: t.artist, duration: t.duration, mixName: t.mixName }) ?? null;
    return t.forced ? null : t.own;
  }

  /** "Already in your collection: Artist – Title" (or "Maybe…" with both lengths). */
  ownedLabel(own, duration) {
    const t = own.track; const name = `${t.artist ? `${t.artist} – ` : ''}${t.title}`;
    return own.sure ? tx`Already in your collection: ${name}`
      : tx`Maybe already in your collection: ${name} (same names, ${t.duration ? fmtTime(t.duration) : '?'} in the collection${duration ? tx` vs ${fmtTime(duration)} here` : ''}: another edit? Checked by ear once downloaded)`;
  }

  /** The badge of a result already (or maybe) in the collection. */
  ownedBadge(own, duration) {
    return h(own.sure ? 'span.dlc-owned' : 'span.dlc-owned.maybe', { title: this.ownedLabel(own, duration) }, own.sure ? tx('✓ In collection') : tx('≈ Maybe in collection'));
  }

  /** A track into the playlist named after a list (created on first use, in the folder of its source: Spotify, Deezer, SoundCloud). */
  addToNamed(id, addTo) {
    if (!id || !addTo) return;
    const lib = this.app.library;
    const pl = listPlaylist(lib, addTo);
    if (!pl.trackIds.includes(id)) lib.addToPlaylist(pl.id, [id]);
  }

  /** Queue items (from search, links or feeds). */
  async enqueue(items) {
    const folder = await this.folder();
    for (const item of items) {
      const key = item.id;
      if (this.jobs.has(key) && ACTIVE.has(this.jobs.get(key).state)) continue;
      this.jobs.set(key, { item, state: 'queued', pct: 0 });
      window.rb.dl.download({ key, url: item.url, ...(item.want ? { want: item.want, others: item.others } : {}) }, { folder, format: this.cfg.format, real: this.cfg.realSize })
        .then((file) => this.finished(item, file), () => { /* state already reported through progress */ })
        .catch((err) => this.notAdded(item, err.message));
    }
    this.changed();
  }

  cancel(key) { window.rb.dl.cancel(key); }

  onProgress(key, p) {
    // a SoundCloud playlist: the names of its tracks are being read
    if (key === '__names') { if (p.done < p.total) this.flash(tx`Reading the track names… ${p.done}/${p.total}`, false); return; }
    const job = this.jobs.get(key);
    if (!job) return;
    Object.assign(job, p);
    if (p.state === 'error') { toast(tx`Download failed: ${job.item.title} — ${p.error}`, 7000); this.app.notices?.add('dl-fail', tx`Download failed: ${job.item.title}`, 'downloads'); }
    this.changed();
  }

  /** The download went through but the track is not in the library: said clearly, can be retried. */
  notAdded(item, reason) {
    const job = this.jobs.get(item.id);
    if (job) Object.assign(job, { state: 'error', error: reason });
    const text = tx`"${item.title}" was downloaded but not added to the library: ${reason}`;
    toast(text, 9000);
    this.app.notices?.add('dl-lost', text, 'downloads');
    this.changed();
  }

  /** Add the file to the collection (and the Downloads playlist), remember it was downloaded. */
  async finished(item, file) {
    if (!file) { this.notAdded(item, tx('no file came back from the download')); return; }
    await this.app.importPaths([file]);
    if (!this.app.library.idForPath(file)) { this.notAdded(item, tx`cannot read ${file}`); return; }
    const job = this.jobs.get(item.id);
    if (job) job.file = file;
    this.afterImport(item, file);
    toast(tx`Downloaded: ${item.title}`);
    this.changed();
  }

  /**
   * Tracks downloaded before 1.21 whose name had an accent, Japanese or an emoji: the file is in the
   * download folder, the library never got it, and the download shows as done. They are added now.
   */
  async recoverLost() {
    const lib = this.app.library;
    const entries = Object.entries(this.cfg.done).filter(([, path]) => typeof path === 'string' && !lib.idForPath(path));
    if (!entries.length) return 0;
    const exists = await window.rb.existsMany(entries.map(([, path]) => path));
    const lost = entries.filter((_, i) => !exists[i]).map(([id, path]) => ({ id, path }));
    if (!lost.length) return 0;
    const files = (await window.rb.listAudio(await this.folder()).catch(() => [])).map((f) => f.path).filter((p) => !lib.idForPath(p));
    const found = matchLostDownloads(lost, files);
    if (found.length) await this.app.importPaths(found.map((f) => f.path));
    for (const f of found) if (lib.idForPath(f.path)) this.afterImport({ id: f.id, title: lib.get(lib.idForPath(f.path))?.title ?? '' }, f.path);
    // A garbled record with no file: back to "can be downloaded" instead of a false "in collection".
    const done = { ...this.cfg.done };
    const fixed = new Set(found.map((f) => f.id));
    for (const l of lost) if (!fixed.has(l.id) && l.path.includes('�')) delete done[l.id];
    this.save({ done: { ...done, ...Object.fromEntries(found.map((f) => [f.id, f.path])) } });
    if (found.length) toast(tx`${found.length} downloaded track(s) that never reached the library were added`, 7000);
    this.changed();
    return found.length;
  }

  /** A downloaded file just joined the collection: its clean name, its playlists, marked as done. */
  afterImport(item, file) {
    const lib = this.app.library;
    const id = lib.idForPath(file);
    // Name cleaner: "(Paroles)", "[Official Video]", "- Topic"… go as the track joins the collection.
    if (id && this.cfg.cleanNames !== false) {
      const t = lib.get(id);
      const clean = cleanTrackName({ title: t.title || item.title, artist: t.artist }, parseKeywords(this.cfg.cleanKeywords));
      if (clean.title !== t.title || clean.artist !== (t.artist ?? '')) lib.update(id, clean);
    }
    // From a Spotify playlist: Spotify's clean title and artist rather than the video's.
    if (id && item.meta) lib.update(id, item.meta);
    // the stream it came from: an MP3 320 made from it is worth no more
    const src = this.jobs.get(item.id)?.source;
    if (id && src?.kbps) lib.update(id, { srcKbps: src.kbps, srcCodec: src.codec });
    // from Spotify / Deezer: the album cover rather than the video's thumbnail
    if (id && item.cover) window.rb.artworkFromUrl(item.cover).then((a) => { if (a && lib.get(id)) lib.update(id, { artwork: a }); }).catch(() => { /* keep the embedded cover */ });
    if (id && this.cfg.playlist) {
      let pl = lib.playlists.find((n) => n.src === 'downloads');
      if (!pl) { pl = lib.createNode('playlist', 'Downloads'); pl.src = 'downloads'; }
      if (!pl.trackIds.includes(id)) lib.addToPlaylist(pl.id, [id]);
    }
    this.addToNamed(id, item.addTo);
    // linked playlists of the collection (right-click a playlist ▸ Link to a Spotify / Deezer playlist)
    if (id) addToLinked(this.app, id, item.fromSrc ?? item.addTo?.src);
    this.save({ done: { ...this.cfg.done, [item.id]: file } });
    if (id) this.watchByEar(id);
    // stems at once (Preferences > Downloads), behind what a deck asks
    const t = id && lib.get(id);
    if (t && this.cfg.stems && needsStems(t, 'fast')) this.app.separateStems(id, { urgent: false });
  }

  // ---- after the download: the sound against the collection --------------------------------------

  /** Check a download by ear once it is analysed (analysed now when automatic analysis is off). */
  watchByEar(id) {
    const t = this.app.library.get(id);
    if (!t) return;
    this.earWait ??= new Map();             // track waiting for its analysis → downloads to check then
    if (t.analyzed) { this.checkByEar(id); return; }
    this.earWait.set(id, new Set([...(this.earWait.get(id) ?? []), id]));
    if (!this.app.library.settings.autoAnalyze) this.app.analyzeTracks([id]);
  }

  /** A track was just analysed (called by the app): the downloads that waited for it are checked. */
  analysed(id) {
    const owners = this.earWait?.get(id);
    if (!owners) return;
    this.earWait.delete(id);
    for (const dl of owners) this.checkByEar(dl);
  }

  /**
   * The download against the collection: its candidates (names under any reading, sound
   * fingerprint) compared by ear. Candidates not analysed yet are analysed, then it is checked again.
   * Duplicates go to the "Suspected duplicates" playlist.
   */
  async checkByEar(id) {
    const lib = this.app.library;
    const t = lib.get(id);
    if (!t?.analyzed) return;
    const { checkNewTrack } = await import('./duplicates.js');
    const { pairs, waiting } = await checkNewTrack(this.app, t, { keywords: parseKeywords(this.cfg.cleanKeywords) });
    this.earWait ??= new Map();
    for (const w of waiting) this.earWait.set(w.id, new Set([...(this.earWait.get(w.id) ?? []), id]));
    if (waiting.length) this.app.analyzeTracks(waiting.map((w) => w.id));
    const fresh = pairs.filter((p) => !(this.earSeen ??= new Set()).has(`${p.a.id}|${p.b.id}`));
    if (!fresh.length) return;
    fresh.forEach((p) => this.earSeen.add(`${p.a.id}|${p.b.id}`));
    this.earLog = (this.earLog ?? []).slice(-40);  // what was flagged and why (checks, diagnostics)
    this.earLog.push(...fresh.map((p) => `${p.a.title} [${Math.round(p.a.duration ?? 0)}] ↔ ${p.b.title} [${Math.round(p.b.duration ?? 0)}]: ${p.verdict.kind} ${p.verdict.score} meta ${p.meta}${p.audio ? ` sound ${p.audio.score} overlap ${p.audio.overlap}` : ''}`));
    const { SUSPECTS_SRC, SUSPECTS_NAME } = await import('./duplicates.js');
    let pl = lib.playlists.find((n) => n.src === SUSPECTS_SRC);
    if (!pl) { pl = lib.createNode('playlist', SUSPECTS_NAME); pl.src = SUSPECTS_SRC; }
    const ids = [...new Set(fresh.flatMap((p) => [p.a.id, p.b.id]))].filter((x) => !pl.trackIds.includes(x));
    if (ids.length) lib.addToPlaylist(pl.id, ids);
    const p = fresh[0]; const twin = p.a.id === id ? p.b : p.a;
    toast(tx`"${t.title}" sounds like "${twin.artist ? `${twin.artist} – ` : ''}${twin.title}" already in your collection (${p.verdict.label}). Both are in the playlist "${SUSPECTS_NAME}": right-click it > Find duplicates… to keep one.`, 12000);
  }

  /** Followed channels / playlists: latest uploads, newest first, with the "new" ones counted. */
  async checkFeeds() {
    const { subs, seen, maxMinutes } = this.cfg;
    const lists = this.cfg.lists ?? [];
    if (!subs.length && !lists.length) { this.feedItems = []; this.listNews = []; this.newCount = 0; this.changed(); return []; }
    this.checking = true; this.changed(true);
    // followed Spotify / Deezer playlists: the tracks added since they were last seen
    const before = this.listNews?.reduce((n, x) => n + x.tracks.length, 0) ?? 0;
    this.listRead ??= new Map();
    this.listNews = [];
    for (const l of lists) {
      try {
        const r = await this.catalogRead(l.url);
        this.listRead.set(l.url, r.tracks);
        const fresh = newTracks(l, r.tracks).filter((t) => !this.ownedCatalog(t)?.sure);
        if (fresh.length) this.listNews.push({ list: { ...l, search: true, followed: true, tracks: [] }, tracks: fresh.map((t) => ({ ...t, status: 'waiting', match: null })) });
      } catch (err) { toast(`${l.name}: ${cleanErr(err)}`, 6000); }
    }
    this.listNews.forEach((x) => { x.list.tracks = x.tracks; });
    const listCount = this.listNews.reduce((n, x) => n + x.tracks.length, 0);
    if (listCount > before) toast(tx`${listCount} new track${listCount > 1 ? 's' : ''} in your followed playlists (${this.listNews.map((x) => x.list.name).join(', ')}): see New releases`, 8000);
    if (!subs.length) { this.feedItems = []; this.newCount = listCount; this.tellNew(); this.checking = false; this.changed(true); return []; }
    const results = [];
    for (let i = 0; i < subs.length; i += 3) {
      const part = await Promise.all(subs.slice(i, i + 3).map((s) => window.rb.dl.feed(s.url, 15)
        .then((f) => f.items.map((it) => ({ ...it, source: s.name || f.name })))
        .catch((err) => { toast(`${s.name}: ${errText(err)}`, 6000); return []; })));
      results.push(...part.flat());
    }
    const byId = new Map(results.map((r) => [r.id, r]));
    const ignored = new Set(this.cfg.ignored ?? []);
    this.feedItems = [...byId.values()].filter((it) => !ignored.has(it.id)).sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
    const seenSet = new Set(seen);
    const fits = (it) => !maxMinutes || !it.duration || it.duration <= maxMinutes * 60;
    this.feedItems.forEach((it) => { it.isNew = !seenSet.has(it.id) && !this.isDone(it.id); });
    this.newCount = this.feedItems.filter((it) => it.isNew && fits(it)).length + listCount;
    this.tellNew();
    this.checking = false;
    this.changed(true);
    return this.feedItems;
  }

  /** New releases: said by the bell, once per count. */
  tellNew() {
    if (this.newCount) this.app.notices?.add('feeds', tx`${this.newCount} new release(s) from what you follow`, 'feeds'); else this.app.notices?.drop('feeds');
  }

  markSeen() {
    const seen = new Set(this.cfg.seen);
    (this.feedItems ?? []).forEach((it) => seen.add(it.id));
    // followed playlists: what they hold now is seen
    const lists = (this.cfg.lists ?? []).map((l) => (this.listRead?.has(l.url) ? markListSeen(l, this.listRead.get(l.url)) : l));
    this.save({ seen: [...seen].slice(-5000), lists });
    this.listNews = [];
    this.newCount = 0; this.tellNew();
    this.changed();
  }

  /** New releases: a channel upload not wanted (already in the collection…): hidden for good. */
  ignoreFeed(item) {
    this.save({ ignored: [...new Set([...(this.cfg.ignored ?? []), item.id])].slice(-5000), seen: [...new Set([...this.cfg.seen, item.id])].slice(-5000) });
    this.feedItems = (this.feedItems ?? []).filter((it) => it.id !== item.id);
    this.recount();
  }

  /** New releases: a track added to a followed playlist, not wanted: seen in that list, gone from here. */
  ignoreListTrack(news, t) {
    this.save({ lists: (this.cfg.lists ?? []).map((l) => (l.url === news.list.url ? markListSeen(l, [t]) : l)) });
    news.tracks = news.tracks.filter((x) => x !== t);
    news.list.tracks = news.tracks;
    this.listNews = (this.listNews ?? []).filter((x) => x.tracks.length);
    this.recount();
  }

  /** New releases: everything a followed playlist added is seen. */
  markListNewsSeen(news) {
    this.save({ lists: (this.cfg.lists ?? []).map((l) => (l.url === news.list.url ? markListSeen(l, this.listRead?.get(l.url) ?? news.tracks) : l)) });
    this.listNews = (this.listNews ?? []).filter((x) => x !== news);
    this.recount();
  }

  recount() {
    const { maxMinutes } = this.cfg;
    const fits = (it) => !maxMinutes || !it.duration || it.duration <= maxMinutes * 60;
    this.newCount = (this.feedItems ?? []).filter((it) => it.isNew && fits(it)).length + (this.listNews ?? []).reduce((n, x) => n + x.tracks.length, 0);
    this.changed();
    if (this.tab === 'feeds') this.renderTab(false);
  }

  // ---- followed Spotify / Deezer playlists (★) ----------------------------------------------------

  isFollowedList(url) { return (this.cfg.lists ?? []).some((l) => l.url === url); }

  /** Follow a list read from a link (its current tracks count as seen). */
  followList(sp) {
    if (!sp?.url || this.isFollowedList(sp.url)) return;
    this.save({ lists: [...(this.cfg.lists ?? []), followEntry({ platform: sp.platform ?? 'spotify', url: sp.url, name: sp.name, src: sp.src, cover: sp.tracks?.[0]?.cover ?? '' }, sp.tracks)] });
    toast(tx`★ ${sp.name}: tracks added to it from now on show in New releases`, 5000);
    this.changed(true);
  }

  unfollowList(url) {
    this.save({ lists: (this.cfg.lists ?? []).filter((l) => l.url !== url) });
    const gone = (this.listNews ?? []).filter((x) => x.list.url === url).reduce((n, x) => n + x.tracks.length, 0);
    this.listNews = (this.listNews ?? []).filter((x) => x.list.url !== url);
    this.newCount = Math.max(0, this.newCount - gone);
    this.changed(true);
  }

  /** The ★ button of a list. */
  followButton(sp) {
    const on = this.isFollowedList(sp.url);
    return h(on ? 'button.dbtn.dlc-star.on' : 'button.dbtn.dlc-star', {
      title: on ? tx('Followed: tracks added to this playlist show in New releases. Click to stop.') : tx('Follow this playlist: tracks added to it later show in New releases (like followed channels)'),
      onclick: () => { if (on) this.unfollowList(sp.url); else this.followList(sp); this.renderTab(false); },
    }, on ? tx('★ Following') : tx('☆ Follow'));
  }

  follow(url, name) {
    const subs = this.cfg.subs;
    if (subs.some((s) => s.url === url)) { toast(tx`Already following ${name || url}`); return; }
    this.save({ subs: [...subs, { url, name: name || url }] });
    toast(tx`Following ${name || url} — new uploads show in New releases`);
    this.changed(true);
  }

  unfollow(url) { this.save({ subs: this.cfg.subs.filter((s) => s.url !== url) }); this.changed(true); }

  activeCount() { return [...this.jobs.values()].filter((j) => ACTIVE.has(j.state)).length; }

  // ---- panel -------------------------------------------------------------------------------------

  // ---- the window: a source (YouTube, SoundCloud, Spotify, Deezer), then search or a link -----------

  /**
   * Open the window. tab: 'search' / 'link' (the source view; with this.link set, that link is read),
   * 'spotify' (the Spotify source, with its last list), 'feeds', 'queue'.
   */
  open(tab = 'search') {
    if (tab === 'queue') this.queueOpen = true;
    const view = tab === 'feeds' ? tab : 'source';
    if (tab === 'spotify') this.source = 'spotify';
    if (tab === 'link' && this.link) { this.source = platformOf(this.link) ?? this.source; this.pendingLink = this.link; this.link = null; }
    if (this.overlay) { this.showTab(view); return; }
    this.sourceBtns = new Map(Object.entries(PLATFORMS).map(([id, label]) => [id, h('button.dlc-source', { dataset: { platform: id }, title: SOURCE_HINT[id], onclick: () => this.setSource(id) },
      h('span.dlc-logo', { innerHTML: LOGOS[id] }), h('span', {}, label))]));
    this.tabBtns = new Map([['feeds', tx('New releases')]].map(([id, label]) => [id, h('button.seg-btn', { onclick: () => this.showTab(id) }, label)]));
    this.body = h('div.dlc-body');
    this.queueEl = h('div.dlq');
    this.qRows = new Map();
    this.toolsLine = h('div.dlc-tools');
    const folderEl = h('span.dlc-folder');
    const summary = async () => { const f = await this.folder(); folderEl.textContent = `${this.cfg.realSize && this.cfg.format !== 'm4a' ? tx('Original file') : FORMAT_NAMES[this.cfg.format] ?? this.cfg.format} → ${f}`; folderEl.title = f; };
    summary();
    const footer = h('div.dlc-footer', {},
      h('label', {}, tx('Saving as ')), folderEl,
      h('button.dbtn.small', { onclick: async () => { await this.app.openSettings('downloads'); summary(); } }, tx('Quality & folder…')));
    const close = () => { this.overlay.remove(); this.overlay = null; this.queueEl = null; this.listeners.delete(this.rerender); };
    this.overlay = h('div.overlay', { onpointerdown: (e) => { if (e.target === this.overlay) close(); } },
      h('div.dialog.dlc', { role: 'dialog' },
        h('h2', {}, icon('download'), tx(' Download tracks'), h('button.dlc-x', { title: tx('Close (downloads continue)'), onclick: close }, '✕')),
        h('div.dlc-tabs', {}, h('div.dlc-sources', {}, [...this.sourceBtns.values()]), h('span.spacer'), h('div.seg', {}, [...this.tabBtns.values()])),
        this.toolsLine, this.body, this.queueEl, footer,
        h('p.dlc-legal', {}, tx('Only download music you have the right to use (free downloads, your own or licensed releases). '),
          tx('Spotify and Deezer give the track lists; the audio of each track comes from YouTube. Uses yt-dlp, ffmpeg and deno (installed from here, or already on this computer).'))));
    this.overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); e.stopPropagation(); });
    document.body.append(this.overlay);
    this.rerender = (full) => this.renderTab(!full);
    this.listeners.add(this.rerender);
    this.toolsLine.replaceChildren(this.toolsPanel());
    this.showTab(view);
  }

  /** The chosen source (remembered). */
  get source() { return this._source ?? (PLATFORMS[this.cfg.platform] ? this.cfg.platform : 'youtube'); }
  set source(p) { this._source = p; }

  setSource(p, render = true) {
    if (!PLATFORMS[p]) return;
    this._source = p;
    this.save({ platform: p });
    if (render) this.showTab('source');
  }

  showTab(id) {
    this.tab = id;
    this.tabBtns.forEach((b, k) => b.classList.toggle('on', k === id));
    this.sourceBtns?.forEach((b, k) => b.classList.toggle('on', id === 'source' && k === this.source));
    this.renderTab(false);
    if (id === 'feeds' && !this.feedItems && !this.checking) this.checkFeeds();
  }

  /** soft: progress update only (keep inputs and scroll). */
  renderTab(soft) {
    if (!this.overlay) return;
    this.tabBtns.get('feeds').textContent = tx`New releases${this.newCount ? ` (${this.newCount})` : ''}`;
    this.renderQueueDock();
    if (soft) { this.rows?.forEach((update) => update()); return; }
    const scroll = this.body.scrollTop;
    if (this.tab === 'feeds') this.renderFeeds();
    else this.renderSource();
    this.body.scrollTop = scroll;
  }

  /** One result row; returns the element and registers its progress updater. */
  row(item, opts = {}) {
    const { showSource = false } = opts;
    const action = h('div.dlc-action');
    const update = () => {
      const job = this.jobs.get(item.id);
      if (job && ACTIVE.has(job.state)) {
        const pct = Math.round(job.pct ?? 0);
        action.replaceChildren(h('div.dlc-prog', { style: { '--p': `${pct}%` } },
          job.state === 'queued' ? tx('Queued') : job.state === 'converting' ? tx('Converting…') : `${pct}%${job.eta && job.eta !== 'NA' ? ` · ${job.eta}` : ''}`),
        h('button.dbtn.small', { title: tx('Cancel'), onclick: () => this.cancel(item.id) }, '✕'));
      } else if (job?.state === 'done' || this.isDone(item.id)) {
        action.replaceChildren(h('span.dlc-done', {}, tx('✓ In collection')));
      } else if (own && !job) {
        action.replaceChildren(this.ownedBadge(own, item.duration),
          h('button.dbtn.small', { title: tx`${this.ownedLabel(own, item.duration)}. Download it anyway`, onclick: () => this.enqueue([item]) }, icon('download')),
          opts.feed ? h('button.dbtn.small.dlc-ignore', { title: tx('Hide it from New releases for good'), onclick: () => this.ignoreFeed(item) }, tx('Ignore')) : '');
      } else {
        const get = h('button.dbtn.small.dlc-get', { onclick: () => this.enqueue([item]) }, icon('download'), tx(' Download'));
        action.replaceChildren(...(job?.state === 'error' ? [h('span.rbi-error', { title: job.error }, tx('Failed ')), get] : [get]));
      }
    };
    const own = this.ownedUpload(item);
    update();
    this.rows.push(update);
    const follow = item.channelUrl
      ? h('button.dlc-follow', { title: tx`Follow ${item.channel}: its new uploads show in New releases`, onclick: () => this.follow(item.channelUrl, item.channel) }, tx('+ follow'))
      : null;
    return h('div.dlc-row', {},
      item.thumb ? h('img.dlc-thumb', { src: item.thumb, loading: 'lazy', alt: '' }) : h('div.dlc-thumb'),
      h('div.dlc-info', {},
        h('div.dlc-title', { title: item.title }, item.isNew ? h('span.dlc-new', {}, 'NEW') : null, item.title,
          item.preview ? h('span.dlc-preview', { title: tx('SoundCloud only gives a 30 second preview of this track (SoundCloud Go+)') }, tx('30 s preview')) : null),
        h('div.dlc-sub', {}, item.channel, follow, showSource && item.source && item.source !== item.channel ? ` · ${item.source}` : '',
          item.timestamp ? ` · ${ago(item.timestamp)}` : '', item.views ? tx` · ${item.views.toLocaleString(locale)} views` : '')),
      h('div.dlc-dur', {}, item.duration ? fmtTime(item.duration) : ''),
      action);
  }

  list(items, opts) {
    this.rows = [];
    return h('div.dlc-list', {}, items.length ? items.map((it) => this.row(it, opts)) : h('p.dim', {}, tx('Nothing here.')));
  }

  /** The chosen source: one field for a search or a link, then what it found. */
  renderSource() {
    const p = this.source;
    this.sourceBtns?.forEach((b, k) => b.classList.toggle('on', k === p));
    const catalog = p === 'spotify' || p === 'deezer';
    const input = h('input.text', { placeholder: PLACEHOLDER[p], value: this.queries?.[p] ?? '', spellcheck: false });
    // auto: a pasted link downloads each track as soon as it is found (the box under the field)
    const go = async ({ auto = false } = {}) => {
      const v = input.value.trim();
      if (!v) return;
      (this.queries ??= {})[p] = v;
      const lp = platformOf(v);
      if (isLink(v) && !lp) { this.flash(tx('This link is not from YouTube, SoundCloud, Spotify or Deezer')); return; }
      if (lp) { if (lp !== p) { (this.queries ??= {})[lp] = v; this.setSource(lp, false); } await this.readLink(v, { auto }); return; }
      await this.search(v);
    };
    const autoOn = () => this.cfg.pasteDownloads !== false;
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    // Ctrl+V of a link in the field: read it at once (and download when the box is ticked)
    input.addEventListener('paste', () => setTimeout(() => { if (isLink(input.value.trim())) go({ auto: autoOn() }); }));
    const paste = async () => {
      const text = String((await this.clipText().catch(() => '')) ?? '').trim();
      if (!text) { this.flash(tx('Nothing to paste: copy a link first')); return; }
      input.value = text;
      go({ auto: isLink(text) && autoOn() });
    };
    const bar = h('div.dlc-bar', {}, h('span.dlc-logo.small', { innerHTML: LOGOS[p] }), input,
      h('button.dbtn.dlc-paste', { title: tx('Paste the copied link (it is read at once)'), onclick: paste }, icon('paste'), tx(' Paste')),
      h('button.dbtn.dlc-primary', { onclick: () => go() }, icon('search'), ' Go'));
    const autoBox = h('label.dlc-check.dlc-auto', { title: tx`A pasted link downloads its tracks as soon as they are found (lists up to ${AUTO_MAX} tracks; a longer one waits for "Download all")` },
      h('input', { type: 'checkbox', checked: autoOn(), onchange: (e) => this.save({ pasteDownloads: e.target.checked }) }), tx(' Download as soon as found when I paste a link'));
    const opts = this.listOpts ??= { addToPlaylist: true };
    const check = (key, label) => h('label.dlc-check', {}, h('input', { type: 'checkbox', checked: opts[key], onchange: (e) => { opts[key] = e.target.checked; } }), ` ${label}`);
    this.rows = [];
    const parts = [bar, autoBox];
    this.statusEl = h('p.dim');
    // Spotify: the account (whole playlists, "My playlists")
    if (p === 'spotify') {
      const acct = h('div.dlc-bar.dlc-filters.dlc-account');
      parts.push(acct);
      window.rb.spotify.account().then((a) => {
        acct.replaceChildren(...(a.signedIn
          ? [h('span.dim', {}, tx`Spotify: ${a.user ?? 'connected'} · whole playlists`), h('span.spacer'), h('button.dbtn.small', { onclick: () => this.renderMyPlaylists() }, tx('♫ My playlists'))]
          : [h('span.dim', {}, tx('Without a Spotify account, Spotify shows only the first 100 tracks of a playlist.')), h('span.spacer'), h('button.dbtn.small', { onclick: () => this.app.openSettings('accounts') }, tx('Connect my Spotify account…'))]));
      }).catch(() => acct.remove());
    }
    if (p === 'spotify' && this.showMyPls && this.myPls) {
      parts.push(...this.myPlaylistsView());
    } else if (catalog && this.sp && (this.sp.platform ?? 'spotify') === p && !this.sp.search) {
      // a list read from a link (playlist, album, artist page)
      parts.push(h('div.dlc-bar.dlc-filters', {}, check('addToPlaylist', tx`Add to a playlist named after it, in the "${SOURCE_FOLDERS[p]}" folder`)));
      parts.push(...this.catalogView(this.sp));
    } else if (catalog && this.sp && (this.sp.platform ?? 'spotify') === p && this.sp.search) {
      parts.push(h('p.dim', {}, tx`The audio is found on YouTube and saved with ${PLATFORMS[p]}'s title, artist and cover.`));
      parts.push(h('div.dlc-list', {}, this.sp.tracks.map((t) => this.spotifyRow(t, this.sp))));
    } else if (!catalog && this.linkList?.platform === p) {
      const L = this.linkList;
      const pending = L.items.filter((it) => !this.isDone(it.id) && !this.jobs.has(it.id));
      const owned = pending.map((it) => [it, this.ownedUpload(it)]).filter(([, o]) => o?.sure);
      const left = pending.filter((it) => !owned.some(([x]) => x === it));
      if (L.items.length > 1) {
        // YouTube lists only go to the collection; SoundCloud lists also get a playlist in the "SoundCloud" folder
        const addTo = () => (opts.addToPlaylist && SOURCE_FOLDERS[p] ? { name: L.name, src: `${p}:${L.url}` } : null);
        if (SOURCE_FOLDERS[p]) parts.push(h('div.dlc-bar.dlc-filters', {}, check('addToPlaylist', tx`Add to a playlist named after it, in the "${SOURCE_FOLDERS[p]}" folder`)));
        else parts.push(h('p.dim', {}, tx('YouTube downloads go to the collection only.')));
        parts.push(h('div.dlc-bar', {}, h('b', {}, L.name),
          h('span.dim', {}, tx` ${L.items.length} tracks${owned.length ? tx` · ${owned.length} already in your collection (skipped)` : ''}`), h('span.spacer'),
          left.length ? h('button.dbtn.dlc-primary', {
            title: owned.length ? tx('The tracks already in your collection are not downloaded again (they join the playlist when that option is on)') : '',
            onclick: () => { owned.forEach(([, o]) => this.addToNamed(o.id, addTo())); this.enqueue(left.map((it) => ({ ...it, addTo: addTo() }))); },
          }, tx`Download all ${left.length}`) : null));
      }
      parts.push(this.list(L.items));
    } else if (!catalog && this.searchResults && this.searchPlatform === p) {
      parts.push(this.list(this.searchResults));
    } else {
      parts.push(h('p.dim', {}, INTRO[p]));
    }
    parts.splice(2, 0, this.statusEl);
    this.body.replaceChildren(h('div', {}, ...parts));
    if (this.pendingLink) { const l = this.pendingLink; this.pendingLink = null; input.value = l; go(); }
    else setTimeout(() => input.focus());
  }

  flash(text, error = true) { if (this.statusEl) { this.statusEl.className = error ? 'rbi-error' : 'dim'; this.statusEl.textContent = text; } }

  /** Search the chosen source. */
  async search(q) {
    const p = this.source;
    this.flash(tx`Searching ${PLATFORMS[p]}…`, false);
    try {
      if (p === 'spotify' || p === 'deezer') {
        const tracks = await window.rb.catalog.search(p, q);
        this.sp = { platform: p, search: true, name: null, src: null, tracks: tracks.map((t) => ({ ...t, status: 'waiting', match: null })) };
      } else {
        this.searchResults = await window.rb.dl.search(q, 20, p);
        this.searchPlatform = p;
        this.linkList = null;
      }
      this.renderTab(false);
    } catch (err) { this.flash(cleanErr(err)); }
  }

  /** A link: one track or a list (playlist, album, artist page) from any of the four sources. */
  async readLink(url, { auto = false } = {}) {
    const p = this.source;
    const addToPlaylist = this.listOpts?.addToPlaylist !== false;
    this.flash(tx('Reading the link…'), false);
    try {
      if (p === 'spotify' || p === 'deezer') {
        const sp = await this.readSpotify(url);
        this.renderTab(false);
        const download = auto && sp.tracks.length <= AUTO_MAX;
        if (auto && !download) this.flash(tx`${sp.tracks.length} tracks: too many to start by themselves, use "Download all"`, false);
        else if (download) this.flash(tx('Each track downloads as soon as it is found on YouTube…'), false);
        this.findSpotifyOnYoutube({ download, addToPlaylist });
      } else {
        const r = await this.resolveLink(url);
        this.linkList = { platform: p, url, name: r.name, items: r.items };
        this.searchResults = null;
        this.renderTab(false);
        if (auto) this.autoDownload(this.linkList, addToPlaylist);
      }
    } catch (err) { this.flash(cleanErr(err)); }
  }

  /** A pasted YouTube / SoundCloud link: download what it holds (not what is already in the collection). */
  autoDownload(L, addToPlaylist = true) {
    const p = L.platform;
    if (L.items.length > AUTO_MAX) { this.flash(tx`${L.items.length} tracks: too many to start by themselves, use "Download all"`, false); return 0; }
    const addTo = L.items.length > 1 && addToPlaylist && SOURCE_FOLDERS[p] ? { name: L.name, src: `${p}:${L.url}` } : null;
    const pending = L.items.filter((it) => !this.isDone(it.id) && !(this.jobs.has(it.id) && ACTIVE.has(this.jobs.get(it.id).state)));
    const owned = pending.map((it) => [it, this.ownedUpload(it)]).filter(([, o]) => o?.sure);
    owned.forEach(([, o]) => this.addToNamed(o.id, addTo));
    const left = pending.filter((it) => !owned.some(([x]) => x === it));
    if (left.length) this.enqueue(left.map((it) => ({ ...it, addTo })));
    this.flash(left.length ? tx`Downloading ${left.length} track(s)…` : tx('Already in your collection: nothing to download'), false);
    return left.length;
  }

  // ---- Spotify / Deezer lists → YouTube ------------------------------------------------------------

  /** Read a Spotify or Deezer link (track, album, playlist): its tracks, each to be found on YouTube. */
  async readSpotify(url) {
    const r = await this.catalogRead(url);
    const platform = /deezer|dzr\./i.test(url) ? 'deezer' : 'spotify';
    const link = /(playlist|album|track)[/:]([A-Za-z0-9]+)/.exec(url);
    this.sp = { platform, url, kind: r.kind, name: r.name, via: r.via, accountError: r.accountError ?? null, src: `${platform}:${link?.[2] ?? r.name}`, tracks: r.tracks.map((t) => ({ ...t, status: 'waiting', match: null })) };
    return this.sp;
  }

  /** The copied text (replaced in tests). */
  async clipText() { return window.rb.readClipboard?.() ?? ''; }

  /** A YouTube / SoundCloud link read by yt-dlp (replaced in tests). */
  resolveLink(url) { return window.rb.dl.resolveList(url); }

  /** A Spotify / Deezer list read from its link (replaced in tests). */
  catalogRead(url) { return window.rb.catalog.read(url); }

  /** The search YouTube matches run through (replaced in tests). */
  ytSearch(q) { return window.rb.dl.search(q, 6, 'youtube'); }

  /**
   * Find every track of the read list on YouTube (two searches at a time) and, when asked,
   * download each one as soon as it is found.
   */
  async findSpotifyOnYoutube({ download = false, addToPlaylist = true, search = (q) => this.ytSearch(q) } = {}) {
    const sp = this.sp;
    if (!sp || sp.running) return;
    sp.running = true; sp.stop = false;
    this.changed(true);
    // tracks already in the collection are not searched nor downloaded again; they join the list's playlist
    const addTo = addToPlaylist && sp.name && !sp.search ? { name: sp.name, src: sp.src } : null;
    for (const t of sp.tracks) { const own = this.ownedCatalog(t); if (own?.sure) this.addToNamed(own.id, addTo); }
    const todo = sp.tracks.filter((t) => (t.status === 'waiting' || t.status === 'error') && !this.ownedCatalog(t)?.sure);
    const worker = async () => {
      while (todo.length && !sp.stop) {
        const t = todo.shift();
        await this.findOne(t, sp, { download, addToPlaylist, search });
      }
    };
    await Promise.all([worker(), worker()]);
    sp.running = false;
    this.changed(true);
    const found = sp.tracks.filter((t) => t.match).length;
    const owned = sp.tracks.filter((t) => this.ownedCatalog(t)?.sure).length;
    if (sp.tracks.length > 1) toast(tx`${sp.name}: ${owned ? tx`${owned} already in your collection, ` : ''}${found} / ${sp.tracks.length - owned} found on YouTube${download ? tx(', downloading') : ''}`, 6000);
  }

  /** One track of a list: its YouTube upload, downloaded when asked. */
  async findOne(t, list, { download = true, addToPlaylist = false, search = (q) => this.ytSearch(q) } = {}) {
    t.status = 'searching'; this.changed();
    try {
      const best = await findOnYoutube(t, search);
      t.match = best?.item ?? null;
      t.longer = !!best?.longer;
      t.others = (best?.others ?? []).map((x) => x.url);
      t.status = best ? 'found' : 'none';
      if (best && download) this.enqueueSpotify(t, addToPlaylist, list);
    } catch (err) { t.status = 'error'; t.error = err.message; }
    this.changed();
  }

  enqueueSpotify(t, addToPlaylist = true, list = this.sp) {
    if (!t.match || this.isDone(t.match.id)) return;
    this.enqueue([{ ...t.match, meta: { title: t.title, artist: t.artist }, want: { title: t.title, artist: t.artist }, others: t.others ?? [], cover: t.coverLarge || t.cover || '', addTo: addToPlaylist && list?.name && (!list.search || list.followed) ? { name: list.name, src: list.src } : null, fromSrc: list?.src ?? null }]);
  }

  /** A Spotify / Deezer list read from a link: its name, progress, download all, the tracks. */
  catalogView(sp) {
    const opts = this.listOpts ??= { addToPlaylist: true };
    const found = sp.tracks.filter((t) => t.match).length;
    const owned = sp.tracks.filter((t) => this.ownedCatalog(t)?.sure).length;
    const left = sp.tracks.filter((t) => t.match && !this.isDone(t.match.id) && !this.jobs.has(t.match.id)).length;
    return [
      h('div.dlc-bar', {},
        h('span.dlc-logo.small', { innerHTML: LOGOS[sp.platform] ?? '' }), h('b', {}, sp.name),
        h('span.dim', {}, tx` ${sp.tracks.length} track${sp.tracks.length > 1 ? 's' : ''} · ${found} found on YouTube${owned ? tx` · ${owned} already in your collection` : ''}`),
        h('span.spacer'),
        sp.kind !== 'track' && sp.url ? this.followButton(sp) : null,
        sp.kind !== 'track' && sp.url ? linkButton(this.app, sp, () => this.renderTab(false)) : null,
        sp.running ? h('button.dbtn', { onclick: () => { sp.stop = true; } }, tx('Stop')) : h('button.dbtn', { onclick: () => this.findSpotifyOnYoutube(opts) }, tx('Search again (not found)')),
        left ? h('button.dbtn.dlc-primary', { onclick: () => sp.tracks.forEach((t) => this.enqueueSpotify(t, opts.addToPlaylist, sp)) }, tx`Download all ${left}`) : null),
      // Spotify's public page stops at 100 tracks: the whole list needs the Spotify account
      sp.via === 'embed' && sp.platform !== 'deezer' && sp.tracks.length >= 100 ? h('div.dlc-bar.dlc-note', {},
        h('span', {}, tx`Only the first 100 tracks: Spotify gives a whole playlist only to a signed-in account${sp.accountError ? ` (${sp.accountError})` : ''}.`), h('span.spacer'),
        h('button.dbtn.small', { onclick: () => this.app.openSettings('accounts') }, tx('Connect my Spotify account…'))) : null,
      h('div.dlc-list', {}, sp.tracks.map((t) => this.spotifyRow(t, sp))),
    ];
  }

  /** The signed-in Spotify account's playlists, to open or follow. */
  async renderMyPlaylists() {
    this.flash(tx('Reading your Spotify playlists…'), false);
    try {
      this.myPls = await window.rb.spotify.myPlaylists();
      this.showMyPls = true;
      this.renderTab(false);
    } catch (err) { this.flash(cleanErr(err)); }
  }

  myPlaylistsView() {
    return [
      h('div.dlc-bar', {}, h('span.dlc-logo.small', { innerHTML: LOGOS.spotify }), h('b', {}, tx('My Spotify playlists')), h('span.dim', {}, ` ${this.myPls.length}`), h('span.spacer'),
        h('button.dbtn.small', { onclick: () => { this.showMyPls = false; this.renderTab(false); } }, tx('Close'))),
      h('div.dlc-list', {}, this.myPls.map((p) => h('div.dlc-row', {
        oncontextmenu: (e) => { e.preventDefault(); contextMenu(e.clientX, e.clientY, [{ label: tx('Link to playlists of my collection…'), action: async () => { await openLinkFromList(this.app, { ...p, platform: 'spotify' }); this.renderTab(false); } }]); },
      },
        coverThumb(p.cover),
        h('div.dlc-info', {}, h('div.dlc-title', { title: p.name }, p.name), h('div.dlc-sub', {}, tx`${p.total} track${p.total > 1 ? 's' : ''}${p.owner ? ` · ${p.owner}` : ''}`)),
        h('div.dlc-action', {},
          this.isFollowedList(p.url) ? h('span.dlc-owned', { title: tx('Followed: new tracks show in New releases') }, '★') : null,
          linkButton(this.app, { ...p, platform: 'spotify' }, () => this.renderTab(false)),
          h('button.dbtn.small.dlc-get', { onclick: async () => { this.showMyPls = false; (this.queries ??= {}).spotify = p.url; await this.readLink(p.url); } }, tx('Open')))))),
    ];
  }

  /** The Spotify source with its last list (older entry point). */
  renderSpotify() { this.source = 'spotify'; this.renderSource(); }

  /** One Spotify / Deezer track and what was found for it on YouTube. */
  spotifyRow(t, list = this.sp) {
    const right = h('div.dlc-match');
    const action = h('div.dlc-action');
    const update = () => {
      const m = t.match;
      const own = this.ownedCatalog(t);
      if (own?.sure) {
        right.replaceChildren(this.ownedBadge(own, t.duration), h('span.dim', {}, ` · ${own.track.artist ? `${own.track.artist} – ` : ''}${own.track.title}`));
        action.replaceChildren(h('button.dbtn.small', { title: tx`${this.ownedLabel(own, t.duration)}. Find it on YouTube and download it anyway`, onclick: () => { t.forced = true; this.findOne(t, list, { download: true, addToPlaylist: this.listOpts?.addToPlaylist !== false }); } }, icon('download')));
        return;
      }
      right.replaceChildren(...(t.status === 'searching' ? [h('span.dim', {}, tx('Searching YouTube…'))]
        : t.status === 'none' ? [h('span.rbi-error', {}, tx('Not found on YouTube'))]
          : t.status === 'error' ? [h('span.rbi-error', { title: t.error }, tx('Search failed'))]
            : m ? [t.longer ? h('span.dlc-new', { title: tx('The list has the short edit: this is the longer club version of the same track') }, 'EXTENDED') : null,
              h('a.dlc-yt', { href: '#', title: m.url, onclick: (e) => { e.preventDefault(); window.rb.openExternal(m.url); } }, m.title), h('span.dim', {}, ` · ${m.channel ?? ''} · ${m.duration ? fmtTime(m.duration) : ''}`)].filter(Boolean)
              : [h('span.dim', {}, list?.search ? '' : tx('Waiting'))]));
      if (own) right.prepend(this.ownedBadge(own, t.duration));
      const ignore = own && list?.followed && this.listNews?.some((x) => x.list === list) ? h('button.dbtn.small.dlc-ignore', { title: tx('Hide it from New releases for good'), onclick: () => this.ignoreListTrack(this.listNews.find((x) => x.list === list), t) }, tx('Ignore')) : null;
      const job = m ? this.jobs.get(m.id) : null;
      if (job && ACTIVE.has(job.state)) {
        const pct = Math.round(job.pct ?? 0);
        action.replaceChildren(h('div.dlc-prog', { style: { '--p': `${pct}%` } }, job.state === 'queued' ? tx('Queued') : job.state === 'converting' ? tx('Converting…') : `${pct}%`));
      } else if (m && (job?.state === 'done' || this.isDone(m.id))) action.replaceChildren(h('span.dlc-done', {}, '✓'));
      else if (m) action.replaceChildren(h('button.dbtn.small.dlc-get', { onclick: () => this.enqueueSpotify(t, this.listOpts?.addToPlaylist !== false, list) }, icon('download')), ignore);
      else if (list?.search && t.status === 'waiting') action.replaceChildren(h('button.dbtn.small.dlc-get', { title: tx('Find it on YouTube and download it'), onclick: () => this.findOne(t, list, { addToPlaylist: !!list.followed }) }, icon('download'), tx(' Download')), ignore);
      else action.replaceChildren(...(ignore ? [ignore] : []));
    };
    update();
    this.rows.push(update);
    return h('div.dlc-row.dlc-sprow', {},
      coverThumb(t.cover),
      h('div.dlc-info', {}, h('div.dlc-title', { title: t.title }, t.title), h('div.dlc-sub', {}, t.artist, t.duration ? ` · ${fmtTime(t.duration)}` : '', t.album ? ` · ${t.album}` : '')),
      h('div.dlc-arrow', {}, '→'),
      right, action);
  }

  renderFeeds() {
    const c = this.cfg;
    const add = h('input.text', { placeholder: tx('Follow a channel or playlist: paste its link (e.g. youtube.com/@label)'), spellcheck: false });
    const doAdd = () => { const u = add.value.trim(); if (u) { this.follow(u, u.replace(/^https?:\/\/(www\.)?youtube\.com\//, '')); this.feedItems = null; this.checkFeeds(); } };
    add.addEventListener('keydown', (e) => { if (e.key === 'Enter') doAdd(); });
    const fits = (it) => !c.maxMinutes || !it.duration || it.duration <= c.maxMinutes * 60;
    const items = (this.feedItems ?? []).filter((it) => fits(it) && !(this.hideDone && this.isDone(it.id)));
    const fresh = items.filter((it) => it.isNew && !this.isDone(it.id) && !this.ownedUpload(it)?.sure);
    const lists = c.lists ?? [];
    // (the channel list first: list() starts the row updaters afresh)
    const feedEl = this.checking && !this.feedItems ? h('p.dim', {}, tx('Checking followed channels and playlists…')) : (c.subs.length ? this.list(items, { showSource: true, feed: true }) : (this.rows = [], null));
    // followed Spotify / Deezer playlists: the tracks added to them since last seen
    const listParts = (this.listNews ?? []).flatMap((x) => [
      h('div.dlc-bar.dlc-listnew', {}, h('span.dlc-logo.small', { innerHTML: LOGOS[x.list.platform] ?? '' }), h('b', {}, x.list.name),
        h('span.dlc-new', {}, `${x.tracks.length} NEW`), h('span.spacer'),
        linkButton(this.app, x.list, () => this.renderTab(false)),
        h('button.dbtn', { title: tx('These tracks are seen: they leave New releases'), onclick: () => this.markListNewsSeen(x) }, tx('Mark as seen')),
        h('button.dbtn.dlc-primary', { title: tx('Find each new track on YouTube and download it (into the playlist named after it)'), onclick: () => x.tracks.forEach((t) => { if (t.status === 'waiting' || t.status === 'error') this.findOne(t, x.list, { download: true, addToPlaylist: true }); }) }, tx`Find & download all ${x.tracks.length}`)),
      h('div.dlc-list', {}, x.tracks.map((t) => this.spotifyRow(t, x.list))),
    ]);
    this.body.replaceChildren(
      this.newCount ? h('div.dlc-bar.dlc-seen-all', {}, h('span', {}, tx`${this.newCount} new`), h('span.spacer'),
        h('button.dbtn', { title: tx('Everything new is seen: New releases empties until the next uploads'), onclick: () => { this.markSeen(); this.renderTab(false); } }, tx('Mark all as seen'))) : '',
      h('div.dlc-subs', {},
        c.subs.map((s) => h('span.chip', { title: s.url }, s.name, h('button.dlc-unfollow', { title: tx('Unfollow'), onclick: () => { this.unfollow(s.url); this.feedItems = null; this.checkFeeds(); } }, '×'))),
        lists.map((l) => h('span.chip.dlc-chip-list', { title: tx`${l.url}\nFollowed playlist: its new tracks show here` }, h('span.dlc-logo.tiny', { innerHTML: LOGOS[l.platform] ?? '' }), `★ ${l.name}`,
          h('button.dlc-unfollow', { title: tx('Stop following this playlist'), onclick: () => { this.unfollowList(l.url); this.renderTab(false); } }, '×'))),
        c.subs.length || lists.length ? null : h('span.dim', {}, tx('Follow channels ("+ follow" in results) or playlists (☆ Follow) to see their new tracks here.'))),
      ...listParts,
      h('div.dlc-bar', {}, add, h('button.dbtn', { onclick: doAdd }, tx('Follow'))),
      h('div.dlc-bar.dlc-filters', {},
        h('button.dbtn.dlc-primary', { disabled: this.checking, onclick: () => this.checkFeeds() }, this.checking ? tx('Checking…') : tx('Check now')),
        h('label.dlc-check', {}, h('input', { type: 'checkbox', checked: !!c.maxMinutes, onchange: (e) => { this.save({ maxMinutes: e.target.checked ? 12 : 0 }); this.renderTab(false); } }), tx(' Hide mixes / streams (> 12 min)')),
        h('label.dlc-check', {}, h('input', { type: 'checkbox', checked: !!this.hideDone, onchange: (e) => { this.hideDone = e.target.checked; this.renderTab(false); } }), tx(' Hide downloaded')),
        h('label.dlc-check', {}, h('input', { type: 'checkbox', checked: c.checkOnStart, onchange: (e) => this.save({ checkOnStart: e.target.checked }) }), tx(' Check at startup')),
        fresh.length ? h('button.dbtn', { onclick: () => this.enqueue(fresh) }, tx`Download ${fresh.length} new`) : null,
        this.newCount ? h('button.dbtn', { onclick: () => { this.markSeen(); this.renderTab(false); } }, tx('Mark all as seen')) : null),
      feedEl);
  }

  // ---- the queue, always at the bottom of the window: what is downloading, at a glance --------------

  renderQueueDock() {
    const el = this.queueEl;
    if (!el) return;
    const jobs = [...this.jobs.values()];
    const active = jobs.filter((j) => ACTIVE.has(j.state));
    const running = active.filter((j) => j.state !== 'queued');
    const waiting = active.length - running.length;
    const done = jobs.filter((j) => j.state === 'done').length;
    const failed = jobs.filter((j) => j.state === 'error').length;
    const pct = active.length ? Math.round(active.reduce((a, j) => a + (j.state === 'converting' ? 100 : j.pct ?? 0), 0) / active.length) : 0;
    const open = !!this.queueOpen && jobs.length > 0;
    el.classList.toggle('busy', active.length > 0);
    el.classList.toggle('open', open);
    const summary = jobs.length
      ? [running.length ? tx`${running.length} downloading` : '', waiting ? tx`${waiting} waiting` : '', done ? tx`${done} done` : '', failed ? tx`${failed} failed` : ''].filter(Boolean).join(' · ')
      : tx('Empty: paste a link or pick a track above');
    const head = h('div.dlq-head', { onclick: () => { this.queueOpen = !this.queueOpen; this.renderQueueDock(); }, title: open ? tx('Fold the queue') : tx('Show the whole queue') },
      icon('download'), h('b', {}, tx('Queue')), h('span.dlq-sum', {}, summary),
      active.length ? h('div.dlq-bar', { style: { '--p': `${pct}%` } }, h('span', {}, `${pct}%`)) : h('span.spacer'),
      jobs.length ? h('span.dlq-toggle', {}, open ? '▾' : '▴') : null);
    // folded: what is happening now (or the last one done); open: everything, newest first
    const shown = open ? jobs.slice().reverse() : active.length ? [...running, ...active.filter((j) => j.state === 'queued')].slice(0, 3) : jobs.slice(-1);
    const list = h('div.dlq-list', {}, ...shown.map((j) => this.queueRow(j)),
      !open && active.length > 3 ? h('div.dlq-more', { onclick: () => { this.queueOpen = true; this.renderQueueDock(); } }, tx`+ ${active.length - 3} more`) : null);
    const scroll = el.querySelector('.dlq-list')?.scrollTop ?? 0;
    el.replaceChildren(head, list);
    list.scrollTop = scroll;
  }

  /** One job of the queue strip, kept between updates (its cover is not reloaded). */
  queueRow(j) {
    const it = j.item;
    let r = this.qRows.get(it.id);
    if (!r || r.job !== j) {
      const prog = h('div.dlq-prog');
      const act = h('div.dlq-act');
      const name = it.meta?.title ? `${it.meta.artist ? `${it.meta.artist} – ` : ''}${it.meta.title}` : it.title;
      r = { job: j, prog, act, el: h('div.dlq-row', {}, it.thumb ? h('img.dlq-thumb', { src: it.thumb, alt: '' }) : h('div.dlq-thumb'), h('div.dlq-name', { title: name }, name), prog, act) };
      this.qRows.set(it.id, r);
    }
    const pct = j.state === 'done' || j.state === 'converting' ? 100 : Math.round(j.pct ?? 0);
    r.el.className = `dlq-row ${j.state}`;
    r.el.title = j.state === 'error' ? j.error ?? '' : '';
    r.prog.style.setProperty('--p', `${pct}%`);
    r.prog.textContent = j.state === 'queued' ? tx('Queued') : j.state === 'converting' ? tx('Converting…') : j.state === 'done' ? tx('✓ In collection')
      : j.state === 'error' ? tx('Failed') : `${pct}%${j.eta && j.eta !== 'NA' ? ` · ${j.eta}` : ''}`;
    const key = `${j.state}|${j.file ?? ''}`;
    if (r.actKey !== key) {
      r.actKey = key;
      r.act.replaceChildren(ACTIVE.has(j.state) ? h('button.dbtn.small', { title: tx('Cancel'), onclick: (e) => { e.stopPropagation(); this.cancel(it.id); } }, '✕')
        : j.state === 'done' && j.file ? h('button.dbtn.small', { title: j.file, onclick: () => window.rb.showItem(j.file) }, tx('Show file'))
          : j.state === 'error' ? h('button.dbtn.small', { title: tx('Try again'), onclick: () => this.enqueue([it]) }, '↻') : '');
    }
    return r.el;
  }

}
