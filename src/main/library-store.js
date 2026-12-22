import { access, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join } from 'node:path';
import { rebasePaths } from '../shared/portable-paths.js';

const LIBRARY_VERSION = 1;
let tmpSeq = 0;
const writing = new Map(); // file -> its last write

/** JSON persistence in the database folder: library.json plus one analysis file per track. */
export class LibraryStore {
  /**
   * @param {string} dir database folder
   * @param {{legacyDir?: string}} [opts] where libraries saved before 1.2 lived (they record no dbDir)
   */
  constructor(dir, { legacyDir = null } = {}) {
    this.dir = dir;
    this.legacyDir = legacyDir;
    this.libraryFile = join(dir, 'library.json');
    this.analysisDir = join(dir, 'analysis');
  }

  async load() {
    await writing.get(this.libraryFile)?.catch(() => {}); // a save on its way: the file as it will be
    try {
      const raw = JSON.parse(await readFile(this.libraryFile, 'utf8'));
      // The database folder moved (or its removable drive got another letter): paths follow.
      const data = rebasePaths(raw, raw.dbDir ?? this.legacyDir, this.dir);
      this.keep(data);
      this.tidy().catch(() => {});
      return data;
    } catch (err) {
      if (err.code === 'ENOENT') return { version: LIBRARY_VERSION, tracks: [], playlists: [], settings: {} };
      throw err;
    }
  }

  async save({ tracks = [], ...rest }) {
    this.keep({ tracks });
    await this.write(rest);
  }

  /**
   * What changed since the last save: `tracks` new or changed, `gone` removed ids, `count` how many
   * there must be then. Copying and writing out a whole collection for each change held the window
   * for a moment. false: this is not the collection known here, the page must send it whole.
   */
  async saveChanges({ tracks, gone, count, ...rest }) {
    if (!this.texts) return false;
    for (const id of gone) this.texts.delete(id);
    for (const t of tracks) this.texts.set(t.id, JSON.stringify(t));
    if (this.texts.size !== count) { this.texts = null; return false; }
    await this.write(rest);
    return true;
  }

  /** The tracks as the file has them, each one ready to be written. */
  keep({ tracks }) { this.texts = new Map((tracks ?? []).map((t) => [t.id, JSON.stringify(t)])); }

  write(rest) {
    const tail = JSON.stringify({ ...rest, version: LIBRARY_VERSION, dbDir: this.dir });
    return this.writeAtomic(this.libraryFile, `{"tracks":[${[...this.texts.values()].join(',')}],${tail.slice(1)}`);
  }

  /** Saves cut short (computer switched off, Reboxed killed) leave a temporary file: useless once the library was read. */
  async tidy() {
    for (const name of await readdir(this.dir)) {
      if (!/^library\.json\.\d+-\d+\.tmp$/.test(name)) continue;
      const file = join(this.dir, name);
      if (Date.now() - (await stat(file)).mtimeMs > 3600e3) await rm(file, { force: true });
    }
  }

  /** One copy of the library as it was, before a change that goes over the whole collection. */
  async keepCopy(name) {
    await copyFile(this.libraryFile, join(this.dir, `library.${name}.json`), constants.COPYFILE_EXCL).catch((err) => { if (!['EEXIST', 'ENOENT'].includes(err.code)) throw err; });
  }

  async getAnalysis(id) {
    try {
      return JSON.parse(await readFile(this.analysisPath(id), 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async putAnalysis(id, data) {
    // queued at once (the folder is made inside the queued write): the last call is the one kept
    await this.writeAtomic(this.analysisPath(id), JSON.stringify(data));
  }

  /** Write a user-chosen file (exports, recordings). Accepts string or ArrayBuffer/typed array. */
  async writeExternal(path, data) {
    // the folder only when it is missing: mkdir on a drive root ("J:\") throws EPERM on Windows
    // even though it exists (saving at the root of a USB drive used to fail)
    await access(dirname(path)).catch(() => mkdir(dirname(path), { recursive: true }));
    if (typeof data === 'string') await writeFile(path, data);
    else if (data instanceof ArrayBuffer) await writeFile(path, Buffer.from(data));
    else await writeFile(path, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  }

  analysisPath(id) {
    return join(this.analysisDir, `${String(id).replace(/[^\w-]/g, '_')}.json`);
  }

  /** Writes of the same file run one after the other (at once, they lost each other's temporary file). */
  writeAtomic(file, text) {
    const next = (writing.get(file) ?? Promise.resolve()).catch(() => {}).then(() => this.writeNow(file, text));
    writing.set(file, next);
    const done = () => { if (writing.get(file) === next) writing.delete(file); };
    next.then(done, done);
    return next;
  }

  async writeNow(file, text) {
    await mkdir(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}-${++tmpSeq}.tmp`;
    try {
      await writeFile(tmp, text);
      await rename(tmp, file);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }
}
