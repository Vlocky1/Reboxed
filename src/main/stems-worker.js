// Electron utilityProcess: runs the stem models with onnxruntime-node on the CPU or the GPU
// (WebGPU / DirectML, or CUDA in the NVIDIA engine's own process), isolated from the main process (a native crash in a GPU driver only kills
// this process). Results stream back block by block (from the play head), then the full stems are
// written to the cache. It also times the engines on a test mix ('bench').
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  separateSpleeter, separateDemucs, stemToPcm16, stemEnvelope, vocalRegions, STEM_NAMES, STEM_RATE, ENV_PPS, SPLEETER_STEMS,
  sessionOptions, benchMix,
} from './stems-core.js';
import { wavHeader } from '../shared/wav.js';
import { STEMS_VERSION } from '../shared/stem-check.js';
import { takeOffsetOut } from '../shared/pcm.js';
import { MP3_DELAY, encodeMp3 } from '../shared/mp3.js';
import { Worker } from 'node:worker_threads';

const require = createRequire(import.meta.url);

/**
 * One stem to an MP3 file in a worker thread (here if the thread fails). pcm: Int16Array on shared
 * memory. ready(frames): that much is final, it can be encoded already; finish(path): all of it.
 */
function stemEncoder(pcm, kbps, onProgress = () => {}) {
  const w = new Worker(new URL('./mp3-worker.js', import.meta.url), { workerData: { pcm: pcm.buffer, rate: STEM_RATE, kbps } });
  const done = new Promise((resolve, reject) => {
    w.on('message', (m) => { if (m.done) resolve(); else onProgress(m.at); });
    w.once('error', reject);
    w.once('exit', (code) => reject(new Error(`MP3 encoder exited (${code})`)));
  });
  done.catch(() => {}); // looked at in finish()
  return {
    ready(to) { w.postMessage({ to }); },
    async finish(path) {
      w.postMessage({ end: path });
      try { await done; } catch { await writeFile(path, await encodeMp3(pcm, STEM_RATE, kbps)); } finally { w.terminate(); }
    },
    cancel() { w.terminate(); },
  };
}
const sharedPcm = (samples) => new Int16Array(new SharedArrayBuffer(samples * 2));
// The NVIDIA engine's process loads its own onnxruntime (with CUDA), installed in the app folder.
const ort = require(process.env.REBOXED_ORT || 'onnxruntime-node');
const sessions = new Map();

async function session(path, ep) {
  const key = `${path}|${ep}`;
  if (!sessions.has(key)) sessions.set(key, ort.InferenceSession.create(path, sessionOptions(ep)));
  return sessions.get(key);
}

/**
 * Speed of an engine on a model (x real time): FAST separates a short warm-up (shader compilation,
 * driver caches) then `seconds` of the test mix; HQ one 7.8 s segment (after a warm-up one on the
 * GPU). Sessions are released after.
 */
async function bench(m) {
  const opened = [];
  const open = async (path) => { const sess = await ort.InferenceSession.create(path, sessionOptions(m.ep)); opened.push(sess); return sess; };
  try {
    if (m.quality === 'fast') {
      const nets = {};
      for (const s of SPLEETER_STEMS) nets[s] = await open(join(m.modelDir, `${s}.fp16.onnx`));
      const warm = benchMix(2);
      await separateSpleeter(nets, ort, warm.left, warm.right, {});
      const mix = benchMix(m.seconds ?? 10);
      const t0 = performance.now();
      await separateSpleeter(nets, ort, mix.left, mix.right, {});
      return (mix.left.length / STEM_RATE) / ((performance.now() - t0) / 1000);
    }
    const sess = await open(m.model);
    const mix = benchMix(7.8);
    // GPU engines set themselves up on the first run (CUDA picks its convolution algorithms then):
    // a first, untimed pass, as for FAST.
    if (m.ep !== 'cpu') await separateDemucs(sess, ort, mix.left, mix.right, {});
    const t0 = performance.now();
    await separateDemucs(sess, ort, mix.left, mix.right, {});
    return (mix.left.length / STEM_RATE) / ((performance.now() - t0) / 1000);
  } finally {
    for (const sess of opened) { try { await sess.release(); } catch { /* already gone */ } }
  }
}

