// The .rbxd file on disk. Layout: "RBXD0001", then entries one after the other:
//   u32 header length, header JSON {t: type, k: key, n: bytes}, n bytes (gzip)
// types: manifest (first), analysis (key = track id), art (key = file name), end (last: a file cut
// short is refused). Entries are compressed one by one, so reading the manifest stays quick and a
// collection of any size never has to fit in memory.
import { open, mkdir, readFile, rename, rm, writeFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { checkManifest } from '../shared/rbxd.js';

const zip = promisify(gzip); const unzip = promisify(gunzip);
const MAGIC = Buffer.from('RBXD0001');
const MAX = { manifest: 1 << 29, analysis: 1 << 26, art: 1 << 24 }; // unpacked bytes an entry may hold

/**
 * @param {string} file @param {object} manifest
 * @param {{analysis: (id: string) => Promise<object|null>, progress?: (done: number, total: number) => void}} o
 */
export async function writeRbxd(file, manifest, { analysis, progress = () => {} }) {
  const part = `${file}.part`;
  await access(dirname(file)).catch(() => mkdir(dirname(file), { recursive: true }));
  const fh = await open(part, 'w');
  const report = { tracks: manifest.tracks.length, analyses: 0, covers: 0 };
  const entry = async (t, k, data) => {
    const body = await zip(data); const head = Buffer.from(JSON.stringify({ t, k, n: body.length }));
    const len = Buffer.alloc(4); len.writeUInt32LE(head.length);
    return Buffer.concat([len, head, body]);
  };
  try {
    await fh.write(MAGIC);
    // covers by name: the paths of this computer stay out of the file
    const covers = new Map();
    const tracks = manifest.tracks.map((t) => { if (!t.artwork) return t; const k = basename(t.artwork); covers.set(k, t.artwork); return { ...t, artwork: k }; });
    await fh.write(await entry('manifest', '', JSON.stringify({ ...manifest, tracks })));
    for (let i = 0; i < tracks.length; i += 8) {
      const parts = await Promise.all(tracks.slice(i, i + 8).map(async (t) => {
        const a = await analysis(t.id).catch(() => null);
        return a ? entry('analysis', t.id, JSON.stringify(a)) : null;
      }));
      for (const p of parts) if (p) { await fh.write(p); report.analyses++; }
      progress(Math.min(i + 8, tracks.length), tracks.length);
    }
    for (const [k, path] of covers) {
      const data = await readFile(path).catch(() => null);
      if (data) { await fh.write(await entry('art', k, data)); report.covers++; }
    }
    await fh.write(await entry('end', '', JSON.stringify(report)));
    await fh.close();
    await rename(part, file);
    return report;
  } catch (err) {
    await fh.close().catch(() => {});
    await rm(part, { force: true }).catch(() => {});
    throw err;
  }
}

/** Every entry in turn; fn(header, read) may skip reading the body. Returns true when the end is there. */
async function eachEntry(file, fn) {
  const fh = await open(file, 'r');
  try {
    const size = (await fh.stat()).size;
    const get = async (pos, n) => { const b = Buffer.alloc(n); const { bytesRead } = await fh.read(b, 0, n, pos); if (bytesRead !== n) throw new Error('This Reboxed collection file is cut short'); return b; };
    if (size < 12 || !(await get(0, 8)).equals(MAGIC)) throw new Error('This is not a Reboxed collection file');
    let pos = 8;
    while (pos < size) {
      const hl = (await get(pos, 4)).readUInt32LE();
      if (hl > 4096) throw new Error('This Reboxed collection file is damaged');
      const head = JSON.parse((await get(pos + 4, hl)).toString());
      const at = pos + 4 + hl;
      if (!Number.isInteger(head.n) || head.n < 0 || at + head.n > size) throw new Error('This Reboxed collection file is cut short');
      if (head.t === 'end') return true;
      const read = async () => unzip(await get(at, head.n), { maxOutputLength: MAX[head.t] ?? 1 << 20 });
      if (await fn(head, read) === false) return false;
      pos = at + head.n;
    }
    throw new Error('This Reboxed collection file is cut short');
  } finally { await fh.close(); }
}

/** The manifest (the whole file is walked once, so a cut file is refused before anything changes). */
export async function readRbxd(file) {
  let manifest = null; let analyses = 0;
  await eachEntry(file, async (head, read) => {
    if (head.t === 'manifest' && !manifest) manifest = JSON.parse((await read()).toString());
    if (head.t === 'analysis') analyses++;
  });
  checkManifest(manifest);
  return { manifest, analyses };
}

/**
 * Bring the analyses and covers in. ids: track id of the file -> id here (tracks left out are skipped).
 * @returns {{analysed: string[], covers: Record<string, string>}} ids here that got their analysis; cover name -> file
 */
export async function unpackRbxd(file, ids, { putAnalysis, artworkDir, progress = () => {} }) {
  const analysed = []; const covers = {}; const total = Object.keys(ids).length;
  await eachEntry(file, async (head, read) => {
    if (head.t === 'analysis' && Object.hasOwn(ids, head.k)) {
      await putAnalysis(ids[head.k], JSON.parse((await read()).toString()));
      analysed.push(ids[head.k]);
      if (analysed.length % 10 === 0) progress(analysed.length, total);
    } else if (head.t === 'art') {
      const data = await read();
      if (data[0] !== 0xff || data[1] !== 0xd8) return; // thumbnails are JPEG, nothing else is written
      // Reboxed's own name, or a name made from the content: never a path from the file
      const name = /^[0-9a-f]{20}\.jpg$/.test(head.k) ? head.k : `${createHash('sha1').update(data).digest('hex').slice(0, 20)}.jpg`;
      const path = join(artworkDir, name);
      await mkdir(artworkDir, { recursive: true });
      await access(path).catch(() => writeFile(path, data));
      covers[head.k] = path;
    }
  });
  return { analysed, covers };
}
