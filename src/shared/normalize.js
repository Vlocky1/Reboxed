// Volume normalisation: how much a track is turned up or down so that every track plays as loud.
//   off   each track at its own level
//   peak  its loudest sample at -1 dB
//   rms   its mean level at -14 dB (the "auto gain" of Reboxed until 1.58)
//   lufs  its loudness to the ear at a target (ITU-R BS.1770, as streaming services and broadcast do)
// The audio files are never changed: it is a gain on the deck's channel, before TRIM.

export const NORMALIZE_MODES = ['off', 'peak', 'rms', 'lufs'];
/** Usual loudness targets, in LUFS. */
export const LUFS_TARGETS = [-23, -16, -14, -11, -9, -7];
export const DEFAULT_TARGET = -11;

const PEAK_TARGET_DB = -1;
const RMS_TARGET_DB = -14;
const MOST_DB = 12;
const num = Number.isFinite;

/**
 * What the older analyses give (mean level of a reduced mono signal, no peak): close to the real
 * loudness on most tracks, until the track is measured (measureLevel).
 */
export const guessLufs = (rmsDb) => rmsDb + 2.4;

/**
 * Gain (dB) of a track.
 * @param {{lufs?: number, peak?: number, loudness?: number} | null} a its analysis: LUFS, highest sample (dBFS), mean level (dBFS)
 * @param {{mode?: string, target?: number, safe?: boolean}} [how] safe: never turned up past its peaks
 */
export function normalizeDb(a, { mode = 'lufs', target = DEFAULT_TARGET, safe = true } = {}) {
  let db = 0;
  if (mode === 'peak') db = num(a?.peak) ? PEAK_TARGET_DB - a.peak : 0;
  else if (mode === 'rms') db = num(a?.loudness) ? RMS_TARGET_DB - a.loudness : 0;
  else if (mode === 'lufs') {
    const l = num(a?.lufs) ? a.lufs : num(a?.loudness) && a.loudness > -70 ? guessLufs(a.loudness) : null;
    db = l === null || l <= -70 ? 0 : target - l;
  }
  // unknown peak: a track is hardly ever under -3 dB, so it is not turned up by more than that
  if (safe && mode !== 'off' && db > 0) db = Math.min(db, Math.max(0, num(a?.peak) ? -a.peak : 3));
  return Math.max(-MOST_DB, Math.min(MOST_DB, Math.round(db * 10) / 10)) || 0;
}

/**
 * The two filters of the standard for a sample rate ("K-weighting": a shelf for the head, then a
 * high-pass), as {feedforward, feedback} pairs for an IIR filter.
 */
export function kWeighting(rate) {
  const K = Math.tan((Math.PI * 1681.974450955533) / rate);
  const Vh = 10 ** (3.999843853973347 / 20); const Vb = Vh ** 0.4996667741545416; const Q = 0.7071752369554196;
  const a0 = 1 + K / Q + K * K;
  const K2 = Math.tan((Math.PI * 38.13547087602444) / rate); const Q2 = 0.5003270373238773;
  const b0 = 1 + K2 / Q2 + K2 * K2;
  return [
    { feedforward: [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0], feedback: [1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] },
    { feedforward: [1, -2, 1], feedback: [1, (2 * (K2 * K2 - 1)) / b0, (1 - K2 / Q2 + K2 * K2) / b0] },
  ];
}

const toLufs = (e) => -0.691 + 10 * Math.log10(e);

/**
 * Integrated loudness from the energy of each 100 ms of the weighted signal (both channels added):
 * blocks of 400 ms, those under -70 LUFS left out, then those 10 under the mean of the rest.
 * @param {ArrayLike<number>} steps @returns {number} LUFS (-70 when there is nothing to hear)
 */
export function integratedLufs(steps) {
  const blocks = [];
  for (let i = 0; i + 4 <= steps.length; i++) blocks.push((steps[i] + steps[i + 1] + steps[i + 2] + steps[i + 3]) / 4);
  const mean = (l) => l.reduce((s, x) => s + x, 0) / l.length;
  const loud = blocks.filter((e) => e > 0 && toLufs(e) > -70);
  if (!loud.length) return -70;
  const gate = toLufs(mean(loud)) - 10;
  return Math.round(toLufs(mean(loud.filter((e) => toLufs(e) > gate))) * 10) / 10;
}
