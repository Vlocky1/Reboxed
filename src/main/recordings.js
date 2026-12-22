// Mixes being recorded: 16-bit stereo WAV, written as they come. The header follows every two seconds, so
// a mix cut short (power, crash) still opens, up to there.
import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { wavHeader } from '../shared/wav.js';

const HEAD = 44;
const EVERY = 8; // parts of a quarter of a second between two headers

export class Recordings {
  /** @param {() => string} folder where they go */
  constructor(folder) { this.folder = folder; this.list = new Map(); this.seq = 0; }

  /** @returns {Promise<{id: string, path: string}>} */
  async start(name, rate = 44100) {
    const dir = this.folder();
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${String(name).replace(/[^\w.-]/g, '_')}.wav`);
    const r = { fh: await open(path, 'w'), path, bytes: 0, rate, parts: 0, chain: Promise.resolve() };
    await this.head(r);
    const id = `${Date.now()}-${++this.seq}`;
    this.list.set(id, r);
    return { id, path };
  }

  head(r) { return r.fh.write(Buffer.from(wavHeader(r.bytes, r.rate, 2)), 0, HEAD, 0); }

  /** @param {string} id @param {ArrayBufferView} data interleaved samples */
  write(id, data) {
    const r = this.list.get(id);
    if (!r) return undefined;
    const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    r.chain = r.chain.then(() => r.fh.write(buf, 0, buf.length, HEAD + r.bytes)).then(async () => {
      r.bytes += buf.length;
      if (++r.parts % EVERY === 0) await this.head(r);
    });
    return r.chain;
  }

  /** @returns {Promise<{path: string, bytes: number}|null>} */
  async end(id) {
    const r = this.list.get(id);
    if (!r) return null;
    this.list.delete(id);
    await r.chain.catch(() => {}); // a full disk: what was written is kept
    await this.head(r);
    await r.fh.close();
    return { path: r.path, bytes: r.bytes };
  }

  /** All of them, when the page that recorded is gone. */
  async endAll() { return (await Promise.all([...this.list.keys()].map((id) => this.end(id).catch(() => null)))).filter(Boolean); }
}
