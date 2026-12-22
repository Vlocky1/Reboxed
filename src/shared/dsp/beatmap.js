// What each beat of a track sounds like: how loud each band is, where it attacks inside the beat, its
// harmony and its colour. The first beat of the bar and the phrases are both read from this table.
import { RealFft, hann } from './fft.js';
import { quantile, rises } from './attacks.js';

/** Values per beat: 3 levels, 3 × 4 attacks (one per sixteenth), 12 notes, 8 colours. */
export const DIM = 35;
export const LEVEL = 0; export const ATTACK = 3; export const CHROMA = 15; export const COLOUR = 27;

/** Edges (Hz) of the 8 bands that tell one instrument from another. */
const EDGES = [150, 300, 500, 800, 1250, 1900, 2800, 4000, 5400];
const FFT = 4096;

/**
 * @param {Float32Array} mono @param {number} rate its sample rate
 * @param {ReturnType<import('./attacks.js').envelopes>} env
 * @param {(i: number) => number} timeOf time (s) of beat i
 * @param {number} count beats @param {Float32Array[]} [attack] rises of the bands, when already made
 * @returns {Float32Array} count × DIM: levels in dB under the loud part of the track (-1 = 40 dB under),
 *   attacks 0..1, harmony of length 1, colours in dB like the levels
 */
export function beatMap(mono, rate, env, timeOf, count, attack = null) {
  const out = new Float32Array(count * DIM);
  const bands = [env.low, env.mid, env.high];
  const loud = bands.map((e) => quantile(e, 0.95) || 1e-9);
  attack ??= bands.map((e) => rises(e));
  const sharp = attack.map((a) => { const peaks = []; for (let i = 1; i < a.length - 1; i++) if (a[i] > 0.3 && a[i] >= a[i - 1] && a[i] > a[i + 1]) peaks.push(a[i]); return quantile(Float32Array.from(peaks), 0.8) || 1; });
  const win = hann(FFT); const spectrum = new RealFft(FFT); const x = new Float64Array(FFT); const mags = new Float64Array(FFT / 2);
  const hz = rate / FFT;
  const note = Int8Array.from({ length: FFT / 2 }, (_, k) => { const f = k * hz; return f >= 60 && f <= 2000 ? ((Math.round(69 + 12 * Math.log2(f / 440)) % 12) + 12) % 12 : -1; });
  const band = Int8Array.from({ length: FFT / 2 }, (_, k) => { const f = k * hz; let b = -1; while (b + 1 < EDGES.length && f >= EDGES[b + 1]) b++; return b < 8 ? b : -1; });
  const near = Math.round(0.02 * env.rate);
  const colour = Array.from({ length: 8 }, () => new Float32Array(count));
  for (let i = 0; i < count; i++) {
    const t0 = timeOf(i); const t1 = timeOf(i + 1); const at = i * DIM;
    const a = Math.max(0, Math.round(t0 * env.rate)); const z = Math.min(env.n, Math.max(a + 1, Math.round(t1 * env.rate)));
    for (let b = 0; b < 3; b++) {
      let s = 0; for (let k = a; k < z; k++) s += bands[b][k] * bands[b][k];
      out[at + LEVEL + b] = Math.max(-1, (10 * Math.log10(s / Math.max(1, z - a) / (loud[b] * loud[b]) + 1e-9)) / 40);
      for (let q = 0; q < 4; q++) {
        const c = Math.round((t0 + ((t1 - t0) * q) / 4) * env.rate); let m = 0;
        for (let k = Math.max(0, c - near); k <= Math.min(env.n - 1, c + near); k++) if (attack[b][k] > m) m = attack[b][k];
        out[at + ATTACK + 4 * b + q] = Math.min(1.5, m / sharp[b]);
      }
    }
    const s0 = Math.round(t0 * rate);
    if (s0 < 0 || s0 + 512 > mono.length) continue;
    for (let k = 0; k < FFT; k++) x[k] = (mono[s0 + k] ?? 0) * win[k];
    spectrum.magnitudes(x, mags);
    const c = new Float64Array(12); const e = new Float64Array(8);
    for (let k = 1; k < FFT / 2; k++) { if (note[k] >= 0) c[note[k]] += mags[k]; if (band[k] >= 0) e[band[k]] += mags[k] * mags[k]; }
    const len = Math.hypot(...c) || 1;
    for (let k = 0; k < 12; k++) out[at + CHROMA + k] = c[k] / len;
    for (let k = 0; k < 8; k++) colour[k][i] = Math.sqrt(e[k]);
  }
  for (let k = 0; k < 8; k++) {
    const ref = quantile(colour[k], 0.95) || 1e-9;
    for (let i = 0; i < count; i++) out[i * DIM + COLOUR + k] = Math.max(-1, (20 * Math.log10(colour[k][i] / ref + 1e-9)) / 40);
  }
  return out;
}
