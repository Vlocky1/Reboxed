// Keeps the set going when something around the page gives way: the sound card unplugged, the computer
// put to sleep, the graphics driver started again, a picture that fails, the page itself. Each case ends
// on its own; a short message says what happened.
import { tx } from '../shared/i18n.js';
import { FramePace, deckMark, placeNow } from '../shared/recovery.js';
import { toast } from './ui/dom.js';

const EVERY = 500; // ms between two looks at the sound clock
const STILL = 3; // looks without the clock moving: the output is dead

export class Guard {
  constructor(app) {
    this.app = app;
    this.faults = new Map(); // "part: message" -> how many times
    this.away = new Set(); // outputs chosen in Preferences that are not plugged in: 'master', 'phones', 'copy'
    this.pace = new FramePace();
    this.still = 0;
    this.lastFrame = performance.now();
  }

  start() {
    const { ctx } = this.app.engine;
    ctx.addEventListener('error', () => { this.log('sound output lost'); this.outputs().then(() => this.reopen()); });
    ctx.addEventListener('statechange', () => { if (!['running', 'closed'].includes(ctx.state)) this.wake(); });
    navigator.mediaDevices?.addEventListener('devicechange', () => { clearTimeout(this.plugged); this.plugged = setTimeout(() => this.outputs(), 500); });
    window.rb.guard?.onWake(() => { this.log('computer awake'); this.wake(); });
    window.rb.guard?.onDisplayLost(() => { this.log('graphics restarted'); this.redraw(); });
    window.addEventListener('unhandledrejection', (e) => this.log(`promise: ${e.reason?.message ?? e.reason}`));
    setInterval(() => this.watch(), EVERY);
    setInterval(() => this.note(), 1000);
    // no picture any more (screen off, window covered by a driver message): the mix goes on without them
    setInterval(() => { if (performance.now() - this.lastFrame > 200) this.app.beat(performance.now()); }, 50);
  }

  log(what) { window.rb.guard?.log(String(what).slice(0, 400)); }

  // ---- pictures ---------------------------------------------------------------------------------

  /** Run one part of a picture (or of the mix): if it fails, it costs itself, not the others nor the next picture. */
  run(name, fn, arg) {
    try { fn(arg); } catch (err) {
      const key = `${name}: ${err?.message ?? err}`; const n = (this.faults.get(key) ?? 0) + 1;
      this.faults.set(key, n);
      if (n === 1) { console.error(name, err); this.log(`${key} ${String(err?.stack ?? '').split('\n')[1]?.trim() ?? ''}`); }
    }
  }

  /** A picture was drawn. Slow ones for a few seconds: fewer lights, until it goes better. */
  drawn(now) {
    this.lastFrame = performance.now();
    if (document.hidden) return;
    const say = this.pace.add(now);
    if (!say) return;
    this.log(`lights: ${say}`);
    document.documentElement.toggleAttribute('data-anim-less', say === 'less');
    this.app.applyLook();
    if (say === 'less' && !this.told) { this.told = true; toast(tx('The computer is busy: fewer lights for now, they come back on their own'), 5000); }
  }

  /** The graphics driver started again: what was drawn once and kept is blank, everything is drawn anew. */
  redraw() {
    window.dispatchEvent(new Event('reboxed-theme'));
    this.app.browser?.renderBody();
    this.app.deckViews?.forEach((v) => v.refresh());
  }

  // ---- sound ------------------------------------------------------------------------------------

  wake() {
    const { ctx } = this.app.engine;
    if (ctx.state === 'closed') return;
    Promise.resolve(ctx.resume()).catch((err) => this.log(`resume: ${err.message}`));
  }

  /** Is the sound still going out? */
  watch() {
    const { ctx } = this.app.engine; const t = ctx.currentTime;
    this.still = t === this.clock ? this.still + 1 : 0;
    this.clock = t;
    if (ctx.state === 'closed' || !this.still || this.still % STILL) return;
    if (ctx.state !== 'running') { this.wake(); return; }
    this.log('sound clock stopped');
    this.reopen();
  }

  /** Close the output and open it again: the card's driver started again, or the computer was asleep. */
  async reopen() {
    const { engine } = this.app; const { ctx } = engine;
    try {
      if (ctx.setSinkId) { const id = typeof ctx.sinkId === 'string' ? ctx.sinkId : ''; await engine.changeSink({ type: 'none' }); await engine.changeSink(id); }
      await ctx.resume();
    } catch (err) {
      this.log(`output opened again: ${err.message}`);
      await engine.setMasterDevice('').catch(() => {});
      this.wake();
    }
  }

