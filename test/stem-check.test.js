import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STEMS_VERSION, stemsFault } from '../src/shared/stem-check.js';
import { offsetSteps, takeOffsetOut, takeOffsetOut16 } from '../src/shared/pcm.js';

const N = 60 * 150;
const env = (fn) => Uint8Array.from({ length: N }, (_, i) => fn(i));
const wave = { pps: 150, low: env(() => 200), mid: env(() => 90), high: env(() => 60) };
const meta = (quality, data) => ({ quality, env: { pps: 150, data } });

test('stems of earlier versions: silent ones and saturated ones are found, good ones are not', () => {
  const sound = (i) => (i % 70 < 40 ? 120 : 1);
  const good = [env(sound), env(() => 40), env(() => 0), env(sound)];
  assert.equal(stemsFault(meta('fast', good), wave), null);
  const gap = (i) => (i > 3000 && i < 3100 ? 0 : 80);
  assert.equal(stemsFault(meta('fast', [env(gap), env(gap), env(gap), env(gap)]), wave), 'holes');
  assert.equal(stemsFault(meta('fast', [env(gap), env(gap), env(gap), env(() => 3)]), wave), null, 'one part still plays');
  const quiet = { ...wave, low: env((i) => (i > 2900 && i < 3200 ? 5 : 200)), mid: env((i) => (i > 2900 && i < 3200 ? 5 : 90)), high: env((i) => (i > 2900 && i < 3200 ? 5 : 60)) };
  assert.equal(stemsFault(meta('fast', [env(gap), env(gap), env(gap), env(gap)]), quiet), null, 'the track is silent there too');
  const lifted = (k) => env((i) => 60 + ((i * k) % 90));
  assert.equal(stemsFault(meta('hq', [lifted(1), lifted(3), lifted(7), lifted(11)]), wave), 'offset');
  assert.equal(stemsFault(meta('hq', good), wave), null);
  assert.equal(stemsFault({ ...meta('fast', [env(gap), env(gap), env(gap), env(gap)]), v: STEMS_VERSION }, wave), null, 'made by this version');
  assert.equal(stemsFault(null, wave), null);
  assert.equal(stemsFault({ quality: 'fast', env: null }, wave), null);
  const text = [gap, gap, gap, gap].map((f) => Buffer.from(env(f)).toString('base64'));
  assert.equal(stemsFault(meta('fast', text), wave), 'holes', 'as kept in the file');
});

test('a steady offset leaves the track, the music stays; a track without one is not touched', () => {
  const rate = 44100;
  const music = Float32Array.from({ length: rate * 4 }, (_, i) => 0.4 * Math.sin((2 * Math.PI * 60 * i) / rate));
  const shifted = music.map((v) => v + 0.3);
  const out = takeOffsetOut(shifted, rate);
  let mean = 0; let err = 0; let p = 0;
  for (let i = rate; i < out.length; i++) { mean += out[i]; err += (out[i] - music[i]) ** 2; p += music[i] ** 2; }
  assert.ok(Math.abs(mean / (out.length - rate)) < 0.002);
  assert.ok(10 * Math.log10(err / p) < -20, 'the 60 Hz tone is still there');
  assert.ok(Math.abs(out[0]) < 0.01, 'no jump at the start');
  const same = music.slice();
  assert.deepEqual(takeOffsetOut(same, rate), music);
  const it = offsetSteps(music.map((v) => v + 0.3), rate, 5000);
  let s; let last = 0;
  do { s = it.next(); if (!s.done) { assert.ok(s.value >= last); last = s.value; } } while (!s.done);
  assert.deepEqual(s.value, out, 'in small steps: the same');
  const stem = Int16Array.from({ length: 2 * rate }, (_, i) => Math.round((i % 2 ? 0 : 1600) + 3000 * Math.sin(i / 50)));
  takeOffsetOut16(stem);
  let l = 0; let r = 0; for (let i = 0; i < stem.length; i += 2) { l += stem[i]; r += stem[i + 1]; }
  assert.ok(Math.abs(l / rate) < 25 && Math.abs(r / rate) < 25, `${l / rate} ${r / rate}`);
});
