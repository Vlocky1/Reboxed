// The stems of the whole list, in the background (button at the top right of the collection panel): one
// track after the other, with the method chosen in the Preferences. What a deck or the user asks goes
// first (main/stem-line.js); two tracks at most are in the queue, whatever the size of the collection.
// The run is kept in the settings: it goes on after a restart, until it is done or stopped.
import { errText, tx } from '../shared/i18n.js';
import { STEMS_VERSION, stemsFault } from '../shared/stem-check.js';
import { LONGEST, Pace, needsStems, newestFirst, secondsOf, stemsBytes } from '../shared/stem-batch.js';
import { waveformArrays } from './analysis/analyzer.js';
import { toast } from './ui/dom.js';

const SPARE = 1e9; // bytes left free on the drive of the stems
const IN_A_ROW = 3; // failures or files not found before it stops trying
const AWAY = () => tx('The music files are not found (drive unplugged?): the stems in the background are paused');

export class StemBatch extends EventTarget {
  constructor(app) {
    super();
    this.app = app;
    /** {ids: string[]|null (null: the whole collection), quality, paused, why, made, failed: Map(id -> reason), seen: Set, row} */
    this.job = null;
    this.running = new Map(); // track id -> seconds of music, in the stem queue
    this.pace = new Pace();
    this.hushed = false;
  }

  get lib() { return this.app.library; }
  get now() { return performance.now() / 1000; }
  /** A run is open, paused or not. */
  get active() { return !!this.job; }

  /** The method of the Preferences. Auto is FAST then HQ: for a whole list, HQ at once when it is installed. */
  async quality() {
    const mode = this.lib.settings.stemsQuality ?? 'auto';
    if (mode !== 'auto') return mode;
    return (await window.rb.stems.status()).models.hq ? 'hq' : 'fast';
  }

  list(ids) { return ids ? ids.map((id) => this.lib.get(id)).filter(Boolean) : newestFirst(this.lib.all()); }

  /** What a run would do over these tracks (null: the whole collection), for the window that asks. */
  async plan(ids = null) {
    await this.app.checkMissing();
    const quality = await this.quality();
    const list = this.list(ids);
    const todo = list.filter((t) => needsStems(t, quality));
    const seconds = todo.reduce((a, t) => a + secondsOf(t), 0);
    const engine = this.app.stemEngine(quality);
    const known = this.lib.settings.stemsBench?.[quality]?.[engine];
    return {
      quality, engine, todo, seconds,
      total: list.length,
      missing: list.filter((t) => t.missing).length,
      long: list.filter((t) => !t.missing && secondsOf(t) > LONGEST).length,
      bytes: stemsBytes(seconds, this.app.stemsFormat()),
      free: todo.length ? await window.rb.stems.space(todo[0].path).catch(() => null) : null,
      speed: this.pace.speed ?? (typeof known === 'number' ? known : null),
    };
  }

  /** Where a run is: tracks made and left, seconds left (null: not known yet). */
  state() {
    const { job } = this;
    if (!job) return null;
    const todo = this.list(job.ids).filter((t) => needsStems(t, job.quality) && !job.failed.has(t.id));
    const { speed } = this.pace;
    return { made: job.made, left: todo.length, total: job.made + todo.length, failed: job.failed.size, eta: speed ? todo.reduce((a, t) => a + secondsOf(t), 0) / speed : null,
      paused: job.paused, waits: this.hushed && !job.paused, why: job.why ?? null };
  }

  async start(ids = null) {
    if (this.job) return;
    const quality = await this.quality();
    if (this.job || !(await this.app.ensureStemModel(quality))) return;
    this.open({ ids, quality, paused: false, made: 0 });
  }

  /** At launch: the run that was under way goes on. */
  async restore() {
    const kept = this.lib.settings.stemsBatch;
    if (!kept || this.job) return;
    const quality = await this.quality();
    if (!(await window.rb.stems.status()).models[quality]) return;
    await this.app.checkMissing();
    if (this.job) return;
    const list = this.list(kept.ids ?? null);
    const left = list.filter((t) => needsStems(t, quality)).length;
    // nothing to do because the files are away: it is not over, it waits for the drive
    const away = !left && list.some((t) => t.missing && needsStems({ ...t, missing: false }, quality));
    this.open({ ids: kept.ids ?? null, quality, paused: !!kept.paused || away, why: away ? AWAY() : null, made: kept.made ?? 0 });
    if (left && !kept.paused) toast(tx`Stems in the background: going on, ${left} track(s) left`, 5000);
  }

  open(job) {
    this.job = { failed: new Map(), seen: new Set(), row: 0, why: null, ...job };
    this.pace.reset(this.now);
    clearInterval(this.timer);
    this.timer = setInterval(() => this.hush(), 1000);
    this.keep();
    this.hush();
    this.changed();
    this.feed();
  }

  pause(why = null) {
    if (!this.job) return;
    Object.assign(this.job, { paused: true, why });
    this.keep(); this.hush(); this.changed();
    if (why) { toast(why, 9000); this.app.notices?.add('stems', why, 'stems'); }
  }

  async resume() {
    const { job } = this;
    if (job?.why) await this.app.checkMissing(); // the drive may be back
    if (!job || this.job !== job) return;
    Object.assign(this.job, { paused: false, why: null, row: 0 });
    this.keep(); this.hush(); this.changed(); this.feed();
  }

  /** Forget the rest; the stems already made stay. */
  stop() {
    const ids = [...this.running.keys()];
    this.close();
    ids.forEach((id) => this.app.removeStemJob(id));
  }

