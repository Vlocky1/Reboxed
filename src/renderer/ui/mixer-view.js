import { tx } from '../../shared/i18n.js';
import { h, knob, fader } from './dom.js';
import { BEAT_FX, stepFxBeats } from '../audio/fx.js';
import { eqDb } from '../audio/engine.js';

/** On-screen order of the decks (indices): 2 decks 1 2, 4 decks 3 1 2 4 (like a 4-deck controller's mixer). */
export const deckOrder = (n) => (n === 4 ? [2, 0, 1, 3] : [0, 1].slice(0, n));
import { icon } from './icons.js';

const dbFmt = (v) => (v <= -40 ? 'KILL' : `${v > 0 ? '+' : ''}${v.toFixed(0)}`);
const fmtBeats = (b) => (b >= 1 ? String(b) : `1/${Math.round(1 / b)}`);

/**
 * Meter bar (0..1 peak, logarithmic display) with peak-hold. The scale never moves: a cover slides
 * over it (a transform: nothing to lay out or to paint again at each frame).
 */
function meter() {
  const cover = h('div.meter-cover');
  const el = h('div.meter', {}, h('div.meter-fill'), cover);
  let hold = 0; let at = 0; let shown = -1; let clip = false;
  el.set = (peak, now = performance.now()) => {
    const db = 20 * Math.log10(peak + 1e-9);
    const t = Math.max(0, Math.min(1, (db + 48) / 51));
    hold = Math.max(t, hold - 0.0009 * Math.min(100, now - at)); // falls in about a second, at any frame rate
    at = now;
    const step = Math.round(hold * 200);
    if (step !== shown) { shown = step; cover.style.transform = `scaleY(${1 - step / 200})`; }
    if (clip !== peak >= 0.99) { clip = !clip; el.classList.toggle('clip', clip); }
  };
  return el;
}

export const COLOR_FX = ['FILTER', 'SPACE', 'DUB ECHO', 'NOISE', 'CRUSH'];