  /**
   * The outputs chosen in Preferences against those plugged in: one that went away gives way to the
   * computer's own, and takes its place again when it is back.
   */
  async outputs() {
    const { engine, library } = this.app; const s = library.settings;
    const there = new Set((await engine.outputDevices()).map((d) => d.deviceId));
    const list = [
      ['master', s.masterDevice, async (id) => { if (!id) engine.setOutputLayout('stereo'); await engine.setMasterDevice(id); if (id && s.outputLayout === 'quad') engine.setOutputLayout('quad'); },
        tx('The sound card of the master was unplugged: the sound comes out of the computer until it is back')],
      ['phones', s.phonesDevice, (id) => engine.setPhonesDevice(id), tx('The headphones output was unplugged')],
      ['copy', s.masterCopyDevice === 'default' ? '' : s.masterCopyDevice, (id) => engine.setMasterCopyDevice(id), null],
    ];
    for (const [name, id, set, message] of list) {
      if (!id || id === 'default') continue;
      const gone = !there.has(id);
      if (gone === this.away.has(name)) continue;
      this.log(`${name} output ${gone ? 'unplugged' : 'back'}`);
      try {
        await set(gone ? '' : id);
        if (gone) { this.away.add(name); if (message) toast(message, 7000); } else { this.away.delete(name); toast(tx('Sound card back: the sound goes out of it again'), 4000); }
      } catch (err) { this.log(`${name} output: ${err.message}`); }
    }
    this.wake();
  }

  /** What the sound missed since the start: {events, ms}, null when the browser does not count it. */
  dropouts() {
    const s = this.app.engine.ctx.playbackStats;
    return s ? { events: s.underrunEvents, ms: Math.round(1000 * s.underrunDuration) } : null;
  }

  // ---- after a crash of the page ----------------------------------------------------------------

  /** Tell the main process what is playing: if this page dies, the next one takes over from there. */
  note() { // every second
    const { engine, automix } = this.app;
    const decks = engine.decks.map(deckMark);
    if (!decks.some(Boolean)) { if (this.noted) { this.noted = null; window.rb.guard?.mark(null); } return; }
    const mark = {
      decks, master: engine.masterDeckIndex, recording: engine.recording,
      automix: automix.active && !automix.starting ? automix.mark() : null,
    };
    const same = JSON.stringify(mark);
    if (same === this.noted) return;
    this.noted = same;
    window.rb.guard?.mark({ ...mark, t: Date.now() });
  }

  /** The page before this one died in the middle of a set: put the decks back where the music would be. */
  async takeOver() {
    const lost = await window.rb.guard?.take?.().catch(() => null);
    if (!lost) return false;
    const { app } = this; const { mark, recordings = [] } = lost;
    for (const r of recordings) await app.keepRecording(r).catch((err) => this.log(`recording: ${err.message}`));
    if (!mark) return false;
    if (mark.recording) await app.toggleRecording().catch(() => {});
    const late = () => (Date.now() - mark.t) / 1000;
    const order = mark.decks.map((m, i) => ({ m, i })).filter((x) => x.m && app.library.get(x.m.id));
    if (mark.automix) order.sort((a, b) => Number(b.i === mark.automix.cur) - Number(a.i === mark.automix.cur));
    else order.sort((a, b) => Number(b.m.playing) - Number(a.m.playing)); // what people hear first
    for (const { m, i } of order) {
      const deck = app.engine.decks[i];
      await app.loadTrack(i, m.id);
      if (deck.track?.id !== m.id) continue;
      if (m.range) deck.setTempoRange(m.range);
      if (m.keyLock !== deck.keyLock) deck.toggleKeyLock();
      deck.setTempoPct(m.tempo ?? 0);
      if (Number.isFinite(m.cue)) deck.cuePoint = m.cue;
      const at = placeNow(m, late());
      if (at >= deck.duration) continue; // it ended meanwhile
      deck.seek(at);
      if (m.playing) deck.play();
    }
    if (mark.automix) app.automix.takeOver(mark.automix);
    if (mark.master !== null) app.engine.setMasterDeck(mark.master);
    for (const { m, i } of order) if (m.sync && !app.engine.decks[i].sync && i !== mark.master) app.engine.decks[i].toggleSync();
    this.log(`took over ${order.length} deck(s) after ${late().toFixed(1)} s`);
    toast(tx('Reboxed had a fault and started again: the decks are back where the music was'), 7000);
    return true;
  }
}
