// Delete music files chosen by the user: Recycle Bin first. A USB drive has none: the file is then
// only reported, and deleted for good when the user agrees (forever).
import { lstat, stat, unlink } from 'node:fs/promises';
import { extname, isAbsolute, parse } from 'node:path';
import { AUDIO_EXTENSIONS } from './scanner.js';

const there = (p) => lstat(p).then((s) => s, () => null);

/**
 * @param {string[]} paths
 * @param {{trash: (p: string) => Promise<void>, forever?: boolean}} o
 * @returns {Promise<{done: string[], noBin: string[], failed: string[]}>} done: no longer there
 */
export async function deleteFiles(paths, { trash, forever = false }) {
  const out = { done: [], noBin: [], failed: [] };
  for (const p of paths) {
    if (typeof p !== 'string' || !isAbsolute(p) || !AUDIO_EXTENSIONS.has(extname(p).toLowerCase())) { out.failed.push(p); continue; }
    const s = await there(p);
    if (!s) {
      // already gone; but a drive that is unplugged still has its files
      const drive = await stat(parse(p).root).then(() => true, () => false);
      out[drive ? 'done' : 'failed'].push(p);
      continue;
    }
    if (!s.isFile()) { out.failed.push(p); continue; }
    try { await (forever ? unlink(p) : trash(p)); } catch { /* looked at below */ }
    out[!(await there(p)) ? 'done' : forever ? 'failed' : 'noBin'].push(p);
  }
  return out;
}
