// Waveform data: per-point peaks of three frequency bands (low / mid / high), Uint8 scaled.

export const WAVEFORM_PPS = 150; // points per second, same density as Rekordbox's detail waveform

/**
 * @param {Float32Array[]} bands [low, mid, high] filtered signals at `sampleRate`
 * @param {number} sampleRate
 * @param {number} [pps]
 * @returns {{pps: number, low: Uint8Array, mid: Uint8Array, high: Uint8Array}}
 */
export function reduceBands(bands, sampleRate, pps = WAVEFORM_PPS) {
  const len = bands[0].length;
  const points = Math.ceil((len / sampleRate) * pps);
  const peaks = bands.map(() => new Float32Array(points));
  for (let b = 0; b < bands.length; b++) {
    const src = bands[b];
    const out = peaks[b];
    for (let p = 0; p < points; p++) {
      const a = Math.floor((p * sampleRate) / pps);
      const z = Math.min(len, Math.floor(((p + 1) * sampleRate) / pps));
      let m = 0;
      for (let i = a; i < z; i++) { const v = Math.abs(src[i]); if (v > m) m = v; }
      out[p] = m;
    }
  }
  const scaled = peaks.map((arr) => {
    // Scale to the 99.5th percentile so a single spike doesn't flatten the whole band.
    const sorted = Float32Array.from(arr).sort();
    const ref = sorted[Math.floor(sorted.length * 0.995)] || sorted[sorted.length - 1] || 1;
    const u8 = new Uint8Array(arr.length);
    for (let i = 0; i < arr.length; i++) u8[i] = Math.min(255, Math.round((arr[i] / ref) * 255));
    return u8;
  });
  return { pps, low: scaled[0], mid: scaled[1], high: scaled[2] };
}

export const FINE_BLOCK = 16; // samples per point of the fine waveform: ~2756 points/s
const ENV_POINTS = 8; // points of the fine waveform per point of its outline: ~345 outline points/s
// how long the outline of a band stays up after a peak: between two swings of a bass, it must not fall
const HOLD_SEC = [0.012, 0.004, 0.002]; const FALL_SEC = [0.03, 0.016, 0.01];

/**
 * Fine waveform, the only source of the big one at every zoom: the real low, mid and high waves (min
 * and max of each every FINE_BLOCK samples) and their outline, each band scaled like the stored
 * analysis (99.5th percentile = full height).
 * @param {Float32Array[]} channels 1 or 2 channels
 * @param {number} sampleRate
 * @returns {{pps: number, bands: {min: Int8Array, max: Int8Array}[], env: {pps: number, low: Uint8Array, mid: Uint8Array, high: Uint8Array}}}
 */
export function finePeaks(channels, sampleRate, block = FINE_BLOCK) {
  return runSteps(finePeaksSteps(channels, sampleRate, block));
}

/** A generator run to the end in one go: its return value. */
export function runSteps(it) {
  for (;;) { const s = it.next(); if (s.done) return s.value; }
}

/** Second-order low / high-pass (same response as the browser filters of the analysis). */
function secondOrder(type, freq, rate) {
  const w = (2 * Math.PI * Math.min(freq, rate * 0.45)) / rate; const c = Math.cos(w); const al = Math.sin(w) / (2 * 10 ** (1 / 20));
  const k = type === 'low' ? 1 - c : 1 + c; const a0 = 1 + al;
  return { b0: k / 2 / a0, b1: (type === 'low' ? k : -k) / a0, a1: (-2 * c) / a0, a2: (1 - al) / a0 };
}

/**
 * finePeaks() in steps: yields its progress (0..1) every `step` points, returns the same result.
 * A track loading while another plays is prepared a slice at a time (see renderer/audio/pace.js).
 */
