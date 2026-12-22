// Stem separation service: model downloads, job queue, progressive results. Stems are kept as MP3
// (or WAV) files, {drums,bass,other,vocals}.mp3 + reboxed-stems.json, one folder per track named after it:
//   <database>/stems/<track>/ (default), <custom folder>/<track>/, or <track folder>/stems/<track>/.
// The best quality replaces the previous one. Fallback when that place is not writable, and the
// cache of older versions: <app folder>/stems/<trackId>/<quality>/ (.pcm stays readable).
//   fast : Spleeter 4stems ONNX (4 x 19.7 MB, Apache-2.0 export of Deezer's MIT weights)
//   hq   : HT-Demucs v4 ONNX (166 MB, MIT)
import { utilityProcess, net, powerSaveBlocker } from 'electron';
import { createWriteStream } from 'node:fs';
import { access, copyFile, cp, mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { constants as osConstants, setPriority } from 'node:os';
import { StemLine } from './stem-line.js';

const here = dirname(fileURLToPath(import.meta.url));
const HF = 'https://huggingface.co';
export const MODELS = {
  fast: {
    label: 'FAST (Spleeter 4-stem)',
    files: ['vocals', 'drums', 'bass', 'other'].map((s) => ({
      name: `spleeter/${s}.fp16.onnx`,
      url: `${HF}/Best-Practice/spleeter-4stems-onnx/resolve/main/${s}.fp16.onnx`,
      size: { vocals: 19714141, drums: 19714140, bass: 19714139, other: 19714140 }[s],
    })),
  },
  hq: {
    label: 'HQ (HT-Demucs v4)',
    files: [{ name: 'htdemucs_fp16weights.onnx', url: `${HF}/StemSplitio/htdemucs-onnx/resolve/main/htdemucs_fp16weights.onnx`, size: 165612636 }],
  },
};

const safe = (id) => String(id).replace(/[^\w-]/g, '_');
/** Stem folder metadata file (older versions: rbclone-stems.json, meta.json). */
export const STEMS_META = 'reboxed-stems.json';
const META_FILES = [STEMS_META, 'rbclone-stems.json', 'meta.json'];
const trackName = (p) => basename(p, extname(p));
const SLICE = 1 << 16; // samples of a track sent at once to the stem process
const SILENT_MS = 5 * 60e3; // a stem process that says nothing for that long is stuck
/** Which stem process a job runs in. */
const kindOf = (job) => (job.ep === 'cuda' ? 'cuda' : 'ort');

export class StemService {
  /**
   * @param {string} appDir machine-local app folder (models, legacy cache)
   * @param {import('./storage.js').Storage} storage where stems go (database, custom folder or beside)
   */
  constructor(appDir, storage, send) {
    this.appDir = appDir;
    this.storage = storage;
    this.send = send;               // (channel, ...args) -> renderer
    this.modelDir = join(appDir, 'models');
    this.overrides = {};            // quality -> dir/file (dev & smoke tests)
    this.root = join(appDir, 'stems'); // legacy cache by track id
    this.line = new StemLine({
      start: (job) => this.startJob(job).catch((err) => this.over(job, () => job.reject(err))),
      hold: (job) => this.tell(job, 'hold'),
      go: (job) => { this.heard = Date.now(); this.calm(job); this.tell(job, 'go'); },
    });
    this.keys = 0;
    this.awake = null;              // id of the blocker that keeps the computer from sleeping
    /** Stem processes: 'ort' (bundled onnxruntime: CPU, WebGPU, DirectML) and 'cuda' (NVIDIA engine). */
    this.children = {};
    this.nvidia = null;             // NvidiaEngine, set by main.js
    this.download = null;           // {quality, received, total}
    this.fed = new Map();           // id -> {left, right}: tracks coming in from the page, piece by piece
    this.heard = 0;
    // a driver can hang without crashing: the process is stopped, the job goes on like after a crash
    setInterval(() => {
      const job = this.line.current;
      if (!job?.sent || Date.now() - this.heard < SILENT_MS) return;
      console.warn('stems: no news from the engine, stopped', job.ep, job.quality);
      this.children[kindOf(job)]?.kill();
    }, 30e3).unref();
  }

  modelPath(quality, file) {
    if (quality === 'hq') return this.overrides.hq ?? join(this.modelDir, file.name);
    return join(this.overrides.fast ?? join(this.modelDir, 'spleeter'), file.name.replace('spleeter/', ''));
  }

  async hasModel(quality) {
    for (const f of MODELS[quality].files) {
      try { if ((await stat(this.modelPath(quality, f))).size !== f.size) return false; } catch { return false; }
    }
    return true;
  }

  async status() {
    return {
      models: { fast: await this.hasModel('fast'), hq: await this.hasModel('hq') },
      downloading: this.download,
      queue: this.line.size,
      current: this.line.current ? { id: this.line.current.id, quality: this.line.current.quality } : null,
    };
  }

  async downloadModel(quality) {
    if (this.download) return false;
    const files = MODELS[quality].files;
    const total = files.reduce((a, f) => a + f.size, 0);
    this.download = { quality, received: 0, total };
    try {
      for (const f of files) {
        const dest = join(this.modelDir, f.name);
        try { if ((await stat(dest)).size === f.size) { this.download.received += f.size; continue; } } catch { /* fetch it */ }
        await mkdir(dirname(dest), { recursive: true });
        const part = `${dest}.part`;
        // a connection that dies without a word: the download fails after a minute instead of waiting for ever
        const stop = new AbortController();
        let alive = setTimeout(() => stop.abort(), 60e3);
        const res = await net.fetch(f.url, { signal: stop.signal });
        if (!res.ok) { clearTimeout(alive); throw new Error(`HTTP ${res.status} for ${f.name}`); }
        const out = createWriteStream(part);
        const reader = res.body.getReader();
        let last = 0;
        for (;;) {
          const { done, value } = await reader.read();
          clearTimeout(alive);
          if (done) break;
          alive = setTimeout(() => stop.abort(), 60e3);
          if (!out.write(value)) await new Promise((r) => out.once('drain', r));
          this.download.received += value.length;
          if (this.download.received - last > 1_000_000) { last = this.download.received; this.send('stems:download', quality, this.download.received, total); }
        }
        await new Promise((r, j) => out.end((err) => (err ? j(err) : r())));
        if ((await stat(part)).size !== f.size) { await rm(part, { force: true }); throw new Error(`${f.name}: unexpected size`); }
        await rename(part, dest);
      }
      this.send('stems:download', quality, total, total);
      return true;
    } finally {
      this.download = null;
    }
  }

  /** Legacy cache folder (by track id). */
  dirFor(id, quality) { return join(this.root, safe(id), quality); }

  /** Stems folder beside the track: <folder>/stems/<file name without extension>. */
  besideDir(trackPath) { return join(dirname(trackPath), 'stems', trackName(trackPath)); }

  /** Folder for a track in the configured place (two tracks with the same name get the id appended). */
  placeDirs(id, trackPath) {
    const root = this.storage.stemsRoot;
    if (!root) return [this.besideDir(trackPath)];
    const name = trackName(trackPath);
    return [join(root, name), join(root, `${name} [${safe(id).slice(0, 8)}]`)];
  }

  /** In a stems folder of another Reboxed (used in place after a .rbxd import)? */
  isShared(dir) { return (this.storage.cfg.stemsExtra ?? []).some((r) => dirname(dir).slice(2).toLowerCase() === r.replace(/[\\/]+$/, '').slice(2).toLowerCase()); }

  async readMeta(dir) {
    for (const file of META_FILES) {
      try { return { format: 'pcm', ...JSON.parse(await readFile(join(dir, file), 'utf8')), dir }; } catch { /* next */ }
    }
    return null;
  }

  /** A stems folder belongs to this track when it records no track or the same file name. */
  static matches(meta, trackPath) {
    return !meta.track || !trackPath || basename(meta.track).toLowerCase() === basename(trackPath).toLowerCase();
  }

  /** Best stems for a track: the configured place, beside the track, the database folder, then the legacy cache. */
  async meta(id, trackPath) {
    const dirs = [];
    if (trackPath) {
      dirs.push(...this.placeDirs(id, trackPath), this.besideDir(trackPath));
      const name = trackName(trackPath);
      dirs.push(join(this.storage.databaseDir, 'stems', name), join(this.storage.databaseDir, 'stems', `${name} [${safe(id).slice(0, 8)}]`));
    }
    dirs.push(this.dirFor(id, 'hq'), this.dirFor(id, 'fast'));
    if (trackPath) {
      // stems folders of another Reboxed, read where they are (.rbxd import); on a USB drive with
      // another letter today: the drive the track is on
      for (const root of this.storage.cfg.stemsExtra ?? []) {
        const name = trackName(trackPath);
        for (const r of new Set([root, /^[A-Za-z]:/.test(trackPath) ? trackPath.slice(0, 2) + root.slice(2) : root])) dirs.push(join(r, name), join(r, `${name} [${safe(id).slice(0, 8)}]`));
      }
    }
    for (const dir of [...new Set(dirs)]) {
      const m = await this.readMeta(dir);
      if (m && StemService.matches(m, trackPath)) return m;
    }
    return null;
  }

  /** Where a new result goes: the configured place when writable, else the app folder cache. */
  async outDirFor(job) {
    if (job.trackPath) {
      for (const dir of this.placeDirs(job.id, job.trackPath)) {
        const m = await this.readMeta(dir);
        if (m && !StemService.matches(m, job.trackPath)) continue; // another track with the same name
        try {
          await mkdir(dirname(dir), { recursive: true });
          await access(dirname(dir), 2 /* W_OK */);
          return dir;
        } catch { break; /* read-only or unplugged */ }
      }
    }
    return this.dirFor(job.id, job.quality);
  }

  /**
   * The track's file moved (relinked to a USB drive...): move its stems to where they belong now.
   * @returns {Promise<string|null>} new stems folder
   */
  async relocate(id, oldPath, newPath) {
    const m = await this.meta(id, oldPath);
    if (!m) return null;
    const target = await this.outDirFor({ id, trackPath: newPath, quality: m.quality ?? 'hq' });
    if (target.toLowerCase() !== m.dir.toLowerCase()) {
      await mkdir(dirname(target), { recursive: true });
      await rm(target, { recursive: true, force: true });
      // another Reboxed's folder: copied, never taken away from it
      if (this.isShared(m.dir)) await cp(m.dir, target, { recursive: true });
      else try { await rename(m.dir, target); } catch {
        await cp(m.dir, target, { recursive: true });
        await rm(m.dir, { recursive: true, force: true });
      }
    }
    const { dir, ...meta } = m;
    if (meta.format !== 'pcm') await writeFile(join(target, STEMS_META), JSON.stringify({ ...meta, track: newPath }));
    return target;
  }

  /**
   * Copy a track's stems folder to `dest` (sending the collection to another Reboxed).
   * @returns {Promise<{quality: string}|null>} null when the track has no stems
   */
  async exportTo(id, trackPath, dest) {
    const m = await this.meta(id, trackPath);
    if (!m || m.format === 'pcm') return null; // the old raw cache is not portable
    await mkdir(dest, { recursive: true });
    for (const f of await readdir(m.dir)) await copyFile(join(m.dir, f), join(dest, f));
    return { quality: m.quality ?? 'hq' };
  }

  /**
   * Take stems that came with a track from another Reboxed (folder `src`): copied to where this
   * library keeps stems, linked to the track's new path.
   * @returns {Promise<{quality: string, dir: string}|null>}
   */
  async adopt(id, trackPath, src) {
    const m = await this.readMeta(src);
    if (!m || m.format === 'pcm') return null;
    const quality = m.quality ?? 'hq';
    const target = await this.outDirFor({ id, trackPath, quality });
    if (target.toLowerCase() !== src.toLowerCase()) {
      await rm(target, { recursive: true, force: true });
      await mkdir(target, { recursive: true });
      for (const f of await readdir(src)) await copyFile(join(src, f), join(target, f));
    }
    const { dir, ...meta } = m;
    await writeFile(join(target, STEMS_META), JSON.stringify({ ...meta, track: trackPath }));
    return { quality, dir: target };
  }

  /** Delete a track's stems everywhere. */
  async remove(id, trackPath) {
    await rm(join(this.root, safe(id)), { recursive: true, force: true });
    for (let k = 0; k < 6; k++) {
      const m = await this.meta(id, trackPath);
      if (!m) break;
      await rm(m.dir, { recursive: true, force: true });
    }
  }

  /** Clear the legacy hidden cache; stems in the database / music folders are the DJ's files and stay. */
  async removeAll() { await rm(this.root, { recursive: true, force: true }); }

  /** Free space where the stems of a track go (bytes), null when the drive does not say. */
  async space(trackPath) {
    for (let dir = this.storage.stemsRoot ?? (trackPath ? this.besideDir(trackPath) : this.root); ; dir = dirname(dir)) {
      try { const s = await statfs(dir); return s.bavail * s.bsize; } catch { if (dir === dirname(dir)) return null; } // not made yet: its parent
    }
  }

  /**
   * One piece of a track on its way to `separate` (44.1 kHz). A track is 80 MB: copied in one go from
   * one process to the next, it held the window for 50 to 150 ms, in the middle of a mix.
   */
  feed(id, length, at, left, right) {
    let t = this.fed.get(id);
    if (!t || at === 0) { t = { left: new Float32Array(length), right: new Float32Array(length) }; this.fed.set(id, t); }
    t.left.set(left, at); t.right.set(right, at);
  }

  /**
   * Queue a separation of the track received by `feed`. Blocks are streamed to the renderer as
   * 'stems:block' while the job runs (`quiet`: only the progress, no deck holds the track).
   * `urgent`: a deck asked, it goes first; `background`: after everything else, at low priority.
   */
  separate(id, { quality = 'fast', ep = 'cpu', startSample = 0, urgent = false, background = false, quiet = false, trackPath = null, format = 'mp3', kbps = 256 } = {}) {
    const { left, right } = this.fed.get(id) ?? {};
    this.fed.delete(id);
    if (!left) return Promise.reject(new Error('no sound received'));
    return new Promise((resolve, reject) => {
      this.line.add({ key: ++this.keys, id, left, right, quality, ep, startSample, urgent, background, canHold: true, quiet, trackPath, format, kbps, resolve, reject });
    });
  }

  /** The background stands aside (paused, or a deck plays), or goes on. */
  hush(on) { this.line.hush(on); this.keepAwake(); }

  /** A computer that goes to sleep stops the separation: not while there is work. */
  keepAwake() {
    const on = !!this.line.current;
    if (on && this.awake === null) this.awake = powerSaveBlocker.start('prevent-app-suspension');
    else if (!on && this.awake !== null) { powerSaveBlocker.stop(this.awake); this.awake = null; }
  }

  /** The background works with what the computer has left; what a deck asks comes at full speed. */
  calm(job) {
    const child = this.children[kindOf(job)];
    const { PRIORITY_LOW, PRIORITY_BELOW_NORMAL, PRIORITY_NORMAL } = osConstants.priority;
    const level = !job.background ? PRIORITY_NORMAL : job.ep === 'cpu' ? PRIORITY_LOW : PRIORITY_BELOW_NORMAL;
    const set = () => { try { setPriority(child.pid, level); } catch { /* not allowed: as it is */ } };
    if (child?.pid) set(); else child?.once('spawn', set);
  }

  tell(job, type) { this.children[kindOf(job)]?.postMessage({ type, key: job.key }); }

  /**
   * A deck took the track of a quiet job: it gets the sound of the blocks still to come. `wanted`: it
   * asks for the stems, the job is no longer one of the background.
   */
  listen(id, wanted = false) {
    for (const j of this.jobsOf(id)) {
      j.quiet = false;
      if (j.sent) this.tell(j, 'listen');
      if (!wanted || j.urgent) continue;
      Object.assign(j, { urgent: true, background: false });
      this.calm(j);
      if (this.line.queue.includes(j)) { this.line.queue = this.line.queue.filter((x) => x !== j); this.line.add(j); } else this.line.pump();
    }
  }

  jobsOf(id) { return [this.line.current, this.line.aside, ...this.line.queue].filter((j) => j?.id === id); }

  /**
   * The stem process for an engine. The NVIDIA engine has its own process: it loads another
   * onnxruntime (with CUDA) than the bundled one, which a process can hold only once.
   */
  ensureChild(ep = 'cpu') {
    const kind = ep === 'cuda' ? 'cuda' : 'ort';
    if (this.children[kind]) return this.children[kind];
    const env = kind === 'cuda' ? { ...process.env, ...this.nvidia.workerEnv() } : process.env;
    const child = utilityProcess.fork(join(here, 'stems-worker.js'), [], { serviceName: kind === 'cuda' ? 'Reboxed stems (NVIDIA)' : 'Reboxed stems', env });
    this.children[kind] = child;
    child.on('message', (m) => this.onChild(m));
    child.on('exit', (code) => {
      this.children[kind] = null;
      const { aside, current: job } = this.line;
      if (aside && kindOf(aside) === kind) { // it stood aside in that process: it starts again, in front of its kind
        this.line.aside = null;
        if (aside.cancelled) aside.reject(new Error('cancelled')); else this.line.add({ ...aside }, { first: true });
      }
      if (!job || kindOf(job) !== kind) { this.line.pump(); return; }
      if (job.cancelled) this.over(job, () => job.reject(new Error('cancelled')));
      else if (job.bench) this.over(job, () => job.resolve({ crashed: true, code })); // this engine crashes on this computer: Auto avoids it
      else if (job.ep !== 'cpu') {
        this.send('stems:fallback', job.id, job.ep, job.quality); // GPU provider crashed natively: retry on CPU
        this.line.current = null;
        this.line.add({ ...job, ep: 'cpu' }, { first: true });
      } else this.over(job, () => job.reject(new Error(`Stem process exited (${code})`)));
    });
    return child;
  }

  /**
   * Re-encode the WAV stems of these tracks as MP3 (frees ~80 % of the space).
   * @param {{id: string, path: string}[]} tracks
   */
  async convertToMp3(tracks, kbps = 256) {
    const dirs = new Map();
    for (const t of tracks) {
      const m = await this.meta(t.id, t.path);
      if (m?.format === 'wav') dirs.set(m.dir.toLowerCase(), m.dir);
    }
    const report = { converted: 0, failed: 0, freed: 0, total: dirs.size };
    for (const dir of dirs.values()) {
      try {
        const r = await new Promise((resolve, reject) => {
          this.line.add({ key: ++this.keys, id: `convert:${dir}`, quality: 'convert', ep: 'cpu', convert: { dir, kbps }, resolve, reject });
        });
        report.converted++; report.freed += r.freed;
      } catch { report.failed++; }
      this.send('stems:convert', report.converted + report.failed, report.total);
    }
    return report;
  }

  /**
   * Time an engine ('cpu' | 'webgpu' | 'dml') on a model with a test mix, in the stem process.
   * @returns {Promise<{speed?: number, crashed?: boolean, error?: string}>} speed in x real time
   */
  bench(quality, ep, seconds) {
    return new Promise((resolve) => {
      this.line.add({ key: ++this.keys, id: `bench:${quality}:${ep}`, bench: true, quality, ep, seconds, resolve, reject: (err) => resolve({ error: err.message }) });
    });
  }

  /**
   * Drop a separation: waiting, it leaves the queue; running, its process is stopped (it starts
   * again for the next job). The job's promise fails with 'cancelled'.
   */
  cancel(id) {
    const jobs = this.jobsOf(id).filter((j) => !j.bench && !j.convert && !j.cancelled);
    for (const job of jobs) {
      job.cancelled = true;
      if (this.line.queue.includes(job)) { this.over(job, () => job.reject(new Error('cancelled'))); continue; }
      if (!job.sent) continue; // on its way to the engine: startJob sees it
      // alone in its process: stopped at once; else it leaves at its next step and the other one goes on
      const other = job === this.line.current ? this.line.aside : this.line.current;
      if (job === this.line.aside || (other && kindOf(other) === kindOf(job))) this.tell(job, 'drop');
      else this.children[kindOf(job)]?.kill();
    }
    return jobs.length > 0;
  }

  /** Nobody is there any more to hear the answers (the page died). */
  cancelAll() { for (const j of [...this.line.queue, this.line.aside, this.line.current]) if (j) this.cancel(j.id); }

  /** End of a job: its answer, then the next one starts. */
  over(job, answer) {
    answer();
    this.line.out(job);
    this.keepAwake();
  }

  async startJob(job) {
    this.heard = Date.now();
    this.keepAwake();
    if (job.ep === 'cuda' && !(await this.nvidia?.installed())) {
      if (job.bench) { this.over(job, () => job.resolve({ error: 'NVIDIA engine not installed' })); return; }
      job.ep = 'cpu'; // not installed (or removed): the CPU does it
    }
    if (job.bench) {
      if (!(await this.hasModel(job.quality))) { this.over(job, () => job.resolve({ error: 'model not downloaded' })); return; }
      const child = this.ensureChild(job.ep);
      this.calm(job);
      this.line.sent(job);
      child.postMessage({
        type: 'bench', key: job.key, id: job.id, quality: job.quality, ep: job.ep, seconds: job.seconds,
        modelDir: this.overrides.fast ?? join(this.modelDir, 'spleeter'), model: this.overrides.hq ?? join(this.modelDir, MODELS.hq.files[0].name),
      });
      return;
    }
    if (job.convert) {
      const child = this.ensureChild('cpu');
      this.calm(job);
      this.line.sent(job);
      child.postMessage({ type: 'convert', key: job.key, id: job.id, quality: job.quality, ...job.convert, metaFile: STEMS_META });
      return;
    }
    if (!(await this.hasModel(job.quality))) throw new Error(`${MODELS[job.quality].label} model not downloaded (Preferences > Stems)`);
    job.outDir = await this.outDirFor(job);
    if (job.cancelled) throw new Error('cancelled');
    const fastDir = this.overrides.fast ?? join(this.modelDir, 'spleeter');
    const child = this.ensureChild(job.ep);
    this.calm(job);
    for (let at = 0; at < job.left.length; at += SLICE) {
      child.postMessage({ type: 'feed', key: job.key, length: job.left.length, at, left: job.left.slice(at, at + SLICE), right: job.right.slice(at, at + SLICE) });
      if ((at / SLICE) % 4 === 3) await new Promise((r) => setImmediate(r));
      if (this.line.current !== job) return; // its process died meanwhile: 'exit' took care of the job
      if (job.cancelled) throw new Error('cancelled');
    }
    this.line.sent(job);
    child.postMessage({
      type: 'separate', key: job.key, id: job.id, quality: job.quality, quiet: job.quiet, ep: job.ep, startSample: job.startSample,
      modelDir: fastDir, model: this.overrides.hq ?? join(this.modelDir, MODELS.hq.files[0].name), outDir: job.outDir, trackPath: job.trackPath,
      format: job.format, kbps: job.kbps,
    });
    this.send('stems:job', job.id, job.quality, 'start');
  }

  onChild(m) {
    this.heard = Date.now();
    const job = [this.line.current, this.line.aside].find((j) => j && j.key === m.key);
    if (!job) return;
    if (m.type === 'held') { this.line.held(job); return; }
    if (m.type === 'block') {
      this.send('stems:block', m.id, m.quality, m.start, m.length, m.pcm, m.env, m.done, m.total);
      return;
    }
    if (m.type === 'saving') { this.send('stems:job', m.id, m.quality, 'saving', m.done, m.total); return; }
    this.over(job, () => {
      if (job.bench) job.resolve(m.type === 'done' ? { speed: m.speed } : { error: m.error });
      else if (m.type === 'done') job.resolve(job.convert ? m : { ...m.meta, dir: job.outDir });
      else job.reject(new Error(job.cancelled ? 'cancelled' : m.error));
      if (!job.convert && !job.bench) this.send('stems:job', job.id, job.quality, m.type);
    });
  }
}
