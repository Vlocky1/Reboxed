// The stems of a whole list, in the background: what is left to do, how long, how big. Pure, tested.

/** Longer files (mixes, sets) are left out: an hour of music takes gigabytes of memory to separate. */
export const LONGEST = 20 * 60;
const USUAL = 240; // seconds, for a track whose length is not known

export const secondsOf = (t) => t.duration || USUAL;

/** Is there something to do for a track? Not for one marked without stems. HQ stems are also good when FAST ones are asked. */
export const needsStems = (t, quality) => !t.missing && !t.noStems && secondsOf(t) <= LONGEST && (quality === 'hq' ? t.stems !== 'hq' : !t.stems);

/** Room taken by the four stems of so many seconds of music (bytes). */
export const stemsBytes = (seconds, { format = 'mp3', kbps = 256 } = {}) => 4 * seconds * (format === 'wav' ? 176400 : kbps * 125);

/** The whole collection: the newest tracks first, like the list. */
export const newestFirst = (tracks) => [...tracks].sort((a, b) => String(b.dateAdded ?? '').localeCompare(String(a.dateAdded ?? '')));

/** "8 min", "6 h 40": a time left, never more precise than it is. */
export function longTime(seconds) {
  const min = Math.max(1, Math.round(seconds / 60));
  if (min < 60) return `${min} min`;
  const near = min < 600 ? Math.round(min / 5) * 5 : Math.round(min / 30) * 30;
  const h = Math.floor(near / 60); const m = near % 60;
  return m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`;
}

/** Seconds of music done per second, over the last tracks. */
export class Pace {
  constructor(keep = 12) { this.keep = keep; this.marks = []; }

  /** Start, or start again after a pause (the time of the pause does not count). */
  reset(at) { this.marks = this.marks.length > 1 ? this.marks.map((m) => ({ ...m, at: m.at + at - this.marks.at(-1).at })) : [{ at, music: 0 }]; }

  add(at, music) {
    this.marks.push({ at, music });
    if (this.marks.length > this.keep + 1) this.marks.shift();
  }

  /** null until a track is done. */
  get speed() {
    if (this.marks.length < 2) return null;
    const seconds = this.marks.at(-1).at - this.marks[0].at;
    return seconds > 0 ? this.marks.slice(1).reduce((a, m) => a + m.music, 0) / seconds : null;
  }
}
