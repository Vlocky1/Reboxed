// How loud a decoded track is: its loudness to the ear (LUFS) and its highest sample. Measured a
// minute at a time, in short slices: nothing waits for it and a long mix costs no more memory.
import { integratedLufs, kWeighting } from '../../shared/normalize.js';
import { Pacer } from './pace.js';

const RATE = 22050;
const PART = 60; // seconds
const PRE = 0.3; // seconds heard before each part, for the filters to settle
const STEP = RATE / 10;

function* peakSteps(channels, from, to) {
  let m = 0;
  for (const x of channels) {
    for (let i = from; i < to;) {
      const end = Math.min(to, i + 200000);
      for (; i < end; i++) { const v = x[i] < 0 ? -x[i] : x[i]; if (v > m) m = v; }
      yield 0;
    }
  }
  return m;
}

function* energySteps(channels, skip, out, gain) {
  const n = Math.floor((channels[0].length - skip) / STEP);
  for (let s = 0; s < n; s++) {
    let e = 0;
    for (const x of channels) for (let i = skip + s * STEP, z = i + STEP; i < z; i++) e += x[i] * x[i];
    out.push((e * gain) / STEP);
    if (s % 40 === 39) yield 0;
  }
}

/** @param {AudioBuffer} buffer @returns {Promise<{lufs: number, peak: number}>} LUFS, dBFS */
export async function measureLevel(buffer) {
  const pacer = new Pacer();
  const count = Math.min(2, buffer.numberOfChannels);
  const raw = Array.from({ length: count }, (_, c) => buffer.getChannelData(c));
  const energies = [];
  let peak = 0;
  for (let t = 0; t < buffer.duration; t += PART) {
    const pre = t > 0 ? PRE : 0;
    const length = Math.min(PART, buffer.duration - t);
    peak = Math.max(peak, await pacer.run(peakSteps(raw, Math.floor(t * buffer.sampleRate), Math.min(buffer.length, Math.floor((t + length) * buffer.sampleRate)))));
    const frames = Math.floor((pre + length) * RATE);
    if (frames < STEP) break;
    const ctx = new OfflineAudioContext({ numberOfChannels: count, length: frames, sampleRate: RATE });
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    let node = src;
    for (const f of kWeighting(RATE)) { const w = ctx.createIIRFilter(f.feedforward, f.feedback); node.connect(w); node = w; }
    node.connect(ctx.destination);
    src.start(0, t - pre);
    const heard = await ctx.startRendering();
    // a mono file comes out of both speakers: it counts twice
    await pacer.run(energySteps(Array.from({ length: count }, (_, c) => heard.getChannelData(c)), Math.round(pre * RATE), energies, count === 1 ? 2 : 1));
  }
  return { lufs: integratedLufs(energies), peak: Math.round(200 * Math.log10(Math.max(peak, 1e-5))) / 10 };
}
