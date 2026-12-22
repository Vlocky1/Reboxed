import test from 'node:test';
import assert from 'node:assert/strict';
import { integratedLufs, kWeighting, normalizeDb } from '../src/shared/normalize.js';

const RATE = 48000;

/** Energy of each 100 ms of a stereo signal, weighted as the standard says. */
function energies(channels, rate) {
  const step = rate / 10;
  const out = new Array(Math.floor(channels[0].length / step)).fill(0);
  for (let x of channels) {
    for (const { feedforward: b, feedback: a } of kWeighting(rate)) {
      const y = new Float64Array(x.length);
      for (let i = 0; i < x.length; i++) y[i] = b[0] * x[i] + b[1] * (x[i - 1] ?? 0) + b[2] * (x[i - 2] ?? 0) - a[1] * (y[i - 1] ?? 0) - a[2] * (y[i - 2] ?? 0);
      x = y;
    }
    for (let s = 0; s < out.length; s++) for (let i = s * step; i < (s + 1) * step; i++) out[s] += (x[i] * x[i]) / step;
  }
  return out;
}
const tone = (sec, db, hz = 1000) => Float64Array.from({ length: sec * RATE }, (_, i) => 10 ** (db / 20) * Math.sin((2 * Math.PI * hz * i) / RATE));
const join = (...parts) => { const o = new Float64Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { o.set(p, at); at += p.length; } return o; };

test('loudness: the test signals of the standard (EBU Tech 3341) give what it says', () => {
  const both = (x) => integratedLufs(energies([x, x], RATE));
  assert.ok(Math.abs(both(tone(20, -23)) - -23) <= 0.1); // case 1
  assert.ok(Math.abs(both(tone(20, -33)) - -33) <= 0.1); // case 2
  // case 3: quiet parts around a loud one are left out
  assert.ok(Math.abs(both(join(tone(10, -36), tone(60, -23), tone(10, -36))) - -23) <= 0.1);
  // case 4: and nearly silent ones too
  assert.ok(Math.abs(both(join(tone(10, -72), tone(10, -36), tone(60, -23), tone(10, -36), tone(10, -72))) - -23) <= 0.1);
  assert.equal(both(new Float64Array(5 * RATE)), -70);
});

test('normalisation: each mode brings a track to its target', () => {
  const a = { lufs: -6, peak: 0.2, loudness: -7.5 };
  assert.equal(normalizeDb(a, { mode: 'off' }), 0);
  assert.equal(normalizeDb(a, { mode: 'lufs', target: -11 }), -5);
  assert.equal(normalizeDb(a, { mode: 'lufs', target: -14 }), -8);
  assert.equal(normalizeDb(a, { mode: 'peak' }), -1.2);
  assert.equal(normalizeDb(a, { mode: 'rms' }), -6.5);
});

test('normalisation: a quiet track is not turned up past its peaks, unless asked to', () => {
  const quiet = { lufs: -18, peak: -2, loudness: -20 };
  assert.equal(normalizeDb(quiet, { mode: 'lufs', target: -11 }), 2);
  assert.equal(normalizeDb(quiet, { mode: 'lufs', target: -11, safe: false }), 7);
  assert.equal(normalizeDb({ lufs: -40, peak: -25 }, { mode: 'lufs', target: -11 }), 12); // never more than 12 dB
});

test('normalisation: a track not measured yet, or silent, stays close to its own level', () => {
  assert.equal(normalizeDb(null, { mode: 'lufs' }), 0);
  assert.equal(normalizeDb({ loudness: -70 }, { mode: 'lufs' }), 0);
  assert.equal(normalizeDb({ lufs: -70, peak: -100 }, { mode: 'lufs' }), 0);
  assert.ok(normalizeDb({ loudness: -7 }, { mode: 'lufs', target: -11 }) < -4); // from the older analysis
  assert.equal(normalizeDb({ loudness: -7 }, { mode: 'peak' }), 0);
});
