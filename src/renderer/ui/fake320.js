// "Fake 320" list: the files converted from a lower bitrate, and a button to download them again.
// A new file takes the place of the old one only when it is the same recording (compared by ear) and
// really has more highs. Cues, grid, phrases, playlists and tags stay; the old file is not deleted.
import { errText, tx } from '../../shared/i18n.js';
import { h, toast, confirmDialog } from './dom.js';
import { findOnYoutube } from '../../shared/yt-match.js';
import { isFake320 } from '../../shared/quality.js';
import { sameTake } from '../../shared/dsp/same-take.js';
import { shiftPhrases } from '../../shared/dsp/phrase.js';
import { shiftGrid } from '../../shared/beatgrid.js';
import { onTheirClock, shiftCue } from '../../shared/mp3-lead.js';
import { walkNodes } from '../../shared/source-folders.js';

const RATE = 11025;
const MORE_HIGHS = 1500; // Hz more than the old file, or the new one is not worth it
const TRIES = 3;
const WHY = {
  none: () => tx('Nothing found'), other: () => tx('Another version (edit, live, speed): not taken'), same: () => tx('Not better than your file'), error: () => tx('Download failed'),
};

/** Artist and title to search: some files hold both in the title. */
function wanted(t) {
  const parts = (t.title ?? '').split(/\s[-–]\s/);
  return !t.artist && parts.length > 1 ? { artist: parts[0], title: parts.slice(1).join(' - '), duration: t.duration } : { artist: t.artist ?? '', title: t.title ?? '', duration: t.duration };
}

export class Better {
  constructor(app) {
    this.app = app; this.queue = []; this.now = new Map(); this.count = null;
    window.rb.dl.onProgress((key, p) => {
      const run = this.now.get(key);
      if (!run) return;
      if (p.source) run.source = p.source;
      if (p.state === 'downloading') { run.pct = p.pct; this.paint(); }
    });
  }

  get lib() { return this.app.library; }
  get running() { return this.now.size > 0 || this.queue.length > 0; }

  /** @param {string[]} ids */
  async start(ids, { ask = true } = {}) {
    const list = [...new Set(ids)].filter((id) => isFake320(this.lib.get(id) ?? {}) && !this.queue.includes(id) && !this.now.has(`better:${id}`));
    if (!list.length) { toast(tx('No fake 320 in this selection')); return; }
    if (!(await this.app.downloads.tools()).ytdlp) { toast(tx('Install the download tools first (Preferences > Downloads)'), 6000); return; }
    if (ask && !(await confirmDialog(tx('Download again'), tx`Look for a better file for ${list.length} track(s)? A file is replaced only by the same version with more highs. Cues, grid and playlists stay, your old files are not deleted, and stems already made are made again.`))) return;
    this.queue.push(...list);
    this.count ??= { done: 0, better: 0 };
    if (!this.lanes) { this.lanes = 2; for (let i = 0; i < 2; i++) this.lane().finally(() => { if (!--this.lanes) this.finish(); }); }
    this.paint();
  }

  stop() { this.queue = []; for (const [key, run] of this.now) { run.stop = true; window.rb.dl.cancel(key); } this.paint(); }

  finish() {
    const c = this.count; this.count = null;
    if (c?.done) toast(tx`${c.better} of ${c.done} track(s) replaced by a better file`, 9000);
    if (this.queue.length) this.start(this.queue.splice(0), { ask: false }); else this.paint();
  }

  async lane() {
    while (this.queue.length) {
      const id = this.queue.shift(); const key = `better:${id}`; const run = { pct: 0 };
      if (!this.lib.get(id)) continue;
      this.now.set(key, run); this.paint();
      let why;
      try { why = await this.one(id, key, run); } catch (err) { console.warn('better file', errText(err)); why = 'error'; }
      this.now.delete(key);
      if (run.stop && why !== 'ok') continue;
      // refused again and again: going on would only make it last
      this.refused = why === 'error' ? (this.refused ?? 0) + 1 : 0;
      if (this.refused >= 6 && this.queue.length) { this.refused = 0; this.queue = []; toast(tx('YouTube refuses the downloads for now: stopped, try again later'), 9000); }
      this.count.done++;
      if (why === 'ok') this.count.better++; else if (this.lib.get(id)) this.lib.update(id, { noBetter: why });
      this.paint();
    }
  }

  /** The uploads that may be this track, best first, until one is the same version and better. @returns {Promise<'ok'|'none'|'other'|'same'>} */
  async one(id, key, run) {
    const want = wanted(this.lib.get(id)); const { downloads } = this.app;
    const best = await this.twice(run, () => findOnYoutube(want, (q) => downloads.ytSearch(q)));
    if (run.stop || !best || best.longer) return 'none';
    let why = null; let failed = null;
    for (const { url } of [best.item, ...(best.others ?? [])].slice(0, TRIES)) {
      if (run.stop) break;
      const item = { key, url, want: { title: want.title, artist: want.artist }, others: [] }; run.source = null;
      try {
        const file = await this.twice(run, async () => window.rb.dl.download(item, { folder: await downloads.folder(), format: downloads.cfg.format, fresh: true }));
        const r = await this.replace(id, file, run.source);
        if (r === 'ok') return r;
        why = why === 'same' ? why : r;
      } catch (err) { failed = err; }
    }
    if (!why && failed) throw failed;
    return why ?? 'none';
  }

  /** YouTube refuses now and then: asked once more, a little later. */
  async twice(run, f) {
    try { return await f(); } catch (err) {
      if (run.stop || /live/i.test(err.message)) throw err;
      await new Promise((r) => setTimeout(r, 4000));
      if (run.stop) throw err;
      return f();
    }
  }

