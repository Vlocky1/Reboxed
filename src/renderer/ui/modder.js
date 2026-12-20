// MODDER (click the controller name in the top bar): the keys of your controller that choose the pad
// mode, drawn like the hardware, each opening the pad mode of your choice (e.g. LOOP -> BEAT JUMP).
// It stays open while you mix: press a mode key on the controller and it is picked here; while it is
// open the controller blinks the keys you can change. Saved per controller (settings.modeBinds).
import { h, toast } from './dom.js';
import { tx } from '../../shared/i18n.js';
import { BINDABLE_MODES, MODE_COLORS } from '../../shared/controllers/mode-keys.js';
import { PioneerController } from '../controller/pioneer.js';

export class Modder {
  constructor(app) {
    this.app = app;
    this.open = false;
    this.el = null;
    this.pluginId = null;
    this.picked = null; // key being changed
    this.preview = new Map(); // plugin id -> driver built from its mapping (controller not connected)
  }

  /** Connected controllers with mode keys. */
  live() {
    return [...(this.app.midi?.controllers?.values() ?? [])].filter((c) => c.modeKeys?.keys?.length && c.plugin?.id);
  }

  toggle() { if (this.open) this.close(); else this.show(); }

  async show(pluginId) {
    this.open = true;
    const live = this.live();
    this.pluginId = pluginId ?? (live.some((c) => c.plugin.id === this.pluginId) ? this.pluginId : live[0]?.plugin.id ?? this.pluginId);
    if (!this.el) {
      this.el = h('div.modder', { role: 'dialog' });
      document.body.append(this.el);
    }
    await this.render();
  }

  close() {
    this.open = false;
    this.picked = null;
    this.el?.remove();
    this.el = null;
    for (const c of this.live()) c.updateLeds?.(true);
  }

  /** The driver for the shown controller: the connected one, else one built from the plugin's mapping. */
  async driver() {
    const id = this.pluginId;
    if (!id) return null;
    const live = this.live().find((c) => c.plugin.id === id);
    if (live) return live;
    if (this.preview.has(id)) return this.preview.get(id);
    const p = this.app.plugins?.all?.find((x) => x.id === id);
    if (!p) return null;
    const mapping = await this.app.plugins.mapping(p).catch(() => null);
    if (!mapping) return null;
    const d = new PioneerController(this.app, mapping, () => {}, p);
    d.syncMods();
    this.preview.set(id, d);
    return d;
  }

  binds() { return this.app.library.settings.modeBinds?.[this.pluginId] ?? {}; }

  setBind(drv, key, mode) {
    const all = { ...(this.app.library.settings.modeBinds ?? {}) };
    const mine = { ...(all[this.pluginId] ?? {}) };
    if (!mode || mode === drv.nativeMode(key)) delete mine[key]; else mine[key] = mode;
    if (Object.keys(mine).length) all[this.pluginId] = mine; else delete all[this.pluginId];
    this.app.library.setSetting('modeBinds', all);
    // a deck on that key changes mode at once
    drv.decks?.forEach((s, i) => { if (s.hwKind === key && this.app.engine.decks[i]) drv.setMode(i, drv.keyMode(key)); });
  }

  /** A mode key pressed on the controller: picked here. */
  learn(drv, key) {
    if (!this.open || drv.plugin?.id !== this.pluginId) return;
    this.picked = key;
    this.render();
  }

