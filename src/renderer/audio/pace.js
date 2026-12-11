// Heavy work on the main thread (preparing a track that is loading) in short slices. Between slices
// the processor goes back to what people hear: the audio thread, the deck messages, the screen. While
// a deck plays the work rests longer, so a load takes the time it needs instead of the sound's share.

let busy = () => false;

/** What counts as "people are listening": set once by the app (a deck playing). */
export function setListening(fn) { busy = fn; }

/** Next task, without the 4 ms clamp of nested timers. */
const nextTask = () => new Promise((resolve) => {
  const ch = new MessageChannel();
  ch.port1.onmessage = () => { ch.port1.close(); resolve(); };
  ch.port2.postMessage(0);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Pacer {
  /** @param {{slice?: number, rest?: number}} [o] ms of work per slice, ms of rest while a deck plays */
  constructor({ slice = 6, rest = 12 } = {}) {
    this.slice = slice;
    this.restMs = rest;
    this.t = performance.now();
  }

  /** Give the processor back if this slice is used up. */
  async breathe() {
    if (performance.now() - this.t < this.slice) return;
    await (busy() ? sleep(this.restMs) : nextTask());
    this.t = performance.now();
  }

  /**
   * Run a step generator (yields progress 0..1, returns its result) a slice at a time.
   * @template T @param {Generator<number, T>} it @param {(f: number) => void} [onProgress]
   * @returns {Promise<T>}
   */
  async run(it, onProgress) {
    for (;;) {
      const s = it.next();
      if (s.done) return s.value;
      onProgress?.(s.value);
      await this.breathe();
    }
  }
}
