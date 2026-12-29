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
/**
 * Gives the memory of samples nobody reads any more back at once, without waiting for the garbage
 * collector: a track takes about 100 MB, its stems 200 more.
 * @param {...(ArrayBuffer|ArrayBufferView|AudioBuffer|null|undefined)} list
 */
export function letGo(...list) {
  for (const x of list) {
    if (!x) continue;
    try {
      if (typeof x.getChannelData === 'function') { for (let c = 0; c < x.numberOfChannels; c++) letGo(x.getChannelData(c)); continue; }
      const buf = x.buffer ?? x;
      if (buf.byteLength) buf.transfer(0);
    } catch { /* held by someone else: the garbage collector takes it later */ }
  }
}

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

const OFFSET = 0.01; // -40 dB: under it nothing is changed

/**
 * Takes the steady offset out of a decoded channel, in place and in steps (yields progress 0..1). A few
 * files have one: nobody hears it, but it makes a thump each time the deck passes from the track to its
 * stems (which are made without it), and it takes room from the music. A high-pass at 5 Hz.
 */
export function* offsetSteps(ch, rate, step = 1 << 18) {
  let sum = 0;
  for (let a = 0; a < ch.length; a += step) {
    const z = Math.min(ch.length, a + step);
    for (let i = a; i < z; i++) sum += ch[i];
    yield (0.3 * z) / ch.length;
  }
  if (Math.abs(sum) < OFFSET * ch.length) return ch;
  const r = 1 - (2 * Math.PI * 5) / rate;
  let x0 = sum / ch.length; let y = 0;
  for (let a = 0; a < ch.length; a += step) {
    const z = Math.min(ch.length, a + step);
    for (let i = a; i < z; i++) { const x = ch[i]; y = x - x0 + r * y; x0 = x; ch[i] = y; }
    yield 0.3 + (0.7 * z) / ch.length;
  }
  return ch;
}

/** The same in one go. */
export function takeOffsetOut(ch, rate) { for (const _ of offsetSteps(ch, rate)); return ch; }

/** Stems made before 1.58.2 each carry a share of that offset (interleaved stereo, 16 bits): out too, in place. */
export function takeOffsetOut16(pcm) {
  for (let c = 0; c < 2; c++) {
    let sum = 0;
    for (let i = c; i < pcm.length; i += 2) sum += pcm[i];
    const mean = Math.round((2 * sum) / Math.max(2, pcm.length));
    if (Math.abs(mean) < 32768 * OFFSET * 0.5) continue;
    for (let i = c; i < pcm.length; i += 2) pcm[i] = Math.max(-32768, Math.min(32767, pcm[i] - mean));
  }
  return pcm;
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
