// Automix: plays a list back to back on decks 1 and 2. The next track is preloaded, synced to the
// outgoing one, and mixed in as a DJ does: on the blocks of 32 beats (shared/mix-plan.js), where a part
// of one ends and a part of the other starts, its drop most of the time. The crossfader, the EQ and the
// echo follow curves read at the place of the outgoing track. Without an analysis, or when a length is
// chosen by hand: a crossfade of `mixBeats` before the end. With an AI plan (shared/automix-ai.js), each
// transition has its own exit / entry points, length and technique (blend, bass swap, filter, cut, and
// Remashed's mashup: the incoming track's vocals alone over the outgoing instrumental, from the stems of
// both decks).
import { at, fader } from '../shared/mix-plan.js';

const PRELOAD_SEC = 45;
const AHEAD = 0.02; // s: what is set now is heard that much later (a frame, and the glide of the knobs)
const HOME = 0.12; // % per second: how fast a track goes back to its own tempo, too slow to be heard

/** EQ knob (0..1, 0.5 = flat) that leaves `g` of a band. */
export const eqKnob = (g) => (g >= 0.999 ? 0.5 : g <= 0.01 ? 0 : 0.5 * (1 - (-Math.log10(g) / 2) ** 0.625));

/** The echo a track leaves behind it: its last beats sent to a delay in time, heard after it is gone. */
class Tail {
  constructor(engine, i) {
    const { ctx } = engine; this.ctx = ctx; this.v = 0;
    this.send = ctx.createGain(); this.send.gain.value = 0; this.delay = ctx.createDelay(2);
    const back = ctx.createGain(); back.gain.value = 0.55; const thin = ctx.createBiquadFilter(); thin.type = 'highpass'; thin.frequency.value = 300;
    engine.channels[i].insert.out.connect(this.send); this.send.connect(this.delay); this.delay.connect(thin); thin.connect(back); back.connect(this.delay); thin.connect(engine.masterIn);
  }
  /** @param {number} v 0..1 @param {number} beat length of a beat (s) */
  set(v, beat) {
    if (v && !this.v) this.delay.delayTime.value = Math.min(2, beat * 0.75);
    if (v !== this.v) { this.v = v; this.send.gain.setTargetAtTime(v, this.ctx.currentTime, 0.008); }
  }
}

export class Automix extends EventTarget {
  constructor(app) {
    super();
    this.app = app;
    this.active = false;
    this.queue = [];
    this.index = 0;
    this.cur = 0;
    this.mixing = null;   // {from, to, start, dur, style}
    this.preloading = false;
    this.run = 0;         // each start; one that is overtaken stops there
    this.starting = false; // the first track is loading: the deck still holds the one before
    this.plan = null;     // AI plan: Map "fromId>toId" -> {outAt, inAt, beats, style, why}
    this.auto = null;     // the next transition on the blocks: {key: "fromId>toId", plan (null: being made, or none), start (s)}
    this.kinds = [];      // the kinds played so far: not the same one each time
    this.cameIn = 0;      // where the track playing came in (s)
    this.home = null;     // {deck, pct}: the tempo of a track that goes back to its own
    this.tails = [];
    this.knobs = new Map(); // what each control was set to
    // blocks: transitions on the blocks (false: a crossfade of mixBeats); play: 'whole', or seconds of each track
    this.settings = { mixBeats: 16, blocks: true, play: 'whole', repeat: false, shuffle: false };
  }

  emit() { this.dispatchEvent(new Event('change')); }
  get decks() { return this.app.engine.decks; }

  /** Start with the given track ids (playlist order), from `startIndex`. plan: an AI plan (ids already in its order). */
  async start(ids, startIndex = 0, plan = null) {
    if (!ids.length) return;
    this.plan = plan;
    this.queue = this.settings.shuffle && !plan ? shuffle(ids.slice()) : ids.slice();
    this.index = Math.min(startIndex, this.queue.length - 1);
    const engine = this.app.engine;
    this.cur = this.decks[0].playing ? 0 : this.decks[1].playing ? 1 : 0;
    engine.setAssign(0, 'A'); engine.setAssign(1, 'B');
    this.active = true;
    this.mixing = null; this.auto = null; this.home = null; this.kinds = []; this.cameIn = 0;
    const run = ++this.run;
    const d = this.decks[this.cur];
    if (!d.playing) {
      this.starting = true;
      try {
        while (await this.app.loadTrack(this.cur, this.queue[this.index]), this.run === run && d.track?.id !== this.queue[this.index]) {
          this.skip(this.index); // not readable: the one after it
          if (!this.queue.length) { this.stop(); return; }
          this.index = Math.min(this.index, this.queue.length - 1);
        }
      } finally { if (this.run === run) this.starting = false; }
      if (this.run !== run) return; // stopped, or started again, while it was loading
      engine.setMasterDeck(this.cur);
      this.setCrossfader(this.cur === 0 ? -1 : 1);
      d.play();
    }
    this.emit();
  }

