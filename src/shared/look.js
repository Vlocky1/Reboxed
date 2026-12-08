// Colour and motion rules of the interface: a colour always means the same thing, motion follows
// the music. Key = its Camelot hue, energy / danceability = cold to warm, deck = its deck colour,
// source = the service's colour, AI = violet. Pure functions, no DOM.
import { compatibleKeys } from './keys.js';

export { keyColor, energyColor, danceColor } from './planner.js';

/** Colour of where a list comes from (source folders, download sources). */
export const SOURCE_COLORS = { spotify: '#1ed760', deezer: '#a238ff', soundcloud: '#ff7a1a', youtube: '#ff3b30' };

/**
 * Pulse of the beat at time t on a beat grid: 1 on the beat, fading to 0 before the next one.
 * bar = this beat starts a bar (the pulse is stronger there).
 */
export function beatPulse(bg, t) {
  if (!bg || !Number.isFinite(t)) return { pulse: 0, bar: false };
  const x = bg.indexAt(t);
  if (!Number.isFinite(x) || x < -1e-6) return { pulse: 0, bar: false };
  const i = Math.floor(x + 1e-6);
  const ph = Math.max(0, x - i);
  return { pulse: (1 - ph) ** 3, bar: bg.barPos ? bg.barPos(i) === 0 : i % 4 === 0 };
}

/** A tempo that the tempo fader reaches from the master's (±range), also at double / half time. */
export function bpmFits(bpm, master, range = 0.06) {
  if (!(bpm > 0) || !(master > 0)) return false;
  return [1, 2, 0.5].some((k) => Math.abs((bpm * k) / master - 1) <= range);
}

/** A key that mixes harmonically with the master's (same, ±1 on the wheel, relative). */
export function keyFits(key, masterKey) {
  return !!key && !!masterKey && compatibleKeys(masterKey).includes(key);
}
