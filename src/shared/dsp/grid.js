// The beatgrid of a track from its sound: tempo (tempo.js), place of the beat (beat.js), first beat of
// the bar, bar 1.1 and phrases (structure.js, phrase.js), all read from the same attacks (attacks.js).
import { envelopes, rises } from './attacks.js';
import { asOne, chooseTempo, clearAttacks, clearRises, exactTempo, tempoCandidates } from './tempo.js';
import { beatPlaces, chooseBeat, wander } from './beat.js';
import { beatMap } from './beatmap.js';
import { changes, firstBar, firstBeat, lineOdds } from './structure.js';
import { trackBeatsDynamic } from './beats-dynamic.js';

/** Share of the track that must stay within 20 ms of a constant tempo for its grid to be constant. */
const STEADY = 0.9;
/** A first beat measured that much before the file (s) is the one the file starts on: left out, every bar would start a beat late. */
const EDGE = 0.03;
const r3 = (x) => Math.round(x * 1000) / 1000;
const mod4 = (x) => ((x % 4) + 4) % 4;

/** The attacks of a track, from its three bands [low, mid, high]. */
export function listen(bands, rate) {
  const env = envelopes(bands, rate);
  return { env, R: [rises(env.low), rises(env.mid), rises(env.high)] };
}

/**
 * The tempo to store: music is made at whole BPMs. One that is not (an old record, a changed speed) keeps
 * its hundredths: rounded, its grid would slide over the track.
 */
export function tidyBpm(bpm, seconds, steady = 1) {
  const whole = Math.round(bpm); const off = Math.abs(bpm - whole);
  return off < (steady > STEADY ? 0.01 : 0.02) || (off / bpm) * seconds < 0.012 ? whole : Math.round(bpm * 100) / 100;
}

/** The table of the beats of a grid, and how much the sound changes at each of them. */
export function tableOf(sound, mono, rate, timeOf, count) {
  const map = beatMap(mono, rate, sound.env, timeOf, count, sound.R);
  return { map, count, found: changes(map, count) };
}

/** Share of these beats with a clear attack, in the band that has the most. */
function heardOn(beats, attacks) {
  return Math.max(...attacks.map((l) => {
    let k = 0; let n = 0;
    for (const t of beats) { while (k + 1 < l.length && Math.abs(l[k + 1] - t) <= Math.abs(l[k] - t)) k++; if (l.length && Math.abs(l[k] - t) < 0.02) n++; }
    return n / Math.max(1, beats.length);
  }));
}

/**
 * The beats of a track whose tempo moves: the passages of the track one after the other, or each beat
 * after the one before (a real drummer), whichever falls on the attacks. null: a constant tempo does as well.
 */
function follow(sound, mono, rate, T, at, path) {
  const attacks = clearAttacks(sound.R, sound.env.rate); const off = wander(path);
  const line = Array.from({ length: Math.max(0, Math.floor((mono.length / rate - at) / T)) }, (_, i) => at + i * T);
  let best = null; let score = heardOn(line, attacks);
  for (const beats of [line.map((t) => t + off(t)), trackBeatsDynamic(mono, rate, 60 / T)]) {
    const s = heardOn(beats, attacks); if (beats.length > 16 && s > score + 0.02) { best = beats; score = s; }
  }
  return best;
}

/** A grid of its own for each beat, counted twice as fast or as slow when the range asks for it, from bar 1.1. */
function movingGrid(beats, one, times) {
  for (; times > 1; times /= 2, one *= 2) beats = beats.flatMap((t, i) => (i + 1 < beats.length ? [t, (t + beats[i + 1]) / 2] : [t]));
  for (; times < 1; times *= 2) { const odd = one % 2; beats = beats.filter((_, i) => i % 2 === odd); one = (one - odd) / 2; }
  const n = beats.length - 1; const bpm = Math.round(((60 * n) / (beats[n] - beats[0])) * 100) / 100;
  return { bpm, firstBeat: r3(beats[0]), beat: mod4(-one) + 1, beats: beats.map(r3) };
}

/**
 * The beatgrid of a track.
 * @param {ReturnType<listen>} sound @param {Float32Array} mono @param {number} rate of mono
 * @param {{range?: {min: number, max: number}|null, dynamic?: boolean}} [o] range: tempos to count in
 *   (null: as heard); dynamic: follow a tempo that moves
 * @returns {{grid: {bpm: number, firstBeat: number, beat: number, beats?: number[]}|null, confidence: number}}
 */
export function findGrid(sound, mono, rate, { range = null, dynamic = false } = {}) {
  const { env, R } = sound; const seconds = mono.length / rate;
  const clear = clearRises(env); const pick = chooseTempo(tempoCandidates(clear, env.rate), range);
  if (!pick) return { grid: null, confidence: 0 };
  const { T, steady, path } = exactTempo(asOne(clear), env.rate, pick.T);
  const place = chooseBeat(beatPlaces(env, R, T, path), T);
  const at = place.at > T - EDGE ? place.at - T : place.at;
  const confidence = Math.min(0.99, Math.round(100 * pick.sure * (0.5 + 0.5 * place.sure)) / 100);
  // the bars are read on the beats as they are played, whatever the grid
  const beats = dynamic && steady < STEADY ? follow(sound, mono, rate, T, at, path) : null;
  const off = steady < STEADY ? wander(path) : () => 0;
  const played = beats ? (i) => beats[Math.min(i, beats.length - 1)] : (i) => { const t = at + i * T; return t + off(t); };
  const count = beats ? beats.length - 1 : Math.max(0, Math.floor((seconds - at) / T));
  const { map, found } = tableOf(sound, mono, rate, played, count);
  const { first } = firstBeat(map, count, lineOdds(found, count));
  const one = firstBar(map, found, count, first); // bar 1.1
  if (beats) return { grid: movingGrid(beats, one, pick.times), confidence };
  // a constant tempo, laid on the beat in the middle of the track: both ends share what rounding leaves
  const U = T / pick.times; const start = at + one * T; const bpm = tidyBpm(60 / U, seconds, steady); const p = 60 / bpm;
  const k = Math.round((seconds / 2 - start) / U); const mid = start + k * U; const n = Math.floor(mid / p + 1e-9);
  return { grid: { bpm, firstBeat: r3(mid - n * p), beat: mod4(k - n) + 1 }, confidence };
}