export function* finePeaksSteps(channels, sampleRate, block = FINE_BLOCK, step = 4096) {
  const [l, r = channels[0]] = channels;
  const n = Math.ceil(l.length / block);
  const lo = [0, 1, 2].map(() => new Float32Array(n)); const hi = [0, 1, 2].map(() => new Float32Array(n));
  const L = secondOrder('low', 200, sampleRate); const M = secondOrder('high', 200, sampleRate);
  const T = secondOrder('low', 2000, sampleRate); const H = secondOrder('high', 2000, sampleRate);
  let l1 = 0; let l2 = 0; let m1 = 0; let m2 = 0; let t1 = 0; let t2 = 0; let h1 = 0; let h2 = 0; // filter states
  for (let p = 0, i = 0; p < n; p++) {
    let ln = 0; let lx = 0; let mn = 0; let mx = 0; let hn = 0; let hx = 0;
    for (const end = Math.min(l.length, i + block); i < end; i++) {
      const v = (l[i] + r[i]) * 0.5 + 1e-20; // never so small that the processor slows down
      const a = L.b0 * v + l1; l1 = L.b1 * v - L.a1 * a + l2; l2 = L.b0 * v - L.a2 * a;
      const b = M.b0 * v + m1; m1 = M.b1 * v - M.a1 * b + m2; m2 = M.b0 * v - M.a2 * b;
      const c = T.b0 * b + t1; t1 = T.b1 * b - T.a1 * c + t2; t2 = T.b0 * b - T.a2 * c;
      const d = H.b0 * v + h1; h1 = H.b1 * v - H.a1 * d + h2; h2 = H.b0 * v - H.a2 * d;
      if (a < ln) ln = a; else if (a > lx) lx = a;
      if (c < mn) mn = c; else if (c > mx) mx = c;
      if (d < hn) hn = d; else if (d > hx) hx = d;
    }
    lo[0][p] = ln; hi[0][p] = lx; lo[1][p] = mn; hi[1][p] = mx; lo[2][p] = hn; hi[2][p] = hx;
    if (p % step === step - 1) yield (p / n) * 0.9;
  }
  const bands = []; const env = []; const envPps = sampleRate / block / ENV_POINTS; const ne = Math.ceil(n / ENV_POINTS);
  for (let k = 0; k < 3; k++) {
    // full height: like the analysis, from the peaks of 1/150 s
    const w = Math.max(1, Math.round(sampleRate / block / WAVEFORM_PPS)); const peaks = new Float32Array(Math.ceil(n / w));
    for (let p = 0; p < n; p++) { const v = Math.max(-lo[k][p], hi[k][p]); const q = (p / w) | 0; if (v > peaks[q]) peaks[q] = v; }
    peaks.sort(); const ref = Math.max(1e-6, peaks[Math.floor(peaks.length * 0.995)] || peaks[peaks.length - 1] || 1);
    yield 0.9 + k * 0.03;
    const min = new Int8Array(n); const max = new Int8Array(n); const out = new Uint8Array(ne);
    for (let p = 0; p < n; p++) { min[p] = Math.max(-127, Math.round((lo[k][p] / ref) * 127)); max[p] = Math.min(127, Math.round((hi[k][p] / ref) * 127)); }
    const hold = Math.round(HOLD_SEC[k] * envPps); const fall = Math.exp(-1 / (FALL_SEC[k] * envPps));
    let v = 0; let kept = 0;
    for (let q = 0; q < ne; q++) {
      let m = 0;
      for (let p = q * ENV_POINTS, end = Math.min(n, p + ENV_POINTS); p < end; p++) m = Math.max(m, max[p], -min[p]);
      m *= 255 / 127;
      if (m >= v) { v = m; kept = hold; } else if (kept > 0) kept--; else v = Math.max(m, v * fall);
      out[q] = Math.round(v);
    }
    bands.push({ min, max }); env.push(out);
    yield 0.92 + k * 0.03;
  }
  return { pps: sampleRate / block, bands, env: { pps: envPps, low: env[0], mid: env[1], high: env[2] } };
}

/**
 * The highest point of the line that joins the points, between two positions: neither steps when
 * there are fewer points than pixels, nor a lost peak when there are more.
 */
export function spanMax(arr, a, b, sign = 1) {
  let m = Math.max(sign * lerpAt(arr, a), sign * lerpAt(arr, b));
  for (let i = Math.max(0, Math.ceil(a - 0.5)), end = Math.min(arr.length - 1, Math.floor(b - 0.5)); i <= end; i++) { const v = sign * arr[i]; if (v > m) m = v; }
  return m;
}

/** Linear interpolation of a point array at a fractional position (points are centred on their span). */
export function lerpAt(arr, pos) {
  const x = pos - 0.5;
  const i = Math.floor(x);
  if (i < 0) return arr[0] ?? 0;
  if (i >= arr.length - 1) return arr[arr.length - 1] ?? 0;
  const f = x - i;
  return arr[i] + (arr[i + 1] - arr[i]) * f;
}

/**
 * Loudness estimate (RMS in dBFS over blocks above a gate) for auto-gain.
 * @param {Float32Array} samples mono
 * @param {number} sampleRate
 */
export function loudnessDb(samples, sampleRate) {
  const block = Math.round(sampleRate * 0.4);
  const values = [];
  for (let i = 0; i + block <= samples.length; i += block) {
    let s = 0;
    for (let j = i; j < i + block; j++) s += samples[j] * samples[j];
    const db = 10 * Math.log10(s / block + 1e-12);
    if (db > -70) values.push(db);
  }
  if (values.length === 0) return -70;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const gated = values.filter((v) => v > mean - 10);
  const energy = gated.reduce((a, v) => a + 10 ** (v / 10), 0) / gated.length;
  return Math.round(10 * Math.log10(energy) * 10) / 10;
}

export const PREVIEW_COLS = 120;

/**
 * Small whole-track waveform kept on the track for the browser's Preview column: PREVIEW_COLS
 * columns of [low, mid, high] peaks, one base64 string (~480 characters).
 * @param {{low: Uint8Array, mid: Uint8Array, high: Uint8Array}} wf decoded band peaks
 */
export function wavePreview(wf, cols = PREVIEW_COLS) {
  const n = wf.low.length;
  if (!n) return '';
  const out = new Uint8Array(cols * 3);
  [wf.low, wf.mid, wf.high].forEach((band, b) => {
    for (let c = 0; c < cols; c++) {
      const a = Math.floor((c * n) / cols);
      const z = Math.max(a + 1, Math.floor(((c + 1) * n) / cols));
      let m = 0;
      for (let i = a; i < z && i < n; i++) if (band[i] > m) m = band[i];
      out[c * 3 + b] = m;
    }
  });
  return u8ToBase64(out);
}

/** Base64 encoding that works for large arrays in browsers too. */
export function u8ToBase64(u8) {
  if (typeof Buffer !== 'undefined') return Buffer.from(u8).toString('base64');
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}

export function base64ToU8(b64) {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
  const s = atob(b64);
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}