  close() {
    this.job = null;
    this.running.clear();
    clearInterval(this.timer);
    this.keep(); this.hush(); this.changed();
  }

  /** Written with the library, without telling the whole interface that a setting changed. */
  keep() {
    const { stemsBatch, ...rest } = this.lib.settings;
    const { job } = this;
    if (!job && !stemsBatch) return;
    this.lib.settings = job ? { ...rest, stemsBatch: { ids: job.ids, paused: job.paused, made: job.made } } : rest;
    this.lib.scheduleSave();
  }

  /** Paused, or a deck plays and the background is to wait meanwhile: the track at work stands aside too. */
  hush() {
    const on = !!this.job && (this.job.paused || (!!this.lib.settings.stemsWaitDecks && this.app.engine.decks.some((d) => d.playing)));
    if (on === this.hushed) return;
    this.hushed = on;
    window.rb.stems.hush(on);
    if (!on) this.pace.reset(this.now);
    this.changed();
    this.app.onStemsChange();
  }

  changed() { this.dispatchEvent(new Event('change')); }

  /** Keep one track at work and one ready behind it. */
  async feed() {
    if (this.feeding) return;
    this.feeding = true;
    let end = false;
    try {
      while (this.job && !this.job.paused && this.running.size < 2) {
        const { job } = this;
        job.quality = await this.quality(); // it may have been changed in the Preferences
        const t = await this.next(job);
        if (this.job !== job || job.paused) continue;
        if (!t) { end = !this.running.size; break; }
        if (!(await this.room(t))) { job.seen.delete(t.id); continue; }
        if (this.job !== job || job.paused) { job.seen.delete(t.id); continue; }
        this.running.set(t.id, secondsOf(t));
        this.app.separateStems(t.id, { quality: job.quality, urgent: false, background: true })
          .then((meta) => this.result(t.id, { meta }), (error) => this.result(t.id, { error }));
      }
    } catch (err) { console.warn('stems in the background', err); } finally { this.feeding = false; }
    if (end && this.job && !this.job.paused && !this.running.size) this.finish(); else this.changed();
  }

  /** The next track to do: those without stems first, then those whose stems need to be made again. */
  async next(job) {
    const mine = (t) => !t.missing && !t.noStems && !job.seen.has(t.id) && !this.app.stemJobs.has(t.id);
    for (const t of this.list(job.ids)) {
      if (!mine(t) || !needsStems(t, job.quality)) continue;
      if (this.job !== job || job.paused) return null;
      job.seen.add(t.id);
      if (!(await this.there(t, job))) continue;
      const meta = await window.rb.stems.meta(t.id, t.path).catch(() => null);
      if (meta && (job.quality === 'fast' || meta.quality === 'hq') && !(await this.faulty(t, meta))) { // already there (made elsewhere)
        this.lib.update(t.id, { stems: meta.quality ?? 'hq' });
        continue;
      }
      return t;
    }
    for (const t of this.list(job.ids)) {
      if (!mine(t) || !t.stems || secondsOf(t) > LONGEST) continue;
      if (this.job !== job || job.paused) return null;
      job.seen.add(t.id);
      const meta = await window.rb.stems.meta(t.id, t.path).catch(() => null);
      if ((!meta || await this.faulty(t, meta)) && await this.there(t, job)) return t;
    }
    return null;
  }

  /** Stems made before 1.58.2 can be silent or saturated. */
  async faulty(t, meta) {
    if (meta.v >= STEMS_VERSION) return false;
    return !!stemsFault(meta, waveformArrays(await window.rb.getAnalysis(t.id)));
  }

  /** Is the file there? Several away in a row: the drive was unplugged, the rest waits for it. */
  async there(t, job) {
    if ((await window.rb.existsMany([t.path]))[0]) { job.away = 0; return true; }
    job.away = (job.away ?? 0) + 1;
    if (job.away < IN_A_ROW) { this.lib.update(t.id, { missing: true }); return false; }
    job.seen.delete(t.id);
    this.pause(AWAY());
    return false;
  }

  async room(t) {
    const free = await window.rb.stems.space(t.path).catch(() => null);
    if (free === null || free > SPARE + stemsBytes(secondsOf(t), this.app.stemsFormat())) return true;
    this.pause(tx('The drive of the stems is almost full: the stems in the background are paused'));
    return false;
  }

  /** The end of a separation (every one is told here, those of others are left alone). */
  result(id, { meta = null, error = null, cancelled = false } = {}) {
    if (!this.running.has(id)) return;
    const music = this.running.get(id);
    this.running.delete(id);
    const { job } = this;
    if (!job) return;
    if (meta) {
      job.made++; job.row = 0;
      this.pace.add(this.now, music);
    } else if (!cancelled) {
      job.failed.set(id, errText(error ?? ''));
      if (++job.row >= IN_A_ROW && !job.paused) this.pause(tx`Several tracks in a row could not be separated, the stems in the background are paused: ${errText(error ?? '')}`);
    }
    this.keep();
    this.feed();
  }

  finish() {
    const { made, failed } = this.job;
    this.close();
    const names = [...failed.keys()].slice(0, 3).map((id) => this.lib.get(id)?.title).filter(Boolean).join(', ');
    const text = failed.size ? tx`Stems in the background: ${made} track(s) done, ${failed.size} could not be separated (${names}${failed.size > 3 ? '…' : ''})` : tx`Stems in the background: all done, ${made} track(s)`;
    toast(text, 9000);
    this.app.notices?.add('stems', text);
  }
}