/** WAV stems folder -> MP3 (meta updated, WAV files removed once the MP3 files are written). */
async function convert(m) {
  const meta = JSON.parse(await readFile(join(m.dir, m.metaFile), 'utf8'));
  let freed = 0;
  const wavs = meta.stems.map((name) => join(m.dir, `${name}.wav`));
  await Promise.all(wavs.map(async (wav, s) => {
    const buf = await readFile(wav);
    freed += buf.byteLength;
    const bytes = (buf.byteLength - 44) & ~1;
    const pcm = sharedPcm(bytes / 2);
    new Uint8Array(pcm.buffer).set(buf.subarray(44, 44 + bytes));
    await stemEncoder(pcm, m.kbps).finish(join(m.dir, `${meta.stems[s]}.mp3`));
  }));
  await writeFile(join(m.dir, m.metaFile), JSON.stringify({ ...meta, format: 'mp3', kbps: m.kbps, mp3Delay: MP3_DELAY }));
  for (const wav of wavs) await rm(wav, { force: true });
  for (const name of meta.stems) freed -= (await stat(join(m.dir, `${name}.mp3`))).size;
  return freed;
}

const fed = new Map();  // key of the job -> the track, arriving piece by piece
const jobs = new Map(); // key -> {hold, dropped, saving, quiet, free}: what the app asks of a job at work

/** Between two steps of a job: here it stands aside for a more pressed one, or leaves. */
async function turn(job, post) {
  while (job.hold && !job.dropped) {
    post({ type: 'held' });
    await new Promise((r) => { job.free = r; });
    job.free = null;
  }
  if (job.dropped) throw new Error('cancelled');
}

