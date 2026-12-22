// Where the sound attacks: the loudness of the lows, the mids and the highs every 2 ms, and how sharply
// each one rises. The tempo, the place of the beat and the bar lines are all read from these.

/** Samples per step at 22050 Hz: 2 ms. */
export const HOP = 44;

/**
 * Loudness of each band every 2 ms.
 * @param {Float32Array[]} bands [low (< 200 Hz), mid, high (> 2 kHz)]
 * @param {number} rate their sample rate
 * @returns {{low: Float32Array, mid: Float32Array, high: Float32Array, rate: number, n: number}} rate: steps per second
 */
export function envelopes(bands, rate, hop = HOP) {
  const n = Math.floor(bands[0].length / hop);
  const [low, mid, high] = bands.map((x) => {
    const e = new Float32Array(n);
    for (let h = 0, i = 0; h < n; h++) {
      let s = 0;
      for (let k = 0; k < hop; k++, i++) s += x[i] * x[i];
      e[h] = Math.sqrt(s / hop);
    }
    return e;
  });
  return { low, mid, high, rate: rate / hop, n };
}

/** The value under which a share p of a curve lies (a sample of it is enough). */
export function quantile(a, p, most = 20000) {
  const step = Math.max(1, Math.floor(a.length / most));
  const s = new Float32Array(Math.ceil(a.length / step));
  for (let i = 0, k = 0; i < a.length; i += step) s[k++] = a[i];
  s.sort();
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0;
}

/**
 * How sharply a band rises at each step: the mean of the next 4 ms against the loudest of the 12 ms
 * before (`back`: steps), in octaves of loudness. 0 where it does not rise. A long note attacks once.
 */
export function rises(e, { back = 6, ahead = 2, floor = 0.05 } = {}) {
  const top = quantile(e, 0.98) || 1e-9;
  const n = e.length;
  const l = new Float32Array(n);
  for (let i = 0; i < n; i++) l[i] = Math.log2(Math.min(top, e[i]) + floor * top);
  const out = new Float32Array(n);
  // the loudest of the `back` steps before each one, by a moving maximum
  const q = new Int32Array(n); let a = 0; let z = 0;
  for (let i = 1; i < n - ahead; i++) {
    while (z > a && l[q[z - 1]] <= l[i - 1]) z--;
    q[z++] = i - 1;
    while (q[a] < i - back) a++;
    let now = 0;
    for (let k = 1; k <= ahead; k++) now += l[i + k];
    const r = now / ahead - l[q[a]];
    if (r > 0) out[i] = r;
  }
  return out;
}
