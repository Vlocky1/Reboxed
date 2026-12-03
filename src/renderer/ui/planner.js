// PLANNER (extension): prepare a set ahead of time on a map of the library.
// Left: every track as a point (sound map, tempo × energy or key wheel); click adds it to the plan,
// Shift+drag selects a zone. Right: the plan (stats, energy curve, transitions rated) and
// suggestions for what comes next. Plans are kept in settings.planner.
import { tx } from '../../shared/i18n.js';
import { displayKey } from '../../shared/keys.js';
import { CURVE_IDS, energyScale, energyColor, inZone, keyColor, magicSort, mapPositions, planStats, suggestMatching, suggestNext, targetAt, transition } from '../../shared/planner.js';
import { mediaUrl } from '../analysis/analyzer.js';
import { contextMenu, confirmDialog, h, promptText, toast, openWiki } from './dom.js';

const DEFAULT = { plans: [], current: null, source: 'collection', mapMode: 'sound', colorBy: 'key', hover: false, size: 20 };
const MODES = () => [['sound', tx('Sound map')], ['tempo', tx('Tempo × energy')], ['key', tx('Key wheel')]];
const COLORS = () => [['key', tx('Colour: key')], ['energy', tx('Colour: energy')], ['genre', tx('Colour: genre')]];
const CURVE_LABELS = () => ({ free: tx('Free'), warmup: tx('Warm-up (rising)'), peak: tx('Peak time (rise, peak, landing)'), wave: tx('Waves'), closing: tx('Closing (falling)') });
const newId = () => crypto.randomUUID();
/** A set length: "48 min", "1 h 12". */
const fmtLength = (sec) => { const m = Math.round(sec / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`; };

/** Hue of a genre name (same name, same colour). */
function genreColor(g) {
  const s = String(g ?? '').trim().toLowerCase();
  if (!s) return '#6b6b70';
  let x = 0;
  for (let i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) >>> 0;
  return `hsl(${x % 360} 65% 58%)`;
}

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
  }

  planTracks() { return this.plan.trackIds.map((id) => this.lib.get(id)).filter(Boolean); }

  // ---- layout ------------------------------------------------------------------------------------

  build() {
    const sel = (opts, value, onchange, title) => h('select.pl-sel', { title, onchange: (e) => onchange(e.target.value) },
      opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
    this.tabs = h('div.pl-tabs');
    this.sourceSel = h('select.pl-sel', { title: tx('Tracks shown on the map'), onchange: (e) => { this.save({ source: e.target.value }); this.zone = null; this.invalidate(true); } });
    this.modeSel = sel(MODES(), this.cfg.mapMode, (v) => { this.save({ mapMode: v }); this.resetView(); this.invalidate(true); }, tx('How tracks are placed'));
    this.colorSel = sel(COLORS(), this.cfg.colorBy, (v) => { this.save({ colorBy: v }); this.draw(); }, tx('Colour of the points'));
    this.search = h('input.pl-search', { type: 'search', placeholder: tx('Find on the map…'), spellcheck: false, oninput: () => { this.found = this.matches(); this.draw(); } });
    this.hoverBtn = h('button.dbtn.small.pl-hover', { title: tx('Hover preview: hovering a track plays it (headphones if set, otherwise the speakers)'), onclick: () => { this.save({ hover: !this.cfg.hover }); this.hoverBtn.classList.toggle('on', this.cfg.hover); if (!this.cfg.hover) this.stopPreview(); } }, tx('Hover preview'));
    this.hoverBtn.classList.toggle('on', this.cfg.hover);
    const bar = h('div.pl-bar', {}, this.tabs,
      h('div.pl-tools', {}, this.sourceSel, this.modeSel, this.colorSel, this.search, this.hoverBtn,
        h('button.lbtn.help-btn', { title: tx('Help: the wiki'), onclick: () => openWiki('wiki-planner') }, '?')));

    this.canvas = h('canvas.pl-map');
    this.tip = h('div.pl-tip', { hidden: true });
    this.zoneBar = h('div.pl-zone', { hidden: true });
    this.legend = h('div.pl-legend');
    this.missing = h('div.pl-missing', { hidden: true });
    const mapBox = h('div.pl-mapbox', {}, this.canvas, this.tip, this.zoneBar, this.legend, this.missing,
      h('div.pl-hint', {}, tx('Click: add to the plan · Shift+drag: select a zone · Drag: move · Wheel: zoom · Double-click: whole map')));
    this.installMap();

    this.head = h('div.pl-head');
    this.curveCanvas = h('canvas.pl-curve', { title: tx('Energy of each track (bars) and the target curve (line)') });
    this.curveSel = h('select.pl-sel', { title: tx('Target energy curve'), onchange: (e) => this.setPlan({ curve: e.target.value }) });
    this.list = h('div.pl-list');
    this.installListDrop();
    this.suggTabs = h('div.pl-stabs');
    this.suggBox = h('div.pl-sugg');
    const side = h('div.pl-side', {},
      this.head,
      h('div.pl-curvebox', {}, this.curveCanvas, h('div.frow', {}, h('span.dim', {}, tx('Target')), this.curveSel)),
      h('div.pl-actions', {},
        h('button.dbtn.small', { title: tx('Order the plan for smooth key, tempo and energy changes that follow the target curve (the first track stays first)'), onclick: () => this.sortPlan() }, tx('Smart order')),
        h('button.dbtn.small', { title: tx('Save the plan as a playlist of the library'), onclick: () => this.toPlaylist(this.plan.trackIds, this.plan.name) }, tx('Save as playlist')),
        h('button.dbtn.small', { title: tx('Empty the plan'), onclick: () => this.clearPlan() }, tx('Clear'))),
      this.list,
      this.suggTabs,
      this.suggBox);
    this.el = h('section.planner', { hidden: true }, bar, h('div.pl-body', {}, mapBox, side));
    new ResizeObserver(() => { if (!this.el.hidden) { this.sizeCanvas(); this.draw(); this.drawCurve(); } }).observe(mapBox);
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
    this.draw();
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
    if (by === 'genre') return genreColor(t.genre);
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
      const next = Math.max(0.5, Math.min(40, this.view.scale * zoom));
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
    // all points, dimmed when a search leaves them out
    for (const [id, p] of this.pos) {
      if (inPlan.has(id)) continue;
      const q = this.toScreen(p);
      if (q.x < -10 || q.y < -10 || q.x > this.W + 10 || q.y > this.H + 10) continue;
      const t = this.byId.get(id);
      ctx.globalAlpha = found && !found.has(id) ? 0.12 : zone.size && !zone.has(id) ? 0.35 : 0.9;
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
    ctx.font = '600 9px "Segoe UI", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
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
    if (this.rubber) {
      const { a, b } = this.rubber;
      ctx.fillStyle = 'rgba(61,141,255,.12)'; ctx.strokeStyle = 'rgba(61,141,255,.9)'; ctx.lineWidth = 1;
      ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y); ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
    }
    this.renderLegend();
  }

  /** Axes or wheel behind the points. */
  drawGuides(ctx) {
    const mode = this.cfg.mapMode;
    ctx.strokeStyle = 'rgba(255,255,255,.07)'; ctx.fillStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 1;
    ctx.font = '10px "Segoe UI", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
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
      t.genre ? h('span.pl-chip.genre', {}, t.genre) : null,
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
    if (!tracks.length) { ctx.fillStyle = 'rgba(255,255,255,.35)'; ctx.font = '11px "Segoe UI", sans-serif'; ctx.textAlign = 'center'; ctx.fillText(tx('Energy curve of the set'), W / 2, H / 2); }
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