process.parentPort.on('message', async (e) => {
  const m = e.data;
  if (m.type === 'feed') {
    if (m.at === 0) { fed.clear(); fed.set(m.key, { left: new Float32Array(m.length), right: new Float32Array(m.length) }); }
    const t = fed.get(m.key);
    if (t) { t.left.set(m.left, m.at); t.right.set(m.right, m.at); }
    return;
  }
  const at = jobs.get(m.key);
  if (m.type === 'listen') { if (at) at.quiet = false; return; }
  if (m.type === 'hold') { // its files are being written: the engine is free already
    if (at) { at.hold = true; if (at.saving) process.parentPort.postMessage({ key: m.key, type: 'held' }); }
    return;
  }
  if (m.type === 'go' || m.type === 'drop') { if (at) { at.hold = false; at.dropped ||= m.type === 'drop'; at.free?.(); } return; }
  if (m.type === 'convert') {
    try { process.parentPort.postMessage({ key: m.key, id: m.id, quality: m.quality, type: 'done', freed: await convert(m) }); } catch (err) {
      process.parentPort.postMessage({ key: m.key, id: m.id, quality: m.quality, type: 'error', error: String(err?.message ?? err) });
    }
    return;
  }
  if (m.type === 'bench') {
    try { process.parentPort.postMessage({ key: m.key, id: m.id, quality: m.quality, type: 'done', speed: await bench(m) }); } catch (err) {
      process.parentPort.postMessage({ key: m.key, id: m.id, quality: m.quality, type: 'error', error: String(err?.message ?? err) });
    }
    return;
  }
  if (m.type !== 'separate') return;
  const { key, id, quality } = m;
  const { left, right } = fed.get(key) ?? { left: new Float32Array(0), right: new Float32Array(0) };
  fed.delete(key);
  const n = left.length;
  const post = (msg, transfer) => process.parentPort.postMessage({ key, id, quality, ...msg }, transfer);
  const job = { hold: false, dropped: false, saving: false, quiet: !!m.quiet, free: null };
  jobs.set(key, job);
  const between = () => turn(job, post);
  let encoders = [];
  try {
    if (!n) throw new Error('no sound received');
    for (const ch of [left, right]) takeOffsetOut(ch, STEM_RATE); // as the deck does with the track
    // Full-length PCM kept here for the cache file; blocks are copied into it as they finish.
    const pcm = STEM_NAMES.map(() => sharedPcm(n * 2));
    const env = STEM_NAMES.map(() => new Uint8Array(Math.ceil((n / STEM_RATE) * ENV_PPS) + 1));
    let done = 0;
    // MP3 (default, ~5x smaller; the 4 stems are encoded in parallel) or standard 16-bit WAV files.
    // Both are usable in any DAW / DJ software. With a GPU the processor is free: the MP3 files are
    // encoded while the separation goes on, as far as the track is finished from its start.
    const format = m.format === 'wav' ? 'wav' : 'mp3';
    const coded = STEM_NAMES.map(() => 0);
    let saving = false;
    const told = () => { if (saving) post({ type: 'saving', done: coded.reduce((a, b) => a + b, 0) / coded.length, total: n }); };
    const startEncoders = () => { encoders = pcm.map((p, s) => stemEncoder(p, m.kbps ?? 256, (at) => { coded[s] = at; told(); })); };
    if (format === 'mp3' && m.ep !== 'cpu') startEncoders();
    const islands = new Map(); // finished blocks: start -> end
    let solid = 0;
    const onBlock = (start, length, stems) => {
      const blocks = stems.map((st) => stemToPcm16(st));
      blocks.forEach((b, s) => pcm[s].set(b, start * 2));
      const envs = stems.map((st, s) => {
        const ev = stemEnvelope(st, start);
        for (let i = 0; i < ev.data.length; i++) if (ev.data[i] > env[s][ev.start + i]) env[s][ev.start + i] = ev.data[i];
        return ev;
      });
      done += length;
      if (encoders.length) {
        islands.set(start, start + length);
        const before = solid;
        while (islands.has(solid)) { const end = islands.get(solid); islands.delete(solid); solid = end; }
        if (solid > before) encoders.forEach((e) => e.ready(solid));
      }
      if (job.quiet) { post({ type: 'block', start, length, pcm: null, env: null, done, total: n }); return; }
      post({ type: 'block', start, length, pcm: blocks, env: envs, done, total: n }, blocks.map((b) => b.buffer).concat(envs.map((v) => v.data.buffer)));
    };
    if (quality === 'fast') {
      const nets = {};
      for (const s of SPLEETER_STEMS) nets[s] = await session(join(m.modelDir, `${s}.fp16.onnx`), m.ep);
      await separateSpleeter(nets, ort, left, right, { startSample: m.startSample ?? 0, onBlock, between });
    } else {
      const sess = await session(m.model, m.ep);
      await separateDemucs(sess, ort, left, right, { startSample: m.startSample ?? 0, onBlock, between });
    }
    job.saving = true; // the engine is free: the job has nothing to stand aside for
    if (job.hold) post({ type: 'held' });
    // Cache: write to a temp dir then swap in, so a half-written cache is never used.
    const tmp = `${m.outDir}.part`;
    await rm(tmp, { recursive: true, force: true });
    await mkdir(tmp, { recursive: true });
    if (format === 'wav') {
      for (let s = 0; s < STEM_NAMES.length; s++) {
        await writeFile(join(tmp, `${STEM_NAMES[s]}.wav`), Buffer.concat([Buffer.from(wavHeader(pcm[s].byteLength, STEM_RATE, 2)), Buffer.from(pcm[s].buffer)]));
      }
    } else {
      if (!encoders.length) startEncoders();
      saving = true; told();
      await Promise.all(STEM_NAMES.map((name, s) => encoders[s].finish(join(tmp, `${name}.mp3`))));
    }
    const vocalsIdx = STEM_NAMES.indexOf('vocals');
    const vocalsF = [new Float32Array(n), new Float32Array(n)];
    for (let i = 0; i < n; i++) { vocalsF[0][i] = pcm[vocalsIdx][2 * i] / 32768; vocalsF[1][i] = pcm[vocalsIdx][2 * i + 1] / 32768; }
    const meta = {
      v: STEMS_VERSION, rate: STEM_RATE, frames: n, stems: STEM_NAMES, quality, ep: m.ep, format, track: m.trackPath ?? null,
      ...(format === 'mp3' ? { kbps: m.kbps ?? 256, mp3Delay: MP3_DELAY } : {}),
      vocals: vocalRegions(vocalsF),
      env: { pps: ENV_PPS, data: env.map((a) => Buffer.from(a).toString('base64')) },
    };
    await writeFile(join(tmp, 'reboxed-stems.json'), JSON.stringify(meta));
    await rm(m.outDir, { recursive: true, force: true });
    await rename(tmp, m.outDir);
    post({ type: 'done', meta });
  } catch (err) {
    encoders.forEach((e) => e.cancel());
    post({ type: 'error', error: String(err?.message ?? err) });
  } finally { jobs.delete(key); }
});