  /** A track that cannot be loaded leaves the queue: tried again and again, it stopped the music. */
  skip(i) { this.queue.splice(i, 1); }

  stop() {
    this.run++;
    this.starting = false;
    if (this.mixing) { this.resetChannels(); this.resetStems(); this.wideFader(false); }
    this.active = false;
    this.mixing = null; this.auto = null; this.home = null;
    this.plan = null;
    this.emit();
  }

  /** What another page needs to go on from here (after a crash: Guard). In a transition, the track that comes in is the one to keep. */
  mark() {
    const m = this.mixing;
    return { queue: this.queue, index: m ? m.nextIndex : this.index, cur: m ? 1 - this.cur : this.cur, plan: this.plan ? [...this.plan] : null, kinds: this.kinds.slice(-4) };
  }

  /** Go on from a mark: its track is on the deck again. */
  takeOver({ queue, index, cur, plan, kinds = [] }) {
    if (!this.decks[cur]?.loaded) return;
    this.run++;
    Object.assign(this, { queue, index, cur, plan: plan ? new Map(plan) : null, kinds, active: true, starting: false, preloading: false, mixing: null, auto: null, home: null });
    this.app.engine.setAssign(0, 'A'); this.app.engine.setAssign(1, 'B');
    this.decks[1 - cur].pause();
    this.resetChannels(); this.setCrossfader(cur === 0 ? -1 : 1);
    this.app.engine.setMasterDeck(cur);
    this.emit();
  }

  setCrossfader(x) {
    this.app.engine.setCrossfader(x);
    this.app.mixer?.controls.get('crossfader')?.apply((x + 1) / 2);
  }

  /** A mixer control of a deck's channel (EQ low, COLOR), knob included; v01: 0.5 = neutral. */
  setControl(deck, name, v01) {
    const id = `ch${deck + 1}.${name}`; if (Math.abs((this.knobs.get(id) ?? -1) - v01) < 0.002) return;
    this.knobs.set(id, v01); this.app.mixer?.controls.get(id)?.apply(v01);
  }

  /** Both decks' parts back to full after a mashup. */
  resetStems() {
    for (const d of this.decks.slice(0, 2)) if (d.stemsReady && d.stemGains?.some((g) => g !== 1)) d.setStemGains([1, 1, 1, 1]);
  }

  resetChannels() {
    this.knobs.clear(); // whoever moved them meanwhile
    for (const i of [0, 1]) for (const k of ['low', 'mid', 'hi', 'color']) this.setControl(i, k, 0.5);
    for (const t of this.tails) t?.set(0);
    this.knobs.clear();
  }

  /** A crossfader set to cut cannot blend: smooth while two tracks play together, then back. */
  wideFader(on) {
    const { engine } = this.app;
    if (on && engine.crossfaderCurve === 'cut') { this.wasCut = true; engine.setCrossfaderCurve('smooth'); }
    else if (!on && this.wasCut) { this.wasCut = false; engine.setCrossfaderCurve('cut'); }
  }

  /** Both levels (0..1) on the crossfader. from: the deck that leaves. */
  setLevels(from, out, into) {
    const t = this.app.engine.crossfaderCurve === 'constant' ? (Math.atan2(into, out) * 2) / Math.PI : Math.min(1, Math.max(0, 0.5 + (into - out) / 2));
    this.setCrossfader(from === 0 ? 2 * t - 1 : 1 - 2 * t);
  }

  nextIndex() {
    const n = this.index + 1;
    if (n < this.queue.length) return n;
    return this.settings.repeat ? 0 : -1;
  }

  /** The AI's transition between the track playing and the next one, if any. */
  step(next = this.nextIndex()) {
    return next < 0 ? null : this.plan?.get(`${this.queue[this.index]}>${this.queue[next]}`) ?? null;
  }

  // ---- on the blocks ----------------------------------------------------------------------------

