// Builds the live frames for visual apps (Relighted) while one listens: decks, mixer values and the
// controller events since the last frame. Stem levels come from the stems' loudness curves.
const STEM_ORDER = ['drums', 'bass', 'other', 'vocals']; // deck.stemEnv order

export class LiveLink {
  constructor(app) {
    this.app = app;
    this.events = [];
    this.timer = null;
    this.listeners = 0;
  }

  /** A controller event (from the Pioneer / rekordbox-mapping driver). */
  event(ev) {
    if (!this.timer || !ev?.name) return;
    const e = { name: String(ev.name), deck: Number.isInteger(ev.deck) ? ev.deck : null };
    if (typeof ev.press === 'boolean') e.press = ev.press;
    if (Number.isFinite(ev.value01)) e.value01 = Math.round(ev.value01 * 1000) / 1000;
    if (Number.isFinite(ev.delta)) e.delta = ev.delta;
    if (this.events.length < 400) this.events.push(e);
  }

  setListeners(n) {
    this.listeners = n;
    if (n > 0 && !this.timer) this.timer = setInterval(() => this.tick(), 33);
    if (!n && this.timer) { clearInterval(this.timer); this.timer = null; this.events = []; }
  }

  stems(d) {
    if (!d.stemEnv || !d.stemEnvPps) return null;
    const i = Math.max(0, Math.floor(d.position() * d.stemEnvPps));
    const o = {};
    STEM_ORDER.forEach((s, k) => { const env = d.stemEnv[k]; o[s] = env && i < env.length ? Math.round((env[i] / 255) * (d.stemGains?.[k] ?? 1) * 1000) / 1000 : 0; });
    return o;
  }

  frame() {
    const { engine, mixer } = this.app;
    const lv = engine.levels();
    const decks = engine.decks.map((d, i) => {
      if (!d.loaded) return { loaded: false, playing: false, level: 0 };
      const bb = d.barBeat?.() ?? null;
      return {
        loaded: true, playing: !!d.playing, bpm: Math.round((d.currentBpm || 0) * 100) / 100,
        phase: Math.round((d.phase?.() ?? 0) * 1000) / 1000, beat: bb?.beat ?? 1, bar: bb?.bar ?? 0,
        level: Math.round(Math.min(1, lv.channels[i] ?? 0) * 1000) / 1000,
        stems: this.stems(d), title: d.track?.title ?? '', artist: d.track?.artist ?? '',
      };
    });
    const ev = this.events; this.events = [];
    return { t: Date.now(), master: engine.masterDeckIndex ?? null, level: Math.round(Math.min(1, lv.master) * 1000) / 1000, decks, mixer: { ...(mixer?.values ?? {}) }, events: ev };
  }

  tick() {
    try { window.rb.live.frame(this.frame()); } catch (err) { console.warn('live link', err); }
  }
}
