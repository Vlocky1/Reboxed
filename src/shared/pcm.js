// Low memory mode: a deck keeps its track in 16 bits instead of 32 (115 -> 58 MB for 5 minutes).
// Decoded audio can go above full scale (hot masters, MP3 overshoots), so the range is 1.5 times full
// scale: nothing clips before the mixer's limiter, for 0.6 bit less precision (about -86 dB).

const HEADROOM = 1.5;

/** Multiply a stored 16-bit sample by this to get the audio back (sent to the deck worklet). */
export const COMPACT_SCALE = HEADROOM / 32767;

/** @param {Float32Array} samples @returns {Int16Array} */
export function toCompactPcm(samples) {
  const out = new Int16Array(samples.length);
  const k = 32767 / HEADROOM;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i] * k;
    out[i] = v > 32767 ? 32767 : v < -32767 ? -32767 : Math.round(v);
  }
  return out;
}

/**
 * The deck's own copy of a decoded channel (16-bit in low memory mode), in steps: yields progress
 * (0..1) every `step` samples and returns the copy.
 */
export function* pcmCopySteps(samples, compact, step = 1 << 18) {
  const out = compact ? new Int16Array(samples.length) : new Float32Array(samples.length);
  const k = 32767 / HEADROOM;
  for (let a = 0; a < samples.length; a += step) {
    const z = Math.min(samples.length, a + step);
    if (!compact) out.set(samples.subarray(a, z), a);
    else for (let i = a; i < z; i++) { const v = samples[i] * k; out[i] = v > 32767 ? 32767 : v < -32767 ? -32767 : Math.round(v); }
    yield z / samples.length;
  }
  return out;
}

/** Float stereo (2 channels, from `skip`, `frames` long) to interleaved 16-bit, in steps. */
export function* interleave16Steps(l, r, skip, frames, step = 1 << 17) {
  const n = Math.max(0, Math.min(frames, l.length - skip));
  const out = new Int16Array(frames * 2);
  for (let a = 0; a < n; a += step) {
    const z = Math.min(n, a + step);
    for (let i = a, j = a + skip; i < z; i++, j++) {
      out[2 * i] = Math.max(-32768, Math.min(32767, Math.round(l[j] * 32768)));
      out[2 * i + 1] = Math.max(-32768, Math.min(32767, Math.round(r[j] * 32768)));
    }
    yield z / n;
  }
  return out;
}

/** Automatic low memory mode: computers with 8 GB or less (they report a little under their size). */
export const lowMemoryWanted = (mode, ramGB) => mode === 'on' || (mode !== 'off' && ramGB > 0 && ramGB <= 8.5);