  /** The way from one track to the next, made in a worker. o: see planMix. */
  async think(a, b, o) {
    const [aa, ab] = await Promise.all([a, b].map(async (t) => {
      const x = this.app.deckAnalysis(t, await window.rb.getAnalysis(t.id).catch(() => null));
      return x && { waveform: x.waveform, phrases: x.phrases, vocals: x.vocals, beatgrid: x.beatgrid };
    }));
    if (!aa || !ab) return null;
    if (!this.worker) {
      this.worker = new Worker(new URL('./automix-worker.js', import.meta.url), { type: 'module' }); this.asked = new Map(); this.seq = 0;
      this.worker.onmessage = ({ data }) => { this.asked.get(data.id)?.(data.plan); this.asked.delete(data.id); if (data.error) console.warn('automix', data.error); };
      this.worker.onerror = () => { this.worker.terminate(); this.worker = null; for (const answer of this.asked.values()) answer(null); }; // made again for the next transition
    }
    const id = ++this.seq; const about = (t) => ({ beatgrid: t.beatgrid, genre: t.genre, key: t.key, bpm: t.bpm, duration: t.duration });
    return new Promise((resolve) => { this.asked.set(id, resolve); this.worker.postMessage({ id, a: about(a), b: about(b), aa, ab, play: this.settings.play ?? 'whole', o }); });
  }

  /** Keeps the next transition ready: made when a track starts, again when it was moved past its way out. */
  prepare(from, next, pos) {
    const a = this.queue[this.index]; const b = this.queue[next]; const key = `${a}>${b}`;
    if (this.settings.blocks === false || this.step(next) || from.track?.id !== a || !from.bg || from.mixPoint('mixout')) { this.auto = null; return; }
    if (this.auto?.key === key && !(this.auto.plan && pos > this.auto.start + 0.5)) return;
    const { run } = this; const mine = this.auto = { key, plan: null, start: Infinity };
    const o = { from: Math.min(this.cameIn, pos), now: pos, bpm: this.home ? from.originalBpm : from.currentBpm, last: this.kinds, mute: !!from.stemsReady, halves: this.app.engine.syncDoubleHalf !== false };
    const [ta, tb] = [this.app.library.get(a), this.app.library.get(b)]; if (!ta || !tb) return;
    this.think(ta, tb, o).then((plan) => {
      if (this.run !== run || this.auto !== mine || !plan) return;
      // the incoming track runs a beat before it is heard: its first kick is whole
      const early = plan.free ? 0 : Math.max(0, 1 - plan.pre) / plan.per;
      mine.start = plan.outAt - early * from.bg.periodAt(plan.line.a); mine.early = early; mine.plan = plan;
      this.emit();
    }).catch((err) => console.warn('automix', err));
  }

  /** The next track starts, unheard at first; the curves do the rest (follow). */
  enter(from, to, next, pos) {
    const { plan, start, early } = this.auto; const [out, into] = [this.cur, 1 - this.cur];
    this.app.engine.setMasterDeck(out); this.wideFader(true);
    for (const d of [from, to]) if (d.partIso) d.setPartIso(false); // the EQ knobs are needed as an EQ
    this.home = null;
    if (plan.free) {
      if (to.sync) to.toggleSync();
      to.setTempoPct(0); to.seek(plan.line.b - 0.004);
    } else {
      if (!to.sync) to.toggleSync();
      // the frame came a few ms after the exit point: the incoming track starts as far after its entry
      to.seek(plan.inAt - early * to.bg.periodAt(plan.line.b) + Math.max(0, pos - start) * (from.currentBpm / (to.originalBpm || from.currentBpm || 1)));
    }
    this.knobs.clear(); this.tails[out] ??= new Tail(this.app.engine, out);
    this.mixing = { plan, line: from.bg.indexAt(plan.line.a), nextIndex: next, style: plan.kind, beats: plan.pre + plan.post, start: performance.now(), dur: ((plan.pre + plan.post + 2) * 60) / (from.currentBpm || 120) };
    this.auto = null;
    this.follow();
    to.play();
    this.emit();
  }

