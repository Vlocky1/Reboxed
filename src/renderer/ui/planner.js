// PLANNER (extension): prepare a set ahead of time on a map of the library.
// Left: every track as a point (sound map, tempo × energy or key wheel); click adds it to the plan,
// Shift+drag selects a zone. Right: the plan (stats, energy curve, transitions rated) and
// suggestions for what comes next. Plans are kept in settings.planner.
import { tx } from '../../shared/i18n.js';
import { displayKey } from '../../shared/keys.js';
import { addPairLink, removePairLink, setPairNote, prunePairLinks, linkChain, danceability, danceColor, gridFilter, CURVE_IDS, energyScale, energyColor, inZone, keyColor, magicSort, mapPositions, planStats, suggestMatching, suggestNext, targetAt, transition } from '../../shared/planner.js';
import { mediaUrl } from '../analysis/analyzer.js';
import { contextMenu, confirmDialog, h, modal, promptText, toast, openWiki } from './dom.js';
import { genreColor, genresOf } from '../../shared/genre-tags.js';
import { icon } from './icons.js';

const DEFAULT = { plans: [], current: null, source: 'collection', mapMode: 'sound', colorBy: 'key', hover: false, size: 20, view: 'map' };
const MODES = () => [['sound', tx('Sound map')], ['tempo', tx('Tempo × energy')], ['key', tx('Key wheel')]];
const COLORS = () => [['key', tx('Colour: key')], ['energy', tx('Colour: energy')], ['dance', tx('Colour: danceability')], ['genre', tx('Colour: genre')]];
const CURVE_LABELS = () => ({ free: tx('Free'), warmup: tx('Warm-up (rising)'), peak: tx('Peak time (rise, peak, landing)'), wave: tx('Waves'), closing: tx('Closing (falling)') });
const newId = () => crypto.randomUUID();
/** A set length: "48 min", "1 h 12". */
const fmtLength = (sec) => { const m = Math.round(sec / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`; };

export class Planner {
  constructor(app) {
    this.app = app;
    this.lib = app.library;
    this.view = { scale: 1, ox: 0, oy: 0 };
    this.hoverId = null;
    this.zone = null;           // ids selected by Shift+drag
    this.suggTab = 'next';
    this.dirty = true;
    this.build();
    this.lib.addEventListener('change', (e) => {
      const k = e.detail?.kind;
      if (['tracks', 'track', 'playlists', 'playlist'].includes(k)) this.invalidate(k !== 'playlist' || this.cfg.source !== 'collection');
    });
  }

  get cfg() { return { ...DEFAULT, ...(this.lib.settings.planner ?? {}) }; }
  save(patch) { this.lib.setSetting('planner', { ...this.cfg, ...patch }); }

  /** The plan being edited (one is created when there is none). */
  get plan() {
    const c = this.cfg;
    let p = c.plans.find((x) => x.id === c.current) ?? c.plans[0];
    if (!p) {
      p = { id: newId(), name: tx('My set'), trackIds: [], curve: 'peak' };
      this.save({ plans: [p], current: p.id });
    }
    return p;
  }

  setPlan(patch) {
    const c = this.cfg; const cur = this.plan;
    this.save({ plans: c.plans.map((p) => (p.id === cur.id ? { ...p, ...patch } : p)), current: cur.id });
    this.renderSide();
    this.draw();
    if (this.cfg.view === 'board') this.renderBoard();
  }

  planTracks() { return this.plan.trackIds.map((id) => this.lib.get(id)).filter(Boolean); }

  // ---- layout ------------------------------------------------------------------------------------

  build() {
    const sel = (opts, value, onchange, title) => h('select.pl-sel', { title, onchange: (e) => onchange(e.target.value) },
      opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
    // a group of tools under a small caption: what it is for reads at a glance
    const group = (label, ...kids) => h('div.pl-group', {}, label ? h('span.pl-gl', {}, label) : '', h('div.pl-gk', {}, ...kids));
    this.tabs = h('div.pl-tabs');
    this.sourceSel = h('select.pl-sel', { title: tx('Tracks shown on the map and in the grid'), onchange: (e) => { this.save({ source: e.target.value }); this.zone = null; this.invalidate(true); } });
    this.modeSel = sel(MODES(), this.cfg.mapMode, (v) => { this.save({ mapMode: v }); this.resetView(); this.invalidate(true); }, tx('How tracks are placed'));
    this.colorSel = sel(COLORS(), this.cfg.colorBy, (v) => { this.save({ colorBy: v }); this.draw(); }, tx('Colour of the points'));
    this.search = h('input.pl-search', { type: 'search', placeholder: tx('Find a track…'), spellcheck: false, oninput: () => { this.found = this.matches(); this.draw(); this.renderGrid(); } });
    this.hoverBtn = h('button.dbtn.small.pl-hover', { title: tx('Hover preview: hovering a track plays it (headphones if set, otherwise the speakers)'), onclick: () => { this.save({ hover: !this.cfg.hover }); this.hoverBtn.classList.toggle('on', this.cfg.hover); if (!this.cfg.hover) this.stopPreview(); } }, tx('Hover preview'));
    this.hoverBtn.classList.toggle('on', this.cfg.hover);
    this.viewBtns = [['map', 'planner', tx('Map'), tx('The map of your tracks')],
      ['board', 'board', tx('Free board'), tx('A free board: drop tracks on it and move them where you like, in no order')],
      ['grid', 'grid', tx('Grid'), tx('Every track as a cover, with filters: danceability, energy, BPM, keys')]].map(([v, ic, label, title]) => h('button.dbtn.small.pl-view', {
      title, dataset: { view: v }, onclick: () => this.setView(v) }, icon(ic), ` ${label}`));
    this.sideBtn = h('button.dbtn.small.pl-sidebtn', { title: tx('Show/hide the panel on the right (plan, curve, suggestions)'), onclick: () => { this.save({ sideOff: !this.cfg.sideOff }); this.applySide(); } }, tx('Panel'));
    this.mapOpts = group(tx('Map'), this.modeSel, this.colorSel);
    // the tools of the map over the map, the plans over the set
    this.bar = h('div.pl-bar', {},
      h('div.pl-tools', {},
        group(tx('View'), h('div.seg.pl-views', {}, this.viewBtns)),
        group(tx('Tracks'), this.sourceSel, this.search),
        this.mapOpts,
        group(tx('Options'), this.hoverBtn, this.sideBtn, h('button.lbtn.help-btn', { title: tx('Help: the wiki'), onclick: () => openWiki('wiki-planner') }, '?'))));

    this.canvas = h('canvas.pl-map');
    this.tip = h('div.pl-tip', { hidden: true });
    this.zoneBar = h('div.pl-zone', { hidden: true });
    this.legend = h('div.pl-legend');
    this.missing = h('div.pl-missing', { hidden: true });
    this.boardIn = h('div.pl-board-in'); // a whiteboard without edges: cards anywhere, even at negative places
    this.board = h('div.pl-board', { hidden: true }, this.boardIn,
      h('div.pl-board-bar', {},
        group(tx('Add'), h('button.dbtn.small', { title: tx('Put every track of the plan on the board'), onclick: () => this.boardAdd(this.plan.trackIds) }, tx('+ The plan\'s tracks'))),
        group('Zoom',
          h('button.dbtn.small', { title: tx('Zoom out (or the mouse wheel)'), onclick: () => this.zoomBoard(this.boardView.s / 1.25) }, '−'),
          (this.boardZoomLabel = h('span.pl-zoomval', {}, '100 %')),
          h('button.dbtn.small', { title: tx('Zoom in (or the mouse wheel)'), onclick: () => this.zoomBoard(this.boardView.s * 1.25) }, '+'),
          h('button.dbtn.small', { title: tx('See every card'), onclick: () => this.fitBoard() }, tx('See all'))),
        group(tx('Board'), h('button.dbtn.small', { title: tx('Take every track off the board (they stay in the plan and the library)'), onclick: () => this.setPlan({ board: {}, links: [] }) }, tx('Clear the board')))),
      h('div.pl-hint', {}, tx('Drop tracks here · Drag a card to move it · Drag its ● onto another card to link them · Drag the background to go anywhere · Wheel: zoom · Double-click: add to the plan')));
    this.installBoard();
    this.gridView = this.buildGrid();
    const mapBox = h('div.pl-mapbox', {}, this.canvas, this.tip, this.zoneBar, this.legend, this.missing,
      h('div.pl-hint.pl-map-hint', {}, tx('Click: add to the plan · Shift+drag: select a zone · Drag: move · Wheel: zoom · Double-click: whole map')),
      h('div.pl-zoom.pl-map-zoom', {},
        h('button.dbtn.small', { title: tx('Zoom out (or the mouse wheel)'), onclick: () => this.zoomMap(1 / 1.4) }, '−'),
        h('button.dbtn.small', { title: tx('Zoom in (or the mouse wheel)'), onclick: () => this.zoomMap(1.4) }, '+'),
        h('button.dbtn.small', { title: tx('The whole map'), onclick: () => this.resetView() }, tx('See all'))),
      this.board, this.gridView);
    this.installMap();

    this.head = h('div.pl-head');
    this.curveCanvas = h('canvas.pl-curve', { title: tx('Energy of each track (bars) and the target curve (line)') });
    this.curveSel = h('select.pl-sel', { title: tx('Target energy curve'), onchange: (e) => this.setPlan({ curve: e.target.value }) });
    this.list = h('div.pl-list');
    this.installListDrop();
    this.suggTabs = h('div.pl-stabs');
    this.suggBox = h('div.pl-sugg');
    this.suggWrap = h('div.pl-block.pl-suggwrap', {}, this.suggTabs, this.suggBox);
    this.curveBox = h('div.pl-block.pl-curvebox', {}, this.curveCanvas, h('div.frow', {}, h('span.dim', {}, tx('Target')), this.curveSel));
    this.head.classList.add('pl-block');
    // each block of the panel can be hidden, and resized by the bar under / above it
    this.sideToggles = [['hideStats', tx('Stats')], ['hideCurve', tx('Curve')], ['hidePl', tx('Playlist')], ['hideSugg', tx('Suggestions')]].map(([k, label]) => h('button.pl-stog', {
      dataset: { k }, title: tx('Show/hide this block (the plan\'s list takes the room)'),
      onclick: () => { this.save({ [k]: !this.cfg[k] }); this.applySide(); },
    }, label));
    const split = (key) => h('div.pl-split', { dataset: { key }, title: tx('Drag to resize · Double-click: back to the default size') });
    this.blocks = { stats: this.head, curve: this.curveBox, pl: this.buildPlBox(), sugg: this.suggWrap };
    this.plBox.classList.add('pl-block');
    this.splits = Object.fromEntries(Object.keys(this.blocks).map((k) => [k, split(k)]));
    this.vsplit = h('div.pl-vsplit', { title: tx('Drag to widen the panel · Double-click: back to the default width') });
    const side = h('div.pl-side', {},
      this.vsplit, this.tabs,
      h('div.pl-sidetogs', {}, h('span.pl-gl', {}, tx('Show')), ...this.sideToggles),
      this.head, this.splits.stats,
      this.curveBox, this.splits.curve,
      h('div.pl-planblock', {},
        h('div.pl-actions', {},
          h('button.dbtn.small', { title: tx('Order the plan for smooth key, tempo and energy changes that follow the target curve (the first track stays first)'), onclick: () => this.sortPlan() }, tx('Smart order')),
          h('button.dbtn.small', { title: tx('Save the plan as a playlist of the library'), onclick: () => this.toPlaylist(this.plan.trackIds, this.plan.name) }, tx('Save as playlist')),
          h('span.spacer'),
          h('button.dbtn.small', { title: tx('Empty the plan'), onclick: () => this.clearPlan() }, tx('Clear'))),
        this.list),
      this.splits.pl, this.plBox,
      this.splits.sugg, this.suggWrap);
    this.side = side;
    this.installSplits();
    this.body = h('div.pl-body', {}, h('div.pl-mapcol', {}, this.bar, mapBox), side);
    this.el = h('section.planner', { hidden: true }, this.body);
    new ResizeObserver(() => { if (!this.el.hidden) { this.sizeCanvas(); this.draw(); } }).observe(mapBox);
    new ResizeObserver(() => { if (!this.el.hidden && !this.cfg.hideCurve) this.drawCurve(); }).observe(this.curveBox);
  }

  // ---- panel blocks: resized by dragging the bars between them --------------------------------------

  installSplits() {
    // a block above the plan grows when its bar goes down; one below grows when its bar goes up
    const below = new Set(['pl', 'sugg']);
    for (const [key, bar] of Object.entries(this.splits)) {
      bar.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        bar.setPointerCapture?.(e.pointerId);
        const block = this.blocks[key];
        const h0 = block.getBoundingClientRect().height; const y0 = e.clientY;
        const max = Math.max(80, this.side.getBoundingClientRect().height - 160);
        bar.classList.add('on');
        const move = (ev) => {
          const dy = ev.clientY - y0;
          const hgt = Math.round(Math.max(36, Math.min(max, below.has(key) ? h0 - dy : h0 + dy)));
          block.style.flex = `0 0 ${hgt}px`;
        };
        const up = () => {
          bar.classList.remove('on');
          bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up);
          this.save({ sizes: { ...(this.cfg.sizes ?? {}), [key]: Math.round(block.getBoundingClientRect().height) } });
        };
        bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
      });
      bar.addEventListener('dblclick', () => { const sz = { ...(this.cfg.sizes ?? {}) }; delete sz[key]; this.save({ sizes: sz }); this.applySide(); });
    }
    // the panel's width
    this.vsplit.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.vsplit.setPointerCapture?.(e.pointerId);
      const w0 = this.side.getBoundingClientRect().width; const x0 = e.clientX;
      const move = (ev) => { this.body.style.gridTemplateColumns = `minmax(0, 1fr) ${Math.round(Math.max(280, Math.min(760, w0 - (ev.clientX - x0))))}px`; };
      const up = () => {
        this.vsplit.removeEventListener('pointermove', move); this.vsplit.removeEventListener('pointerup', up);
        this.save({ sideW: Math.round(this.side.getBoundingClientRect().width) });
      };
      this.vsplit.addEventListener('pointermove', move); this.vsplit.addEventListener('pointerup', up);
    });
    this.vsplit.addEventListener('dblclick', () => { this.save({ sideW: null }); this.applySide(); });
  }

  // ---- grid: every track as a cover, filtered ----------------------------------------------------

  /** Two sliders on one bar: a range [lo, hi]. */
  dualRange(min, max, [lo, hi], onchange, fmt = String) {
    const a = h('input', { type: 'range', min, max, step: 1, value: lo });
    const b = h('input', { type: 'range', min, max, step: 1, value: hi });
    const fill = h('div.pl-dual-fill');
    const val = h('span.pl-dual-val');
    let timer = null;
    const show = () => {
      let x = Number(a.value); let y = Number(b.value);
      if (x > y) [x, y] = [y, x];
      fill.style.left = `${((x - min) / (max - min)) * 100}%`; fill.style.right = `${100 - ((y - min) / (max - min)) * 100}%`;
      val.textContent = x === min && y === max ? tx('all') : `${fmt(x)} – ${fmt(y)}`;
      return [x, y];
    };
    const input = () => { const r = show(); clearTimeout(timer); timer = setTimeout(() => onchange(r), 120); };
    a.addEventListener('input', input); b.addEventListener('input', input);
    show();
    return { el: h('div.pl-dual', {}, h('div.pl-dual-bar', {}, fill, a, b), val), set: ([x, y]) => { a.value = x; b.value = y; show(); } };
  }

  buildGrid() {
    const g = () => this.cfg.grid ?? {};
    const set = (patch) => { this.save({ grid: { ...g(), ...patch } }); this.renderGrid(); };
    this.gDance = this.dualRange(0, 100, g().dance ?? [0, 100], (r) => set({ dance: r }));
    this.gEnergy = this.dualRange(1, 10, g().energy ?? [1, 10], (r) => set({ energy: r }));
    this.gBpm = this.dualRange(60, 200, g().bpm ?? [60, 200], (r) => set({ bpm: r }));
    this.gKeys = h('div.pl-gkeys');
    this.gSort = h('select.pl-sel', { title: tx('Order of the grid'), onchange: (e) => set({ sort: e.target.value }) },
      [['bpm', 'BPM'], ['energy', tx('Energy')], ['dance', tx('Danceability')], ['key', tx('Key')], ['title', tx('Title')]].map(([v, l]) => h('option', { value: v, selected: (g().sort ?? 'bpm') === v }, l)));
    this.gCount = h('span.pl-gcount');
    this.gGrid = h('div.pl-ggrid');
    const reset = () => {
      this.save({ grid: { sort: g().sort } });
      this.gDance.set([0, 100]); this.gEnergy.set([1, 10]); this.gBpm.set([60, 200]);
      this.renderGrid();
    };
    const f = (label, el, cls = '') => h(`div.pl-gf${cls}`, {}, h('span.pl-gl', {}, label), el);
    return h('div.pl-gridview', { hidden: true },
      h('div.pl-gfilters', {},
        f(tx('Danceability'), this.gDance.el), f(tx('Energy'), this.gEnergy.el), f('BPM', this.gBpm.el),
        f(tx('Keys'), this.gKeys, '.keys'),
        f(tx('Sort'), h('div.pl-gk', {}, this.gSort, h('button.dbtn.small', { title: tx('Every filter back to "all"'), onclick: reset }, tx('Reset'))))),
      h('div.pl-gactions', {}, this.gCount, h('span.spacer'),
        h('button.dbtn.small', { title: tx('Add every track shown to the plan'), onclick: () => this.add((this.gridShown ?? []).filter((id) => !this.plan.trackIds.includes(id))) }, tx('+ All to the plan')),
        h('button.dbtn.small', { title: tx('Put every track shown on the free board'), onclick: () => this.boardAdd(this.gridShown ?? []) }, tx('+ All on the board'))),
      this.gGrid);
  }

  renderGrid() {
    if (!this.gridView || this.gridView.hidden || !this.tracks) return;
    const g = this.cfg.grid ?? {};
    const keys = new Set(g.keys ?? []);
    const toggleKey = (k) => { const next = new Set(keys); if (next.has(k)) next.delete(k); else next.add(k); this.save({ grid: { ...g, keys: [...next] } }); this.renderGrid(); };
    const chip = (k) => h(`button.pl-gkey${keys.has(k) ? '.on' : ''}`, {
      title: tx('Click: only this key (several can be chosen)'), style: keys.has(k) ? { background: keyColor(k), borderColor: keyColor(k) } : { borderColor: keyColor(k) },
      onclick: () => toggleKey(k) }, displayKey(k, this.lib.settings.keyNotation));
    this.gKeys.replaceChildren(
      h('div.pl-gkrow', {}, ...Array.from({ length: 12 }, (_, i) => chip(`${i + 1}A`))),
      h('div.pl-gkrow', {}, ...Array.from({ length: 12 }, (_, i) => chip(`${i + 1}B`)),
        keys.size ? h('button.pl-gkey.all', { title: tx('Every key'), onclick: () => { this.save({ grid: { ...g, keys: [] } }); this.renderGrid(); } }, '✕') : ''));
    const bpm = g.bpm ?? [60, 200];
    const found = this.found;
    let list = gridFilter(this.tracks, { dance: g.dance ?? [0, 100], energy: g.energy ?? [1, 10], bpm: bpm[0] <= 60 && bpm[1] >= 200 ? [0, 999] : bpm, keys: [...keys] }, this.energy);
    if (found) list = list.filter((t) => found.has(t.id));
    const cam = (k) => { const m = /^(\d+)([AB])$/.exec(k ?? ''); return m ? Number(m[1]) * 2 + (m[2] === 'B' ? 1 : 0) : 99; };
    const by = {
      bpm: (t) => t.bpm || 999, energy: (t) => -(this.energy.get(t.id) ?? -1), dance: (t) => -(danceability(t) ?? -1), key: (t) => cam(t.key),
      title: (t) => (t.title ?? '').toLowerCase(),
    }[g.sort ?? 'bpm'];
    list = [...list].sort((x, y) => { const a = by(x); const b = by(y); return a < b ? -1 : a > b ? 1 : 0; });
    this.gridShown = list.map((t) => t.id);
    this.gCount.textContent = tx`${list.length} track(s) of ${this.tracks.length}`;
    const MAX = 400;
    this.gGrid.replaceChildren(...(list.length ? list.slice(0, MAX).map((t) => this.gridTile(t)) : [h('p.dim.pl-gnone', {}, tx('No track fits these filters.'))]),
      list.length > MAX ? h('p.dim.pl-gnone', {}, tx`${list.length - MAX} more: narrow the filters to see them`) : '');
  }

  gridTile(t) {
    const n = this.plan.trackIds.indexOf(t.id) + 1;
    return h(`div.pl-gtile${n ? '.in-plan' : ''}`, {
      draggable: true, dataset: { id: t.id },
      title: tx('Click: add to the plan · Drag: onto the board or into the plan · Right-click: more'),
      ondragstart: (e) => { e.dataTransfer.setData('application/x-rb-tracks', JSON.stringify([t.id])); e.dataTransfer.effectAllowed = 'copy'; },
      onclick: (e) => { if (!e.target.closest('button')) this.add([t.id]); },
      oncontextmenu: (e) => { e.preventDefault(); this.trackMenu(e, t.id); },
      onmouseenter: () => { if (this.cfg.hover) { clearTimeout(this.hoverTimer); this.hoverTimer = setTimeout(() => this.preview(t.id), 250); } },
      onmouseleave: () => { clearTimeout(this.hoverTimer); if (this.cfg.hover) this.stopPreview(); },
    },
    n ? h('span.pl-bnum', {}, String(n)) : '',
    t.artwork ? h('img.pl-gart', { src: mediaUrl(t.artwork), alt: '', loading: 'lazy', draggable: false }) : h('div.pl-gart.none', { style: { background: this.colorOf(t) } }, ((t.title || '?').trim()[0] ?? '?').toUpperCase()),
    h('button.pl-gplay', { title: tx('Listen'), onclick: () => this.preview(t.id) }, '▶'),
    h('div.pl-title', {}, t.title || '—'), h('div.pl-artist', {}, t.artist || ''),
    h('div.pl-chips', {}, this.chips(t).slice(0, 4)));
  }

  /** A playlist of the library, its tracks ready to drag onto the board or into the plan. */
  buildPlBox() {
    this.plSel = h('select.pl-sel', { title: tx('A playlist of your library: drag its tracks onto the board or into the plan'), onchange: (e) => { this.save({ sidePl: e.target.value }); this.renderPlBox(); } });
    this.plFind = h('input.pl-search', { type: 'search', placeholder: tx('Filter…'), spellcheck: false, oninput: () => this.renderPlBox() });
    this.plRows = h('div.pl-plrows');
    this.plBox = h('div.pl-plbox', {}, h('div.frow', {}, this.plSel, this.plFind), this.plRows);
    return this.plBox;
  }

  renderPlBox() {
    if (!this.plBox || this.plBox.hidden) return;
    const lists = this.lib.playlistList();
    const cur = lists.some((p) => p.id === this.cfg.sidePl) ? this.cfg.sidePl : 'collection';
    this.plSel.replaceChildren(h('option', { value: 'collection', selected: cur === 'collection' }, tx('Collection')),
      ...lists.map((p) => h('option', { value: p.id, selected: p.id === cur }, p.label)));
    const ids = cur === 'collection' ? this.lib.all().map((t) => t.id) : this.lib.findNode(cur)?.node.trackIds ?? [];
    const q = this.plFind.value.trim().toLowerCase();
    const tracks = ids.map((id) => this.lib.get(id)).filter((t) => t && (!q || `${t.title} ${t.artist ?? ''}`.toLowerCase().includes(q)));
    this.plRows.replaceChildren(...(tracks.length ? tracks.slice(0, 300).map((t) => this.card({ track: t, why: null })) : [h('p.dim', {}, tx('No track here.'))]),
      tracks.length > 300 ? h('p.dim', {}, tx`${tracks.length - 300} more: filter to find them`) : '');
  }

  applySide() {
    const c = this.cfg;
    this.el.classList.toggle('pl-side-off', !!c.sideOff);
    this.sideBtn.classList.toggle('on', !c.sideOff);
    if (c.sideOff) this.bar.prepend(this.tabs); else this.vsplit.after(this.tabs); // the plans stay at hand without the panel
    this.body.style.gridTemplateColumns = c.sideW && !c.sideOff ?`minmax(0, 1fr) ${c.sideW}px` : '';
    const hide = { stats: !!c.hideStats, curve: !!c.hideCurve, pl: !!c.hidePl, sugg: !!c.hideSugg };
    for (const [k, block] of Object.entries(this.blocks)) {
      block.hidden = hide[k]; this.splits[k].hidden = hide[k];
      const px = (c.sizes ?? {})[k];
      block.style.flex = px ? `0 0 ${px}px` : '';
    }
    if (!c.hidePl) this.renderPlBox();
    this.sideToggles.forEach((b) => b.classList.toggle('on', !c[b.dataset.k]));
    if (!c.hideCurve) this.drawCurve();
  }

  show(on) {
    this.el.hidden = !on;
    if (!on) { this.stopPreview(); return; }
    this.refresh();
  }

  /** Library changed: recompute positions (all = the tracks shown changed). */
  invalidate(all = true) {
    if (all) this.dirty = true;
    if (this.el.hidden) return;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => this.refresh(), 150);
  }

  refresh() {
    this.renderSources();
    this.renderTabs();
    if (this.dirty) this.compute();
    this.sizeCanvas();
    this.renderSide();
    this.applySide();
    this.applyView();
    this.draw();
  }

  // ---- free board ---------------------------------------------------------------------------------

  setView(v) { this.save({ view: v }); this.applyView(); }

  applyView() {
    const v = this.cfg.view;
    this.board.hidden = v !== 'board';
    this.gridView.hidden = v !== 'grid';
    this.mapOpts.hidden = v !== 'map'; // the map's own options only with the map
    this.el.classList.toggle('pl-on-board', v === 'board');
    this.viewBtns.forEach((b) => b.classList.toggle('on', b.dataset.view === v));
    if (v === 'board') this.renderBoard(); else if (v === 'grid') this.renderGrid(); else this.draw();
  }

  /** Tracks onto the board, from (x, y) in board pixels (a small cascade for several). */
  boardAdd(ids, x = null, y = null) {
    const board = { ...(this.plan.board ?? {}) };
    const fresh = ids.filter((id) => this.lib.get(id) && !board[id]);
    if (!fresh.length) { if (ids.length) toast(tx('Already on the board')); return; }
    const v = this.boardView;
    const sx = x ?? -v.ox / v.s + 60; const sy = y ?? -v.oy / v.s + 60;
    fresh.forEach((id, k) => { board[id] = [Math.round(sx + (k % 8) * 128), Math.round(sy + Math.floor(k / 8) * 150)]; });
    this.setPlan({ board });
    if (this.cfg.view !== 'board') { this.setView('board'); toast(tx`${fresh.length} track(s) on the free board`, 2500); }
  }

  boardRemove(id) {
    const board = { ...(this.plan.board ?? {}) };
    delete board[id];
    this.setPlan({ board, links: prunePairLinks(this.plan.links, (x) => !!board[x]) });
  }

  renderBoard() {
    if (this.boardDrag) { this.boardPending = true; return; } // never rebuilt under the mouse
    const board = this.plan.board ?? {};
    const inPlan = this.plan.trackIds;
    const cards = Object.entries(board).map(([id, [x, y]]) => {
      const t = this.lib.get(id);
      if (!t) return null;
      const n = inPlan.indexOf(id) + 1;
      return h(`div.pl-bcard${n ? '.in-plan' : ''}`, { dataset: { id }, style: { left: `${x}px`, top: `${y}px` } },
        n ? h('span.pl-bnum', { title: tx('Its place in the plan') }, String(n)) : '',
        t.artwork ? h('img.pl-bart', { src: mediaUrl(t.artwork), alt: '', draggable: false }) : h('div.pl-bart.none', { style: { background: this.colorOf(t) } }, ((t.title || '?').trim()[0] ?? '?').toUpperCase()),
        h('div.pl-title', {}, t.title || '—'), h('div.pl-artist', {}, t.artist || ''),
        h('div.pl-chips', {}, this.chips(t).slice(0, 3)),
        h('span.pl-bhandle', { title: tx('Drag onto another track to link them (then add a comment)') }));
    }).filter(Boolean);
    this.boardSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.boardSvg.setAttribute('class', 'pl-blines');
    this.boardSvg.setAttribute('width', 1); this.boardSvg.setAttribute('height', 1); // overflow: visible draws every line
    this.boardLabels = h('div.pl-blabels');
    this.boardIn.replaceChildren(this.boardSvg, this.boardLabels, ...(cards.length ? cards : [h('div.pl-board-empty', { style: { left: `${-this.boardView.ox / this.boardView.s + 40}px`, top: `${-this.boardView.oy / this.boardView.s + 60}px` } },
      h('b', {}, tx('Your free board is empty')),
      h('p', {}, tx('Drag tracks here from the suggestions or the plan, or right-click a track on the map ▸ Put on the board. Then place them where you like: nothing is sorted here.')))]));
    this.placeBoard();
    this.drawBoardLinks();
  }

  placeBoard() {
    const v = this.boardView;
    this.boardIn.style.transform = `translate(${v.ox}px, ${v.oy}px) scale(${v.s})`;
    // the dotted background moves and scales with the board: it looks endless
    this.board.style.backgroundPosition = `${v.ox}px ${v.oy}px`;
    this.board.style.backgroundSize = `${24 * v.s}px ${24 * v.s}px`;
    if (this.boardZoomLabel) this.boardZoomLabel.textContent = `${Math.round(v.s * 100)} %`;
  }

  /** Board zoom, around a point of the window (default: its centre). */
  zoomBoard(s, at = null) {
    const v = this.boardView;
    const r = this.board.getBoundingClientRect();
    const px = at?.x ?? r.width / 2; const py = at?.y ?? r.height / 2;
    const next = Math.max(0.1, Math.min(2, s));
    v.ox = px - (px - v.ox) * (next / v.s); v.oy = py - (py - v.oy) * (next / v.s);
    v.s = next;
    this.placeBoard();
  }

  /** Every card in view. */
  fitBoard() {
    const pts = Object.values(this.plan.board ?? {});
    const r = this.board.getBoundingClientRect();
    if (!pts.length || !r.width) { this.boardView.ox = 0; this.boardView.oy = 0; this.zoomBoard(1, { x: 0, y: 0 }); return; }
    const x0 = Math.min(...pts.map((q) => q[0])) - 30; const y0 = Math.min(...pts.map((q) => q[1])) - 50;
    const x1 = Math.max(...pts.map((q) => q[0])) + 150; const y1 = Math.max(...pts.map((q) => q[1])) + 190;
    const v = this.boardView;
    v.s = Math.max(0.1, Math.min(1, r.width / (x1 - x0), r.height / (y1 - y0)));
    v.ox = -x0 * v.s; v.oy = -y0 * v.s;
    this.placeBoard();
  }

  boardCard(id) { return this.boardIn.querySelector(`.pl-bcard[data-id="${CSS.escape(id)}"]`); }

  /** Centre of a card, in board pixels. */
  cardCentre(card) {
    return { x: parseFloat(card.style.left) + card.offsetWidth / 2, y: parseFloat(card.style.top) + card.offsetHeight / 2 };
  }

  /** The links between cards: a line, and half-way the transition rating and the comment. */
  drawBoardLinks(temp = null) {
    if (!this.boardSvg) return;
    const ns = 'http://www.w3.org/2000/svg';
    const line = (a, b, cls) => {
      const l = document.createElementNS(ns, 'line');
      l.setAttribute('x1', a.x); l.setAttribute('y1', a.y); l.setAttribute('x2', b.x); l.setAttribute('y2', b.y);
      l.setAttribute('class', cls);
      return l;
    };
    const lines = []; const labels = [];
    for (const l of this.plan.links ?? []) {
      const ca = this.boardCard(l.a); const cb = this.boardCard(l.b);
      const ta = this.lib.get(l.a); const tb = this.lib.get(l.b);
      if (!ca || !cb || !ta || !tb) continue;
      const a = this.cardCentre(ca); const b = this.cardCentre(cb);
      lines.push(line(a, b, 'pl-bline'));
      labels.push(h('div.pl-blink', {
        dataset: { a: l.a, b: l.b }, style: { left: `${(a.x + b.x) / 2}px`, top: `${(a.y + b.y) / 2}px` },
        title: tx('Click: comment · Right-click: more'),
      }, this.transBadge(transition(ta, tb, this.energy ?? new Map())),
      l.note ? h('span.pl-bnote', {}, l.note) : h('span.pl-bnote.empty', {}, tx('+ comment')),
      h('button.pl-blink-btn.chain', { title: tx('Put this whole chain of linked tracks in the plan, in order') }, '⤵'),
      h('button.pl-blink-btn.del', { title: tx('Remove this link') }, '✕')));
    }
    if (temp) lines.push(line(temp.a, temp.b, 'pl-bline temp'));
    this.boardSvg.replaceChildren(...lines);
    this.boardLabels.replaceChildren(...labels);
  }

  saveLinks(links) { this.setPlan({ links }); }

  async editLinkNote(a, b) {
    const l = (this.plan.links ?? []).find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
    if (!l) return;
    const ta = this.lib.get(a); const tb = this.lib.get(b);
    const area = h('textarea.text.pl-note-edit', { rows: 4, spellcheck: true, placeholder: tx('How you go from one to the other: the moment, the effect, the EQ…') }, l.note ?? '');
    setTimeout(() => area.focus());
    const r = await modal(tx`${ta?.title ?? '?'} → ${tb?.title ?? '?'}`, area, [{ label: tx('Save'), primary: true, value: () => ({ note: area.value.trim() }) }, { label: tx('Cancel'), value: null }]);
    if (r) this.saveLinks(setPairNote(this.plan.links, a, b, r.note));
  }

  /** The chain of linked tracks around this one: added to the plan in order (or as a new plan). */
  chainToPlan(id, { newPlan = false } = {}) {
    const ids = linkChain(this.plan.links, id).filter((x) => this.lib.get(x));
    if (newPlan) {
      // the new plan keeps these cards where they are on the board, and their links
      const keep = new Set(ids);
      const board = Object.fromEntries(Object.entries(this.plan.board ?? {}).filter(([k]) => keep.has(k)));
      const links = (this.plan.links ?? []).filter((l) => keep.has(l.a) && keep.has(l.b));
      this.addPlan(tx`Chain from ${this.lib.get(ids[0])?.title ?? '?'}`, ids, this.plan.curve);
      this.setPlan({ board, links });
      toast(tx`New plan with ${ids.length} track(s)`);
      return ids;
    }
    const fresh = ids.filter((x) => !this.plan.trackIds.includes(x));
    if (!fresh.length) { toast(tx('This chain is already in the plan')); return null; }
    this.add(fresh);
    toast(tx`${fresh.length} track(s) of the chain added to the plan`);
    return fresh;
  }

  linkMenu(e, a, b) {
    contextMenu(e.clientX, e.clientY, [
      { label: tx('Edit the comment…'), action: () => this.editLinkNote(a, b) },
      { label: tx('Put the whole chain in the plan'), action: () => this.chainToPlan(a) },
      { label: tx('Make a new plan from the chain'), action: () => this.chainToPlan(a, { newPlan: true }) },
      { label: tx('Add both to the plan, in this order'), action: () => this.add([a, b]) },
      '-',
      { label: tx('Remove the link'), action: () => this.saveLinks(removePairLink(this.plan.links, a, b)) },
    ]);
  }

  installBoard() {
    this.boardView = { ox: 0, oy: 0, s: 1 };
    let drag = null;
    const toBoard = (e) => { const r = this.board.getBoundingClientRect(); const v = this.boardView; return { x: (e.clientX - r.left - v.ox) / v.s, y: (e.clientY - r.top - v.oy) / v.s }; };
    this.board.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = this.board.getBoundingClientRect();
      this.zoomBoard(this.boardView.s * Math.exp(-e.deltaY * 0.0015), { x: e.clientX - r.left, y: e.clientY - r.top });
    }, { passive: false });
    // the browser's own drag (of the cover or the text) would steal the mouse: never on the board
    this.board.addEventListener('dragstart', (e) => { if (e.target.closest?.('.pl-bcard, .pl-blink')) e.preventDefault(); });
    this.board.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.pl-board-bar, .pl-blink')) return;
      e.preventDefault();
      const card = e.target.closest('.pl-bcard');
      try { this.board.setPointerCapture(e.pointerId); } catch { /* a pointer the browser does not know */ }
      if (card && e.target.closest('.pl-bhandle')) {
        drag = { link: true, id: card.dataset.id, from: this.cardCentre(card) };
      } else if (card) {
        drag = { card, id: card.dataset.id, x0: e.clientX, y0: e.clientY, left: parseFloat(card.style.left), top: parseFloat(card.style.top), moved: false };
        card.classList.add('dragging');
      } else drag = { pan: true, x0: e.clientX, y0: e.clientY, ox: this.boardView.ox, oy: this.boardView.oy };
      this.boardDrag = true;
    });
    this.board.addEventListener('pointermove', (e) => {
      if (!drag) return;
      if (drag.link) { this.drawBoardLinks({ a: drag.from, b: toBoard(e) }); return; }
      const dx = e.clientX - drag.x0; const dy = e.clientY - drag.y0;
      if (drag.pan) {
        this.boardView.ox = drag.ox + dx; this.boardView.oy = drag.oy + dy;
        this.placeBoard();
        return;
      }
      if (!drag.card.isConnected) drag.card = this.boardCard(drag.id) ?? drag.card;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      const sc = this.boardView.s;
      drag.card.style.left = `${Math.round(drag.left + dx / sc)}px`;
      drag.card.style.top = `${Math.round(drag.top + dy / sc)}px`;
      this.drawBoardLinks();
    });
    const end = (e) => {
      const d = drag; drag = null; this.boardDrag = false;
      if (d?.link) {
        const over = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.pl-bcard');
        const to = over?.dataset.id;
        if (to && to !== d.id && e.type === 'pointerup') {
          const before = (this.plan.links ?? []).length;
          this.saveLinks(addPairLink(this.plan.links, d.id, to));
          if ((this.plan.links ?? []).length > before) this.editLinkNote(d.id, to);
        } else this.drawBoardLinks();
      } else if (d?.card) {
        d.card.classList.remove('dragging');
        if (d.moved) {
          const board = { ...(this.plan.board ?? {}), [d.id]: [Math.round(parseFloat(d.card.style.left)), Math.round(parseFloat(d.card.style.top))] };
          this.save({ plans: this.cfg.plans.map((p) => (p.id === this.plan.id ? { ...p, board } : p)) });
        }
      }
      if (this.boardPending) { this.boardPending = false; this.renderBoard(); }
    };
    this.board.addEventListener('pointerup', end);
    this.board.addEventListener('pointercancel', end);
    this.board.addEventListener('click', (e) => {
      const l = e.target.closest('.pl-blink');
      if (!l) return;
      if (e.target.closest('.pl-blink-btn.del')) this.saveLinks(removePairLink(this.plan.links, l.dataset.a, l.dataset.b));
      else if (e.target.closest('.pl-blink-btn.chain')) this.chainToPlan(l.dataset.a);
      else this.editLinkNote(l.dataset.a, l.dataset.b);
    });
    this.board.addEventListener('dblclick', (e) => { const c = e.target.closest('.pl-bcard'); if (c) this.add([c.dataset.id]); });
    this.board.addEventListener('contextmenu', (e) => {
      const l = e.target.closest('.pl-blink');
      if (l) { e.preventDefault(); this.linkMenu(e, l.dataset.a, l.dataset.b); return; }
      const c = e.target.closest('.pl-bcard');
      if (!c) return;
      e.preventDefault();
      this.trackMenu(e, c.dataset.id);
    });
    this.board.addEventListener('mouseover', (e) => {
      const c = e.target.closest('.pl-bcard');
      if (!c || c.dataset.id === this.boardHover || drag) return;
      this.boardHover = c.dataset.id;
      if (this.cfg.hover) { clearTimeout(this.hoverTimer); this.hoverTimer = setTimeout(() => this.preview(c.dataset.id), 250); }
    });
    this.board.addEventListener('mouseleave', () => { this.boardHover = null; clearTimeout(this.hoverTimer); if (this.cfg.hover) this.stopPreview(); });
    this.board.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('application/x-rb-tracks')) { e.preventDefault(); this.board.classList.add('drop'); } });
    this.board.addEventListener('dragleave', (e) => { if (!this.board.contains(e.relatedTarget)) this.board.classList.remove('drop'); });
    this.board.addEventListener('drop', (e) => {
      e.preventDefault();
      this.board.classList.remove('drop');
      const ids = JSON.parse(e.dataTransfer.getData('application/x-rb-tracks') || '[]');
      const at = toBoard(e);
      this.boardAdd(ids, at.x - 50, at.y - 40);
    });
  }

  renderSources() {
    const lists = this.lib.playlistList();
    const src = this.cfg.source;
    this.sourceSel.replaceChildren(h('option', { value: 'collection' }, tx('Whole collection')),
      ...lists.map((p) => h('option', { value: p.id }, p.label)));
    const ok = src === 'collection' || lists.some((p) => p.id === src);
    this.sourceSel.value = ok ? src : 'collection';
    if (!ok) { this.save({ source: 'collection' }); this.dirty = true; } // the list shown was deleted
  }

  renderTabs() {
    const c = this.cfg; const cur = this.plan;
    this.tabs.replaceChildren(...c.plans.map((p) => h(`button.pl-tab${p.id === cur.id ? '.on' : ''}`, {
      title: tx('Double-click: rename · Right-click: more'),
      onclick: () => { this.save({ current: p.id }); this.dirty = true; this.refresh(); },
      ondblclick: () => this.renamePlan(p.id),
      oncontextmenu: (e) => { e.preventDefault(); contextMenu(e.clientX, e.clientY, [
        { label: tx('Rename…'), action: () => this.renamePlan(p.id) },
        { label: tx('Duplicate'), action: () => this.addPlan(`${p.name} 2`, [...p.trackIds], p.curve) },
        '-',
        { label: tx('Delete this plan'), action: () => this.deletePlan(p.id) },
      ]); },
    }, p.name, h('small', {}, String(p.trackIds.length)))),
    h('button.pl-tab.pl-new', { title: tx('New plan'), onclick: () => this.addPlan(tx('New set')) }, '+'));
  }

  addPlan(name, trackIds = [], curve = 'peak') {
    const p = { id: newId(), name, trackIds, curve };
    this.save({ plans: [...this.cfg.plans, p], current: p.id });
    this.dirty = true;
    this.refresh();
  }

  async renamePlan(id) {
    const p = this.cfg.plans.find((x) => x.id === id);
    const name = p && await promptText(tx('Name of the plan'), p.name);
    if (!name) return;
    this.save({ plans: this.cfg.plans.map((x) => (x.id === id ? { ...x, name } : x)) });
    this.refresh();
  }

  async deletePlan(id) {
    const p = this.cfg.plans.find((x) => x.id === id);
    if (!p || (p.trackIds.length && !await confirmDialog(tx('Delete this plan'), tx`"${p.name}" and its ${p.trackIds.length} tracks will be removed from the PLANNER (the tracks stay in the library).`))) return;
    const plans = this.cfg.plans.filter((x) => x.id !== id);
    this.save({ plans, current: plans[0]?.id ?? null });
    this.dirty = true;
    this.refresh();
  }

  async clearPlan() {
    const n = this.plan.trackIds.length;
    if (!n || !await confirmDialog(tx('Clear'), tx`Remove the ${n} tracks from this plan?`)) return;
    this.setPlan({ trackIds: [] });
    this.renderTabs();
  }

  // ---- data --------------------------------------------------------------------------------------

  compute() {
    // tracks removed from the library leave every plan
    const c = this.cfg;
    if (c.plans.some((p) => p.trackIds.some((id) => !this.lib.get(id)))) {
      this.save({ plans: c.plans.map((p) => ({ ...p, trackIds: p.trackIds.filter((id) => this.lib.get(id)) })) });
    }
    const all = this.lib.all();
    this.energy = energyScale(all);
    const src = this.cfg.source;
    this.tracks = src === 'collection' ? all : this.lib.rowsFor(src).map((r) => r.track);
    // a plan's tracks always show, even from outside the list
    const ids = new Set(this.tracks.map((t) => t.id));
    for (const t of this.planTracks()) if (!ids.has(t.id)) { this.tracks.push(t); ids.add(t.id); }
    this.pos = mapPositions(this.tracks, this.cfg.mapMode, this.energy);
    this.colors = new Map(); // keyed by track object: an edited track gets a new one
    this.byId = new Map(this.tracks.map((t) => [t.id, t]));
    this.found = this.matches();
    const off = this.tracks.length - this.pos.size;
    this.missing.hidden = off === 0;
    this.missing.textContent = this.cfg.mapMode === 'key'
      ? tx`${off} tracks without a key are not on the map`
      : tx`${off} tracks are not analysed yet: analyse them to place them on the map`;
    this.dirty = false;
  }

  /** Tracks matching the search box (null: no search). */
  matches() {
    const q = this.search.value.trim().toLowerCase();
    if (!q) return null;
    const words = q.split(/\s+/);
    const ok = new Set();
    for (const t of this.tracks) {
      const s = `${t.title ?? ''} ${t.artist ?? ''} ${t.genre ?? ''} ${t.label ?? ''} ${t.key ?? ''}`.toLowerCase();
      if (words.every((w) => s.includes(w))) ok.add(t.id);
    }
    return ok;
  }

  /** Point colour, cached per track (draw() resets the cache when the colouring changes). */
  colorOf(t) {
    const by = this.colorKey ?? this.cfg.colorBy;
    let c = this.colors.get(t);
    if (!c) { c = this.pickColor(t, by); this.colors.set(t, c); }
    return c;
  }

  pickColor(t, by) {
    if (by === 'energy') return energyColor(this.energy.get(t.id));
    if (by === 'genre') return genreColor(genresOf(t)[0], this.lib.settings.genreColors);
    if (by === 'dance') return danceColor(danceability(t));
    return keyColor(t.key);
  }

  // ---- map ---------------------------------------------------------------------------------------

  sizeCanvas() {
    const r = this.canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.W = Math.max(50, r.width); this.H = Math.max(50, r.height);
    this.canvas.width = Math.round(this.W * dpr); this.canvas.height = Math.round(this.H * dpr);
    this.dpr = dpr;
  }

  /** Map zoom around the centre of the window. */
  zoomMap(k) {
    const next = Math.max(0.2, Math.min(40, this.view.scale * k));
    const f = this.frame();
    const p = { x: this.W / 2, y: this.H / 2 };
    const r = next / this.view.scale;
    this.view.ox = p.x - f.bx - (p.x - f.bx - this.view.ox) * r;
    this.view.oy = p.y - f.by - (p.y - f.by - this.view.oy) * r;
    this.view.scale = next;
    this.draw();
  }

  resetView() { this.view = { scale: 1, ox: 0, oy: 0 }; this.draw(); }

  /** Area of the map in the canvas: the key wheel stays round, the other maps fill the space. */
  frame() {
    if (this.cfg.mapMode !== 'key') return { bx: 0, by: 0, sx: this.W, sy: this.H - 18 };
    const s = Math.min(this.W, this.H - 18);
    return { bx: (this.W - s) / 2, by: (this.H - 18 - s) / 2, sx: s, sy: s };
  }

  /** Map coordinates (0..1) -> canvas pixels. */
  toScreen(p) {
    const f = this.frame();
    return { x: f.bx + p.x * f.sx * this.view.scale + this.view.ox, y: f.by + p.y * f.sy * this.view.scale + this.view.oy };
  }

  toMap(x, y) {
    const f = this.frame();
    return { x: (x - f.bx - this.view.ox) / (f.sx * this.view.scale), y: (y - f.by - this.view.oy) / (f.sy * this.view.scale) };
  }

  pick(x, y, radius = 9) {
    if (this.cardS) {
      // cards: the one drawn on top (lowest on screen) wins
      let hit = null; let hy = -Infinity;
      for (const [id, p] of this.pos ?? []) {
        const q = this.toScreen(p);
        const c = this.cardS;
        if (Math.abs(x - q.x) <= c / 2 + 6 && y >= q.y - c / 2 - 5 && y <= q.y + c / 2 + 40 && q.y > hy) { hit = id; hy = q.y; }
      }
      return hit;
    }
    let best = null; let bd = radius * radius;
    for (const [id, p] of this.pos ?? []) {
      const q = this.toScreen(p);
      const d = (q.x - x) ** 2 + (q.y - y) ** 2;
      if (d < bd) { bd = d; best = id; }
    }
    return best;
  }

  installMap() {
    const c = this.canvas;
    let drag = null;
    const local = (e) => { const r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const p = local(e);
      c.setPointerCapture(e.pointerId);
      drag = { start: p, last: p, zone: e.shiftKey, moved: false };
    });
    c.addEventListener('pointermove', (e) => {
      const p = local(e);
      if (drag) {
        if (Math.hypot(p.x - drag.start.x, p.y - drag.start.y) > 4) drag.moved = true;
        if (drag.zone) { this.rubber = { a: drag.start, b: p }; this.draw(); } else if (drag.moved) {
          this.view.ox += p.x - drag.last.x; this.view.oy += p.y - drag.last.y; this.draw();
        }
        drag.last = p;
        return;
      }
      this.hover(this.pick(p.x, p.y), p);
    });
    c.addEventListener('pointerup', (e) => {
      if (!drag) return;
      const p = local(e);
      if (drag.zone && drag.moved) {
        const a = this.toMap(drag.start.x, drag.start.y); const b = this.toMap(p.x, p.y);
        this.setZone(inZone(this.pos, a.x, a.y, b.x, b.y));
      } else if (!drag.moved) {
        const id = this.pick(p.x, p.y);
        if (id) this.add([id]);
      }
      this.rubber = null;
      drag = null;
      this.draw();
    });
    c.addEventListener('pointerleave', () => { if (!drag) this.hover(null); });
    c.addEventListener('dblclick', () => this.resetView());
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const p = local(e);
      const zoom = Math.exp(-e.deltaY * 0.0015);
      const next = Math.max(0.2, Math.min(40, this.view.scale * zoom));
      const k = next / this.view.scale;
      const f = this.frame();
      this.view.ox = p.x - f.bx - (p.x - f.bx - this.view.ox) * k;
      this.view.oy = p.y - f.by - (p.y - f.by - this.view.oy) * k;
      this.view.scale = next;
      this.draw();
    }, { passive: false });
    c.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const p = local(e);
      const id = this.pick(p.x, p.y);
      if (id) this.trackMenu(e, id);
    });
  }

  hover(id, p) {
    if (id === this.hoverId) { if (id && p) this.placeTip(p); return; }
    this.hoverId = id;
    clearTimeout(this.hoverTimer);
    if (!id) { this.tip.hidden = true; if (this.cfg.hover) this.stopPreview(); this.draw(); return; }
    const t = this.byId.get(id);
    const e = this.energy.get(id);
    const last = this.planTracks().at(-1);
    const tr = last && last.id !== id ? transition(last, t, this.energy) : null;
    this.tip.replaceChildren(
      h('b', {}, t.title || '—'), h('div.dim', {}, t.artist || ''),
      h('div.pl-chips', {}, this.chips(t)),
      tr ? h('div.pl-tipnext', {}, tx('After the last track of the plan:'), ' ', this.transBadge(tr)) : '');
    this.tip.hidden = false;
    if (p) this.placeTip(p);
    if (this.cfg.hover) this.hoverTimer = setTimeout(() => this.preview(id), 250);
    this.draw();
  }

  placeTip(p) {
    const w = this.tip.offsetWidth || 200;
    this.tip.style.left = `${Math.min(p.x + 14, this.W - w - 6)}px`;
    this.tip.style.top = `${Math.max(4, p.y - 10)}px`;
  }

  draw() {
    if (this.el.hidden || !this.pos) return;
    const ctx = this.canvas.getContext('2d');
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    this.drawGuides(ctx);
    const plan = this.plan.trackIds;
    const inPlan = new Set(plan);
    const found = this.found ?? null;
    const by = this.cfg.colorBy;
    if (this.colorKey !== by) { this.colorKey = by; this.colors = new Map(); }
    const zone = new Set(this.zone ?? []);
    const sugg = new Set((this.suggestions ?? []).slice(0, 9).map((s) => s.track.id));
    const r = Math.max(2.2, Math.min(6, 2.6 * Math.sqrt(this.view.scale)));
    const alphaOf = (id) => (found && !found.has(id) ? 0.12 : zone.size && !zone.has(id) ? 0.35 : 1);
    // zoomed in: the tracks on screen as cards (cover, title, artist, BPM, key, energy)
    this.cardS = 0;
    let s = Math.round(Math.min(76, 8 * this.view.scale));
    const onScreen = [];
    for (const [id, p] of this.pos) {
      const q = this.toScreen(p);
      if (q.x < -40 || q.y < -40 || q.x > this.W + 40 || q.y > this.H + 40) continue;
      onScreen.push([id, q]);
    }
    if (onScreen.length <= 40) s = Math.max(s, 44); // few tracks on screen: cards at once
    if (s >= 26) {
      if (onScreen.length <= 400) {
        this.cardS = s;
        onScreen.sort((a, b) => a[1].y - b[1].y);
        const planPts = [];
        for (const [id, q] of onScreen) {
          const i = plan.indexOf(id);
          if (i >= 0) { planPts.push([id, q, i]); continue; }
          this.drawCard(ctx, this.byId.get(id), q, s, { alpha: alphaOf(id), sugg: sugg.has(id) });
        }
        // the plan's path, then its cards on top, numbered
        const pts = plan.map((id) => this.pos.get(id)).map((p) => (p ? this.toScreen(p) : null));
        ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.lineWidth = 2;
        ctx.beginPath();
        let open = false;
        for (const q of pts) { if (!q) { open = false; continue; } if (open) ctx.lineTo(q.x, q.y); else { ctx.moveTo(q.x, q.y); open = true; } }
        ctx.stroke();
        for (const [id, q, i] of planPts) this.drawCard(ctx, this.lib.get(id), q, s, { alpha: 1, num: i + 1 });
        if (this.hoverId) {
          const hq = onScreen.find(([id]) => id === this.hoverId)?.[1];
          if (hq) this.drawCard(ctx, this.byId.get(this.hoverId) ?? this.lib.get(this.hoverId), hq, s, { alpha: 1, hover: true, num: plan.indexOf(this.hoverId) + 1 || 0 });
        }
        this.drawRubber(ctx);
        this.renderLegend();
        return;
      }
    }
    // all points, dimmed when a search leaves them out
    for (const [id, p] of this.pos) {
      if (inPlan.has(id)) continue;
      const q = this.toScreen(p);
      if (q.x < -10 || q.y < -10 || q.x > this.W + 10 || q.y > this.H + 10) continue;
      const t = this.byId.get(id);
      ctx.globalAlpha = Math.min(0.9, alphaOf(id));
      ctx.fillStyle = this.colorOf(t);
      ctx.beginPath(); ctx.arc(q.x, q.y, r, 0, Math.PI * 2); ctx.fill();
      if (sugg.has(id)) { ctx.globalAlpha = 1; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.2; ctx.setLineDash([2, 2]); ctx.beginPath(); ctx.arc(q.x, q.y, r + 3.5, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]); }
    }
    ctx.globalAlpha = 1;
    // the plan: its path through the map, numbered
    const pts = plan.map((id) => this.pos.get(id)).map((p) => (p ? this.toScreen(p) : null));
    ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 1.5;
    ctx.beginPath();
    let open = false;
    for (const q of pts) { if (!q) { open = false; continue; } if (open) ctx.lineTo(q.x, q.y); else { ctx.moveTo(q.x, q.y); open = true; } }
    ctx.stroke();
    ctx.font = '600 9px Unbounded, "Segoe UI", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    pts.forEach((q, i) => {
      if (!q) return;
      const t = this.lib.get(plan[i]);
      ctx.fillStyle = t ? this.colorOf(t) : '#888';
      ctx.beginPath(); ctx.arc(q.x, q.y, 8, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = '#000'; ctx.fillText(String(i + 1), q.x, q.y + 0.5);
    });
    if (this.hoverId && this.pos.has(this.hoverId)) {
      const q = this.toScreen(this.pos.get(this.hoverId));
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(q.x, q.y, r + 5, 0, Math.PI * 2); ctx.stroke();
    }
    this.drawRubber(ctx);
    this.renderLegend();
  }

  drawRubber(ctx) {
    if (!this.rubber) return;
    const { a, b } = this.rubber;
    ctx.fillStyle = 'rgba(61,141,255,.12)'; ctx.strokeStyle = 'rgba(61,141,255,.9)'; ctx.lineWidth = 1;
    ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y); ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
  }

  /** A track's cover as an image, loaded once (the map is drawn again when it arrives). */
  cover(t) {
    if (!t?.artwork) return null;
    this.imgs ??= new Map();
    let img = this.imgs.get(t.artwork);
    if (!img) {
      img = new Image();
      img.onload = () => { cancelAnimationFrame(this.imgRaf); this.imgRaf = requestAnimationFrame(() => this.draw()); };
      img.src = mediaUrl(t.artwork);
      this.imgs.set(t.artwork, img);
      if (this.imgs.size > 3000) this.imgs.delete(this.imgs.keys().next().value);
    }
    return img.complete && img.naturalWidth ? img : null;
  }

  /** One track as a card centred on its point: cover (or its key colour), title, artist, BPM · key · energy. */
  drawCard(ctx, t, q, s, { alpha = 1, num = 0, sugg = false, hover = false } = {}) {
    if (!t) return;
    const w = s + 22; const x0 = q.x - w / 2; const y0 = q.y - s / 2 - 5;
    const hgt = s + 48;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = hover ? '#2b2b31' : '#1b1b1f';
    ctx.beginPath(); ctx.roundRect(x0, y0, w, hgt, 6); ctx.fill();
    ctx.lineWidth = num || hover ? 2 : 1;
    ctx.strokeStyle = num ? '#ffffff' : sugg ? 'rgba(255,255,255,.8)' : 'rgba(255,255,255,.08)';
    if (sugg && !num) ctx.setLineDash([3, 3]);
    ctx.stroke(); ctx.setLineDash([]);
    const ix = q.x - s / 2; const iy = q.y - s / 2;
    const img = this.cover(t);
    ctx.save();
    ctx.beginPath(); ctx.roundRect(ix, iy, s, s, 4); ctx.clip();
    if (img) ctx.drawImage(img, ix, iy, s, s);
    else {
      ctx.fillStyle = this.colorOf(t); ctx.fillRect(ix, iy, s, s);
      ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.font = `700 ${Math.round(s * 0.36)}px Unbounded, "Segoe UI", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(((t.title || '?').trim()[0] ?? '?').toUpperCase(), q.x, q.y + 1);
    }
    ctx.restore();
    const fit = (text, max) => {
      let str = String(text ?? '');
      if (ctx.measureText(str).width <= max) return str;
      while (str.length > 1 && ctx.measureText(`${str}…`).width > max) str = str.slice(0, -1);
      return `${str}…`;
    };
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#f0f0f2'; ctx.font = '600 10px Unbounded, "Segoe UI", sans-serif';
    ctx.fillText(fit(t.title || '—', w - 6), q.x, iy + s + 13);
    ctx.fillStyle = '#9a9aa0'; ctx.font = '9px Unbounded, "Segoe UI", sans-serif';
    ctx.fillText(fit(t.artist || '', w - 6), q.x, iy + s + 24);
    // BPM · key (coloured) · energy
    const e = this.energy?.get(t.id);
    const parts = [t.bpm > 0 ? String(Math.round(t.bpm)) : '', t.key ? displayKey(t.key, this.lib.settings.keyNotation) : '', e != null ? `E${e}` : ''].filter(Boolean);
    ctx.font = '700 9px Unbounded, "Segoe UI", sans-serif';
    const widths = parts.map((x) => ctx.measureText(x).width + 6);
    let x = q.x - (widths.reduce((a, b) => a + b, 0) + 2 * (parts.length - 1)) / 2;
    parts.forEach((txt, k) => {
      const isKey = t.key && txt === displayKey(t.key, this.lib.settings.keyNotation) && k === (t.bpm > 0 ? 1 : 0);
      const isEn = txt === `E${e}`;
      ctx.fillStyle = isKey ? keyColor(t.key) : isEn ? energyColor(e) : '#33333a';
      ctx.beginPath(); ctx.roundRect(x, iy + s + 29, widths[k], 12, 2); ctx.fill();
      ctx.fillStyle = isKey || isEn ? '#111' : '#ddd';
      ctx.fillText(txt, x + widths[k] / 2, iy + s + 38.5);
      x += widths[k] + 2;
    });
    if (num) {
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(x0 + 2, y0 + 2, 9, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#000'; ctx.font = '700 10px Unbounded, "Segoe UI", sans-serif'; ctx.textBaseline = 'middle';
      ctx.fillText(String(num), x0 + 2, y0 + 2.5);
    }
    ctx.globalAlpha = 1;
  }

  /** Axes or wheel behind the points. */
  drawGuides(ctx) {
    const mode = this.cfg.mapMode;
    ctx.strokeStyle = 'rgba(255,255,255,.07)'; ctx.fillStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 1;
    ctx.font = '10px Unbounded, "Segoe UI", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (mode === 'key') {
      const c = this.toScreen({ x: 0.5, y: 0.5 });
      const rx = (this.toScreen({ x: 1, y: 0.5 }).x - c.x) / 0.5; // pixels for the whole map width
      const ry = rx;
      for (const rad of [0.13, 0.28, 0.45]) { ctx.beginPath(); ctx.ellipse(c.x, c.y, rad * rx, rad * ry, 0, 0, Math.PI * 2); ctx.stroke(); }
      for (let n = 1; n <= 12; n++) {
        const a = ((n - 1) / 12) * Math.PI * 2 - Math.PI / 2;
        ctx.beginPath(); ctx.moveTo(c.x + 0.08 * rx * Math.cos(a), c.y + 0.08 * ry * Math.sin(a)); ctx.lineTo(c.x + 0.45 * rx * Math.cos(a), c.y + 0.45 * ry * Math.sin(a)); ctx.stroke();
        const k = this.lib.settings.keyNotation;
        ctx.fillText(displayKey(`${n}B`, k), c.x + 0.48 * rx * Math.cos(a), c.y + 0.48 * ry * Math.sin(a));
        ctx.fillText(displayKey(`${n}A`, k), c.x + 0.1 * rx * Math.cos(a + 0.26), c.y + 0.1 * ry * Math.sin(a + 0.26));
      }
    } else if (mode === 'tempo') {
      const ts = this.tracks.filter((t) => this.pos.has(t.id));
      if (!ts.length) return;
      const lo = Math.min(...ts.map((t) => t.bpm)); const hi = Math.max(...ts.map((t) => t.bpm));
      const span = Math.max(4, hi - lo);
      const step = span > 60 ? 10 : span > 20 ? 5 : 2;
      for (let b = Math.ceil(lo / step) * step; b <= hi; b += step) {
        const q = this.toScreen({ x: 0.04 + 0.92 * ((b - lo) / span), y: 0 });
        ctx.beginPath(); ctx.moveTo(q.x, 0); ctx.lineTo(q.x, this.H); ctx.stroke();
        ctx.fillText(String(b), q.x, this.H - 26);
      }
      ctx.textAlign = 'left';
      for (let e = 1; e <= 10; e += 3) { const q = this.toScreen({ x: 0, y: 0.96 - 0.92 * ((e - 1) / 9) }); ctx.fillText(tx`Energy ${e}`, 6, q.y); }
    }
  }

  renderLegend() {
    const by = this.cfg.colorBy;
    const mode = this.cfg.mapMode;
    const what = mode === 'sound' ? tx('Close = sounds alike') : mode === 'tempo' ? tx('Left to right: BPM · bottom to top: energy') : tx('Around: the key · minor inside, major outside');
    const scale = by === 'energy'
      ? h('span.pl-grad', { title: tx('Energy 1 to 10, compared with your whole library') }, '1', h('i'), '10')
      : by === 'key' ? h('span.dim', {}, tx('Colour = key (neighbours on the wheel mix well)')) : h('span.dim', {}, tx('Colour = genre'));
    this.legend.replaceChildren(h('span', {}, tx`${this.pos.size} tracks`), h('span.dim', {}, what), scale);
  }

  setZone(ids) {
    this.zone = ids.length ? ids : null;
    this.zoneBar.hidden = !this.zone;
    if (this.zone) {
      this.zoneBar.replaceChildren(h('b', {}, tx`Zone: ${ids.length} tracks`),
        h('button.dbtn.small', { onclick: () => this.add(this.orderZone(ids)) }, tx('Add to the plan')),
        h('button.dbtn.small', { onclick: () => this.toPlaylist(ids, tx('Zone')) }, tx('Save as playlist')),
        h('button.dbtn.small', { onclick: () => { this.suggTab = 'zone'; this.renderSugg(); } }, tx('List them')),
        h('button.dbtn.small', { title: tx('Close'), onclick: () => this.setZone([]) }, '✕'));
      this.suggTab = 'zone';
    } else if (this.suggTab === 'zone') this.suggTab = 'next';
    this.renderSugg();
    this.draw();
  }

  /** A zone added to the plan: the order that mixes best after the current plan. */
  orderZone(ids) {
    const set = new Set(this.plan.trackIds);
    const fresh = ids.filter((id) => !set.has(id)).map((id) => this.lib.get(id)).filter(Boolean);
    const last = this.planTracks().at(-1);
    if (!fresh.length) return [];
    const sorted = magicSort(last ? [last, ...fresh] : fresh, { energy: this.energy });
    return sorted.filter((t) => t !== last).map((t) => t.id);
  }

  // ---- plan --------------------------------------------------------------------------------------

  add(ids, at = null) {
    const cur = this.plan.trackIds;
    const fresh = ids.filter((id) => !cur.includes(id));
    if (!fresh.length) { if (ids.length === 1) toast(tx('Already in the plan')); return; }
    const next = [...cur];
    next.splice(at ?? next.length, 0, ...fresh);
    this.setPlan({ trackIds: next });
    this.renderTabs();
  }

  removeAt(i) {
    const next = [...this.plan.trackIds];
    next.splice(i, 1);
    this.setPlan({ trackIds: next });
    this.renderTabs();
  }

  move(from, to) {
    const next = [...this.plan.trackIds];
    const [id] = next.splice(from, 1);
    next.splice(to > from ? to - 1 : to, 0, id);
    this.setPlan({ trackIds: next });
  }

  sortPlan() {
    const tracks = this.planTracks();
    if (tracks.length < 3) { toast(tx('Add at least 3 tracks first')); return; }
    const sorted = magicSort(tracks, { energy: this.energy, curve: this.plan.curve }).map((t) => t.id);
    this.setPlan({ trackIds: sorted });
    toast(tx('Plan reordered'), 2500);
  }

  toPlaylist(ids, name) {
    if (!ids.length) { toast(tx('The plan is empty')); return; }
    const node = this.lib.createNode('playlist', name);
    this.lib.addToPlaylist(node.id, ids);
    toast(tx`Playlist "${name}" created (${ids.length} tracks)`, 3500);
  }

  chips(t) {
    const e = this.energy?.get(t.id);
    return [
      t.bpm > 0 ? h('span.pl-chip', {}, String(Math.round(t.bpm * 10) / 10)) : null,
      t.key ? h('span.pl-chip.key', { style: { background: keyColor(t.key) } }, displayKey(t.key, this.lib.settings.keyNotation)) : null,
      e != null ? h('span.pl-chip.en', { title: tx('Energy (1 to 10)'), style: { background: energyColor(e) } }, `E${e}`) : null,
      danceability(t) != null ? h('span.pl-chip.en', { title: tx('Danceability (0 to 100)'), style: { background: danceColor(danceability(t)) } }, `D${danceability(t)}`) : null,
      ...genresOf(t).map((g) => h('span.pl-chip.genre', { style: { '--g': genreColor(g, this.lib.settings.genreColors) } }, g)),
    ];
  }

  transBadge(tr) {
    const k = { same: '=', good: '✓', boost: '↑', clash: '✗' }[tr.key] ?? '?';
    const keyT = { same: tx('same key'), good: tx('compatible keys'), boost: tx('energy boost (+2 on the wheel)'), clash: tx('keys clash') }[tr.key] ?? tx('key unknown');
    const bpm = tr.bpm == null ? '' : `${tr.bpm < 0.5 ? '±0' : `${tr.bpm.toFixed(1)}`}%`;
    const level = tr.score >= 0.75 ? 'good' : tr.score >= 0.55 ? 'ok' : 'bad';
    const en = tr.energy == null ? '' : tr.energy > 0 ? ` E+${tr.energy}` : tr.energy < 0 ? ` E${tr.energy}` : ' E=';
    return h(`span.pl-trans.${level}`, { title: `${keyT}${bpm ? ` · ${tx('tempo gap')} ${bpm}` : ''}${en ? ` · ${tx('energy')}${en}` : ''}` }, `${k} ${bpm}${en}`);
  }

  trackMenu(e, id) {
    const i = this.plan.trackIds.indexOf(id);
    const t = this.lib.get(id);
    if (!t) return;
    contextMenu(e.clientX, e.clientY, [
      i < 0 ? { label: tx('Add to the plan'), action: () => this.add([id]) } : { label: tx('Remove from the plan'), action: () => this.removeAt(i) },
      { label: tx('Listen'), action: () => this.preview(id) },
      '-',
      ...this.app.visibleDecks().map((d) => ({ label: tx`Load to Deck ${d.index + 1}`, action: () => this.app.loadTrack(d.index, id) })),
      '-',
      { label: tx('Suggestions after this track'), action: () => { this.seedId = id; this.suggTab = 'next'; this.renderSugg(); } },
      (this.plan.board ?? {})[id] ? { label: tx('Take off the board'), action: () => this.boardRemove(id) } : { label: tx('Put on the board'), action: () => this.boardAdd([id]) },
      linkChain(this.plan.links, id).length > 1 ? { label: tx`Put its chain in the plan (${linkChain(this.plan.links, id).length} tracks)`, action: () => this.chainToPlan(id) } : null,
      linkChain(this.plan.links, id).length > 1 ? { label: tx('Make a new plan from its chain'), action: () => this.chainToPlan(id, { newPlan: true }) } : null,
    ]);
  }

  // ---- side panel --------------------------------------------------------------------------------

  renderSide() {
    const p = this.plan;
    const tracks = this.planTracks();
    const st = planStats(tracks, this.energy ?? new Map());
    const range = (r) => (r ? (r[0] === r[1] ? String(Math.round(r[0])) : `${Math.round(r[0])}–${Math.round(r[1])}`) : '—');
    this.head.replaceChildren(
      h('div.pl-name', { title: tx('Double-click: rename'), ondblclick: () => this.renamePlan(p.id) }, p.name),
      h('div.pl-stats', {},
        h('span', {}, h('b', {}, String(st.tracks)), ` ${tx('tracks')}`),
        h('span', {}, h('b', {}, String(st.artists)), ` ${tx('artists')}`),
        h('span', { title: tx('Total length, and about how long it lasts mixed') }, h('b', {}, fmtLength(st.seconds)), ` (~${fmtLength(st.mixSeconds)} ${tx('mixed')})`),
        h('span', {}, 'BPM ', h('b', {}, range(st.bpm))),
        h('span', {}, tx('Energy'), ' ', h('b', {}, range(st.energy))),
        st.clashes ? h('span.warn', { title: tx('Transitions with clashing keys or more than 6% of tempo gap') }, `⚠ ${st.clashes}`) : null));
    this.curveSel.replaceChildren(...CURVE_IDS.map((c) => h('option', { value: c, selected: c === p.curve }, CURVE_LABELS()[c])));
    this.renderList(tracks);
    this.drawCurve();
    this.renderSugg();
    this.renderPlBox();
    if (this.cfg.view === 'grid') this.renderGrid();
  }

  renderList(tracks) {
    if (!tracks.length) {
      this.list.replaceChildren(h('div.pl-empty', {},
        h('b', {}, tx('Your plan is empty')),
        h('p', {}, tx('Click tracks on the map, select a zone with Shift+drag, or pick from the suggestions below. Then reorder them by dragging.'))));
      return;
    }
    const rows = [];
    tracks.forEach((t, i) => {
      if (i) rows.push(h('div.pl-link', {}, this.transBadge(transition(tracks[i - 1], t, this.energy))));
      const row = h('div.pl-row', {
        draggable: true,
        ondragstart: (e) => { e.dataTransfer.setData('application/x-rb-plan', String(i)); e.dataTransfer.setData('application/x-rb-tracks', JSON.stringify([t.id])); e.dataTransfer.effectAllowed = 'copyMove'; },
        oncontextmenu: (e) => { e.preventDefault(); this.trackMenu(e, t.id); },
        onmouseenter: () => { this.hoverId = t.id; this.draw(); if (this.cfg.hover) { clearTimeout(this.hoverTimer); this.hoverTimer = setTimeout(() => this.preview(t.id), 250); } },
        onmouseleave: () => { this.hoverId = null; this.draw(); clearTimeout(this.hoverTimer); if (this.cfg.hover) this.stopPreview(); },
        dataset: { index: String(i) },
      },
      h('span.pl-num', {}, String(i + 1)),
      t.artwork ? h('img.pl-art', { src: mediaUrl(t.artwork), alt: '', loading: 'lazy', draggable: false }) : h('span.pl-art'),
      h('div.pl-meta', {}, h('div.pl-title', {}, t.title || '—'), h('div.pl-artist', {}, t.artist || '')),
      h('div.pl-chips', {}, this.chips(t).slice(0, 3)),
      h('button.pl-play', { title: tx('Listen'), onclick: () => this.preview(t.id) }, '▶'),
      h('button.pl-del', { title: tx('Remove from the plan'), onclick: () => this.removeAt(i) }, '✕'));
      rows.push(row);
    });
    this.list.replaceChildren(...rows);
  }

  installListDrop() {
    const rowAt = (e) => e.target.closest?.('.pl-row');
    this.list.addEventListener('dragover', (e) => {
      if (!e.dataTransfer.types.includes('application/x-rb-plan') && !e.dataTransfer.types.includes('application/x-rb-tracks')) return;
      e.preventDefault();
      this.list.querySelectorAll('.drop-before,.drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
      const r = rowAt(e);
      if (r) { const b = r.getBoundingClientRect(); r.classList.add(e.clientY < b.top + b.height / 2 ? 'drop-before' : 'drop-after'); }
    });
    this.list.addEventListener('dragleave', (e) => { if (!this.list.contains(e.relatedTarget)) this.list.querySelectorAll('.drop-before,.drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after')); });
    this.list.addEventListener('drop', (e) => {
      e.preventDefault();
      const r = rowAt(e);
      let to = this.plan.trackIds.length;
      if (r) { const b = r.getBoundingClientRect(); to = Number(r.dataset.index) + (e.clientY < b.top + b.height / 2 ? 0 : 1); }
      const from = e.dataTransfer.getData('application/x-rb-plan');
      if (from !== '') this.move(Number(from), to);
      else this.add(JSON.parse(e.dataTransfer.getData('application/x-rb-tracks') || '[]'), to);
    });
  }

  drawCurve() {
    const c = this.curveCanvas;
    if (this.el.hidden || !c.isConnected) return;
    const r = c.getBoundingClientRect();
    if (!r.width) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = r.width; const H = r.height;
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(255,255,255,.06)';
    for (let e = 2; e <= 10; e += 2) { const y = H - 4 - ((e - 1) / 9) * (H - 8); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
    const tracks = this.planTracks();
    const n = Math.max(tracks.length, 1);
    const bw = W / n;
    tracks.forEach((t, i) => {
      const e = this.energy?.get(t.id);
      if (e == null) return;
      const y = H - 4 - ((e - 1) / 9) * (H - 8);
      ctx.fillStyle = energyColor(e);
      ctx.globalAlpha = t.id === this.hoverId ? 1 : 0.75;
      ctx.fillRect(i * bw + 1, y, Math.max(1, bw - 2), H - y);
    });
    ctx.globalAlpha = 1;
    const curve = this.plan.curve;
    if (curve !== 'free') {
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]);
      ctx.beginPath();
      const steps = Math.max(n, 30);
      for (let k = 0; k < steps; k++) {
        const v = targetAt(curve, k, steps);
        const x = (k / (steps - 1)) * W; const y = H - 4 - ((v - 1) / 9) * (H - 8);
        if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.stroke(); ctx.setLineDash([]);
    }
    if (!tracks.length) { ctx.fillStyle = 'rgba(255,255,255,.35)'; ctx.font = '11px Unbounded, "Segoe UI", sans-serif'; ctx.textAlign = 'center'; ctx.fillText(tx('Energy curve of the set'), W / 2, H / 2); }
  }

  // ---- suggestions -------------------------------------------------------------------------------

  renderSugg() {
    const tab = (id, label, title) => h(`button.pl-stab${this.suggTab === id ? '.on' : ''}`, { title, onclick: () => { this.suggTab = id; this.renderSugg(); } }, label);
    const seed = this.seedId && this.lib.get(this.seedId);
    this.suggTabs.replaceChildren(
      tab('next', seed ? tx`After "${seed.title || '—'}"` : tx('Next track'), tx('Tracks that follow the end of the plan (the last tracks weigh the most) and the target curve')),
      tab('matching', tx('Matching'), tx('Tracks that fit the plan as a whole, order left aside')),
      this.zone ? tab('zone', tx`Zone (${this.zone.length})`, tx('The tracks of the zone selected on the map')) : '',
      seed && this.suggTab === 'next' ? h('button.pl-stab', { title: tx('Back to the end of the plan'), onclick: () => { this.seedId = null; this.renderSugg(); } }, '✕') : '');
    if (!this.tracks || !this.energy) { this.suggBox.replaceChildren(); return; }
    const plan = this.planTracks();
    const inPlan = new Set(this.plan.trackIds);
    const pool = this.tracks;
    let list;
    if (this.suggTab === 'zone' && this.zone) {
      const last = plan.at(-1);
      list = this.zone.map((id) => this.lib.get(id)).filter((t) => t && !inPlan.has(t.id))
        .map((t) => ({ track: t, why: last ? transition(last, t, this.energy) : null }))
        .sort((a, b) => (b.why?.score ?? 0) - (a.why?.score ?? 0)).slice(0, 60);
    } else if (this.suggTab === 'matching') list = suggestMatching(plan, pool, { energy: this.energy, limit: 30 });
    else {
      const base = seed ? [seed] : plan;
      list = suggestNext(base, pool.filter((t) => !inPlan.has(t.id)), { energy: this.energy, curve: this.plan.curve, size: Math.max(this.cfg.size, plan.length + 1), limit: 30 });
    }
    this.suggestions = this.suggTab === 'zone' ? [] : list;
    this.suggBox.replaceChildren(...(list.length ? list.map((s) => this.card(s)) : [h('p.dim.pl-none', {}, tx('No suggestion: analyse more tracks or widen the list shown on the map.'))]));
    this.draw();
  }

  card({ track: t, why }) {
    return h('div.pl-card', {
      draggable: true,
      title: tx('Click: add to the plan · Right-click: more'),
      ondragstart: (e) => { e.dataTransfer.setData('application/x-rb-tracks', JSON.stringify([t.id])); e.dataTransfer.effectAllowed = 'copy'; },
      onclick: (e) => { if (!e.target.closest('button')) this.add([t.id]); },
      oncontextmenu: (e) => { e.preventDefault(); this.trackMenu(e, t.id); },
      onmouseenter: () => { this.hoverId = t.id; this.draw(); if (this.cfg.hover) { clearTimeout(this.hoverTimer); this.hoverTimer = setTimeout(() => this.preview(t.id), 250); } },
      onmouseleave: () => { this.hoverId = null; this.draw(); clearTimeout(this.hoverTimer); if (this.cfg.hover) this.stopPreview(); },
    },
    t.artwork ? h('img.pl-art', { src: mediaUrl(t.artwork), alt: '', loading: 'lazy', draggable: false }) : h('span.pl-art'),
    h('div.pl-meta', {}, h('div.pl-title', {}, t.title || '—'), h('div.pl-artist', {}, t.artist || ''), h('div.pl-chips', {}, this.chips(t).slice(0, 3))),
    why ? this.transBadge(why) : null,
    h('button.pl-play', { title: tx('Listen'), onclick: () => this.preview(t.id) }, '▶'));
  }

  // ---- listening ---------------------------------------------------------------------------------

  preview(id) {
    const t = this.lib.get(id);
    if (!t?.path) return;
    this.app.engine.preview(mediaUrl(t.path), 0.35, { speakers: !this.lib.settings.phonesDevice });
  }

  stopPreview() { this.app.engine.stopPreview(); }
}
