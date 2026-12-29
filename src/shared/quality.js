// What a track's announced bitrate is worth: against where its highs stop (dsp/quality.js), and
// against the source it was downloaded from.

const LOSSLESS = /^(flac|wave?|wav|aiff?|aifc|alac)$/i;
const CLIFF = 20; // dB: under it the highs fade out by themselves, which proves nothing

/** Highest usual bitrate of an encoder that stops at this frequency; 320: nothing to say against it. */
const bitrateOf = (cut) => (cut < 15500 ? 96 : cut <= 17300 ? 128 : cut <= 19000 ? 192 : 320);

const isLossless = (t) => LOSSLESS.test(String(t.path ?? '').split('.').pop()) || LOSSLESS.test(t.kind ?? '');

/**
 * @param {{bitrate?: number, path?: string, kind?: string, quality?: {cut: number, cliff: number}|null, srcKbps?: number}} t
 * @returns {{state: 'ok'|'doubt'|'fake'|'unknown', real: number, why: 'source'|'cut'|''}}
 *   real: about what the sound is worth in kbps, for sorting and for the badge
 */
export function realQuality(t) {
  const lossless = isLossless(t); const said = t.bitrate || 0;
  // known for sure: a stream downloaded and converted to a bigger file
  // (its highs all there, as YouTube's better streams: less than it shows, far from a file cut at 16 kHz)
  const q = t.quality;
  if (t.srcKbps && (lossless || said >= t.srcKbps * 1.4)) return { state: q && (q.cliff < CLIFF || q.cut > 19000) ? 'doubt' : 'fake', real: t.srcKbps, why: 'source' };
  if (!q || !said) return { state: 'unknown', real: said, why: '' };
  if (q.cliff < CLIFF) return { state: 'ok', real: said, why: '' };
  if (lossless) {
    if (q.cut > 20600) return { state: 'ok', real: said, why: '' };
    return { state: 'fake', real: bitrateOf(q.cut), why: 'cut' };
  }
  const real = bitrateOf(q.cut);
  if (real >= 320 || said < real * 1.4) return { state: 'ok', real: said, why: '' };
  // 192 and variable bitrates leave out the top of a dark track by themselves
  return { state: said >= 256 && real <= 128 || said >= 310 ? 'fake' : 'doubt', real, why: 'cut' };
}

/** In the "Fake 320" list: its highs are cut, and it was not replaced yet. */
export const isFake320 = (t) => { const q = realQuality(t); return q.state === 'fake' && !!t.quality && !t.replacedPath; };

/** A fake 320 already searched, with nothing better found: "IR" in the list. A failed download is not one. */
export const isIrreplaceable = (t) => !!t.noBetter && t.noBetter !== 'error' && isFake320(t);
