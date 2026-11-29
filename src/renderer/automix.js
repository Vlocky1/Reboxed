// Automix: plays a list back to back on decks 1 and 2. The next track is preloaded, synced to
// the outgoing one and started `mixBeats` before the end, then the crossfader fades across
// over the same number of beats. With an AI plan (shared/automix-ai.js), each transition has its
// own exit / entry points, length and technique (blend, bass swap, filter, cut).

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
    const d = this.decks[this.cur];
    if (!d.playing) {
      await this.app.loadTrack(this.cur, this.queue[this.index]);
      engine.setMasterDeck(this.cur);
      this.setCrossfader(this.cur === 0 ? -1 : 1);
      d.play();
    }
    this.emit();
  }

  stop() {
    if (this.mixing) this.resetChannels();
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
    const mixSec = (this.step()?.beats ?? this.settings.mixBeats) * beatSec;
    return Math.max(0, deck.duration - mixSec - beatSec);
  }

  /** One frame of a transition: crossfader, EQ and filter by technique (k: 0 -> 1). */
  blend(k) {
    const { style } = this.mixing;
    const from = this.cur; const to = 1 - this.cur;
    const a = from === 0 ? -1 : 1; // the outgoing side of the crossfader
    const lerp = (x, y, t) => x + (y - x) * Math.max(0, Math.min(1, t));
    if (style === 'cut') { this.setCrossfader(k < 0.5 ? a : -a); return; }
    if (style === 'bass_swap') {
      // both tracks meet in the middle, the bass changes hands at half time, then the new one takes over
      this.setCrossfader(k < 0.25 ? lerp(a, 0, k / 0.25) : k < 0.75 ? 0 : lerp(0, -a, (k - 0.75) / 0.25));
      this.setControl(to, 'low', k < 0.5 ? 0 : 0.5);
      this.setControl(from, 'low', k < 0.5 ? 0.5 : 0);
      return;
    }
    if (style === 'filter') {
      this.setControl(from, 'color', lerp(0.5, 0.95, k));   // high-pass sweep out
      this.setControl(to, 'color', lerp(0.1, 0.5, k));      // low-pass opens
    }
    this.setCrossfader(lerp(a, -a, k));
  }

  tick() {
    if (!this.active) return;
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
      this.preloading = true;
      this.app.loadTrack(otherIdx, this.queue[next]).finally(() => { this.preloading = false; });
      return;
    }
    // Start the transition.
    if (to.track?.id === this.queue[next] && to.loaded && !to.playing && pos >= this.mixOutPoint(from)) {
      const plan = this.step(next);
      this.app.engine.setMasterDeck(this.cur);
      const mixIn = to.mixPoint('mixin');
      if (plan?.inAt != null) to.seek(plan.inAt);
      else if (mixIn) to.seek(mixIn.start);
      if (!to.sync) to.toggleSync();
      const style = plan?.style ?? 'fade';
      if (style === 'bass_swap') this.setControl(otherIdx, 'low', 0);
      if (style === 'filter') this.setControl(otherIdx, 'color', 0.1);
      to.play();
      const beats = style === 'cut' ? 2 : plan?.beats ?? this.settings.mixBeats;
      const dur = beats * (60 / (from.currentBpm || 120));
      this.mixing = { start: performance.now(), dur, nextIndex: next, style };
      this.emit();
    }
  }
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
