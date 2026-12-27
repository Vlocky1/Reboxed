// Track analysis: decode, resample/band-split with OfflineAudioContext (native, fast), then
// BPM / beatgrid / key / waveform / loudness in a worker.
import { base64ToU8 } from '../../shared/dsp/waveform.js';
import { pieces, highCut } from '../../shared/dsp/quality.js';
import { measureLevel } from '../audio/level.js';

const MONO_RATE = 11025;
const BAND_RATE = 22050;
const ANALYSIS_RATE = 44100; // 22050 saves little memory and moves the beatgrid by a few ms

export const BPM_RANGES = [
  [48, 95], [58, 115], [68, 135], [70, 180], [78, 155], [88, 175], [98, 195], [108, 215], [118, 235], [128, 255],
];

export function mediaUrl(path) {
  return `media://local/${encodeURIComponent(path)}`;
}

const COMPARE_RATE = 11025; // the beat and the notes are all there, eight times less to compare

export class Analyzer {
  /** @param {BaseAudioContext} decodeCtx context used for decodeAudioData */
  constructor(decodeCtx) {
    this.decodeCtx = decodeCtx;
    this.pending = new Map();
    this.seq = 0;
    this.hire();
  }

  /** The worker that analyses. If it dies (out of memory), what it was doing fails and another one takes over. */
  hire() {
    this.worker = new Worker(new URL('./analysis-worker.js', import.meta.url), { type: 'module' });
    this.worker.onerror = (e) => {
      this.worker.terminate();
      const lost = [...this.pending.values()]; this.pending.clear();
      this.hire();
      for (const p of lost) p.reject(new Error(e.message || 'analysis stopped'));
    };
    this.worker.onmessage = (e) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data.result); else p.reject(new Error(e.data.error));
    };
  }

  /**
   * Read and decode a file. Decodes run one at a time: each one fills a processor core, and two
   * decks loaded together (or stems with a track) left too little for the sound.
   * @param {string} path @param {{onRead?: (f: number) => void, onDecode?: () => void}} [o] onRead: share of the file read (0..1)
   */
  async decode(path, { onRead, onDecode } = {}) {
    const bytes = await readFile(path, onRead);
    onDecode?.();
    const turn = this.decoding ?? Promise.resolve();
    let done;
    this.decoding = new Promise((r) => { done = r; });
    await turn;
    try { return await this.decodeCtx.decodeAudioData(bytes); } finally { done(); }
  }

  /**
   * @param {AudioBuffer} buffer
   * @param {{bpmRange?: [number, number]|null}} [opts] bpmRange: tempos to count in; null: as heard
   */
  async analyzeBuffer(buffer, opts = {}) {
    const found = this.analyzeSignals(await this.signals(buffer), opts);
    found.catch(() => {}); // reported by the line below
    const level = await measureLevel(buffer);
    return { ...await found, ...level };
  }

  /** The two signals the analysis works on, as plain arrays it can take over (no copy to the worker). */
  async signals(buffer) {
    const mono = await render(buffer, MONO_RATE, 1, (ctx, src) => src.connect(ctx.destination));
    const bands = await render(buffer, BAND_RATE, 3, (ctx, src) => {
      const merger = ctx.createChannelMerger(3);
      const mk = (type, f) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; return b; };
      const low = mk('lowpass', 200);
      const midH = mk('highpass', 200); const midL = mk('lowpass', 2000);
      const high = mk('highpass', 2000);
      src.connect(low); low.connect(merger, 0, 0);
      src.connect(midH); midH.connect(midL); midL.connect(merger, 0, 1);
      src.connect(high); high.connect(merger, 0, 2);
      merger.connect(ctx.destination);
    });
    // Copied once here, then handed over: AudioBuffer channel storage is not reliably detachable.
    return { mono: mono.getChannelData(0).slice(), bands: [0, 1, 2].map((c) => bands.getChannelData(c).slice()), highs: pieces(buffer.getChannelData(0), buffer.sampleRate) };
  }

  /** Run the analysis on signals(); the arrays go to the worker and are no longer usable here. */
  analyzeSignals({ mono, bands, highs = null }, { bpmRange = null, mode = 'normal', fixedGrid = null, phrasesOnly = false } = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({
        id, mono, monoRate: MONO_RATE, bands, bandRate: BAND_RATE,
        bpmRange: bpmRange ? { min: bpmRange[0], max: bpmRange[1] } : null, mode, fixedGrid, phrasesOnly, highs,
      }, [mono.buffer, ...bands.map((b) => b.buffer), ...(highs ? [highs.data.buffer] : [])]);
    });
  }

  /** Phrases only, on a known grid: for tracks analysed before the phrase analysis changed. */
  async phrasesFor(buffer, grid) {
    return this.analyzeSignals(await this.signals(buffer), { fixedGrid: grid, phrasesOnly: true });
  }

  /**
   * Analyse a file without loading it on a deck. It is decoded at the analysis's own quality, not the
   * sound card's (resampling to 48 kHz was over half of the decoding time), and the decoded audio is
   * released before the analysis starts: on a small computer memory counts as much as speed.
   */
  async analyzePath(path, opts) {
    const res = await fetch(mediaUrl(path));
    if (!res.ok) throw new Error(`Cannot read ${path} (${res.status})`);
    let buffer = await new OfflineAudioContext(2, 1, ANALYSIS_RATE).decodeAudioData(await res.arrayBuffer());
    const { duration } = buffer;
    const level = await measureLevel(buffer);
    const signals = await this.signals(buffer);
    buffer = null;
    return { ...await this.analyzeSignals(signals, opts), ...level, duration };
  }

  /** The sound of a file in one channel at a low rate, to compare two files. */
  async monoOf(path, rate) {
    const res = await fetch(mediaUrl(path));
    if (!res.ok) throw new Error(`Cannot read ${path} (${res.status})`);
    const buffer = await new OfflineAudioContext(1, 1, rate).decodeAudioData(await res.arrayBuffer());
    const out = buffer.getChannelData(0).slice(); const n = buffer.numberOfChannels;
    for (let c = 1; c < n; c++) { const x = buffer.getChannelData(c); for (let i = 0; i < out.length; i++) out[i] += x[i]; }
    return out;
  }

  /** Is the second file the same recording as the first (shared/dsp/same-take.js)? Listened to in the worker. */
  async compare(was, now) {
    const a = await this.monoOf(was, COMPARE_RATE); const b = await this.monoOf(now, COMPARE_RATE); const id = ++this.seq;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.worker.postMessage({ id, compare: [a, b, COMPARE_RATE] }, [a.buffer, b.buffer]); });
  }

  /** Only where the highs of a file stop (real quality), for a track analysed before 1.61.5. */
  async qualityOf(path) {
    const res = await fetch(mediaUrl(path));
    if (!res.ok) throw new Error(`Cannot read ${path} (${res.status})`);
    const buffer = await new OfflineAudioContext(2, 1, ANALYSIS_RATE).decodeAudioData(await res.arrayBuffer());
    return highCut(pieces(buffer.getChannelData(0), buffer.sampleRate));
  }
}

