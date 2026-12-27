// The real quality of a file: where its highs stop, and what its announced bitrate is worth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pieces, highCut } from '../src/shared/dsp/quality.js';
import { realQuality } from '../src/shared/quality.js';

/** Noise through a steep low-pass (windowed sinc), as an encoder leaves it. */
function noise(cut, rate = 44100, seconds = 12) {
  const n = rate * seconds; const x = new Float32Array(n); let s = 1;
  for (let i = 0; i < n; i++) { s = (s * 16807) % 2147483647; x[i] = (s / 2147483647 - 0.5) * 0.6; }
  if (!cut) return x;
  const L = Math.round((255 * rate) / 88200) * 2 + 1; const mid = (L - 1) / 2; const h = Float64Array.from({ length: L }, (_, i) => { const k = i - mid; const w = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / (L - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (L - 1)); return w * (k ? Math.sin(2 * Math.PI * cut * k / rate) / (Math.PI * k) : 2 * cut / rate); });
  const y = new Float32Array(n);
  for (let i = L; i < n; i++) { let v = 0; for (let k = 0; k < L; k++) v += h[k] * x[i - k]; y[i] = v; }
  return y;
}

test('where the highs stop, at any sound card rate', () => {
  for (const [cut, rate] of [[16000, 44100], [18500, 44100], [16000, 96000]]) {
    const r = highCut(pieces(noise(cut, rate, 6), rate));
    assert.ok(Math.abs(r.cut - cut) <= 500 && r.cliff > 20, `${cut} at ${rate}: ${JSON.stringify(r)}`);
  }
  assert.ok(highCut(pieces(noise(0), 44100)).cliff < 20, 'full sound: no cliff');
  assert.equal(highCut(pieces(new Float32Array(44100 * 5), 44100)), null, 'silence');
  assert.equal(highCut(pieces(new Float32Array(1000), 44100)), null, 'too short');
});

test('fake 320, real 320, lossless, unknown', () => {
  const t = (bitrate, cut, cliff = 50, o = {}) => realQuality({ path: 'x.mp3', bitrate, quality: { cut, cliff }, ...o });
  assert.deepEqual(t(320, 16000), { state: 'fake', real: 128, why: 'cut' });
  assert.deepEqual(t(320, 18500), { state: 'fake', real: 192, why: 'cut' });
  assert.equal(t(320, 20000).state, 'ok');
  assert.equal(t(320, 9800, 8).state, 'ok', 'few highs without a cliff prove nothing');
  assert.equal(t(128, 16000).state, 'ok', 'says 128, is 128');
  assert.equal(t(192, 16000).state, 'doubt');
  assert.equal(t(245, 19400).state, 'ok', 'variable bitrate');
  assert.equal(t(900, 16000, 50, { path: 'x.flac' }).state, 'fake');
  assert.equal(t(900, 21300, 27, { path: 'x.flac' }).state, 'ok', 'the top of a CD');
  assert.equal(realQuality({ path: 'x.mp3', bitrate: 320 }).state, 'unknown');
  assert.deepEqual(realQuality({ path: 'x.mp3', bitrate: 320, srcKbps: 133, quality: { cut: 20000, cliff: 40 } }), { state: 'doubt', real: 133, why: 'source' }, 'known from the download, all its highs');
  assert.equal(realQuality({ path: 'x.mp3', bitrate: 320, srcKbps: 128, quality: { cut: 16000, cliff: 40 } }).state, 'fake');
  assert.equal(realQuality({ path: 'x.m4a', bitrate: 129, srcKbps: 129 }).state !== 'fake', true, 'kept as it came');
});
