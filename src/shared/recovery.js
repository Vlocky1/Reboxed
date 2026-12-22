// What it takes to carry on after something gave way: a page that crashed, a sound card set too high,
// a computer too busy for the lights. No DOM, no Electron: used on both sides and tested alone.

const MUSIC_RATE = 44100;
const HIGH_RATE = 50000;

/**
 * Rate of the sound engine for a sound card: the card's own, but the music's when the card runs above
 * 50 kHz (96 or 192 kHz). Music and stems are at 44.1 kHz: following such a card made every track four
 * times heavier to load, to keep and to play, with nothing more to hear.
 */
export const engineRate = (card) => (card > HIGH_RATE ? MUSIC_RATE : card);

/** Sound buffer (Preferences ▸ Audio): what the browser is asked for. The longer, the safer; jogs answer that much later. */
export const SOUND_BUFFERS = { short: 'interactive', medium: 0.03, long: 0.08 };

/** What a deck is doing, small enough to be noted every second. */
export function deckMark(d) {
  if (!d.loaded || !d.track?.id) return null;
  return {
    id: d.track.id, pos: d.position(), playing: !!d.playing, speed: d.rate, tempo: d.tempoPct, range: d.tempoRange,
    sync: !!d.sync, keyLock: !!d.keyLock, cue: d.cuePoint, loop: d.loop ? { start: d.loop.start, end: d.loop.end } : null,
    stems: d.stemGains?.some((g) => g !== 1) ? [...d.stemGains] : null,
  };
}

/** Where a deck has to take over, `late` seconds after its mark: where the music would be by now. */
export function placeNow(m, late) {
  if (!m.playing) return m.pos;
  const p = m.pos + Math.max(0, late) * (m.speed || 1);
  if (!m.loop || m.pos > m.loop.end || p < m.loop.end) return p;
  return m.loop.start + ((p - m.loop.start) % (m.loop.end - m.loop.start));
}

/** A fault that comes back at once must not turn round for ever: `most` times within `within` ms. */
export class Restarts {
  constructor({ most = 3, within = 120000 } = {}) { this.most = most; this.within = within; this.times = []; }
  /** @returns {boolean} may it start again? */
  ask(now = Date.now()) {
    this.times = this.times.filter((t) => now - t < this.within);
    if (this.times.length >= this.most) return false;
    this.times.push(now);
    return true;
  }
}

/**
 * Do the pictures keep up? Fed with the time of each one, it answers 'less' when they have been slow for
 * a few seconds (the lights then rest) and 'more' once they have been quick for a good while.
 */
export class FramePace {
  constructor({ window = 2000, slow = 42, good = 55, after = 2, back = 15, most = 3 } = {}) {
    Object.assign(this, { window, slow, good, after, back, most });
    this.start = null; this.count = 0; this.bad = 0; this.fine = 0; this.less = false; this.times = 0;
  }

  /** @param {number} now ms @returns {'less'|'more'|null} */
  add(now) {
    if (this.last !== undefined && now - this.last > 1000) this.start = null; // the window was away: not slowness
    this.last = now;
    if (this.start === null) { this.start = now; this.count = 0; return null; }
    this.count++;
    if (now - this.start < this.window) return null;
    const fps = (1000 * this.count) / (now - this.start);
    this.start = now; this.count = 0;
    this.bad = fps < this.slow ? this.bad + 1 : 0;
    this.fine = fps > this.good ? this.fine + 1 : 0;
    if (!this.less && this.bad >= this.after) { this.less = true; this.times++; this.fine = 0; return 'less'; }
    // lights that came back too often stay out: going on and off would be worse than none
    if (this.less && this.fine >= this.back && this.times < this.most) { this.less = false; return 'more'; }
    return null;
  }
}
