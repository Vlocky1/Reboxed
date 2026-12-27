// The real quality of a file, whatever bitrate it announces. A lossy encoder throws away everything
// above a frequency that depends on its bitrate (16 kHz at 128 kbps, 20 kHz at 320) and leaves a
// cliff there. Converted again to 320 kbps or to FLAC, the file grows but the cliff stays: that is a
// "fake 320". A track that simply has few highs fades out slowly instead: nothing is said about it.
import { RealFft, hann } from './fft.js';

const WINDOWS = 160;
const STEP = 100;                    // Hz per band
const TOP = 22000;

/**
 * Short pieces of the sound spread over the track, enough to see its highest frequencies.
 * @param {Float32Array} x one channel at the file's own rate (or 44.1 kHz)
 */
export function pieces(x, rate) {
  const n = rate > 100000 ? 16384 : rate > 50000 ? 8192 : 4096;
  const count = Math.min(WINDOWS, Math.floor(x.length / n));
  const out = new Float32Array(count * n);
  for (let i = 0; i < count; i++) {
    const at = Math.floor(((x.length - n) * (i + 0.5)) / count);
    out.set(x.subarray(at, at + n), i * n);
  }
  return { data: out, n, rate };
}

/**
 * Where the highs stop.
 * @returns {{cut: number, cliff: number} | null} cut in Hz; cliff: how many dB the sound falls there.
 *   null: too short or too quiet to tell
 */
export function highCut({ data, n, rate }) {
  const count = data.length / n;
  if (count < 20) return null;
  const bands = Math.floor(Math.min(TOP, rate / 2 - 50) / STEP);
  const fft = new RealFft(n); const win = hann(n); const x = new Float64Array(n); const mag = new Float64Array(n / 2);
  const seen = Array.from({ length: bands }, () => []);
  for (let w = 0; w < count; w++) {
    let e = 0;
    for (let i = 0; i < n; i++) { const v = data[w * n + i]; x[i] = v * win[i]; e += v * v; }
    if (e / n < 1e-6) continue; // silence
    fft.magnitudes(x, mag);
    for (let b = 0; b < bands; b++) {
      const from = Math.ceil((b * STEP * n) / rate); const to = Math.max(from + 1, Math.ceil(((b + 1) * STEP * n) / rate));
      let p = 0;
      for (let k = from; k < to; k++) p += mag[k] * mag[k];
      seen[b].push(10 * Math.log10(p / (to - from) / (n * n) + 1e-16));
    }
  }
  if (seen[0].length < 20) return null;
  // What the band reaches in the brighter moments: highs are not there all the time.
  const level = seen.map((v) => { v.sort((a, b) => a - b); return v[Math.floor(v.length * 0.95)]; });
  const mean = (a, b) => { let s = 0; for (let i = a; i < b; i++) s += level[i]; return s / (b - a); };
  // The steepest fall between the 400 Hz before and the 400 Hz after, with (nearly) nothing above.
  let best = { cut: bands * STEP, cliff: 0 };
  for (let b = 80; b < bands - 4; b++) {
    const fall = mean(b - 4, b) - mean(b + 2, Math.min(bands, b + 6));
    if (fall > best.cliff && mean(b - 4, b) - Math.max(...level.slice(b + 2)) > fall * 0.5) best = { cut: b * STEP, cliff: fall };
  }
  return { cut: best.cut, cliff: Math.round(best.cliff) };
}
