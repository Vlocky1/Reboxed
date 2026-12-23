import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finePeaks, lerpAt, spanMax, FINE_BLOCK } from '../src/shared/dsp/waveform.js';

test('fine peaks: the real wave of each band, full height at its loudest', () => {
  const rate = 44100; const n = rate * 2; const l = new Float32Array(n);
  for (let i = 0; i < n; i++) l[i] = 0.5 * Math.sin((2 * Math.PI * 60 * i) / rate); // a bass alone
  const f = finePeaks([l], rate); const [low, , high] = f.bands;
  assert.equal(f.pps, rate / FINE_BLOCK);
  assert.equal(low.max.length, Math.ceil(n / FINE_BLOCK));
  assert.ok(Math.max(...low.max) >= 126 && Math.min(...low.min) <= -126);
  // one swing = 46 points: a sine, one half up and one half down, without steps
  const swing = [...low.max.slice(2000, 2046)].map((v, i) => v + low.min[2000 + i]);
  assert.ok(swing.some((v) => v > 120) && swing.some((v) => v < -120));
  assert.ok(swing.every((v, i) => !i || Math.abs(v - swing[i - 1]) < 40), 'no step');
  assert.ok(high.max.length === low.max.length);
  // the outline stays up between two swings, and starts with the sound
  assert.ok(Math.min(...f.env.low.slice(50, 600)) > 215, `${Math.min(...f.env.low.slice(50, 600))}`);
});

test('the outline of a kick starts on the kick, not before', () => {
  const rate = 44100; const l = new Float32Array(rate); const at = 20000;
  for (let i = at; i < rate; i++) l[i] = Math.sin((2 * Math.PI * 55 * (i - at)) / rate) * Math.exp(-(i - at) / 6000);
  const { env } = finePeaks([l], rate); const k = env.low.findIndex((v) => v > 20); const sec = k / env.pps;
  assert.ok(sec > at / rate - 0.004 && sec < at / rate + 0.006, `${sec} for ${at / rate}`);
});

test('stereo is mixed to mono and silence stays flat', () => {
  const f = finePeaks([new Float32Array(1600).fill(0.5), new Float32Array(1600).fill(-0.5)], 48000);
  for (const b of f.bands) assert.ok(b.max.every((v) => v === 0) && b.min.every((v) => v === 0));
});

test('spanMax: no steps between points, no peak lost over many', () => {
  const a = Uint8Array.from([0, 100, 0, 0, 200, 0]);
  assert.equal(spanMax(a, 0.5, 1), 50);
  assert.equal(spanMax(a, 0.5, 5.5), 200);
  assert.equal(spanMax(a, 2.6, 3.4), 0);
  assert.equal(spanMax(Int8Array.from([0, -100, 0]), 0, 3, -1), 100);
});

test('lerpAt interpolates between points centred on their span', () => {
  const a = Uint8Array.from([0, 100, 200]);
  assert.equal(lerpAt(a, 0.5), 0);
  assert.equal(lerpAt(a, 1.0), 50);
  assert.equal(lerpAt(a, 2.5), 200);
  assert.equal(lerpAt(a, 10), 200);
  assert.equal(lerpAt(a, -3), 0);
});
