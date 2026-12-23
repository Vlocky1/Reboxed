import test from 'node:test';
import assert from 'node:assert/strict';
import { finePeaks } from '../src/shared/dsp/waveform.js';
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

/** What is on a picture: the colours seen (roughly), and how high each one goes. */
const seen = (px) => { const m = new Map(); for (let y = 0; y < px.h; y++) for (let x = 0; x < px.w; x++) { const [r, g, b] = at(px, x, y); if (r + g + b < 60) continue; const k = [r, g, b].map((v) => v >> 5).join(); m.set(k, (m.get(k) ?? 0) + 1); } return m; };

test('zooming shows no colour that was not there: hats alone never turn into a bass', () => {
  const rate = 44100; const l = new Float32Array(rate * 8); let x = 5;
  for (let i = 0; i < l.length; i++) { // hats (noise over 6 kHz, roughly) every half second
    x = (x * 16807) % 2147483647; const n = (x / 2147483647) * 2 - 1; l[i] = (i % 2 ? n : -n) * 0.4 * Math.exp(-(i % 22050) / 1500);
  }
  const fine = finePeaks([l], rate); fine.bands[0].min.fill(0); fine.bands[0].max.fill(0); fine.env.low.fill(0);
  for (const spp of [0.03, 0.008, 0.002, 0.0005, 0.0002]) {
    const px = new Pixels(400, 100); paintWave(px, { duration: 8, wf: null, fine, stems: null }, { t0: 1, spp, dpr: 1, style: '3band', bg: [0, 0, 0] });
    for (let i = 0; i < px.data.length; i += 4) assert.ok(!(px.data[i + 2] > 200 && px.data[i] < 60), `bass colour at ${spp}`);
  }
});

test('zooming keeps the colours of a mix in RGB: what is seen close is seen from afar', () => {
  const rate = 44100; const l = new Float32Array(rate * 16); let x = 9;
  for (let i = 0; i < l.length; i++) {
    x = (x * 16807) % 2147483647; const n = (x / 2147483647) * 2 - 1; const k = i % 22050; const o = (i + 11025) % 22050;
    l[i] = 0.8 * Math.sin((2 * Math.PI * 55 * k) / rate) * Math.exp(-k / 4000) + 0.3 * (i % 2 ? n : -n) * Math.exp(-o / 1500);
  }
  const fine = finePeaks([l], rate); const src = { duration: 16, wf: null, fine, stems: null };
  const at0 = (spp, w) => { const px = new Pixels(w, 120); paintWave(px, src, { t0: 2, spp, dpr: 1, style: 'rgb', bg: [0, 0, 0] }); return seen(px); };
  const far = at0(0.01, 600); // 6 s
  for (const spp of [0.004, 0.001, 0.0004]) {
    const near = at0(spp, Math.round(2 / spp)); const all = [...near.values()].reduce((a, b) => a + b, 0);
    const close = (k) => { const c = k.split(',').map(Number); return [...far.keys()].some((f) => f.split(',').every((v, i) => Math.abs(v - c[i]) <= 1)); };
    const odd = [...near].filter(([k]) => !close(k)).reduce((a, [, n]) => a + n, 0) / all;
    assert.ok(odd < 0.03, `${(odd * 100).toFixed(1)} % of new colours at ${spp}`);
  }
});

test('zoomed in on a 4K screen, the edge of a bass has no steps', () => {
  const rate = 44100; const l = Float32Array.from({ length: rate * 2 }, (_, i) => 0.6 * Math.sin((2 * Math.PI * 50 * i) / rate));
  const px = new Pixels(1200, 300); paintWave(px, { duration: 2, wf: null, fine: finePeaks([l], rate), stems: null }, { t0: 1, spp: 1 / 3840, dpr: 1.5, style: '3band', bg: [0, 0, 0] });
  const top = Array.from({ length: 1200 }, (_, c) => { let sum = 0; for (let y = 0; y < 150; y++) sum += at(px, c, y)[2] / 255; return sum; }); // height with its soft edge
  let flat = 0; let moves = 0;
  for (let c = 1; c < 1200; c++) { const d = Math.abs(top[c] - top[c - 1]); assert.ok(d < 20, `step of ${d}`); if (top[c] > 20 && top[c] < 130) { moves++; if (d < 0.2) flat++; } }
  assert.ok(moves > 300 && flat / moves < 0.08, `${flat} flat of ${moves}`);
});
