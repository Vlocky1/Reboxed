// Beats of a tempo that moves, one after the other (a real drummer).
//
// Dynamic programming over an onset envelope (Ellis 2007): each frame's score is its
// onset strength plus the best previous beat's score, penalised by how far the interval
// deviates (log-ratio) from the local beat period. The local period comes from windowed
// autocorrelation around the global tempo, so gradual tempo changes are followed.
import { onsetEnvelope, detrend } from './onset.js';

function normalise(a) {
  let m = 0; let s = 0;
  for (const v of a) { m += v; }
  m /= a.length || 1;
  for (const v of a) s += (v - m) ** 2;
  const sd = Math.sqrt(s / (a.length || 1)) || 1;
  return Float32Array.from(a, (v) => v / sd);
}

/** Local beat period (frames) every `hop` frames, searched within ±maxDev of p0. */
function localPeriods(env, rate, p0, { winSec = 8, hopSec = 1, maxDev = 0.15 } = {}) {
  const win = Math.round(winSec * rate);
  const hop = Math.round(hopSec * rate);
  const lo = Math.floor(p0 * (1 - maxDev)); const hi = Math.ceil(p0 * (1 + maxDev));
  const centres = []; const periods = [];
  for (let c = 0; c < env.length; c += hop) {
    const a = Math.max(0, c - win / 2); const b = Math.min(env.length, c + win / 2);
    let best = p0; let bestV = -Infinity;
    const ac = new Float64Array(hi + 2);
    for (let lag = lo - 1; lag <= hi + 1; lag++) {
      let s = 0;
      for (let i = a + lag; i < b; i++) s += env[i] * env[i - lag];
      ac[lag] = s;
    }
    for (let lag = lo; lag <= hi; lag++) {
      // Prefer the global period slightly to avoid locking to noise.
      const v = ac[lag] * (1 - 0.3 * Math.abs(lag - p0) / p0);
      if (v > bestV) { bestV = v; best = lag; }
    }
    // Parabolic refinement.
    const y0 = ac[best - 1]; const y1 = ac[best]; const y2 = ac[best + 1];
    const d = y0 - 2 * y1 + y2;
    centres.push(c);
    periods.push(best + (d < 0 ? (0.5 * (y0 - y2)) / d : 0));
  }
  // Median smoothing (5 points) to reject outliers.
  const smooth = periods.map((_, i) => {
    const w = periods.slice(Math.max(0, i - 2), i + 3).sort((x, y) => x - y);
    return w[w.length >> 1];
  });
  return (frame) => {
    const k = Math.min(smooth.length - 1, Math.max(0, Math.round(frame / hop)));
    return smooth[k];
  };
}

/**
 * @param {Float32Array} samples mono
 * @param {number} sampleRate
 * @param {number} bpm global tempo (from exactTempo)
 * @returns {number[]} beat times in seconds
 */
export function trackBeatsDynamic(samples, sampleRate, bpm, { tightness = 100 } = {}) {
  const { env: raw, low: rawLow, rate, offsetSec } = onsetEnvelope(samples, sampleRate);
  const full = normalise(detrend(raw, rate));
  const low = normalise(detrend(rawLow, rate));
  const env = Float32Array.from(full, (v, i) => low[i] + 0.25 * v);
  const p0 = (rate * 60) / bpm;
  const periodAt = localPeriods(env, rate, p0);
  const n = env.length;
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  for (let t = 0; t < n; t++) {
    const p = periodAt(t);
    const from = Math.max(0, Math.round(t - 2 * p));
    const to = Math.round(t - p / 2);
    let best = 0; let arg = -1;
    for (let prev = from; prev <= to; prev++) {
      const dev = Math.log((t - prev) / p);
      const v = score[prev] - tightness * dev * dev;
      if (arg < 0 || v > best) { best = v; arg = prev; }
    }
    score[t] = env[t] + (arg >= 0 ? best : 0);
    back[t] = arg;
  }
  // Start from the best-scoring frame within the last beat period.
  const lastP = periodAt(n - 1);
  let t = n - 1;
  for (let i = Math.max(0, Math.round(n - lastP)); i < n; i++) if (score[i] > score[t]) t = i;
  const frames = [];
  while (t >= 0) { frames.push(t); t = back[t]; }
  frames.reverse();
  const times = frames.map((f) => f / rate + offsetSec);
  return smoothBeats(times);
}

/** Local linear fit (±4 beats) to remove frame-quantisation jitter while keeping tempo drift. */
export function smoothBeats(times, half = 4) {
  const n = times.length;
  return times.map((_, i) => {
    const a = Math.max(0, i - half); const b = Math.min(n - 1, i + half);
    let sx = 0; let sy = 0; let sxx = 0; let sxy = 0; let k = 0;
    for (let j = a; j <= b; j++) { sx += j; sy += times[j]; sxx += j * j; sxy += j * times[j]; k++; }
    const den = k * sxx - sx * sx;
    if (den === 0) return times[i];
    const slope = (k * sxy - sx * sy) / den;
    const icpt = (sy - slope * sx) / k;
    return Math.round((icpt + slope * i) * 1000) / 1000;
  });
}