  /** One at a time: comparing two whole tracks takes memory. */
  replace(id, file, source) {
    const turn = (this.turn ?? Promise.resolve()).then(() => this.compare(id, file, source));
    this.turn = turn.catch(() => {});
    return turn;
  }

  async compare(id, file, source) {
    const { app, lib } = this;
    const drop = async (why) => { await window.rb.trash([file]); return why; };
    if (!file || lib.idForPath(file)) throw new Error('the new file is already a track');
    try {
      await app.quietTurn();
      if (onTheirClock(lib.get(id))) await app.alignImported([id]);
      const quality = await app.analyzer.qualityOf(file);
      const old = lib.get(id);
      if (!old || onTheirClock(old)) return await drop('error');
      if (!quality || !old.quality || quality.cut < old.quality.cut + MORE_HIGHS) return await drop('same');
      const a = await app.analyzer.monoOf(old.path, RATE); const b = await app.analyzer.monoOf(file, RATE);
      const { same, shift } = sameTake(a, b, RATE);
      if (!same) return await drop('other');
      const read = await window.rb.readTags(file);
      if (read.error) throw new Error(read.error);
      // never under a deck: the sound that plays keeps its file
      while (app.engine.decks.some((d) => d.track?.id === id)) await new Promise((r) => setTimeout(r, 1000));
      await this.take(id, file, { shift, quality, source, read });
      return 'ok';
    } catch (err) { if (lib.get(id)?.path !== file) await drop('error'); throw err; }
  }

  async take(id, file, { shift, quality, source, read }) {
    const { app, lib } = this;
    const { stems } = lib.get(id);
    if (stems) await app.deleteStems([id], { ask: false }); // they were made from the sound before
    const stored = await window.rb.getAnalysis(id).catch(() => null);
    if (stored?.phrases?.edited) await window.rb.putAnalysis(id, { ...stored, phrases: { ...stored.phrases, phrases: shiftPhrases(stored.phrases.phrases, shift) } });
    const t = lib.get(id); // as it is now: a cue may have been set meanwhile
    lib.relink(id, file);
    lib.update(id, {
      replacedPath: t.path, quality, noBetter: undefined, srcKbps: source?.kbps, srcCodec: source?.codec, rbLead: 0,
      bitrate: read.bitrate, bitrateRead: true, sampleRate: read.sampleRate, kind: read.kind, fileSize: read.fileSize, duration: read.duration || t.duration, analyzed: false, wavePreview: undefined,
      cues: (t.cues ?? []).map((c) => shiftCue(c, shift)), ...(t.beatgrid ? { beatgrid: shiftGrid(t.beatgrid, shift) } : {}),
    });
    // the saved AI sets leave and enter this track at the same place of the music
    for (const n of walkNodes(lib.playlists)) {
      for (const [k, x] of Object.entries(n.mix?.transitions ?? {})) {
        const [from, to] = k.split('>');
        if (from === id && x.outAt != null) x.outAt = Math.max(0, x.outAt + shift);
        if (to === id && x.inAt != null) x.inAt = Math.max(0, x.inAt + shift);
      }
    }
    app.analyzeTracks([id]);
    if (stems) app.separateStems(id, { quality: stems === 'hq' ? 'hq' : 'fast', urgent: false, background: true });
  }

  // ---- the bar over the list ---------------------------------------------------------------------

  paint() { this.app.browser?.renderFakes?.(); }

  /** @param {() => string[]} selected ids of the rows chosen */
  bar(selected) {
    const { app, lib } = this; const all = lib.all(); const fakes = all.filter(isFake320);
    const fresh = fakes.filter((t) => !t.noBetter || t.noBetter === 'error'); const left = all.filter((t) => t.quality === undefined && !t.missing && !t.srcKbps); const checking = app.qualityAsked?.size ?? 0;
    const run = [...this.now][0];
    const text = this.running ? tx`Downloading again: ${this.count?.done ?? 0} done, ${this.queue.length + this.now.size} left${run ? ` · ${lib.get(run[0].slice(7))?.title ?? ''} ${run[1].pct ? `${Math.round(run[1].pct)}%` : ''}` : ''}`
      : checking ? tx`Checking the quality: ${checking} track(s) left`
        : fresh.length < fakes.length ? tx`${fakes.length} fake 320, ${fakes.length - fresh.length} without a better file found` : tx`${fakes.length} fake 320`;
    return h('div.fakes-bar', {}, h('span.fakes-text', {}, text), h('span.spacer'),
      checking ? h('button.dbtn', { onclick: () => { app.stopQuality(); this.paint(); } }, tx('Stop checking'))
        : left.length ? h('button.dbtn', { title: tx('Listens to every track not checked yet. You can go on mixing.'), onclick: () => { app.checkQuality(left.map((t) => t.id), { asked: true }); this.paint(); } }, tx`Check the ${left.length} other track(s)`) : null,
      this.running ? h('button.dbtn', { onclick: () => this.stop() }, tx('Stop'))
        : fakes.length ? [h('button.dbtn', { onclick: () => this.start(selected()) }, tx('Download the selection again')),
          fresh.length ? h('button.dbtn.dlc-primary', { onclick: () => this.start(fresh.map((t) => t.id)) }, tx`Download all again (${fresh.length})`) : null] : null);
  }
}

export const noBetterText = (t) => (t.noBetter ? WHY[t.noBetter]?.() ?? '' : '');