  /** One frame of a transition on the blocks: every curve at the place of the outgoing track. */
  follow() {
    const { plan, line, start, dur, nextIndex } = this.mixing; const out = this.cur; const into = 1 - out; const A = this.decks[out];
    const x = (A.bg.indexAt(A.position() + AHEAD * (A.rate ?? 1)) - line) * plan.per; // beats from the line
    if (x >= plan.post || !A.playing || performance.now() - start > 1000 * dur * 1.5) { this.arrive(nextIndex, plan); return; }
    this.setLevels(out, fader(at(plan.a.gain, x)), x < -plan.pre - 0.06 ? 0 : fader(at(plan.b.gain, x)));
    for (const [i, c] of [[out, plan.a], [into, plan.b]]) {
      this.setControl(i, 'low', eqKnob(at(c.low, x))); this.setControl(i, 'mid', eqKnob(at(c.mid, x))); this.setControl(i, 'hi', eqKnob(at(c.high, x)));
      if (c.hp && (this.app.engine.colorFx ?? 'FILTER') === 'FILTER') this.setControl(i, 'color', 0.5 + 0.48 * at(c.hp, x, 0));
    }
    this.tails[out].set(at(plan.a.echo, x, 0), A.period / (A.rate ?? 1) / plan.per);
    if (plan.mute && A.stemsReady) A.setStemGains([1, 1, 1, at(plan.a.vox, x)]);
  }

  /** The outgoing track is gone: the other one is the track playing. */
  arrive(nextIndex, plan = null) {
    const from = this.decks[this.cur]; const other = 1 - this.cur; const to = this.decks[other];
    from.pause();
    if (from.sync) from.toggleSync();
    if (this.mixing.style === 'mashup' || plan?.mute) this.resetStems(); // the incoming track whole on the downbeat
    this.resetChannels();
    this.setCrossfader(other === 0 ? -1 : 1); this.wideFader(false);
    this.cur = other;
    this.index = nextIndex;
    this.mixing = null;
    this.cameIn = plan ? plan.line.b : to.position(); if (plan) this.kinds.push(plan.kind);
    this.app.engine.setMasterDeck(this.cur);
    this.home = to.tempoPct ? { deck: to, pct: to.tempoPct, at: performance.now() } : null;
    this.emit();
  }

  /** A track that came in at the tempo of the one before goes back to its own, unless the DJ takes it. */
  settle() {
    const g = this.home; if (!g) return;
    if (g.deck !== this.decks[this.cur] || Math.abs(g.deck.tempoPct - g.pct) > 0.01) { this.home = null; return; }
    const now = performance.now(); if (now - g.at < 250) return;
    const step = (HOME * Math.min(1000, now - g.at)) / 1000; g.at = now;
    g.deck.setTempoPct(Math.abs(g.pct) <= step ? 0 : g.pct - Math.sign(g.pct) * step);
    g.pct = g.deck.tempoPct; if (!g.pct) this.home = null;
  }

  // -----------------------------------------------------------------------------------------------

  /** Where the outgoing track should start mixing out (seconds). */
  mixOutPoint(deck) {
    const planned = this.step()?.outAt;
    if (planned != null) return planned;
    if (this.auto?.plan) return this.auto.start;
    const out = deck.mixPoint('mixout');
    if (out) return out.start;
    const beatSec = deck.period || 0.5;
    const beats = this.step()?.beats ?? this.settings.mixBeats;
    // the end of the music (last phrase), not of the file: a fade or silence at the end does not count
    const phrases = deck.analysis?.phrases?.phrases ?? [];
    const end = phrases.length && phrases.at(-1).end > deck.duration * 0.5 ? Math.min(deck.duration, phrases.at(-1).end) : deck.duration;
    const at = Math.max(0, end - beats * beatSec + 0.05);
    // the start of the last whole phrase of that length on the grid: the incoming phrase runs with it
    return deck.bg ? deck.bg.floorBar(at, Math.max(1, beats / 4)) : at;
  }

  /** Where the incoming track starts: the plan's entry, its mix-in cue, or its first bar. */
  mixInPoint(deck, plan) {
    if (plan?.inAt != null) return plan.inAt;
    const mixIn = deck.mixPoint('mixin');
    if (mixIn) return mixIn.start;
    const g = deck.bg;
    if (!g) return 0;
    const b = g.floorBar(0);
    return b < -0.01 ? g.timeOf(Math.round(g.indexAt(b)) + 4) : Math.max(0, b);
  }

