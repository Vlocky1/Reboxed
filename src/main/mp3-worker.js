// worker_thread: encodes one stem to MP3 (the stem process runs the 4 stems in parallel). The PCM is
// shared memory: {to} says it is ready up to that frame, {end: path} writes the file.
import { parentPort, workerData } from 'node:worker_threads';
import { writeFile } from 'node:fs/promises';
import { mp3Stream } from '../shared/mp3.js';

const { pcm, rate, kbps } = workerData;
const data = new Int16Array(pcm);
const STEP = rate * 5;
let at = 0;
let chain = mp3Stream(rate, kbps);
parentPort.on('message', (m) => {
  chain = chain.then(async (s) => {
    const to = m.end ? data.length >> 1 : m.to;
    while (at < to) { const next = Math.min(to, at + STEP); s.add(data, at, next); at = next; parentPort.postMessage({ at }); }
    if (m.end) { await writeFile(m.end, s.end()); parentPort.postMessage({ done: true }); }
    return s;
  });
  chain.catch((err) => { throw err; });
});