/** A file's bytes, read in chunks so the share read can be shown. */
async function readFile(path, onRead) {
  const res = await fetch(mediaUrl(path));
  if (!res.ok) throw new Error(`Cannot read ${path} (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (!onRead || !total || !res.body) return res.arrayBuffer();
  const out = new Uint8Array(total);
  const reader = res.body.getReader();
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > out.length) return concatTail(out.subarray(0, at), value, reader); // longer than announced
    out.set(value, at);
    at += value.length;
    onRead(at / total);
  }
  return at === total ? out.buffer : out.slice(0, at).buffer;
}

async function concatTail(head, value, reader) {
  const parts = [head, value];
  for (;;) { const { done, value: v } = await reader.read(); if (done) break; parts.push(v); }
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out.buffer;
}

async function render(buffer, rate, channels, wire) {
  const length = Math.max(1, Math.ceil(buffer.duration * rate));
  const ctx = new OfflineAudioContext({ numberOfChannels: channels, length, sampleRate: rate });
  if (channels > 1) {
    ctx.destination.channelCount = channels;
    ctx.destination.channelInterpretation = 'discrete';
  }
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  wire(ctx, src);
  src.start();
  return ctx.startRendering();
}

/** Decode stored base64 waveform into typed arrays (cached on the object). */
export function waveformArrays(analysis) {
  if (!analysis?.waveform) return null;
  if (!analysis._wf) {
    const w = analysis.waveform;
    analysis._wf = { pps: w.pps, low: base64ToU8(w.low), mid: base64ToU8(w.mid), high: base64ToU8(w.high) };
  }
  return analysis._wf;
}
