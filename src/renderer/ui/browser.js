// Library browser: tree (collection / playlists / histories), search + track filter, track table.
import { errText, lang, tx } from '../../shared/i18n.js';
import { h, fmtTime, contextMenu, modal, promptText, confirmDialog, put, toast } from './dom.js';
import { IndexedTrack, compileQuery, SEARCH_FIELDS, SearchController, compileTrackFilter, BPM_RANGE_PERCENTS } from '../../search/index.js';
import { displayKey, compatibleKeys, transposeKey } from '../../shared/keys.js';
import { TRACK_COLORS } from '../../shared/rekordbox-xml.js';
import { findRelated } from '../../shared/related.js';
import { danceability } from '../../shared/planner.js';
import { isFake320, isIrreplaceable, realQuality } from '../../shared/quality.js';
import { bpmFits, danceColor, keyColor, keyFits, SOURCE_COLORS } from '../../shared/look.js';
import { sourceOf, splitOwn } from '../../shared/source-folders.js';
import { Better, noBetterText } from './fake320.js';
import { suggestNext, aiPrompt, parseAiAnswer, MOODS } from '../../shared/suggest-ai.js';
import { icon } from './icons.js';
import { mediaUrl } from '../analysis/analyzer.js';
import { base64ToU8 } from '../../shared/dsp/waveform.js';
import { editSmartList, relatedPanel } from './lists-ui.js';
import { openCdjExport } from './cdj-export.js';
import { openMissingFiles } from './missing-files.js';
import { lookupPanel } from './track-lookup.js';
import { openAutoTag } from './autotag.js';
import { coverPanel } from './cover-panel.js';
import { GENRE_TYPE, allGenres as genresIn, genreChip, genreField, genreMenu, genrePane, giveGenre, openGenres } from './genres.js';
import { genreColor, genreKey, genresOf } from '../../shared/genre-tags.js';
import { openCleanNames } from './clean-names.js';
import { openRbxdExport, openRbxdImport } from './rbxd.js';
import { openDjLibrary } from './dj-library.js';
import { openDuplicates } from './duplicates.js';
import { openLinkFromPlaylist } from './playlist-links.js';
import { openFindCovers } from './covers.js';
import { askStemBatch, openStemQueue } from './stem-queue.js';
import { askAnalysis } from './analyse-again.js';
import { longTime } from '../../shared/stem-batch.js';
import { linkedLists } from '../../shared/playlist-links.js';
import { addedTime, dateAddedText } from '../../shared/date-added.js';
import { DEFAULT_SETTINGS } from '../library.js';

/** Drag data type of a column header being moved. */
const COLUMN_TYPE = 'application/x-rb-column';

/** Value of the Track information date-time field. */
const dateTimeInput = (t) => (t.dateAdded ? `${t.dateAdded}T${addedTime(t) ?? '00:00'}` : '');

const ROW_H = 24;
const COLOR_CSS = Object.fromEntries(TRACK_COLORS.map((c) => [c.name, c.css]));
const CAMELOT = Array.from({ length: 12 }, (_, i) => [`${i + 1}A`, `${i + 1}B`]).flat();

export const COLUMNS = {
  pos: { label: '#', width: 40, get: (r) => (r.pos >= 0 ? r.pos + 1 : ''), sort: (r) => r.pos, num: true },
  color: { label: '', width: 10, get: () => '', sort: (r) => TRACK_COLORS.findIndex((c) => c.name === r.track.color) },
  artwork: { label: '', menuLabel: tx('Artwork'), width: 28, get: () => '', sort: (r) => (r.track.artwork ? 0 : 1) },
  stems: { label: 'Stems', width: 58, get: () => '', sort: (r) => (r.track.stems === 'hq' ? 0 : r.track.stems ? 1 : 2) },
  title: { label: tx('Track Title'), width: 260, get: (r) => r.track.title, sort: (r) => (r.track.title ?? '').toLowerCase() },
  artist: { label: tx('Artist'), width: 170, get: (r) => r.track.artist, sort: (r) => (r.track.artist ?? '').toLowerCase() },
  album: { label: 'Album', width: 160, get: (r) => r.track.album, sort: (r) => (r.track.album ?? '').toLowerCase() },
  genre: { label: 'Genre', width: 120, get: (r) => r.track.genre, sort: (r) => (r.track.genre ?? '').toLowerCase() },
  bpm: { label: 'BPM', width: 64, get: (r) => (r.track.bpm ? r.track.bpm.toFixed(2) : ''), sort: (r) => r.track.bpm ?? 0, num: true },
  danceability: { label: tx('Danceability'), width: 70, get: (r) => danceability(r.track) ?? '', sort: (r) => danceability(r.track) ?? -1, num: true },
  key: { label: tx('Key'), width: 50, get: (r, s) => displayKey(r.track.key, s.keyNotation), sort: (r) => CAMELOT.indexOf(r.track.key) },
  preview: { label: tx('Preview'), width: 130, get: () => '', sort: (r) => (r.track.wavePreview ? 0 : 1) },
  duration: { label: tx('Time'), width: 56, get: (r) => (r.track.duration ? fmtTime(r.track.duration) : ''), sort: (r) => r.track.duration ?? 0, num: true },
  rating: { label: tx('Rating'), width: 76, get: () => '', sort: (r) => r.track.rating ?? 0 },
  dateAdded: { label: tx('Date Added'), width: 120, get: (r) => dateAddedText(r.track), sort: (r) => `${r.track.dateAdded ?? ''} ${addedTime(r.track) ?? '00:00'}` },
  comments: { label: tx('Comments'), width: 180, get: (r) => r.track.comments, sort: (r) => (r.track.comments ?? '').toLowerCase() },
  label: { label: 'Label', width: 120, get: (r) => r.track.label, sort: (r) => (r.track.label ?? '').toLowerCase() },
  year: { label: tx('Year'), width: 50, get: (r) => r.track.year || '', sort: (r) => r.track.year ?? 0, num: true },
  remixer: { label: tx('Remixer'), width: 120, get: (r) => r.track.remixer, sort: (r) => (r.track.remixer ?? '').toLowerCase() },
  composer: { label: tx('Composer'), width: 120, get: (r) => r.track.composer, sort: (r) => (r.track.composer ?? '').toLowerCase() },
  mixName: { label: tx('Mix Name'), width: 120, get: (r) => r.track.mixName, sort: (r) => (r.track.mixName ?? '').toLowerCase() },
  playCount: { label: tx('DJ Play Count'), width: 60, get: (r) => r.track.playCount || '', sort: (r) => r.track.playCount ?? 0, num: true },
  bitrate: { label: tx('Bitrate'), width: 116, get: (r) => (r.track.bitrate ? `${r.track.bitrate}` : ''), sort: (r) => realQuality(r.track).real * 1e5 + (r.track.bitrate ?? 0), num: true },
  kind: { label: tx('File Type'), width: 60, get: (r) => r.track.kind, sort: (r) => r.track.kind ?? '' },
  myTags: { label: 'My Tag', width: 140, get: (r) => (r.track.myTags ?? []).join(', '), sort: (r) => (r.track.myTags ?? []).join(',') },
  location: { label: tx('Location'), width: 280, get: (r) => r.track.path, sort: (r) => r.track.path },
};

/** What the quality mark of a track means, in words. */
function qualityText(t, q = realQuality(t)) {
  if (q.state === 'unknown') return t.bitrate ? tx('Real quality not checked yet') : '';
  if (q.state === 'ok') return tx('Nothing says this file is less than it shows');
  if (q.why === 'source') return tx`Downloaded from a ${q.real} kbps stream, then converted: the file is bigger, the sound is not better`;
  const cut = (t.quality.cut / 1000).toFixed(1);
  return q.state === 'fake' ? tx`Fake: the highs stop dead at ${cut} kHz, as in a file of about ${q.real} kbps converted to a bigger one`
    : tx`Doubtful: the highs stop at ${cut} kHz, as in a file of about ${q.real} kbps`;
}

/** Preview images by track waveform data, width and colour style (rows are re-created on scroll). */
const previewCache = new Map();
/** A cue's colour as on the decks: hot cues their own, memory cues red, loops yellow when uncoloured. */
const cueColor = (c) => (c.kind === 'hot' ? (c.color ?? (c.end !== undefined ? '#ffd400' : '#3fdc5a')) : c.kind === 'mixin' ? '#3fdc5a' : c.kind === 'mixout' ? '#ff3fa0' : '#ff3b3b');

/** Small whole-track waveform of a row (Preview column), from track.wavePreview. */
function previewCanvas(b64, width, style, cues = [], duration = 0) {
  const marks = duration > 0 ? cues.filter((c) => c.start >= 0 && c.start <= duration) : [];
  const key = `${width}|${style}|${marks.map((c) => `${c.kind}${c.start}${c.end ?? ''}${c.color ?? ''}`).join()}|${b64}`;
  let url = previewCache.get(key);
  if (!url) {
    const data = base64ToU8(b64);
    const cols = data.length / 3;
    const dpr = devicePixelRatio || 1;
    const W = Math.max(8, Math.round((width - 8) * dpr)); const H = Math.round(18 * dpr);
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    // drawn on the CPU: toDataURL() of a GPU canvas waits for the GPU (~45 ms a row at launch)
    const g = c.getContext('2d', { willReadFrequently: true });
    const colours = style === 'blue' ? ['#1f4fd8', '#3a8cff', '#c8e4ff'] : ['#1d5bff', '#f2971f', '#ffffff'];
    for (let x = 0; x < W; x++) {
      const i = Math.min(cols - 1, Math.floor((x / W) * cols)) * 3;
      const [lo, mi, hi] = [data[i], data[i + 1], data[i + 2]];
      if (style === 'rgb') {
        const mx = Math.max(lo, mi, hi) || 1;
        g.fillStyle = `rgb(${Math.round(255 * (lo / mx) ** 0.65)},${Math.round(255 * (mi / mx) ** 0.65)},${Math.round(255 * (hi / mx) ** 0.65)})`;
        const hh = (mx / 255) * H; g.fillRect(x, H - hh, 1, hh);
        continue;
      }
      // Drawn from the baseline up, like the deck overview: lows full, mids and highs inside.
      [lo, mi * 0.62, hi * 0.38].forEach((v, b) => { const hh = (v / 255) * H; g.fillStyle = colours[b]; g.fillRect(x, H - hh, 1, hh); });
    }
    // Cues in their colours: loops as a band, points as a line (hot cues from the top, memory from the bottom).
    for (const cue of marks) {
      const x = Math.round((cue.start / duration) * W);
      g.fillStyle = cueColor(cue);
      if (cue.end !== undefined && cue.end > cue.start) {
        g.globalAlpha = 0.45; g.fillRect(x, 0, Math.max(2 * dpr, Math.round(((cue.end - cue.start) / duration) * W)), H); g.globalAlpha = 1;
      }
      g.fillRect(x, cue.kind === 'hot' ? 0 : H * 0.45, Math.max(1, Math.round(dpr * 1.5)), cue.kind === 'hot' ? H : H * 0.55);
    }
    url = c.toDataURL();
    if (previewCache.size > 3000) previewCache.clear();
    previewCache.set(key, url);
  }
  return h('img.wave-preview', { src: url, alt: '', draggable: false });
}

