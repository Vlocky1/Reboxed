// Automix: plays a list back to back on decks 1 and 2. The next track is preloaded, synced to
// the outgoing one and started `mixBeats` before the end, then the crossfader fades across
// over the same number of beats. With an AI plan (shared/automix-ai.js), each transition has its
// own exit / entry points, length and technique (blend, bass swap, filter, cut, and Remashed's mashup:
// the incoming track's vocals alone over the outgoing instrumental, from the stems of both decks).

const PRELOAD_SEC = 45;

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
    this.settings = { mixBeats: 16, repeat: false, shuffle: false };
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
    this.mixing = null;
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
    if (this.mixing) { this.resetChannels(); this.resetStems(); }
    this.active = false;
    this.mixing = null;
    this.plan = null;
    this.emit();
  }

  setCrossfader(x) {
    this.app.engine.setCrossfader(x);
    this.app.mixer?.controls.get('crossfader')?.apply((x + 1) / 2);
  }

  /** A mixer control of a deck's channel (EQ low, COLOR), knob included; v01: 0.5 = neutral. */
  setControl(deck, name, v01) { this.app.mixer?.controls.get(`ch${deck + 1}.${name}`)?.apply(v01); }

  /** Both decks' parts back to full after a mashup. */
  resetStems() {
    for (const d of this.decks.slice(0, 2)) if (d.stemsReady && d.stemGains?.some((g) => g !== 1)) d.setStemGains([1, 1, 1, 1]);
  }

  resetChannels() {
    for (const i of [0, 1]) { this.setControl(i, 'low', 0.5); this.setControl(i, 'color', 0.5); }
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

  /** Where the outgoing track should start mixing out (seconds). */
  mixOutPoint(deck) {
    const planned = this.step()?.outAt;
    if (planned != null) return planned;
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

    if (this.mixing) {
      const t = (performance.now() - this.mixing.start) / 1000;
      const k = Math.min(1, t / this.mixing.dur);
      this.blend(k);
      if (k >= 1) {
        from.pause();
        if (from.sync) from.toggleSync();
        this.resetChannels();
        if (this.mixing.style === 'mashup') this.resetStems(); // the incoming track whole on the downbeat
        this.setCrossfader(otherIdx === 0 ? -1 : 1);
        this.cur = otherIdx;
        this.index = this.mixing.nextIndex;
        this.mixing = null;
        this.app.engine.setMasterDeck(this.cur);
        this.emit();
      }
      return;
    }

    if (next < 0) {
      if (!from.playing) this.stop();
      return;
    }
    // Preload the next track on the idle deck.
    const remaining = from.duration - pos;
    const lead = Math.max(PRELOAD_SEC, from.duration - this.mixOutPoint(from) + 15);
    if (!this.preloading && remaining < lead && to.track?.id !== this.queue[next]) {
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
