import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { encodeMp3 } from '../src/shared/mp3.js';

test('stem encoded while it is separated: same file as in one go, with progress', async () => {
  const rate = 44100; const n = rate * 12 + 777;
  const pcm = new Int16Array(new SharedArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) { pcm[2 * i] = 9000 * Math.sin(i / 20); pcm[2 * i + 1] = 7000 * Math.sin(i / 33); }
  const whole = await encodeMp3(pcm, rate, 256);
  assert.ok(Math.abs(whole.length - (n / rate) * 32000) < 3000, 'constant 256 kb/s');
  assert.equal(whole[0], 0xff);
  const dir = await mkdtemp(join(tmpdir(), 'rb-mp3-'));
  try {
    const w = new Worker(new URL('../src/main/mp3-worker.js', import.meta.url), { workerData: { pcm: pcm.buffer, rate, kbps: 256 } });
    const seen = [];
    await new Promise((resolve, reject) => {
      w.on('error', reject);
      w.on('message', (m) => { if (m.done) resolve(); else seen.push(m.at); });
      w.postMessage({ to: 100001 }); w.postMessage({ to: 400000 }); w.postMessage({ end: join(dir, 'a.mp3') });
    });
    await w.terminate();
    assert.deepEqual(seen.slice(0, 1), [100001]);
    assert.equal(seen.at(-1), n);
    const file = await readFile(join(dir, 'a.mp3'));
    assert.ok(file.equals(Buffer.from(whole)), 'identical');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
