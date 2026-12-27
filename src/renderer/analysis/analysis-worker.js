import { onsetEnvelope } from '../../shared/dsp/onset.js';
import { chromagram, detectKey } from '../../shared/dsp/key.js';
import { findGrid, listen, tableOf } from '../../shared/dsp/grid.js';
import { findPhrases, PHRASES_VERSION } from '../../shared/dsp/phrase.js';
import { audioFeatures } from '../../shared/dsp/features.js';
import { reduceBands, loudnessDb, u8ToBase64 } from '../../shared/dsp/waveform.js';
import { highCut } from '../../shared/dsp/quality.js';
import { sameTake } from '../../shared/dsp/same-take.js';
import { Beatgrid } from '../../shared/beatgrid.js';
import { toCamelot } from '../../shared/keys.js';

/** The phrases and bar 1.1 on a grid: found by the analysis, imported, or put right by the DJ. */
function phrasesOn(sound, mono, rate, grid) {
  const bg = new Beatgrid(grid); const seconds = mono.length / rate;
  // every beat of the file, from the first one (a beat a few ms before the start, grid rounding, counts)
  const b0 = Math.ceil(bg.indexAt(-0.05)); const count = Math.floor(bg.indexAt(seconds + 0.05)) - b0;
  if (!(count >= 16)) return { mood: 'mid', phrases: [], v: PHRASES_VERSION };
  const timeOf = (i) => bg.timeOf(b0 + i);
  return { ...findPhrases(tableOf(sound, mono, rate, timeOf, count), (4 - bg.barPos(b0)) % 4, timeOf), v: PHRASES_VERSION };
}

self.onmessage = (e) => {
  const { id, mono, monoRate, bands, bandRate, bpmRange, mode = 'normal', fixedGrid = null, phrasesOnly = false, highs = null } = e.data;
  try {
    if (e.data.compare) { self.postMessage({ id, ok: true, result: sameTake(...e.data.compare) }); return; }
    const sound = listen(bands, bandRate);
    // Phrases only, on the track's grid (tracks analysed before the phrase analysis changed).
    if (phrasesOnly) {
      self.postMessage({ id, ok: true, result: { phrases: phrasesOn(sound, mono, monoRate, fixedGrid) } });
      return;
    }
    // Computed once: the key and the sound fingerprint both need it.
    const chroma = chromagram(mono, monoRate);
    const { grid, confidence } = fixedGrid ? { grid: fixedGrid, confidence: 1 } : findGrid(sound, mono, monoRate, { range: bpmRange, dynamic: mode === 'dynamic' });
    const key = detectKey(mono, monoRate, chroma);
    const wf = reduceBands(bands, bandRate);
    self.postMessage({
      id,
      ok: true,
      result: {
        beatgrid: grid,
        bpmConfidence: confidence,
        key: key ? toCamelot(key) : '',
        keyConfidence: key?.confidence ?? 0,
        loudness: loudnessDb(mono, monoRate),
        quality: highs ? highCut(highs) : null,
        phrases: grid ? phrasesOn(sound, mono, monoRate, grid) : null,
        features: audioFeatures(mono, monoRate, grid?.bpm ?? 0, { chroma, onset: onsetEnvelope(mono.subarray(0, 60 * monoRate), monoRate) }),
        ...(wf ? { waveform: { pps: wf.pps, low: u8ToBase64(wf.low), mid: u8ToBase64(wf.mid), high: u8ToBase64(wf.high) } } : {}),
      },
    });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.stack ?? err) });
  }
};