  async render() {
    if (!this.el) return;
    const token = (this.renders = (this.renders ?? 0) + 1);
    const drv = await this.driver();
    if (!this.el || token !== this.renders) return; // a newer render was asked meanwhile
    const live = this.live();
    const plugins = (this.app.plugins?.all ?? []).filter((p) => p.kind === 'controller' && !this.app.plugins.problem(p) && (p.driver ?? 'pioneer') === 'pioneer');
    const choose = h('select', { onchange: (e) => { this.pluginId = e.target.value; this.picked = null; this.render(); } },
      ...plugins.map((p) => h('option', { value: p.id, selected: p.id === this.pluginId },
        `${live.some((c) => c.plugin.id === p.id) ? '● ' : ''}${p.name ?? p.id}`)));
    const head = h('div.md-head', {},
      h('b.md-title', {}, 'MODDER'), choose,
      h('span.grow'),
      h('button.dbtn', { title: tx('Close'), onclick: () => this.close() }, '✕'));
    if (!drv) {
      this.el.replaceChildren(head, h('p.dim', {}, tx('Connect a controller, or pick one above to prepare it.')));
      return;
    }
    const mk = drv.modeKeys;
    const binds = this.binds();
    const connected = live.includes(drv);
    const name = (key) => drv.keyMode(key) ?? '—';
    const keyBtn = (key, shift) => {
      if (!key) return h('span.md-key.none', {}, shift ? '' : '—');
      const mode = drv.keyMode(key);
      const changed = !!binds[key] && binds[key] !== drv.nativeMode(key);
      return h(`button.md-key${shift ? '.shift' : ''}${this.picked === key ? '.picked' : ''}${changed ? '.changed' : ''}`, {
        style: `--mc:${MODE_COLORS[mode] ?? '#888'}`,
        title: changed ? tx`Was ${drv.nativeMode(key)}` : tx('Click, then choose the mode it opens'),
        onclick: () => { this.picked = this.picked === key ? null : key; this.render(); },
      }, shift ? h('small', {}, 'SHIFT') : null, h('span', {}, name(key)), changed ? h('i', {}, drv.nativeMode(key)) : null);
    };
    const deck = (n) => {
      const pads = [];
      for (let k = 0; k < 8; k++) {
        const key = mk.style === 'pads' && k < mk.keys.length ? mk.keys[k].main : null;
        pads.push(key ? keyBtn(key) : h('span.md-pad', {}));
      }
      return h('div.md-deck', {},
        h('div.md-deck-name', {}, `DECK ${n}`),
        mk.style === 'buttons' ? h('div.md-keys', { style: `--n:${mk.keys.length}` }, ...mk.keys.map((k) => h('div.md-keycol', {}, keyBtn(k.main), keyBtn(k.shift, true)))) : h('div.md-shift-tag', {}, tx('SHIFT + a pad of the top row')),
        h('div.md-pads', {}, ...pads));
    };
    const picker = this.picked ? h('div.md-picker', {},
      h('div.md-picker-head', {}, tx`${name(this.picked)} key opens:`),
      h('div.md-modes', {}, ...BINDABLE_MODES.map((m) => h(`button.md-mode${drv.keyMode(this.picked) === m ? '.on' : ''}`, {
        style: `--mc:${MODE_COLORS[m]}`,
        onclick: () => { const key = this.picked; this.setBind(drv, key, m); this.picked = null; toast(tx`${drv.nativeMode(key)} key: ${m}`, 1500); this.render(); },
      }, m, m === drv.nativeMode(this.picked) ? h('small', {}, tx('default')) : null)))) : null;
    const reset = h('button.dbtn', {
      disabled: !Object.keys(binds).length,
      onclick: () => { for (const k of Object.keys(binds)) this.setBind(drv, k, null); this.picked = null; this.render(); },
    }, tx('Back to the defaults'));
    this.el.replaceChildren(head,
      h('p.md-hint', {}, mk.style === 'pads'
        ? tx('SHIFT + a pad of the top row (or SHIFT + BEAT SYNC, then a pad) chooses the pad mode. Pick what each of these 4 pads opens.')
        : tx('Click a mode key, or press it on your controller, then choose the pad mode it opens. Its pads follow, on every deck.'),
      connected ? h('span.md-live', {}, tx(' The keys you can change blink on the controller.')) : null),
      h('div.md-board', {}, deck(1), deck(2)),
      picker ?? h('p.dim.md-empty', {}, tx('No key picked.')),
      h('div.md-foot', {}, reset, h('span.grow'), h('button.dbtn.primary', { onclick: () => this.close() }, tx('Done'))));
  }
}
