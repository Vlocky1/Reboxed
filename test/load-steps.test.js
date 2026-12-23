import test from 'node:test';
import assert from 'node:assert/strict';
import { finePeaks, finePeaksSteps } from '../src/shared/dsp/waveform.js';
import { toCompactPcm, pcmCopySteps, interleave16Steps } from '../src/shared/pcm.js';

const noise = (n, seed = 1) => { const a = new Float32Array(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 16807) % 2147483647; a[i] = (x / 2147483647) * 2.4 - 1.2; } return a; };
const drain = (it) => { const seen = []; for (;;) { const s = it.next(); if (s.done) return { value: s.value, seen }; seen.push(s.value); } };

test('a track prepared in slices: same fine waveform, progress that rises to the end', () => {
  const l = noise(300000, 3); const r = noise(300000, 7);
  const once = finePeaks([l, r], 44100);
  const { value, seen } = drain(finePeaksSteps([l, r], 44100, 16, 1024));
  assert.deepEqual(value.bands, once.bands);
  assert.deepEqual(value.env, once.env);
  assert.equal(value.pps, once.pps);
  assert.ok(seen.length > 10 && seen.every((f, i) => f > 0 && f < 1 && (i === 0 || f > seen[i - 1])));
});

test('the deck copy in slices equals the one-shot copy (float, and 16-bit in low memory mode)', () => {
  const c = noise(700001, 11);
  const f = drain(pcmCopySteps(c, false, 4096));
  assert.ok(f.value instanceof Float32Array);
  assert.deepEqual(f.value, c.slice());
  assert.equal(f.seen.at(-1), 1);
  const s = drain(pcmCopySteps(c, true, 4096));
  assert.ok(s.value instanceof Int16Array);
  assert.deepEqual(s.value, toCompactPcm(c));
});

test('cached stem conversion in slices: interleaved 16-bit, encoder delay skipped, padded to its length', () => {
  const l = new Float32Array([0, 0, 0.5, -0.5, 1, -2]); const r = new Float32Array([0, 0, 0.25, 0.25, -1, 2]);
  const { value } = drain(interleave16Steps(l, r, 2, 5, 2));
  assert.deepEqual([...value], [16384, 8192, -16384, 8192, 32767, -32768, -32768, 32767, 0, 0]);
});