  /** One frame of a transition: crossfader, EQ and filter by technique (k: 0 -> 1). */
  blend(k) {
    const { style } = this.mixing;
    const from = this.cur; const to = 1 - this.cur;
    const a = from === 0 ? -1 : 1; // the outgoing side of the crossfader
    const clamp = (t) => Math.max(0, Math.min(1, t));
    const ease = (t) => { t = clamp(t); return t * t * (3 - 2 * t); }; // smoothstep: no audible corner
    const lerp = (x, y, t) => x + (y - x) * clamp(t);
    if (style === 'cut') { this.setCrossfader(-a); return; } // on the downbeat the transition starts on
    if (style === 'mashup') { this.setCrossfader(lerp(a, 0, ease(k / 0.06))); return; } // both full: the parts do the mix
    if (style === 'bass_swap') {
      // the incoming track rises without bass, the basses change hands on the middle downbeat
      // (over one beat), then the outgoing track leaves
      const beat = 1 / Math.max(4, this.mixing.beats);
      const swap = ease((k - 0.5) / beat);
      this.setCrossfader(k < 0.5 ? lerp(a, 0, ease(k / 0.5)) : lerp(0, -a, ease((k - 0.5 - beat) / (0.5 - beat))));
      this.setControl(to, 'low', 0.5 * swap);
      this.setControl(from, 'low', 0.5 * (1 - swap));
      return;
    }
    if (style === 'filter') {
      this.setControl(from, 'color', lerp(0.5, 0.92, ease(k)));      // high-pass sweep out
      this.setControl(to, 'color', lerp(0.12, 0.5, ease(k / 0.75)));  // low-pass opens, fully open before the end
    }
    this.setCrossfader(lerp(a, -a, ease(k)));
  }

  tick() {
    if (!this.active || this.starting) return;
    const from = this.decks[this.cur];
    const otherIdx = 1 - this.cur;
    const to = this.decks[otherIdx];
    if (!from.loaded) return;
    const pos = from.position();
    const next = this.nextIndex();

    if (this.mixing?.plan) { this.follow(); return; }
    if (this.mixing) {
      const t = (performance.now() - this.mixing.start) / 1000;
      const k = Math.min(1, t / this.mixing.dur);
      this.blend(k);
      if (k >= 1) this.arrive(this.mixing.nextIndex);
      return;
    }
    this.settle();

    if (next < 0) {
      if (!from.playing) this.stop();
      return;
    }
    if (from.playing) this.prepare(from, next, pos);
    // Preload the next track on the idle deck.
    if (!this.preloading && pos > Math.min(from.duration, this.mixOutPoint(from)) - PRELOAD_SEC && to.track?.id !== this.queue[next]) {
      const { run } = this; const id = this.queue[next];
      this.preloading = true;
      this.app.loadTrack(otherIdx, id).finally(() => {
        this.preloading = false;
        // refused by the load lock (someone plays on that deck): asked again; not readable: skipped
        if (this.run === run && to.track?.id !== id && !to.playing && this.queue[next] === id) { this.skip(next); this.emit(); }
      });
      return;
    }
    // Start the transition.
    if (to.track?.id === this.queue[next] && to.loaded && !to.playing && pos >= this.mixOutPoint(from)) {
      if (this.auto?.plan && to.bg) { this.enter(from, to, next, pos); return; }
      const plan = this.step(next);
      this.app.engine.setMasterDeck(this.cur);
      if (!to.sync) to.toggleSync();
      // the frame came a few ms after the exit point: the incoming track starts as far after its entry
      const late = Math.max(0, pos - this.mixOutPoint(from));
      to.seek(this.mixInPoint(to, plan) + late * (from.currentBpm / (to.originalBpm || from.currentBpm || 1)));
      let style = plan?.style ?? 'fade';
      // mashup: the outgoing track without its vocals, the incoming one as an acapella in the same key
      if (style === 'mashup') {
        if (from.stemsReady && to.stemsReady) {
          from.setStemGains([1, 1, 1, 0]); to.setStemGains([0, 0, 0, 1]);
          if (!to.keySync) to.toggleKeySync();
        } else style = 'fade'; // no stems on a deck: a plain blend
      }
      if (style === 'bass_swap') this.setControl(otherIdx, 'low', 0);
      if (style === 'filter') this.setControl(otherIdx, 'color', 0.1);
      to.play();
      const beats = style === 'cut' ? 1 : plan?.beats ?? this.settings.mixBeats;
      const dur = beats * (60 / (from.currentBpm || 120));
      this.mixing = { start: performance.now() - late * 1000, dur, nextIndex: next, style, beats };
      this.emit();
    }
  }
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