export class MixerView {
  /**
   * @param {import('../audio/engine.js').AudioEngine} engine
   * @param {{colorFx?: string, onColorFx?: (type: string) => void}} [opts]
   */
  constructor(engine, opts = {}) {
    this.engine = engine;
    this.meters = [];
    /** MIDI-mappable continuous controls: id -> {label, apply(v01)} */
    this.controls = new Map();
    // Last position of every control (0..1), kept for the next launch (onState: something changed).
    this.values = {};
    this.onState = null;
    const note = (id, v01) => { this.values[id] = Math.round(v01 * 1e4) / 1e4; this.onState?.(); };
    this.note = note;
    const reg = (id, label, min, max, setUi, onInput) => {
      this.controls.set(id, { label, apply: (v01) => { const v = min + v01 * (max - min); setUi(v); onInput(v); note(id, v01); } });
    };
    const mk = (id, label, o) => {
      const k = knob({ ...o, onInput: (v) => { o.onInput(v); note(id, (v - o.min) / (o.max - o.min)); } });
      reg(id, label, o.min, o.max, (v) => k.setValue(v), o.onInput);
      return k;
    };

    this.strips = engine.channels.map((ch, i) => {
      const n = i + 1;
      const cueBtn = h('button.dbtn.cuech', { title: tx('Headphone cue') }, icon('headphones'));
      cueBtn.onclick = () => { ch.setCue(!ch.state.cue); cueBtn.classList.toggle('on', ch.state.cue); this.onState?.(); };
      this.cueBtns ??= []; this.cueBtns[i] = cueBtn;
      this.controls.set(`ch${n}.cue`, { label: `CH${n} Cue`, button: true, apply: () => cueBtn.click() });
      const assign = h('div.assign', {}, ['A', 'thru', 'B'].map((a) => {
        const b = h('button.dbtn.small', { title: tx`Crossfader assign ${a}` }, a === 'thru' ? 'THRU' : a);
        b.onclick = () => { engine.setAssign(i, a); assign.querySelectorAll('button').forEach((x) => x.classList.remove('on')); b.classList.add('on'); this.onState?.(); };
        this.assignBtns ??= []; (this.assignBtns[i] ??= {})[a] = b;
        if (ch.state.assign === a) b.classList.add('on');
        return b;
      }));
      const m = meter();
      this.meters.push(m);
      // Vertical range: top = 0, so the input value is inverted (up = louder).
      const chFader = fader({ min: 0, max: 1, value: 0.2, vertical: true, cls: 'chfader', onInput: (v) => { engine.setFader(i, 1 - v); note(`ch${n}.fader`, 1 - v); } });
      reg(`ch${n}.fader`, `CH${n} Fader`, 0, 1, (v) => { chFader.value = String(1 - v); }, (v) => engine.setFader(i, v));
      // EQ knobs, or PART ISOLATOR knobs (HI vocal, MID inst + bass, LOW drums) when ISO is on.
      const deck = engine.decks[i];
      const eqPos = [0.5, 0.5, 0.5];
      const bandKnob = (band, key, eqLabel) => mk(`ch${n}.${key}`, `CH${n} EQ ${eqLabel}`, {
        label: eqLabel.toUpperCase(), min: 0, max: 1, value: 0.5, reset: 0.5, size: 'sm',
        format: (p) => (deck?.partIso ? (p < 0.03 ? 'CUT' : `${Math.round(Math.min(1, p * 2) * 100)}%`) : dbFmt(eqDb(p))),
        onInput: (p) => { if (deck?.partIso) deck.setIsoKnob(band, p); else { eqPos[band] = p; ch.setEq(['high', 'mid', 'low'][band], eqDb(p)); } },
      });
      const eqKnobs = [bandKnob(0, 'hi', 'Hi'), bandKnob(1, 'mid', 'Mid'), bandKnob(2, 'low', 'Low')];
      const isoBtn = h('button.dbtn.small.iso', { title: tx('PART ISOLATOR: the EQ knobs control the parts (HI vocal, MID inst + bass, LOW drums)') }, 'ISO');
      isoBtn.onclick = () => { deck.setPartIso(!deck.partIso); if (deck.partIso) opts.onPartIso?.(i); };
      this.controls.set(`ch${n}.iso`, { label: `CH${n} Part Isolator`, button: true, apply: () => isoBtn.click() });
      const syncIso = () => {
        const on = !!deck?.partIso;
        isoBtn.classList.toggle('on', on);
        ['VOCAL', 'INST', 'DRUMS'].forEach((label, b) => {
          eqKnobs[b].setLabel(on ? label : ['HI', 'MID', 'LOW'][b]);
          eqKnobs[b].setValue(on ? deck.isoKnobs?.[b] ?? 0.5 : eqPos[b]);
        });
      };
      deck?.addEventListener('change', (e) => { if (e.detail === 'iso') syncIso(); });
      // what the volume normalisation does to the track loaded here
      const norm = h('small.norm-db', { hidden: true });
      const num = h('div.strip-num', {}, String(n), norm);
      engine.addEventListener('level', ({ detail }) => {
        if (detail.deck !== i) return;
        const db = `${detail.db > 0 ? '+' : ''}${detail.db.toFixed(1)}`;
        norm.hidden = !detail.db; norm.textContent = db;
        num.title = detail.db ? tx`Volume normalisation of this track: ${db} dB (Preferences > Decks & Mixer)` : '';
      });
      return h(`div.strip.ch${n}`, {},
        num,
        mk(`ch${n}.trim`, `CH${n} Trim`, { label: 'TRIM', min: -12, max: 12, value: 0, reset: 0, size: 'sm', format: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`, onInput: (v) => ch.setTrim(v) }),
        ...eqKnobs, isoBtn,
        mk(`ch${n}.color`, `CH${n} Color FX`, { label: 'COLOR', min: -1, max: 1, value: 0, reset: 0, size: 'sm', onInput: (v) => ch.setFilter(v), format: (v) => (Math.abs(v) < 0.04 ? 'OFF' : v < 0 ? 'L' : 'R') }),
        cueBtn,
        h('div.fader-row', {}, m, chFader),
        assign);
    });

    this.masterMeter = meter();
    const cfxSel = h('select.cfx-select', { title: tx('Color FX (applies to every COLOR knob)'), onchange: (e) => { engine.setColorFx(e.target.value); opts.onColorFx?.(e.target.value); } },
      COLOR_FX.map((t) => h('option', { value: t, selected: t === (opts.colorFx ?? 'FILTER') }, t)));
    engine.setColorFx(opts.colorFx ?? 'FILTER');
    this.master = h('div.strip.master', {},
      h('div.strip-num', {}, 'M'),
      mk('master.level', tx('Master Level'), { label: 'MASTER', min: 0, max: 1.2, value: 0.8, reset: 0.8, format: (v) => `${Math.round(v * 100)}`, onInput: (v) => engine.setMasterLevel(v) }),
      mk('phones.level', tx('Headphones Level'), { label: 'PHONES', min: 0, max: 1.5, value: 1, reset: 1, size: 'sm', onInput: (v) => engine.setPhonesLevel(v) }),
      mk('phones.mix', tx('Headphones Mix'), { label: 'CUE/MST', min: 0, max: 1, value: 0, reset: 0.5, size: 'sm', onInput: (v) => engine.setPhonesMix(v) }),
      h('div.knob-label', {}, 'COLOR FX'), cfxSel,
      h('div.fader-row', {}, this.masterMeter));

    const xf = fader({ min: -1, max: 1, step: 0.001, value: 0, cls: 'xfader', reset: 0, onInput: (v) => { engine.setCrossfader(v); note('crossfader', (v + 1) / 2); } });
    reg('crossfader', 'Crossfader', -1, 1, (v) => { xf.value = String(v); }, (v) => engine.setCrossfader(v));
    this.stripsEl = h('div.strips');
    this.el = h('section.mixer', {}, this.stripsEl, h('div.xf-row', {}, h('span', {}, 'A'), xf, h('span', {}, 'B')));
    this.setDeckCount(2);
  }

  /** The mixer as it is: every control's position, crossfader assigns (A / THRU / B), headphone cues. */
  snapshot() {
    return { v: { ...this.values }, assign: this.engine.channels.map((c) => c.state.assign), cue: this.engine.channels.map((c) => !!c.state.cue) };
  }

  /** Put the mixer back as it was (a controller then sends what physically differs). */
  restore(s) {
    if (!s) return;
    for (const [id, v] of Object.entries(s.v ?? {})) if (typeof v === 'number') this.controls.get(id)?.apply(Math.max(0, Math.min(1, v)));
    (s.assign ?? []).forEach((a, i) => { if (this.engine.channels[i] && a !== this.engine.channels[i].state.assign) this.assignBtns?.[i]?.[a]?.click(); });
    (s.cue ?? []).forEach((on, i) => { if (this.engine.channels[i] && !!on !== !!this.engine.channels[i].state.cue) this.cueBtns?.[i]?.click(); });
  }

  /** 2 channels: 1 M 2 — 4 channels: 3 1 M 2 4 (a 4-deck controller's channel order) */
  setDeckCount(n, order = deckOrder(n)) {
    this.deckCount = n;
    this.shown = order;
    const s = order.map((i) => this.strips[i]);
    this.stripsEl.replaceChildren(...s.slice(0, n / 2), this.master, ...s.slice(n / 2));
  }

  frame() {
    const lv = this.engine.levels();
    const now = performance.now();
    for (const i of this.shown ?? deckOrder(this.deckCount)) this.meters[i].set(lv.channels[i], now);
    this.masterMeter.set(lv.master, now);
  }
}

export class FxView {
  /** @param {import('../audio/fx.js').BeatFxUnit} unit */
  constructor(unit, deckCount) {
    this.unit = unit;
    const select = h('select.fx-select', { onchange: (e) => unit.setEffect(e.target.value) },
      BEAT_FX.map((f) => h('option', { value: f.id }, f.id)));
    this.select = select;
    this.beatVal = h('span.val');
    const step = (dir) => unit.setBeats(stepFxBeats(unit.beats, dir));
    this.target = h('select.fx-target', { onchange: (e) => unit.setTarget(e.target.value) },
      [...Array.from({ length: deckCount }, (_, i) => h('option', { value: `ch${i + 1}` }, `CH${i + 1}`)),
        h('option', { value: 'master', selected: true }, 'MASTER'), h('option', { value: 'sampler' }, 'SAMPLER')]);
    this.onBtn = h('button.dbtn.fx-on', { onclick: () => unit.setOn(!unit.on) }, 'ON');
    this.depth = knob({ label: 'LEVEL/DEPTH', min: 0, max: 1, value: unit.depth, reset: 0.5, size: 'sm', onInput: (v) => unit.setDepth(v) });
    // Channel assign as a segmented control (1 2 3 4 M S), like the hardware/rekordbox FX unit.
    this.assignBtns = [...Array.from({ length: deckCount }, (_, i) => [`ch${i + 1}`, String(i + 1)]), ['master', 'M'], ['sampler', 'S']]
      .map(([t, label]) => h('button.seg-btn', { title: t === 'master' ? 'Master' : t === 'sampler' ? 'Sampler' : tx`Channel ${label}`, onclick: () => unit.setTarget(t), dataset: { t } }, label));
    this.bpmVal = h('span.fx-bpm');
    this.el = h('div.fx-unit', {},
      h('span.fx-title', {}, 'BEAT FX'),
      h('div.fx-block', {}, select),
      h('div.fx-block.fx-beatbox', {},
        h('button.arrow', { onclick: () => step(-1), title: 'Beat −' }, '◀'),
        h('div.fx-beat', {}, this.beatVal, this.bpmVal),
        h('button.arrow', { onclick: () => step(1), title: 'Beat +' }, '▶')),
      this.depth,
      h('div.fx-block.seg-group', {}, this.assignBtns),
      this.onBtn);
    unit.addEventListener('change', () => this.refresh());
    this.refresh();
  }

  refresh() {
    this.select.value = this.unit.effectId;
    this.beatVal.textContent = fmtBeats(this.unit.beats);
    this.bpmVal.textContent = this.unit.tapBpm ? `TAP ${this.unit.tapBpm.toFixed(1)}` : 'AUTO';
    this.onBtn.classList.toggle('on', this.unit.on);
    this.target.value = this.unit.target;
    this.assignBtns.forEach((b) => b.classList.toggle('on', b.dataset.t === this.unit.target));
  }
}
