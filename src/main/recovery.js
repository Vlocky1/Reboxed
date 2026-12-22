// The main process's side of a failure: what was playing is kept here, so that a page that dies can be
// opened again and take over (renderer/guard.js). A short diary (reboxed.log, in the app folder) says
// what gave way, without the folders of the computer.
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { Restarts } from '../shared/recovery.js';

const MOST_LINES = 400;

export class Recovery {
  /** @param {{file?: string|null}} [o] file: the diary */
  constructor({ file = null } = {}) {
    this.file = file;
    this.restarts = new Restarts();
    this.mark = null; // what the decks are doing, as the page last said
    this.lost = null; // the same, when the page died
    this.writing = Promise.resolve();
  }

  note(mark) { this.mark = mark && Array.isArray(mark.decks) ? mark : null; }

  /** The page died. @returns {boolean} may it be opened again (not when it falls again and again) */
  fell(recordings = [], now = Date.now()) {
    const again = this.restarts.ask(now);
    this.lost = this.mark || recordings.length ? { mark: this.mark, recordings } : null;
    this.mark = null;
    return again;
  }

  /** Asked once by the page that opens: what was going on when the one before it died. */
  take() { const lost = this.lost; this.lost = null; return lost; }

  log(text) {
    if (!this.file) return this.writing;
    const line = `${new Date().toISOString().slice(0, 19).replace('T', ' ')} ${withoutFolders(text).replace(/\s+/g, ' ').slice(0, 500)}\n`;
    this.writing = this.writing.then(async () => {
      await appendFile(this.file, line);
      if ((this.lines = (this.lines ?? 0) + 1) % 50 !== 1) return;
      const all = (await readFile(this.file, 'utf8')).split('\n');
      if (all.length > MOST_LINES * 1.5) await writeFile(this.file, all.slice(-MOST_LINES).join('\n'));
    }).catch(() => {});
    return this.writing;
  }
}

/** The diary can be sent to someone: a path of the computer is cut to the file's name. */
export const withoutFolders = (text) => String(text).replace(/(?:[a-z]:|file:\/\/)?[\\/](?:[^\\/:*?"<>|\r\n]+[\\/])+/gi, '…/');