export class Browser {
  /**
   * @param {object} app {library, analyzeTracks, loadTrack, decks, importFolder, importFiles, importXml, exportXml}
   */
  constructor(app) {
    this.app = app;
    this.lib = app.library;
    this.source = 'collection';
    this.sort = { col: 'dateAdded', dir: -1 };
    this.query = { text: '', field: 'all' };
    this.filterOpen = false;
    this.filter = {
      bpm: { enabled: false, base: 128, rangePercent: 2 },
      key: { enabled: false, keys: [] },
      rating: { enabled: false, ratings: [] },
      color: { enabled: false, colors: [] },
      myTag: { enabled: false, tags: [], mode: 'all' },
      genre: { enabled: false, tags: [], mode: 'any' },
    };
    this.selected = new Set();   // row keys
    this.anchor = null;
    this.rows = [];
    this.rowEls = new Map(); // rows on screen: position in the list -> element
    this.index = new WeakMap();

    this.tree = h('nav.tree');
    this.searchInput = h('input.search-input', { placeholder: tx('Search'), spellcheck: false, type: 'search' });
    this.fieldSelect = h('select.search-field', {}, SEARCH_FIELDS.map((f) => h('option', { value: f.id }, f.id === 'all' && lang === 'fr' ? 'Tout' : tx(f.label))));
    this.filterBtn = h('button.dbtn', { onclick: () => { this.filterOpen = !this.filterOpen; this.renderFilter(); }, title: tx('Track filter') }, 'FILTER');
    this.filterPanel = h('div.filter-panel');
    const sameGenre = (g) => (x) => genreKey(x) === genreKey(g);
    this.genres = genrePane(app, {
      isOn: (g) => this.filter.genre.enabled && this.filter.genre.tags.some(sameGenre(g)),
      toggle: (g) => {
        const f = this.filter.genre; const had = f.enabled && f.tags.some(sameGenre(g));
        f.tags = had ? f.tags.filter((x) => !sameGenre(g)(x)) : [...(f.enabled ? f.tags : []), g]; f.enabled = f.tags.length > 0;
        this.renderFilter(); this.refreshRows();
      },
    });
    this.genresBtn = h('button.dbtn', { title: tx('All the genres beside the tracks, to drag and drop'), onclick: () => this.lib.setSetting('genrePane', !this.lib.settings.genrePane) }, tx('GENRES'));
    this.relatedEl = h('div.related-host');
    this.status = h('span.status');
    this.count = h('span.count');
    this.head = h('div.thead');
    this.spacer = h('div.tspacer');
    this.body = h('div.tbody', {}, this.spacer);
    this.scroller = h('div.tscroll', { tabIndex: 0 }, this.head, this.body);

    this.controller = new SearchController({ onSearch: (q) => { this.query = q; this.refreshRows(); } });
    this.searchInput.addEventListener('input', () => this.controller.textChanged(this.searchInput.value));
    this.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.controller.submit();
      if (e.key === 'Escape') { this.searchInput.value = ''; this.controller.clear(); this.scroller.focus(); }
      e.stopPropagation();
    });
    this.fieldSelect.addEventListener('change', () => this.controller.setField(this.fieldSelect.value));

    this.analyzeBtn = h('button.dbtn.small.analyze-btn', { onclick: () => app.analyzing ? app.stopAnalysis() : app.analyzeTracks(this.lib.all().filter((t) => !t.analyzed && !t.missing).map((t) => t.id)) }, tx('Analyze'));
    this.stemsBtn = h('button.dbtn.small.stems-btn', { onclick: () => (app.stemBatch.active ? openStemQueue(app) : askStemBatch(app, this.shownIds())) },
      icon('wave'), (this.stemsBtnText = h('span')), h('i.fill'));
    const tool = (ico, title, onclick) => h('button.dbtn.small.tool', { title, 'aria-label': title, dataset: { tool: ico }, onclick }, icon(ico));
    this.el = h('section.browser', {},
      h('div.tree-pane', {},
        h('div.tree-tools', {},
          tool('folder', tx('Add a folder to the collection'), () => app.importFolder()),
          tool('file', tx('Add files to the collection'), () => app.importFiles()),
          h('span.spacer'),
          tool('transfer', tx('Import / Export'), (e) => this.transferMenu(e)),
          tool('manage', tx('Manage the collection'), (e) => this.collectionMenu(e))),
        this.tree),
      h('div.list-pane', {},
        h('div.list-tools', {},
          h('div.searchbox', {}, icon('search', 'search-ico'), this.searchInput, this.fieldSelect),
          this.filterBtn, this.count, h('span.spacer'), this.status, this.analyzeBtn, this.stemsBtn, this.genresBtn),
        this.relatedEl,
        this.filterPanel,
        h('div.list-body', {}, this.scroller, this.genres.el)));

    this.scroller.addEventListener('scroll', () => this.renderBody({ keep: true }));
    this.scroller.addEventListener('keydown', (e) => this.onKey(e));
    new ResizeObserver(() => this.renderBody({ keep: true })).observe(this.scroller);
    this.lib.addEventListener('change', (e) => this.onLibraryChange(e.detail));

    this.renderTree();
    this.showGenres();
    this.renderFilter();
    this.refreshRows();
    this.updateAnalyze();
    this.refreshStemsBtn();
  }

  /** The tracks of the list on screen, in its order; null for the whole collection. */
  shownIds() {
    if (this.source === 'collection' && this.rows.length === this.lib.tracks.size) return null;
    return [...new Set(this.rows.map((r) => r.track.id))];
  }

  /** Stems of the whole list: the button starts it, then shows where it is. */
  refreshStemsBtn() {
    const s = this.app.stemBatch?.state();
    put(this.stemsBtnText, s ? `${s.paused || s.waits ? '⏸ ' : ''}Stems ${s.made} / ${s.total}` : tx('Analyze stems'));
    this.stemsBtn.classList.toggle('on', !!s);
    this.stemsBtn.lastChild.style.transform = `scaleX(${s?.total ? s.made / s.total : 0})`;
    this.stemsBtn.title = s ? s.why ?? (s.eta !== null && !s.paused ? tx`Stems in the background: about ${longTime(s.eta)} left. Click to pause or stop.` : tx('Stems in the background: click to pause or stop'))
      : tx('Separate the stems of the whole list in the background, one track after the other');
  }

  get columns() {
    const cols = this.lib.settings.columns.filter((c) => COLUMNS[c]);
    return this.ordered ? ['pos', ...cols] : cols;
  }

  focusSearch() { this.searchInput.focus(); this.searchInput.select(); }

  showGenres() {
    const on = !!this.lib.settings.genrePane;
    this.genresBtn.classList.toggle('on', on);
    if (this.genres.el.hidden === on) this.genres.show(on); else this.genres.refresh();
  }

  onLibraryChange({ kind, id }) {
    if (['track', 'tracks', 'settings'].includes(kind)) this.showGenres();
    if (['track', 'tracks'].includes(kind)) this.updateAnalyze();
    if (kind === 'tracks') this.renderFakes();
    if (['playlists', 'playlist', 'history', 'taglist', 'tracks'].includes(kind)) this.renderTree();
    if (kind === 'settings') { this.renderHead(); this.renderBody(); return; }
    if (kind === 'track') {
      if (this.stemsBadge) this.stemsBadge.textContent = `${this.lib.all().filter((t) => t.stems).length}`;
      this.renderFakes();
      if (this.source === 'fake320') return;
      if (this.source === 'stems') { this.refreshRows(); return; }
      const track = this.lib.get(id);
      if (!track) return;
      let look = null;
      this.rows.forEach((r, i) => { // only the rows of that track (a playlist may hold it twice)
        if (r.track.id !== id) return;
        r.track = track;
        const old = this.rowEls.get(i);
        if (!old) return;
        const row = this.makeRow(i, look ??= this.rowLook());
        this.rowEls.set(i, row);
        old.replaceWith(row);
      });
      return;
    }
    this.refreshRows();
  }

  // ---- tree ----------------------------------------------------------------------------------

  renderTree() {
    const lib = this.lib;
    const item = (id, label, cls, extra = {}) => {
      const el = h(`div.tree-item${cls ? `.${cls}` : ''}${this.source === id ? '.active' : ''}`, { onclick: () => this.select(id), dataset: { id }, ...extra }, label);
      const dropTo = cls === 'playlist' ? (ids) => lib.addToPlaylist(id, ids) : cls === 'taglist' ? (ids) => lib.addToTagList(ids) : null;
      el.addEventListener('dragover', (e) => {
        if (dropTo && e.dataTransfer.types.includes('application/x-rb-tracks')) { e.preventDefault(); el.classList.add('drop'); }
      });
      el.addEventListener('dragleave', () => el.classList.remove('drop'));
      el.addEventListener('drop', (e) => {
        el.classList.remove('drop');
        const ids = JSON.parse(e.dataTransfer.getData('application/x-rb-tracks') || '[]');
        if (ids.length && dropTo) { dropTo(ids); toast(tx`${ids.length} track(s) added`); }
      });
      return el;
    };
    // Playlists, intelligent playlists and folders can be dragged: onto a folder = inside it,
    // onto the upper / lower edge of a row = before / after it.
    const NODE_TYPE = 'application/x-rb-node';
    const clearMarks = () => this.tree.querySelectorAll('.drop-before, .drop-after, .drop-into').forEach((x) => x.classList.remove('drop-before', 'drop-after', 'drop-into'));
    const zone = (e, row, n) => {
      const r = row.getBoundingClientRect();
      const y = (e.clientY - r.top) / Math.max(1, r.height);
      if (n.type === 'folder') return y < 0.25 ? 'before' : y > 0.75 ? 'after' : 'inside';
      return y < 0.5 ? 'before' : 'after';
    };
    const movable = (row, n) => {
      row.draggable = true;
      row.addEventListener('dragstart', (e) => { e.dataTransfer.setData(NODE_TYPE, n.id); e.dataTransfer.effectAllowed = 'move'; });
      row.addEventListener('dragover', (e) => {
        if (!e.dataTransfer.types.includes(NODE_TYPE)) return;
        e.preventDefault();
        clearMarks();
        row.classList.add({ before: 'drop-before', after: 'drop-after', inside: 'drop-into' }[zone(e, row, n)]);
      });
      row.addEventListener('dragleave', () => row.classList.remove('drop-before', 'drop-after', 'drop-into'));
      row.addEventListener('drop', (e) => {
        const id = e.dataTransfer.getData(NODE_TYPE);
        clearMarks();
        if (!id) return;
        e.preventDefault(); e.stopPropagation();
        if (!lib.moveNode(id, n.id, zone(e, row, n))) toast(tx('A folder cannot go inside itself'));
      });
      row.addEventListener('dragend', clearMarks);
      return row;
    };
    // fixed: Reboxed's own lists keep their place above the playlists
    const nodes = (list, depth, fixed = false) => list.flatMap((n) => {
      const place = fixed ? (row) => row : movable;
      const pad = { style: { paddingLeft: `${10 + depth * 14}px` } };
      if (n.type === 'folder') {
        const row = place(item(n.id, h('span', {}, h('span.twisty', { onclick: (e) => { e.stopPropagation(); lib.toggleFolder(n.id); } }, n.open ? '▾' : '▸'), icon('folder'), n.name), 'folder', pad), n);
        const fsrc = /^folder:(\w+)$/.exec(n.src ?? '')?.[1];
        if (SOURCE_COLORS[fsrc]) { row.classList.add('src-tint'); row.style.setProperty('--src-c', SOURCE_COLORS[fsrc]); }
        row.addEventListener('contextmenu', (e) => this.nodeMenu(e, n));
        row.onclick = () => lib.toggleFolder(n.id);
        return [row, ...(n.open ? nodes(n.children, depth + 1) : [])];
      }
      if (n.type === 'smart') {
        const row = movable(item(n.id, h('span', {}, icon('smart'), n.name), 'smart', pad), n);
        row.addEventListener('contextmenu', (e) => this.nodeMenu(e, n));
        return [row];
      }
      const linked = linkedLists(lib.settings.playlistLinks, n.id);
      const row = place(item(n.id, h('span', {}, icon('playlist'), n.name,
        linked.length ? h('span.plink-mark', { title: tx`Linked to ${linked.map((l) => l.name || l.src).join(', ')}: its downloads land here too` }, '🔗') : '',
        n.mix ? h('span.aimix-mark', { title: tx('AI set: Automix on this playlist replays Gemini\'s transitions') }, '✦') : '',
        h('span.dim.count-badge', {}, `${n.trackIds.length}`)), 'playlist', pad), n);
      const psrc = sourceOf(n.src);
      if (psrc) { row.classList.add('src-tint'); row.style.setProperty('--src-c', SOURCE_COLORS[psrc]); }
      row.addEventListener('contextmenu', (e) => this.nodeMenu(e, n));
      return [row];
    });
    // Dropping on the "Playlists" header moves the node back to the top level.
    const playlistsHeader = h('div.tree-section', {}, h('span', {}, 'Playlists'),
      h('button.icon', { title: tx('New playlist'), onclick: async () => { const n = await promptText(tx('New playlist'), tx('Untitled Playlist')); if (n) this.select(lib.createNode('playlist', n).id); } }, icon('playlist')),
      h('button.icon', { title: tx('New intelligent playlist'), onclick: () => this.newSmartList() }, icon('smart')),
      h('button.icon', { title: tx('New folder'), onclick: async () => { const n = await promptText(tx('New folder'), tx('New Folder')); if (n) lib.createNode('folder', n); } }, icon('folder')));
    playlistsHeader.title = tx('Drop a playlist or folder here to move it to the top level');
    playlistsHeader.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes(NODE_TYPE)) { e.preventDefault(); clearMarks(); playlistsHeader.classList.add('drop-into'); } });
    playlistsHeader.addEventListener('dragleave', () => playlistsHeader.classList.remove('drop-into'));
    playlistsHeader.addEventListener('drop', (e) => {
      const id = e.dataTransfer.getData(NODE_TYPE);
      clearMarks();
      if (id) { e.preventDefault(); lib.moveNode(id, null); }
    });
    const tagItem = item('tag-list', h('span', {}, icon('tag'), tx('Tag List'), h('span.dim.count-badge', {}, `${lib.tagList.length}`)), 'taglist');
    tagItem.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      contextMenu(e.clientX, e.clientY, [
        { label: tx('Convert to playlist…'), disabled: !lib.tagList.length, action: async () => { const name = await promptText(tx('New playlist'), tx('Tag List')); if (name) this.select(lib.tagListToPlaylist(name).id); } },
        { label: tx('Clear Tag List'), disabled: !lib.tagList.length, action: () => lib.clearTagList() },
      ]);
    });
    const { own, rest } = splitOwn(lib.playlists);
    this.tree.replaceChildren(
      item('collection', h('span', {}, icon('collection'), tx('Collection'), h('span.dim.count-badge', {}, `${lib.tracks.size}`)), 'collection'),
      tagItem,
      item('stems', h('span', {}, icon('wave'), 'Stems', (this.stemsBadge = h('span.dim.count-badge', {}, `${lib.all().filter((t) => t.stems).length}`))), 'stems',
        { title: tx('Tracks whose stems are already separated: they load with their stems ready') }),
      item('related', h('span', {}, icon('related'), tx('Related Tracks')), 'related',
        { title: tx('Tracks that match by their tags and analysis: key, BPM, genre, artist, rating… (criteria you choose)') }),
      item('suggest', h('span', {}, icon('suggest'), tx('Track Suggestion')), 'suggest',
        { title: tx('Tracks that sound alike, from the audio itself (timbre, harmony, energy, groove)') }),
      ...nodes(own, 0, true),
      item('fake320', h('span', {}, icon('warn'), tx('Fake 320'), (this.fakesBadge = h('span.dim.count-badge', {}, `${lib.rowsFor('fake320').length}`))), 'fake320',
        { title: tx('Files converted from a lower bitrate: their highs are cut. They can be downloaded again from here.') }),
      playlistsHeader,
      ...nodes(rest, 0),
      h('div.tree-section', {}, h('span', {}, tx('Histories')),
        lib.histories.length ? h('button.icon', { title: tx('Delete all histories'), onclick: () => this.clearHistories() }, icon('trash')) : null),
      ...lib.histories.map((x) => {
        const row = item(x.id, h('span', {}, icon('history'), x.date, h('span.dim.count-badge', {}, `${x.trackIds.length}`)), 'history');
        row.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          contextMenu(e.clientX, e.clientY, [
            { label: tx('Turn into playlist'), action: () => lib.historyToPlaylist(x.id) },
            '-',
            { label: tx('Delete this history'), action: () => this.deleteHistory(x) },
            { label: tx('Delete all histories'), action: () => this.clearHistories() },
          ]);
        });
        return row;
      }));
    if (this.focusArea === 'tree') this.paintTreeCursor();
  }

  nodeMenu(e, n) {
    e.preventDefault();
    const lib = this.lib;
    contextMenu(e.clientX, e.clientY, [
      ...(n.type === 'folder' ? [
        { label: tx('New playlist here'), action: async () => { const name = await promptText(tx('New playlist'), tx('Untitled Playlist')); if (name) lib.createNode('playlist', name, n.id); } },
        { label: tx('New folder here'), action: async () => { const name = await promptText(tx('New folder'), tx('New Folder')); if (name) lib.createNode('folder', name, n.id); } },
        { label: tx('New intelligent playlist here'), action: () => this.newSmartList(n.id) },
        '-'] : n.type === 'smart' ? [
        { label: tx('Edit conditions…'), action: () => this.editSmart(n) },
        { label: tx('Freeze into a normal playlist'), action: () => {
          const p = lib.createNode('playlist', `${n.name} (frozen)`);
          lib.addToPlaylist(p.id, lib.rowsFor(n.id).map((r) => r.track.id));
        } },
        '-'] : [
        ...(n.mix ? [
          { label: tx('Play this AI set (Automix)'), action: () => { this.select(n.id); this.app.playSavedSet(n); } },
          { label: tx('Forget its AI transitions'), action: () => { delete n.mix; lib.emit('playlists'); } },
          '-'] : []),
        { label: tx('Analyze tracks'), action: () => this.app.analyzeTracks(n.trackIds) },
        { label: tx('Export as M3U8…'), action: () => this.app.exportM3u(n) },
        '-']),
      ...(n.type !== 'folder' ? [{ label: tx('Find duplicates…'), action: () => openDuplicates(this.app, n.id) }] : []),
      { label: tx('Export to another Reboxed (.rbxd)…'), action: () => {
        const ids = [];
        const walk = (x) => (x.type === 'folder' ? x.children.forEach(walk) : ids.push(x.id));
        walk(n);
        openRbxdExport(this.app, ids);
      } },
      { label: tx('Move to'), submenu: [
        { label: tx('Top level'), disabled: lib.playlists.includes(n), action: () => lib.moveNode(n.id, null) },
        ...lib.folderTargets(n.id).map(({ node, depth }) => ({
          label: `${'   '.repeat(depth)}${node.name}`, disabled: node.children.includes(n), action: () => lib.moveNode(n.id, node.id, 'inside'),
        })),
      ] },
      { label: tx('Rename…'), action: async () => { const name = await promptText(tx('Rename'), n.name); if (name) lib.renameNode(n.id, name); } },
      n.type === 'playlist' ? { label: linkedLists(lib.settings.playlistLinks, n.id).length ? tx('Linked Spotify / Deezer playlists…') : tx('Link to a Spotify / Deezer playlist…'), action: () => openLinkFromPlaylist(this.app, n) } : null,
      { label: tx('Delete'), action: async () => {
        if (await confirmDialog(tx('Delete'), tx`Delete "${n.name}"${n.type === 'folder' ? tx(' and everything in it') : ''}?`)) {
          if (this.source === n.id) this.select('collection');
          lib.deleteNode(n.id);
        }
      } },
    ]);
  }

  /** Import/Export: every way in and out, each program with its logo. */
  async transferMenu(e) {
    const r = e.currentTarget.getBoundingClientRect();
    const { app } = this;
    this.rbIcon ??= window.rb.djlib.icon().catch(() => null); // from the copy installed here
    // the first time it can take seconds (a big program, read through the antivirus): the menu does not wait for it
    const rb = await Promise.race([this.rbIcon, new Promise((ok) => setTimeout(ok, 150, null))]);
    const theirs = rb ? { img: rb } : { icon: 'collection' };
    const ours = { img: 'assets/logo.svg' };
    contextMenu(r.left, r.bottom + 2, [
      { label: 'Rekordbox export', ...theirs, action: () => openDjLibrary(app), hint: tx('Writes your tracks, cues and playlists straight into the library of that software on this computer.') },
      { label: 'Rekordbox import', ...theirs, action: () => app.importDjLibrary(), hint: tx('Reads the library of that software on this computer: tracks, cues, grids, tags and playlists, without any XML file.') },
      '-',
      { label: 'Reboxed export', ...ours, action: () => openRbxdExport(app), hint: tx('Puts your whole collection in one .rbxd file for another Reboxed: analyses, cues, titles, playlists, and where the music and stems are.') },
      { label: 'Reboxed import', ...ours, action: () => openRbxdImport(app), hint: tx('Opens a .rbxd file made by another Reboxed and finds the music and the stems, with nothing to analyse again.') },
      '-',
      { label: 'XML export', icon: 'xml', action: () => app.exportXml(), hint: tx('Saves the collection as an XML file that other DJ software can import.') },
      { label: 'XML import', icon: 'xml', action: () => app.importXml(), hint: tx('Brings in the XML file exported by another DJ software.') },
      '-',
      { label: 'CDJ Export (experimental)', icon: 'usb', action: () => openCdjExport(app), hint: tx('Writes a USB drive that club players read directly; what was on the drive is kept aside.') },
    ]);
  }

  /** Collection: what keeps it tidy. */
  async collectionMenu(e) {
    const r = e.currentTarget.getBoundingClientRect();
    const { app } = this;
    // the files are checked while the menu opens; a slow drive does not hold it back
    await Promise.race([app.checkMissing(), new Promise((ok) => setTimeout(ok, 500))]);
    const lost = this.lib.all().filter((t) => t.missing).length;
    const shown = () => (this.selectedRows().length > 1 ? this.selectedRows() : this.rows ?? []).map((x) => x.track.id);
    contextMenu(r.left, r.bottom + 2, [
      { label: tx('Analyze again'), icon: 'grid-downbeat', action: () => askAnalysis(app), hint: tx('Tempo, bar 1.1 and phrases of the collection, with the new engine. Grids you locked or moved stay.') },
      { label: 'Covers', icon: 'image', action: () => openFindCovers(app), hint: tx('Finds a cover for the tracks that have none; you check each one before it is saved.') },
      { label: 'Cleaner', icon: 'sparkle', action: () => openCleanNames(app, shown()), hint: tx('Cleans the names of the tracks shown (or selected): "Official Video", links, useless brackets…') },
      { label: lost ? `${tx('Find missing files')} (${lost})` : tx('Find missing files'), icon: 'search', disabled: !lost, action: () => openMissingFiles(app), hint: lost ? tx('Links the tracks whose file was moved or renamed to the place where it is now.') : tx('Nothing to do: every file is where it should be.') },
      { label: tx('Duplicates'), icon: 'copy', action: () => openDuplicates(app), hint: tx('Finds the tracks you have twice and keeps the best one, with the cues and playlists of both.') },
    ]);
  }

  /** The Analyze button beside the status: there for the tracks never analysed. */
  updateAnalyze() {
    const n = this.lib.all().filter((t) => !t.analyzed && !t.missing).length; const running = !!this.app.analyzing;
    put(this.analyzeBtn, running ? tx('Stop') : tx('Analyze'));
    this.analyzeBtn.disabled = running ? !this.app.queue.length : !n;
    this.analyzeBtn.title = running ? tx('Stop the analysis: what is done stays') : n ? tx`Analyze the ${n} track(s) not analyzed yet` : tx('Every track is analyzed');
  }

  /** Open the list that was open last time (when it still exists). */
  restoreUi() {
    const s = this.app.ui?.get('browser.source');
    if (!s || s === this.source || s === 'related' || s === 'suggest') return;
    const builtIn = ['collection', 'stems', 'tag-list', 'fake320'].includes(s);
    const exists = builtIn || !!this.lib.findNode(s)?.node || this.lib.histories.some((x) => x.id === s);
    if (exists) this.select(s);
    else this.app.ui.delete('browser.source');
  }

  /** A track in the collection, chosen and on screen (any search or filter is taken off). */
  showTrack(id) {
    this.searchInput.value = ''; this.controller.clear(); this.query = { text: '', field: 'all' };
    for (const f of Object.values(this.filter)) f.enabled = false;
    this.renderFilter(); this.select('collection');
    const i = this.rows.findIndex((r) => r.track.id === id); if (i < 0) return;
    this.selected = new Set([this.rows[i].key]); this.anchor = i; this.scroller.scrollTop = Math.max(0, i * ROW_H - this.scroller.clientHeight / 2); this.renderBody();
  }

  select(source) {
    this.source = source;
    this.selected.clear();
    const node = this.lib.findNode(source)?.node;
    const byDefault = source === 'collection' || source === 'stems' || source === 'fake320' || node?.type === 'smart' ? { col: 'dateAdded', dir: -1 }
      : source === 'related' || source === 'suggest' ? { col: null, dir: 1 } // keep relevance order
        : { col: 'pos', dir: 1 };
    // the sort this list had last time (each list keeps its own)
    const kept = this.app.ui?.get(`sort:${source}`);
    this.sort = kept && (kept.col === null || kept.col === 'pos' || COLUMNS[kept.col]) && (kept.dir === 1 || kept.dir === -1) ? { ...kept } : byDefault;
    if (!this.seedDependent) this.app.ui?.set('browser.source', source);
    this.renderTree();
    this.renderRelated();
    this.refreshRows();
    this.scroller.scrollTop = 0;
  }

  /** Lists computed from a seed track (deck/master/selection), refreshed when decks change. */
  get seedDependent() { return this.source === 'related' || this.source === 'suggest'; }

  /** Sources whose rows have a meaningful position (#) and can be edited by position. */
  get ordered() {
    return this.source === 'tag-list' || this.source.startsWith('history-') || this.lib.findNode(this.source)?.node.type === 'playlist';
  }

  smartContext() {
    return { keyNotation: this.lib.settings.keyNotation, tags: [...new Set(this.lib.all().flatMap((t) => t.myTags ?? []))].sort() };
  }

  async newSmartList(parentId = null) {
    const r = await editSmartList({ name: tx('Intelligent Playlist'), rules: { match: 'all', conditions: [] } }, this.smartContext());
    if (r) this.select(this.lib.createNode('smart', r.name, parentId, r.rules).id);
  }

  async editSmart(node) {
    const r = await editSmartList({ name: node.name, rules: node.rules }, this.smartContext());
    if (!r) return;
    this.lib.renameNode(node.id, r.name);
    this.lib.setSmartRules(node.id, r.rules);
  }

  // ---- related tracks ------------------------------------------------------------------------

  renderRelated() {
    const s = this.lib.settings;
    if (this.source === 'suggest') {
      const set = (patch) => { this.lib.settings = { ...this.lib.settings, ...patch }; this.lib.scheduleSave(); this.refreshRows(); };
      const seedSel = h('select', { onchange: (e) => set({ relatedSeed: e.target.value }) },
        [['master', tx('Master deck')], ...Array.from({ length: s.deckCount }, (_, i) => [`deck${i + 1}`, `Deck ${i + 1}`]), ['selected', tx('Selected track')]]
          .map(([v, l]) => h('option', { value: v, selected: s.relatedSeed === v }, l)));
      const moodSel = h('select', { title: tx('Where the set goes next'), onchange: (e) => { this.aiResult = null; set({ suggestMood: e.target.value }); } },
        Object.entries(MOODS).map(([v, l]) => h('option', { value: v, selected: (s.suggestMood ?? 'keep') === v }, l)));
      this.aiBtn = h('button.dbtn.small.ai-btn', { title: tx('Ask Gemini to re-rank the best matches and name tracks to discover (titles, artists, BPM and keys only are sent)'), onclick: () => this.askAi() }, '✦ ASK GEMINI');
      this.aiStatus = h('span.dim');
      this.whyEl = h('div.suggest-why');
      this.discoverEl = h('div.suggest-discover');
      if (s.aiProvider === 'agent') { this.aiBtn.textContent = tx('✦ ASK MY AGENT'); this.aiBtn.title = tx('Your AI agent (Claude Code…) re-ranks the best matches and names tracks to discover'); }
      else window.rb.ai?.status().then((st) => {
        if (!st?.hasKey) { this.aiBtn.disabled = true; this.aiBtn.title = tx('Optional: add a Gemini API key in Preferences > Accounts'); }
      }).catch(() => {});
      this.relatedEl.replaceChildren(h('div.filter-panel.related-panel.suggest-panel', {},
        h('div.frow', {}, h('span.ftoggle', {}, 'SUGGEST'), seedSel, moodSel, this.aiBtn, this.aiStatus,
          h('span.dim', {}, tx('Sound, key, tempo, energy and what you usually play next. Works offline.'))),
        this.whyEl, this.discoverEl));
      this.renderDiscover();
      return;
    }
    if (this.source === 'fake320') { clearTimeout(this.fakesTimer); this.fakesTimer = null; this.fakesAt = -1e9; this.renderFakes(); return; }
    if (this.source !== 'related') { this.relatedEl.replaceChildren(); return; }
    this.relatedEl.replaceChildren(relatedPanel(s.related, s.relatedSeed, s.deckCount, (criteria, seed) => {
      this.lib.settings = { ...this.lib.settings, related: criteria, relatedSeed: seed };
      this.lib.scheduleSave();
      this.refreshRows();
    }));
  }

  /** The bar of the "Fake 320" list, at most twice a second (a check or a download moves it all the time). */
  renderFakes() {
    if (this.fakesTimer) return;
    const draw = () => {
      this.fakesTimer = null;
      if (this.fakesBadge) this.fakesBadge.textContent = `${this.lib.rowsFor('fake320').length}`;
      if (this.source !== 'fake320') return;
      this.refreshRows();
      const bar = this.better.bar(() => this.rows.filter((r) => this.selected.has(r.key)).map((r) => r.track.id));
      // same buttons: only the text changes, so that a click under way is not lost
      const was = this.relatedEl.querySelector('.fakes-bar'); const labels = (el) => [...el.querySelectorAll('button')].map((b) => b.textContent).join('|');
      if (was && labels(was) === labels(bar)) was.querySelector('.fakes-text').textContent = bar.querySelector('.fakes-text').textContent;
      else this.relatedEl.replaceChildren(bar);
    };
    if (performance.now() - (this.fakesAt ?? -1e9) > 500) { this.fakesAt = performance.now(); draw(); } else this.fakesTimer = setTimeout(() => { this.fakesAt = performance.now(); draw(); }, 500);
  }

  get better() { return (this.betterOne ??= new Better(this.app)); }

  relatedSeedTrack() {
    const { relatedSeed } = this.lib.settings;
    const decks = this.app.engine.decks;
    if (relatedSeed === 'selected') return this.relatedSelected ?? null;
    const deck = relatedSeed === 'master' ? (this.app.engine.masterDeck ?? decks.find((d) => d.loaded)) : decks[Number(relatedSeed.slice(4)) - 1];
    return deck?.track ? this.lib.get(deck.track.id) ?? deck.track : null;
  }

  /** Local suggestions after the seed (see shared/suggest-ai.js), with their reasons. */
  localSuggestions(seed, limit = 50) {
    const loaded = new Set(this.app.engine.decks.filter((d) => d.loaded).map((d) => d.track.id));
    return suggestNext(seed, this.lib.all().filter((t) => t.analyzed || t.features), {
      mood: this.lib.settings.suggestMood ?? 'keep', histories: this.lib.histories, playedToday: this.lib.playedToday(), onDeck: loaded, limit,
    });
  }

  suggestRows() {
    const seed = this.relatedSeedTrack();
    this.count.title = seed ? tx`Next after: ${seed.artist ? `${seed.artist} - ` : ''}${seed.title}` : tx('Load a track (or pick "Selected track")');
    if (!seed) { this.whyEl?.replaceChildren(); return []; }
    let list = this.localSuggestions(seed);
    const ai = this.aiResult?.seedId === seed.id ? this.aiResult : null;
    if (ai) {
      const picked = new Set(ai.picks.map((p) => p.track.id));
      list = [...ai.picks.map((p) => ({ track: p.track, reasons: [tx`Gemini: ${p.why}`] })), ...list.filter((r) => !picked.has(r.track.id))];
    }
    this.whyEl?.replaceChildren(...list.slice(0, 5).map((r) => h('span.suggest-chip', { title: r.reasons.join(' · ') },
      h('b', {}, r.track.title), r.reasons.length ? ` — ${r.reasons.slice(0, 3).join(', ')}` : '')));
    return list.map((r) => ({ track: r.track, pos: -1 }));
  }

  /** Gemini: re-rank the 60 best local matches and name tracks to discover. */
  async askAi() {
    const seed = this.relatedSeedTrack();
    if (!seed || !this.aiBtn) return;
    const candidates = this.localSuggestions(seed, 60).map((r) => r.track);
    const ids = (this.lib.histories[0]?.trackIds ?? []).slice(-8);
    const recent = ids.map((id) => this.lib.get(id)).filter((t) => t && t.id !== seed.id);
    this.aiBtn.disabled = true;
    const who = this.app.aiName();
    this.aiStatus.textContent = tx`Asking ${who}…`;
    try {
      const text = await this.app.askAi(aiPrompt(seed, candidates, recent, this.lib.settings.suggestMood ?? 'keep'), { kind: 'suggest', title: tx`Suggestions after "${seed.title}"` });
      this.aiResult = { seedId: seed.id, ...parseAiAnswer(text, candidates) };
      this.aiStatus.textContent = tx`${who}: ${this.aiResult.picks.length} picks, ${this.aiResult.discover.length} to discover`;
      this.renderDiscover();
      this.refreshRows();
    } catch (err) {
      this.aiStatus.textContent = errText(err);
    } finally {
      this.aiBtn.disabled = false;
    }
  }

  /** Tracks Gemini suggests that are not in the collection: search them in the download window. */
  renderDiscover() {
    const seed = this.relatedSeedTrack();
    const ai = this.aiResult?.seedId === seed?.id ? this.aiResult : null;
    if (!this.discoverEl) return;
    if (!ai?.discover.length) { this.discoverEl.replaceChildren(); return; }
    const dl = this.app.downloads;
    this.discoverEl.replaceChildren(h('span.ftoggle', {}, 'DISCOVER'), ...ai.discover.map((d) => h('button.suggest-chip.discover', {
      title: tx`${d.why} — search it to download`,
      onclick: () => { dl.query = `${d.artist} ${d.title}`.trim(); dl.open('search'); setTimeout(() => dl.body?.querySelector('.dlc-primary')?.click(), 60); },
    }, `${d.artist ? `${d.artist} – ` : ''}${d.title}`)));
  }

  relatedRows() {
    const seed = this.relatedSeedTrack();
    this.count.title = seed ? tx`Related to: ${seed.artist ? `${seed.artist} - ` : ''}${seed.title}` : tx('Load a track (or pick "Selected track")');
    return findRelated(this.lib.all(), seed, this.lib.settings.related).map((r) => ({ track: r.track, pos: -1 }));
  }

  // ---- filter panel --------------------------------------------------------------------------

  renderFilter() {
    this.filterBtn.classList.toggle('on', this.filterOpen || this.filterActive());
    this.genres.refresh();
    if (!this.filterOpen) { this.filterPanel.replaceChildren(); this.filterPanel.hidden = true; return; }
    this.filterPanel.hidden = false;
    const f = this.filter;
    const update = () => { this.refreshRows(); this.filterBtn.classList.toggle('on', true); };
    const toggle = (obj, label) => h('label.ftoggle', {}, h('input', { type: 'checkbox', checked: obj.enabled, onchange: (e) => { obj.enabled = e.target.checked; update(); } }), label);
    const chips = (values, selected, labelOf, onChange, styleOf) => h('div.chips', {}, values.map((v) => {
      const c = h(`button.chip${selected.includes(v) ? '.on' : ''}`, { style: styleOf?.(v) }, labelOf(v));
      c.onclick = () => { const i = selected.indexOf(v); if (i >= 0) selected.splice(i, 1); else selected.push(v); c.classList.toggle('on'); onChange(); };
      return c;
    }));
    const allTags = [...new Set(this.lib.all().flatMap((t) => t.myTags ?? []))].sort();
    const allGenres = genresIn(this.lib).slice(0, 60).map((g) => g.name);
    const fromDeck = () => {
      const d = this.app.engine.masterDeck ?? this.app.engine.decks.find((x) => x.loaded);
      if (!d?.loaded) { toast(tx('No track loaded on a deck')); return; }
      if (d.currentBpm) { f.bpm.base = Math.round(d.currentBpm * 100) / 100; f.bpm.enabled = true; }
      const key = d.analysis?.key || d.track.key;
      if (key) { f.key.keys = compatibleKeys(key); f.key.enabled = true; }
      this.renderFilter(); update();
    };
    this.filterPanel.replaceChildren(
      h('div.frow', {}, toggle(f.bpm, 'BPM'),
        h('input.num', { type: 'number', step: 0.1, value: f.bpm.base, onchange: (e) => { f.bpm.base = Number(e.target.value); update(); } }),
        h('span', {}, '±'),
        h('select', { onchange: (e) => { f.bpm.rangePercent = Number(e.target.value); update(); } },
          BPM_RANGE_PERCENTS.map((p) => h('option', { value: p, selected: p === f.bpm.rangePercent }, `${p}%`))),
        h('button.dbtn.small', { onclick: fromDeck, title: tx('Set BPM and KEY from the master deck (compatible keys)') }, 'FROM DECK')),
      h('div.frow', {}, toggle(f.key, 'KEY'), chips(CAMELOT, f.key.keys, (k) => displayKey(k, this.lib.settings.keyNotation), update)),
      h('div.frow', {}, toggle(f.rating, 'RATING'), chips([0, 1, 2, 3, 4, 5], f.rating.ratings, (r) => (r ? '★'.repeat(r) : '0'), update)),
      h('div.frow', {}, toggle(f.color, 'COLOR'), chips(TRACK_COLORS.map((c) => c.name), f.color.colors, (c) => c, update, (c) => ({ borderColor: COLOR_CSS[c] }))),
      h('div.frow', {}, toggle(f.genre, 'GENRE'),
        h('select', { onchange: (e) => { f.genre.mode = e.target.value; update(); } },
          h('option', { value: 'any', selected: f.genre.mode === 'any' }, tx('Match any')), h('option', { value: 'all', selected: f.genre.mode === 'all' }, tx('Match all'))),
        allGenres.length ? chips(allGenres, f.genre.tags, (g) => g, update, (g) => ({ borderColor: genreColor(g, this.lib.settings.genreColors) })) : h('span.dim', {}, tx('No genre yet: right-click tracks, then Genres.')),
        h('button.dbtn.small', { onclick: () => openGenres(this.app) }, tx('Colours and names…'))),
      h('div.frow', {}, toggle(f.myTag, 'MY TAG'),
        h('select', { onchange: (e) => { f.myTag.mode = e.target.value; update(); } },
          h('option', { value: 'all', selected: f.myTag.mode === 'all' }, tx('Match all')), h('option', { value: 'any', selected: f.myTag.mode === 'any' }, tx('Match any'))),
        allTags.length ? chips(allTags, f.myTag.tags, (t) => t, update) : h('span.dim', {}, tx('No My Tags yet (edit a track to add some)'))));
  }

  filterActive() {
    return Object.values(this.filter).some((x) => x.enabled);
  }

  // ---- rows ----------------------------------------------------------------------------------

  entryFor(track) {
    let e = this.index.get(track);
    if (!e) { e = new IndexedTrack(track); this.index.set(track, e); }
    return e;
  }

  refreshRows() {
    const all = this.source === 'related' ? this.relatedRows()
      : this.source === 'suggest' ? this.suggestRows()
        : this.lib.rowsFor(this.source);
    const match = compileQuery(this.query.text, { field: this.query.field });
    const pass = compileTrackFilter(this.filter);
    this.rows = all.filter((r) => match(this.entryFor(r.track)) && pass(r.track));
    this.rows.forEach((r) => { r.key = r.pos >= 0 ? `${r.pos}` : r.track.id; });
    const col = COLUMNS[this.sort.col];
    const dir = this.sort.dir;
    if (col) {
      this.rows.sort((a, b) => {
        const x = col.sort(a); const y = col.sort(b);
        return (x < y ? -1 : x > y ? 1 : 0) * dir;
      });
    }
    const keys = new Set(this.rows.map((r) => r.key));
    for (const k of [...this.selected]) if (!keys.has(k)) this.selected.delete(k);
    this.count.textContent = tx`${this.rows.length} track${this.rows.length === 1 ? '' : 's'}`;
    this.renderHead();
    this.renderBody();
  }

  renderHead() {
    const s = this.sort;
    this.applyWidths();
    this.head.replaceChildren(...this.columns.map((c) => {
      const def = COLUMNS[c];
      const grip = h('span.col-grip', { title: tx('Drag to resize · double-click to fit the content') });
      grip.addEventListener('pointerdown', (e) => this.startResize(e, c, grip));
      grip.addEventListener('dblclick', (e) => { e.stopPropagation(); this.autoFit(c); });
      grip.addEventListener('click', (e) => e.stopPropagation());
      const cell = h(`div.th.c-${c}${def.num ? '.num' : ''}`, { style: { width: `var(--w-${c})` }, draggable: true, title: tx('Click to sort · drag to move the column') },
        def.label, s.col === c ? h('span.sort', {}, s.dir > 0 ? ' ▲' : ' ▼') : '', grip);
      cell.onclick = () => { this.sort = { col: c, dir: s.col === c ? -s.dir : 1 }; this.app.ui?.set(`sort:${this.source}`, this.sort); this.refreshRows(); };
      cell.oncontextmenu = (e) => this.columnMenu(e);
      // Drag a header onto another to move the column before / after it (order saved).
      cell.addEventListener('dragstart', (e) => {
        if (e.target !== cell || this.resizing) { e.preventDefault(); return; }
        e.dataTransfer.setData(COLUMN_TYPE, c);
        e.dataTransfer.effectAllowed = 'move';
      });
      const side = (e) => (e.clientX - cell.getBoundingClientRect().left > cell.offsetWidth / 2 ? 'after' : 'before');
      cell.addEventListener('dragover', (e) => {
        if (!e.dataTransfer.types.includes(COLUMN_TYPE)) return;
        e.preventDefault();
        const where = side(e);
        cell.classList.toggle('drop-before', where === 'before');
        cell.classList.toggle('drop-after', where === 'after');
      });
      cell.addEventListener('dragleave', () => cell.classList.remove('drop-before', 'drop-after'));
      cell.addEventListener('drop', (e) => {
        cell.classList.remove('drop-before', 'drop-after');
        const moved = e.dataTransfer.getData(COLUMN_TYPE);
        if (moved && moved !== c) { e.preventDefault(); this.moveColumn(moved, c, side(e)); }
      });
      return cell;
    }));
    this.head.style.width = 'var(--total)';
  }

  /** Put column `c` before / after column `target` (the order is kept in the settings). */
  moveColumn(c, target, where = 'before') {
    const cols = this.lib.settings.columns.filter((x) => x !== c);
    const at = cols.indexOf(target);
    if (at < 0) return;
    cols.splice(where === 'after' ? at + 1 : at, 0, c);
    this.lib.setSetting('columns', cols);
  }

  // ---- column widths (drag the header edge; double-click fits the content) -----------------------

  colWidth(c) { return this.lib.settings.columnWidths?.[c] ?? COLUMNS[c].width; }

  /** Widths live in CSS variables on the list, so a resize updates every row at once. */
  applyWidths(draft = {}) {
    let total = 0;
    for (const c of this.columns) {
      const w = draft[c] ?? this.colWidth(c);
      total += w;
      this.scroller.style.setProperty(`--w-${c}`, `${w}px`);
    }
    this.totalWidth = total;
    this.scroller.style.setProperty('--total', `${total}px`);
  }

  setColWidth(c, w) {
    this.lib.setSetting('columnWidths', { ...(this.lib.settings.columnWidths ?? {}), [c]: Math.round(w) });
    this.applyWidths();
  }

  startResize(e, c, grip) {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    grip.setPointerCapture(e.pointerId);
    this.resizing = true; // not a column move
    const x0 = e.clientX; const w0 = this.colWidth(c);
    let w = w0;
    const move = (ev) => { w = Math.max(24, Math.min(1200, w0 + ev.clientX - x0)); this.applyWidths({ [c]: w }); };
    const up = () => {
      this.resizing = false;
      grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up);
      if (w !== w0) this.setColWidth(c, w);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
  }

  /** Width that shows the longest value of the column (and its header) in full. */
  autoFit(c) {
    const def = COLUMNS[c];
    const sample = this.body.querySelector(`.td.c-${c}`) ?? this.body.querySelector('.td');
    const font = sample ? getComputedStyle(sample).font : '12px Unbounded, "Segoe UI"';
    const g = (this.measureCtx ??= document.createElement('canvas').getContext('2d'));
    g.font = font;
    let max = g.measureText(def.label ?? '').width + 18;
    const settings = this.lib.settings;
    for (const r of this.rows.slice(0, 20000)) {
      const text = String(def.get(r, settings) ?? '');
      if (text) max = Math.max(max, g.measureText(text).width + (c === 'title' ? 26 : 16));
    }
    if (!['rating', 'artwork', 'color', 'stems', 'preview'].includes(c)) this.setColWidth(c, Math.min(900, Math.ceil(max)));
  }

  columnMenu(e) {
    e.preventDefault();
    const cur = this.lib.settings.columns;
    contextMenu(e.clientX, e.clientY, Object.entries(COLUMNS).filter(([k]) => k !== 'pos').map(([k, def]) => ({
      label: def.menuLabel || def.label || tx('Color'), checked: cur.includes(k),
      action: () => this.lib.setSetting('columns', cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k]),
    })).concat([
      '-',
      { label: tx('Fit all columns to their content'), action: () => this.columns.forEach((c) => this.autoFit(c)) },
      { label: tx('Reset column widths'), action: () => { this.lib.setSetting('columnWidths', {}); this.applyWidths(); } },
      { label: tx('Reset column order'), action: () => {
        const order = DEFAULT_SETTINGS.columns;
        const rank = (k) => { const i = order.indexOf(k); return i < 0 ? order.length : i; };
        this.lib.setSetting('columns', [...cur].sort((a, b) => rank(a) - rank(b)));
      } },
    ]));
  }

  /** The Stems cell of a track: its badge, or the progress of its separation. */
  stemCell(cell, t) {
    const job = this.app.stemJobs?.get(t.id);
    const pct = job && job.total > 1 ? Math.round((job.done / job.total) * 100) : 0;
    const key = job ? `job|${job.state}|${pct}` : `done|${t.stems ?? ''}|${t.noStems ? 'no' : ''}`;
    if (cell.dataset.stem === key) return;
    cell.dataset.stem = key;
    if (job) cell.replaceChildren(h('span.stem-badge.busy', { style: { '--p': `${pct}%` } }, job.state === 'running' ? `${pct}%` : '…'));
    else cell.replaceChildren(...(t.stems ? [h(`span.stem-badge.${t.stems === 'hq' ? 'hq' : 'fast'}`, {}, t.stems === 'hq' ? 'HQ' : 'FAST')] : t.noStems ? [h('span.stem-badge.none', { title: tx('Marked without stems') }, tx('NONE'))] : []));
  }

  /**
   * Separation progress: only the Stems cells on screen change (rebuilding the rows made the row
   * under the mouse lose its highlight for an instant).
   */
  refreshStemCells() {
    if (this.stemsBadge) this.stemsBadge.textContent = `${this.lib.all().filter((t) => t.stems).length}`;
    if (!this.columns.includes('stems')) return;
    for (const cell of this.body.querySelectorAll('.td.c-stems')) {
      const t = this.rows[+cell.parentElement.dataset.i]?.track;
      if (t) this.stemCell(cell, t);
    }
  }

  /** The rows in view. keep: those already there stay (scrolling), only the ones coming in are made. */
  renderBody({ keep = false } = {}) {
    const top = this.scroller.scrollTop;
    const height = this.scroller.clientHeight;
    const first = Math.max(0, Math.floor(top / ROW_H) - 5);
    const last = Math.min(this.rows.length, Math.ceil((top + height) / ROW_H) + 5);
    const tall = `${this.rows.length * ROW_H}px`;
    if (this.spacer.style.height !== tall) { this.spacer.style.height = tall; this.spacer.style.width = 'var(--total)'; }
    const before = keep ? this.rowEls : new Map();
    this.rowEls = new Map();
    let look = null;
    for (let i = first; i < last; i++) this.rowEls.set(i, before.get(i) ?? this.makeRow(i, look ??= this.rowLook()));
    if (!keep) { this.body.replaceChildren(this.spacer, ...this.rowEls.values()); return; }
    for (const [i, el] of before) if (!this.rowEls.has(i)) el.remove();
    let next = this.spacer.nextSibling;
    for (const el of this.rowEls.values()) { if (el === next) next = next.nextSibling; else this.body.insertBefore(el, next); }
  }

  /** What the rows show besides their track: which deck holds it, what fits the master deck. */
  rowLook() {
    const loaded = new Set(this.app.engine.decks.filter((d) => d.track).map((d) => d.track.id));
    // which deck holds a track (its colour on the row), and what fits the master deck (key, tempo)
    // a track on several decks takes the colour of the one playing it, else the first
    const onDeck = new Map();
    for (const d of this.app.engine.decks) if (d.track && (!onDeck.has(d.track.id) || (d.playing && !this.app.engine.decks[onDeck.get(d.track.id)].playing))) onDeck.set(d.track.id, d.index);
    const master = this.app.engine.masterDeck?.loaded ? this.app.engine.masterDeck : null;
    const mKey = master ? (master.keyShift ? transposeKey(master.key, master.keyShift) : master.key) : '';
    const mBpm = master?.currentBpm || 0;
    return { loaded, onDeck, master, mKey, mBpm, played: this.lib.playedToday(), settings: this.lib.settings };
  }

  makeRow(i, { loaded, onDeck, master, mKey, mBpm, played, settings }) {
    const r = this.rows[i];
    const t = r.track;
    const row = h(`div.tr${i % 2 ? '' : '.alt'}${this.selected.has(r.key) ? '.sel' : ''}${loaded.has(t.id) ? '.loaded' : ''}${played.has(t.id) ? '.played' : ''}${t.missing ? '.missing' : ''}`, {
      style: { top: `${i * ROW_H}px`, width: 'var(--total)' }, draggable: true, dataset: { i },
    });
    if (onDeck.has(t.id)) row.style.setProperty('--row-deck', `var(--d${onDeck.get(t.id) + 1})`);
    for (const c of this.columns) {
      const def = COLUMNS[c];
      const cell = h(`div.td.c-${c}${def.num ? '.num' : ''}`, { style: { width: `var(--w-${c})` } });
      if (c === 'color') cell.style.background = COLOR_CSS[t.color] ?? 'transparent';
      else if (c === 'artwork') { if (t.artwork) cell.append(h('img.thumb', { src: mediaUrl(t.artwork), loading: 'lazy', alt: '' })); }
      else if (c === 'preview') {
        if (t.wavePreview) cell.append(previewCanvas(t.wavePreview, this.colWidth('preview'), settings.waveformColor, t.cues ?? [], t.duration ?? 0));
        else if (t.analyzed) this.app.fillPreview?.(t.id); // analysed before 1.18: made from the stored analysis
      }
      else if (c === 'stems') this.stemCell(cell, t);
      else if (c === 'rating') cell.append(...[1, 2, 3, 4, 5].map((n) => h(`span.star${n <= (t.rating ?? 0) ? '.on' : ''}`, {
        onclick: (e) => { e.stopPropagation(); this.lib.update(t.id, { rating: t.rating === n ? 0 : n }); },
      }, '★')));
      else if (c === 'title') {
        cell.textContent = def.get(r, settings) ?? '';
        if (!t.analyzed) cell.prepend(h('span.unanalyzed', { title: tx('Not analyzed') }, '● '));
        if (played.has(t.id)) cell.prepend(h('span.played-mark', { title: tx('Already played today') }, '✓ '));
      }
      else if (c === 'key' && t.key) {
        const fit = master && master.track?.id !== t.id && keyFits(t.key, mKey);
        cell.classList.add('keycell');
        cell.append(h(`span.keypill${fit ? '.fit' : ''}`, { style: { '--key-c': keyColor(t.key) }, title: fit ? tx("Mixes with the master deck's key") : '' }, def.get(r, settings) ?? ''));
      }
      else if (c === 'genre' && t.genre) { cell.classList.add('gtags'); cell.title = t.genre; cell.append(...genresOf(t).map((g) => genreChip(this.lib, g))); }
      else if (c === 'bitrate' && t.bitrate) {
        const q = realQuality(t);
        cell.classList.add('qcell'); cell.title = [qualityText(t, q), noBetterText(t)].filter(Boolean).join('\n');
        cell.append(h('span', {}, String(t.bitrate)), h(`span.qmark.${q.state}`, {}, q.state === 'fake' || q.state === 'doubt' ? `≈${q.real}` : ''));
        if (isIrreplaceable(t)) { cell.append(h('span.qmark.ir', {}, 'IR')); cell.title += `\n${tx('IR: irreplaceable, nothing better was found')}`; }
        if (t.quality === undefined && !t.srcKbps && t.analyzed) this.app.checkQuality?.([t.id]);
      }
      else if (c === 'danceability' && danceability(t) != null) {
        const v = danceability(t);
        cell.append(h('span.dancebar', { style: { '--dance-c': danceColor(v), '--dance': `${v}%` } }), h('span', {}, String(v)));
      }
      else {
        cell.textContent = def.get(r, settings) ?? '';
        if (c === 'bpm' && master && master.track?.id !== t.id && bpmFits(t.bpm, mBpm)) { cell.classList.add('bpm-fit'); cell.title = tx("Within reach of the master deck's tempo"); }
      }
      row.append(cell);
    }
    row.addEventListener('pointerdown', (e) => this.onRowDown(e, i));
    row.addEventListener('dblclick', () => this.app.loadToFreeDeck(t.id));
    row.addEventListener('contextmenu', (e) => this.rowMenu(e, i));
    row.addEventListener('dragstart', (e) => {
      if (!this.selected.has(r.key)) { this.selected = new Set([r.key]); }
      const ids = this.selectedRows().map((x) => x.track.id);
      e.dataTransfer.setData('application/x-rb-tracks', JSON.stringify(ids));
      e.dataTransfer.setData('application/x-rb-positions', JSON.stringify({ source: this.source, positions: this.selectedRows().map((x) => x.pos) }));
      e.dataTransfer.effectAllowed = 'copyMove';
    });
    row.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes(GENRE_TYPE)) { e.preventDefault(); row.classList.add('drop-genre'); } });
    row.addEventListener('dragleave', () => row.classList.remove('drop-genre'));
    row.addEventListener('drop', (e) => {
      row.classList.remove('drop-genre'); const genre = e.dataTransfer.getData(GENRE_TYPE); if (!genre) return;
      e.preventDefault(); giveGenre(this.lib, this.selected.has(r.key) ? this.selectedRows().map((x) => x.track.id) : [t.id], genre);
    });
    if (this.lib.findNode(this.source)?.node.type === 'playlist') {
      row.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('application/x-rb-positions')) e.preventDefault(); });
      row.addEventListener('drop', (e) => {
        const data = JSON.parse(e.dataTransfer.getData('application/x-rb-positions') || 'null');
        if (data?.source === this.source) { e.preventDefault(); this.lib.movePlaylistEntries(this.source, data.positions, r.pos); }
      });
    }
    return row;
  }

  selectedRows() { return this.rows.filter((r) => this.selected.has(r.key)); }

  onRowDown(e, i) {
    if (e.button === 2 && this.selected.has(this.rows[i].key)) return;
    const key = this.rows[i].key;
    if (e.shiftKey && this.anchor !== null) {
      const [a, b] = [Math.min(this.anchor, i), Math.max(this.anchor, i)];
      this.selected = new Set(this.rows.slice(a, b + 1).map((r) => r.key));
    } else if (e.ctrlKey || e.metaKey) {
      if (this.selected.has(key)) this.selected.delete(key); else this.selected.add(key);
      this.anchor = i;
    } else {
      if (this.selected.has(key) && e.button === 0 && this.selected.size > 1) return; // allow multi-drag
      this.selected = new Set([key]);
      this.anchor = i;
    }
    this.paintSelection();
  }

  /** Update selection classes in place (re-rendering rows would break dblclick and drag). */
  paintSelection() {
    for (const row of this.body.children) {
      if (row.dataset.i === undefined) continue;
      const r = this.rows[Number(row.dataset.i)];
      row.classList.toggle('sel', !!r && this.selected.has(r.key));
    }
  }

  onKey(e) {
    if (!this.rows.length) return;
    const cur = this.anchor ?? -1;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      this.moveSelection(e.key === 'ArrowDown' ? 1 : -1);
      e.stopPropagation();
    } else if (e.key === 'Enter' && cur >= 0) {
      this.app.loadToFreeDeck(this.rows[cur].track.id);
      e.stopPropagation();
    } else if (e.key === 'Delete' && this.selected.size) {
      this.removeSelected();
      e.stopPropagation();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      this.selected = new Set(this.rows.map((r) => r.key));
      this.renderBody();
      e.stopPropagation();
    }
  }

  // ---- controller navigation (BROWSE encoder, BACK, page jumps) ------------------------------

  /** Selectable tree items in display order (open folders expanded). */
  treeItems() {
    const out = ['collection', 'tag-list', 'stems', 'related', 'suggest']; const { own, rest } = splitOwn(this.lib.playlists);
    const walk = (nodes) => nodes.forEach((n) => { out.push(n.id); if (n.type === 'folder' && n.open) walk(n.children); });
    walk(own); out.push('fake320'); walk(rest);
    this.lib.histories.forEach((h) => out.push(h.id));
    return out;
  }

  /** BROWSE rotate: moves the tree cursor when the tree has focus, else the track cursor. */
  browseMove(delta) {
    if (this.focusArea !== 'tree') { this.moveSelection(delta); return; }
    const items = this.treeItems();
    const i = Math.max(0, Math.min(items.length - 1, items.indexOf(this.treeCursor ?? this.source) + delta));
    this.treeCursor = items[i];
    this.paintTreeCursor();
  }

  /**
   * BROWSE press: in the tree, open the item under the cursor (folder: expand) and go to its tracks;
   * in the track list, go back to the playlists (cursor on the current one).
   */
  browsePress() {
    if (this.focusArea !== 'tree') { this.treeCursor = this.source; this.setFocus('tree'); return; }
    const id = this.treeCursor ?? this.source;
    const node = this.lib.findNode(id)?.node;
    if (node?.type === 'folder') { this.lib.toggleFolder(id); return; }
    this.select(id);
    this.setFocus('list');
  }

  /** BACK: from the track list go to the tree; in the tree close the folder under the cursor. */
  browseBack() {
    if (this.focusArea !== 'tree') { this.setFocus('tree'); return; }
    const r = this.lib.findNode(this.treeCursor ?? this.source);
    if (r?.node.type === 'folder' && r.node.open) this.lib.toggleFolder(r.node.id);
    else if (r?.parent) { this.treeCursor = r.parent.id; this.paintTreeCursor(); }
  }

  setFocus(area) {
    this.focusArea = area;
    if (area === 'tree' && !this.treeCursor) this.treeCursor = this.source;
    this.el.classList.toggle('focus-tree', area === 'tree');
    this.paintTreeCursor();
  }

  paintTreeCursor() {
    for (const el of this.tree.querySelectorAll('.tree-item')) {
      el.classList.toggle('cursor', this.focusArea === 'tree' && el.dataset.id === (this.treeCursor ?? this.source));
    }
    this.tree.querySelector('.tree-item.cursor')?.scrollIntoView({ block: 'nearest' });
  }

  /** Page jumps for BROWSE JUMP UP/DOWN (SHIFT = top/bottom). */
  pageJump(dir, toEdge = false) {
    if (!this.rows.length) return;
    if (toEdge) {
      // Put the cursor one row away from the edge, then step onto it (moveSelection clamps).
      this.anchor = dir < 0 ? 1 : this.rows.length - 2;
      this.moveSelection(dir < 0 ? -1 : 1);
      return;
    }
    const page = Math.max(1, Math.floor(this.scroller.clientHeight / ROW_H) - 1);
    this.moveSelection(dir * page);
  }

  /** Move the single selection by `delta` rows (arrow keys, MIDI browse encoder). */
  moveSelection(delta) {
    if (!this.rows.length || !delta) return;
    const i = Math.max(0, Math.min(this.rows.length - 1, (this.anchor ?? -1) + delta));
    this.selected = new Set([this.rows[i].key]);
    this.anchor = i;
    const y = i * ROW_H;
    const headH = this.head.offsetHeight;
    if (y < this.scroller.scrollTop) this.scroller.scrollTop = y;
    if (y + ROW_H + headH > this.scroller.scrollTop + this.scroller.clientHeight) this.scroller.scrollTop = y + ROW_H + headH - this.scroller.clientHeight;
    this.renderBody({ keep: true });
    this.paintSelection();
  }

  /** The track under the cursor/selection, for keyboard "load to deck". */
  currentTrackId() {
    const r = this.anchor !== null ? this.rows[this.anchor] : this.selectedRows()[0];
    return r?.track.id ?? null;
  }

  async removeSelected() {
    const rows = this.selectedRows();
    if (!rows.length) return;
    if (this.source === 'collection') {
      if (await confirmDialog(tx('Remove from collection'), tx`Remove ${rows.length} track(s) from the collection? Files are not deleted.`)) {
        this.lib.removeTracks(rows.map((r) => r.track.id));
      }
    } else if (this.source === 'tag-list') {
      this.lib.removeFromTagList(rows.map((r) => r.pos));
    } else if (this.lib.findNode(this.source)?.node.type === 'playlist' || this.isHistory(this.source)) {
      this.lib.removeFromPlaylist(this.source, rows.map((r) => r.pos));
    }
  }

  isHistory(id) { return this.lib.histories.some((x) => x.id === id); }

  async deleteHistory(x) {
    if (!(await confirmDialog(tx('Delete history'), tx`Delete the history of ${x.date} (${x.trackIds.length} track(s))? The tracks stay in the collection.`))) return;
    if (this.source === x.id) this.select('collection');
    this.lib.deleteHistory(x.id);
  }

  async clearHistories() {
    if (!this.lib.histories.length) return;
    if (!(await confirmDialog(tx('Delete all histories'), tx`Delete all ${this.lib.histories.length} histories? The tracks stay in the collection.`))) return;
    if (this.isHistory(this.source)) this.select('collection');
    this.lib.clearHistories();
  }

  rowMenu(e, i) {
    e.preventDefault();
    if (!this.selected.has(this.rows[i].key)) { this.selected = new Set([this.rows[i].key]); this.anchor = i; this.paintSelection(); }
    const rows = this.selectedRows();
    const ids = rows.map((r) => r.track.id);
    const first = rows[0].track;
    const lib = this.lib;
    const playlists = lib.playlistList();
    contextMenu(e.clientX, e.clientY, [
      ...this.app.visibleDecks().map((d) => ({ label: tx`Load to Deck ${d.index + 1}`, action: () => this.app.loadTrack(d.index, first.id) })),
      '-',
      { label: tx('Add to playlist'), submenu: playlists.length
        ? playlists.map((p) => ({ label: p.label, action: () => { lib.addToPlaylist(p.id, ids); toast(tx`Added to ${p.label}`); } }))
        : [{ label: tx('(no playlists)'), disabled: true }] },
      { label: tx('New playlist from selection…'), action: async () => {
        const name = await promptText(tx('New playlist'), tx('Untitled Playlist'));
        if (name) { const n = lib.createNode('playlist', name); lib.addToPlaylist(n.id, ids); }
      } },
      { label: tx('Add to Tag List'), action: () => { lib.addToTagList(ids); toast(tx`${ids.length} track(s) tagged`); } },
      { label: tx('Show related tracks'), action: () => {
        this.relatedSelected = first;
        this.lib.settings = { ...this.lib.settings, relatedSeed: 'selected' };
        this.select('related');
      } },
      '-',
      { label: tx('Analyze'), action: () => this.app.analyzeTracks(ids) },
      ...(ids.some((id) => lib.get(id)?.beatgrid) ? [{ label: tx('Analyze again (new beatgrid)'), hint: tx('Finds the tempo, bar 1.1 and the phrases again. Locked grids stay.'), action: () => this.app.analyzeAgain(ids.filter((id) => !lib.get(id)?.gridLocked)) }] : []),
      this.app.qualityAsked?.size ? { label: tx('Stop checking the quality'), action: () => this.app.stopQuality() }
        : { label: tx('Check the real quality (fake 320)'), hint: tx('Finds the files converted from a lower bitrate. Sort by Bitrate to see them together.'), action: () => this.app.checkQuality(ids, { asked: true }) },
      ...(ids.some((id) => isFake320(lib.get(id) ?? {})) ? [{ label: tx('Download again in better quality'), hint: tx('Replaces the file by the same version with more highs, when there is one. Cues, grid and playlists stay.'), action: () => this.better.start(ids) }] : []),
      { label: tx('Create cues from phrases'), action: () => ids.forEach((id) => this.app.createCuesFor(id)) },
      { label: tx('Separate stems'), disabled: ids.every((id) => lib.get(id)?.noStems), action: () => ids.forEach((id) => this.app.separateStems(id, { urgent: false })) },
      { label: tx('No stems for this track'), checked: ids.every((id) => lib.get(id)?.noStems), action: () => this.app.setNoStems(ids, !ids.every((id) => lib.get(id)?.noStems)),
        hint: tx('Reboxed never makes its stems: not with the whole list, on load or after a download.') },
      ids.length === 1 && lib.get(ids[0])?.mashupProject ? { label: tx('Edit the mashup in Remashed'), action: () => this.app.openRemashed(lib.get(ids[0]).mashupProject) } : null,
      { label: tx('Delete stems'), disabled: !ids.some((id) => lib.get(id)?.stems || this.app.stemJobs?.has(id)), action: () => this.app.deleteStems(ids),
        hint: tx('Deletes the stem files of these tracks. You can separate them again later.') },
      { label: tx('Show suggestions'), action: () => {
        this.relatedSelected = first;
        this.lib.settings = { ...this.lib.settings, relatedSeed: 'selected' };
        this.select('suggest');
      } },
      ...(() => {
        const played = lib.playedToday();
        const mine = ids.filter((id) => played.has(id));
        return played.size ? [
          { label: tx`Mark as not played (${mine.length})`, disabled: !mine.length, action: () => lib.resetPlayed(mine) },
          { label: tx`Reset all played marks (${played.size})`, action: () => lib.resetPlayed() },
        ] : [];
      })(),
      { label: tx('Rating'), submenu: [0, 1, 2, 3, 4, 5].map((n) => ({ label: n ? '★'.repeat(n) : tx('None'), action: () => ids.forEach((id) => lib.update(id, { rating: n })) })) },
      { label: tx('Color'), submenu: [{ label: tx('None'), action: () => ids.forEach((id) => lib.update(id, { color: '' })) },
        ...TRACK_COLORS.map((c) => ({ label: c.name, checked: first.color === c.name, action: () => ids.forEach((id) => lib.update(id, { color: c.name })) }))] },
      genreMenu(this.app, ids),
      { label: tx('Track information…'), action: () => this.editTrack(first.id) },
      { label: tx`Auto-tag… (${ids.length})`, action: () => openAutoTag(this.app, ids) },
      { label: tx`Clean names… (${ids.length})`, action: () => openCleanNames(this.app, ids) },
      { label: tx('Show in Explorer'), action: () => window.rb.showItem(first.path) },
      '-',
      this.source === 'collection'
        ? { label: tx('Remove from collection'), action: () => this.removeSelected() }
        : { label: this.source === 'tag-list' ? tx('Remove from Tag List') : this.isHistory(this.source) ? tx('Remove from history') : tx('Remove from playlist'),
          disabled: !(this.source === 'tag-list' || this.isHistory(this.source) || lib.findNode(this.source)?.node.type === 'playlist'), action: () => this.removeSelected() },
      { label: ids.length > 1 ? tx`Delete the ${ids.length} tracks and their files…` : tx('Delete the track and its file…'), action: () => this.app.deleteTracksAndFiles(ids), hint: tx('Also deletes the file from the disk or the USB drive.') },
    ]);
  }

  /**
   * Track information: everything that can be edited, grouped, each with what it changes.
   * Edits are saved in the Reboxed library (the audio file's own tags are not rewritten).
   */
  async editTrack(id) {
    const t = this.lib.get(id);
    if (!t) return;
    const inputs = {};
    const text = (k, opts = {}) => (inputs[k] = h(opts.area ? 'textarea.text' : 'input.text', {
      value: opts.number ? (t[k] || '') : (t[k] ?? ''), spellcheck: false, placeholder: opts.placeholder ?? '',
      ...(opts.area ? {} : { type: opts.number ? 'number' : 'text', min: opts.number ? 0 : undefined }),
    }));
    const row = (label, input, hint) => [h('label', {}, label), h('div.ti-field', {}, input, hint ? h('small.ti-hint', {}, hint) : null)];

    const rating = h('div.ti-stars', {}, [1, 2, 3, 4, 5].map((n) => h('button.ti-star', { type: 'button', dataset: { n } }, '★')));
    let ratingValue = t.rating ?? 0;
    const paintStars = () => rating.querySelectorAll('.ti-star').forEach((b) => b.classList.toggle('on', Number(b.dataset.n) <= ratingValue));
    rating.onclick = (e) => { const n = Number(e.target.dataset?.n); if (n) { ratingValue = ratingValue === n ? 0 : n; paintStars(); } };
    paintStars();
    const color = h('select', {}, h('option', { value: '' }, tx('None')),
      TRACK_COLORS.map((c) => h('option', { value: c.name, selected: t.color === c.name, style: { color: c.css } }, `● ${c.name}`)));
    const notation = this.lib.settings.keyNotation;
    const key = h('select', {}, h('option', { value: '' }, '—'),
      CAMELOT.map((k) => h('option', { value: k, selected: t.key === k }, notation === 'musical' ? `${displayKey(k, 'musical')} (${k})` : `${k} (${displayKey(k, 'musical')})`)));
    const bpm = h('input.text', { type: 'number', step: '0.01', min: 0, value: t.bpm ? t.bpm.toFixed(2) : '' });
    const tags = h('input.text', { value: (t.myTags ?? []).join(', '), placeholder: tx('e.g. warm-up, vocal, peak') });
    const noStems = h('input', { type: 'checkbox', checked: !!t.noStems });
    const cues = t.cues ?? [];
    const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n ? `${Math.round(n / 1024)} kB` : '');
    const info = (label, value) => (value || value === 0 ? [h('label', {}, label), h('div.ti-ro', {}, String(value))] : []);
    const { el: coverEl, cover: pending } = coverPanel(t, () => ({ title: inputs.title.value || t.title, artist: inputs.artist.value || t.artist }));
    const sp = lookupPanel(t, inputs, pending);

    const body = h('div.trackinfo', {},
      h('div.ti-top', {},
        h('p.ti-note', {}, tx('Edits are saved in your Reboxed library (and its exports), not in the audio file.')),
        sp.button),
      sp.panel,
      h('div.ti-cols', {},
        h('div', {},
          h('h4', {}, tx('Track')),
          h('div.form-grid', {},
            row(tx('Title'), text('title')), row(tx('Artist'), text('artist'), tx('Several artists: separate with ", " or " & "')),
            row('Album', text('album')), row(tx('Album artist'), text('albumArtist')), row(tx('Genres'), (inputs.genre = genreField(this.lib, t.genre)), tx('Several genres: Enter or a comma after each one')),
            row(tx('Year'), text('year', { number: true })), row(tx('Track number'), text('trackNumber', { number: true })), row(tx('Disc number'), text('discNumber', { number: true }))),
          h('h4', {}, tx('Credits')),
          h('div.form-grid', {},
            row(tx('Remixer'), text('remixer')), row(tx('Original artist'), text('originalArtist')), row(tx('Composer'), text('composer')),
            row('Label', text('label')), row(tx('Mix name'), text('mixName'), tx('e.g. Original Mix, Extended Mix')), row(tx('Grouping'), text('grouping')))),
        h('div', {},
          h('h4', {}, 'DJ'),
          h('div.form-grid', {},
            row(tx('Cover'), coverEl),
            row(tx('Rating'), rating, tx('Click a star; click it again to clear')),
            row(tx('Color'), color),
            row('My Tag', tags, tx('Comma separated; used by the Track Filter and Intelligent Playlists')),
            row(tx('Comments'), text('comments', { area: true })),
            row('BPM', bpm, t.beatgrid ? tx('Changing it re-spaces the beatgrid from its first beat') : ''),
            row(tx('Key'), key),
            row('Stems', h('label.check', {}, noStems, tx('No stems for this track')), tx('Reboxed never makes its stems: not with the whole list, on load or after a download.')),
            row(tx('DJ play count'), text('playCount', { number: true })),
            row(tx('Date added'), (inputs.dateAdded = h('input.text', { type: 'datetime-local', value: dateTimeInput(t) })))),
          h('h4', {}, tx('File (read only)')),
          h('div.form-grid', {},
            h('label', {}, tx('Location')), h('div.ti-ro', {}, h('span.path', {}, t.path), ' ', h('button.dbtn.small', { onclick: () => window.rb.showItem(t.path) }, tx('Show in folder'))),
            ...info('Type', t.kind || t.path.split('.').pop().toUpperCase()),
            ...info(tx('Duration'), t.duration ? fmtTime(t.duration) : ''),
            ...info(tx('Bitrate'), t.bitrate ? `${t.bitrate} kbps` : ''),
            ...info(tx('Real quality'), qualityText(t)),
            ...info(tx('Sample rate'), t.sampleRate ? `${(t.sampleRate / 1000).toFixed(1)} kHz` : ''),
            ...info(tx('Size'), kb(t.fileSize)),
            ...info(tx('Analysis'), t.analyzed ? 'analysed' : tx('not analysed yet')),
            ...info('Stems', t.stems ? t.stems.toUpperCase() : 'none'),
            ...info('Cues', tx`${cues.filter((c) => c.kind === 'hot').length} hot cues, ${cues.filter((c) => c.kind === 'memory').length} memory cues`)))));
    const ok = await modal(tx`Track information — ${t.title || tx('Untitled')}`, body, [{ label: tx('Save'), primary: true, value: true }, { label: tx('Cancel'), value: null }]);
    if (!ok) return;
    const patch = { rating: ratingValue, color: color.value, key: key.value };
    for (const k of ['title', 'artist', 'album', 'albumArtist', 'genre', 'remixer', 'originalArtist', 'composer', 'label', 'mixName', 'grouping', 'comments']) patch[k] = inputs[k].value;
    for (const k of ['year', 'trackNumber', 'discNumber', 'playCount']) patch[k] = Math.max(0, Math.round(Number(inputs[k].value) || 0));
    if (inputs.dateAdded.value && inputs.dateAdded.value !== dateTimeInput(t)) {
      patch.dateAdded = inputs.dateAdded.value.slice(0, 10);
      patch.addedAt = inputs.dateAdded.value.length > 10 ? new Date(inputs.dateAdded.value).getTime() : undefined;
    }
    if (pending.artwork === '') patch.artwork = '';
    else if (pending.artwork) {
      try { patch.artwork = await (typeof pending.artwork === 'string' ? window.rb.artworkFromUrl(pending.artwork) : window.rb.artworkFromData(pending.artwork)); if (!patch.artwork) throw new Error(tx('This file is not a picture that can be read.')); } catch (err) { delete patch.artwork; toast(tx`Cover not saved: ${errText(err)}`); }
    }
    patch.myTags = tags.value.split(',').map((x) => x.trim()).filter(Boolean);
    const newBpm = Number(bpm.value);
    if (newBpm > 0 && Math.abs(newBpm - (t.bpm ?? 0)) > 0.001) {
      patch.bpm = newBpm;
      if (t.beatgrid) patch.beatgrid = { ...t.beatgrid, bpm: newBpm, beats: undefined };
    }
    this.lib.update(id, patch);
    if (noStems.checked !== !!t.noStems) this.app.setNoStems([id], noStems.checked);
    this.app.onTrackEdited?.(id);
  }

  setStatus(text) { this.status.textContent = text; this.updateAnalyze(); }
}
