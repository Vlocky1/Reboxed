import test from 'node:test';
import assert from 'node:assert/strict';
import { Pixels, paintWave, rgbOf, STEM_RGB } from '../src/shared/wave-paint.js';

const at = (px, x, y) => [...px.data.slice((y * px.w + x) * 4, (y * px.w + x) * 4 + 4)];
const bands = (n, lo, mi = 0, hi = 0) => ({ pps: 150, low: new Uint8Array(n).fill(lo), mid: new Uint8Array(n).fill(mi), high: new Uint8Array(n).fill(hi) });

test('pixels: a column covers whole pixels, its edges are softened, nothing is written outside', () => {
  const px = new Pixels(4, 8);
  px.clear([10, 20, 30]);
  px.bar(1, 2, 2.5, 5, [210, 220, 230]);
  assert.deepEqual(at(px, 1, 3), [210, 220, 230, 255]);
  assert.deepEqual(at(px, 2, 2), [110, 120, 130, 255]); // half covered
  assert.deepEqual(at(px, 1, 5), [10, 20, 30, 255]);
  assert.deepEqual(at(px, 0, 3), [10, 20, 30, 255]);
  assert.deepEqual(at(px, 3, 3), [10, 20, 30, 255]);
  px.bar(3, 5, -4, 40, [1, 2, 3]); // past the right edge: must not wrap to the next line
  assert.deepEqual(at(px, 3, 7), [1, 2, 3, 255]);
  assert.deepEqual(at(px, 0, 7), [10, 20, 30, 255]);
});

test('waveform: as tall as the music, in the colours of the style', () => {
  const px = new Pixels(24, 100);
  const src = { duration: 60, wf: bands(9000, 255, 128, 0), fine: null, stems: null };
  paintWave(px, src, { t0: 10, spp: 0.02, dpr: 1, style: '3band', bg: [0, 0, 0] });
  assert.deepEqual(at(px, 5, 3), [29, 91, 255, 255]); // low band up to the edge
  assert.deepEqual(at(px, 5, 50), [242, 151, 31, 255]); // mids inside
  assert.deepEqual(at(px, 5, 0), [0, 0, 0, 255]); // 2 px of margin
  paintWave(px, src, { t0: 10, spp: 0.02, dpr: 1, style: 'rgb', bg: [0, 0, 0] });
  assert.equal(at(px, 5, 3)[0], 255); // bass = red
});

test('waveform: two pictures side by side are one picture', () => {
  const n = 9000; const wf = { pps: 150, low: Uint8Array.from({ length: n }, (_, i) => (i * 37) % 256), mid: Uint8Array.from({ length: n }, (_, i) => (i * 91) % 256), high: Uint8Array.from({ length: n }, (_, i) => (i * 13) % 256) };
  for (const spp of [0.0213, 0.0041]) {
    const src = { duration: 60, wf, fine: null, stems: { env: [wf.low, wf.mid, wf.high, wf.low], gains: [1, 0, 0.5, 1], pps: 150 } };
    const view = { spp, dpr: 1, style: 'rgb', bg: [11, 12, 14] };
    const whole = new Pixels(96, 40); paintWave(whole, src, { ...view, t0: 0 });
    const right = new Pixels(48, 40); paintWave(right, src, { ...view, t0: 48 * spp });
    for (let y = 0; y < 40; y += 3) for (let x = 0; x < 48; x += 5) assert.deepEqual(at(right, x, y), at(whole, x + 48, y), `${spp} ${x} ${y}`);
  }
});

test('waveform: a flat line before the start and after the end, never a crash without data', () => {
  const px = new Pixels(100, 40);
  paintWave(px, { duration: 1, wf: bands(150, 255), fine: null, stems: null }, { t0: -0.4, spp: 0.02, dpr: 1, style: 'blue', bg: [0, 0, 0] });
  assert.ok(Math.abs(at(px, 5, 20)[0] - 71) <= 1); // the line
  assert.equal(at(px, 5, 10)[0], 0);
  assert.deepEqual(at(px, 30, 10), [31, 79, 216, 255]); // the music
  assert.ok(Math.abs(at(px, 90, 20)[0] - 71) <= 1);
  paintWave(px, { duration: 1, wf: null, fine: null, stems: null }, { t0: 0, spp: 0.02, dpr: 1.25, style: 'rgb', bg: rgbOf('nonsense') });
  assert.deepEqual(at(px, 10, 10), [11, 12, 14, 255]);
  assert.equal(STEM_RGB.length, 4);
});
