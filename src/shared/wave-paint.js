// The body of the waveforms, written straight into a picture in memory: many times faster than as
// many small rectangles on a canvas, so a piece of it can be made between two frames. No DOM.
import { lerpAt } from './dsp/waveform.js';

/** Stem colours, index = [drums, bass, other(inst), vocals]. */
export const STEM_RGB = [[255, 169, 31], [61, 141, 255], [61, 220, 132], [255, 79, 163]];
const MUTED = [90, 90, 96];

const STYLES = {
  '3band': [[29, 91, 255], [242, 151, 31], [255, 255, 255]],
  blue: [[31, 79, 216], [58, 140, 255], [200, 228, 255]],
};
// (v / 255) ** 0.65: keeps the RGB colours bright
const BRIGHT = Uint8Array.from({ length: 256 }, (_, v) => Math.round(255 * (v / 255) ** 0.65));
const lift = (v) => Math.round(v + (255 - v) * 0.55);
const MAIN = [0, 0, 0]; const CORE = [0, 0, 0]; // colours of the column being drawn

/** '#rrggbb' → [r, g, b] (anything else: almost black). */
export function rgbOf(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex).trim());
  return m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : [11, 12, 14];
}

/** An opaque picture, one 32-bit word per pixel; `data` goes to an ImageData as it is. */
export class Pixels {
  constructor(w, h) {
    this.w = w; this.h = h;
    this.data = new Uint8ClampedArray(w * h * 4);
    this.words = new Int32Array(this.data.buffer);
  }

  clear([r, g, b]) { this.words.fill((255 << 24) | (b << 16) | (g << 8) | r); }

  /** n columns from x, between two heights; a height between two pixels softens the edge, like a canvas does. */
  bar(x, n, top, bottom, rgb, alpha = 1) {
    const { w, h } = this;
    const from = x > 0 ? x : 0; const to = x + n < w ? x + n : w;
    const y0 = top > 0 ? top : 0; const y1 = bottom < h ? bottom : h;
    if (y1 <= y0 || to <= from) return;
    const a = Math.ceil(y0); const b = Math.floor(y1); // whole pixels in between
    if (a > b) { this.fill(from, to, b, a, rgb, alpha * (y1 - y0)); return; }
    if (a > y0) this.fill(from, to, a - 1, a, rgb, alpha * (a - y0));
    if (b > a) this.fill(from, to, a, b, rgb, alpha);
    if (y1 > b) this.fill(from, to, b, b + 1, rgb, alpha * (y1 - b));
  }

  /** One column of waveform, `cy` its middle (see `column`). */
  column(style, x, n, cy, hh, lo, mi, hi) { column(this, style, x, n, cy, hh, lo, mi, hi, null, 1); }

  /** Whole pixels, mixed in by alpha (integers: 0..256). */
  fill(x0, x1, y0, y1, rgb, alpha) {
    const { w, words } = this;
    const r = rgb[0]; const g = rgb[1]; const b = rgb[2];
    const k = Math.round(alpha * 256);
    if (k <= 0) return;
    if (k >= 256) {
      const word = (255 << 24) | (b << 16) | (g << 8) | r;
      for (let y = y0; y < y1; y++) for (let p = y * w + x0, end = y * w + x1; p < end; p++) words[p] = word;
      return;
    }
    // red and blue together, green alone: two multiplications per pixel instead of six
    const keep = 256 - k; const rb = ((b << 16) | r) * k + 0x800080; const gg = g * k + 128;
    for (let y = y0; y < y1; y++) {
      for (let p = y * w + x0, end = y * w + x1; p < end; p++) {
        const v = words[p];
        const m = ((v & 0xff00ff) * keep + rb) >>> 8;
        const q = ((v >>> 8) & 0xff) * keep + gg;
        words[p] = (255 << 24) | (m & 0xff00ff) | (q & 0xff00);
      }
    }
  }
}

/** Max of band values over [a, b) points. */
export function bandMax(arr, a, b) {
  let m = 0;
  const end = Math.min(arr.length, Math.max(a + 1, b));
  for (let i = Math.max(0, a); i < end; i++) if (arr[i] > m) m = arr[i];
  return m;
}

/**
 * One column: `up` and `down` are the reach of each of the three layers above and below the middle
 * (0..1). Low band full, mids and highs inside it; in RGB, one colour for the whole and a lighter core.
 */
function column(px, style, x, n, cy, hh, lo, mi, hi, wave, alpha) {
  const mx = Math.max(lo, mi, hi);
  if (!mx) return;
  const up = (wave ? wave[0] : mx / 255) * hh; const down = (wave ? wave[1] : mx / 255) * hh;
  if (up <= 0 && down <= 0) return;
  if (style === 'rgb') {
    MAIN[0] = BRIGHT[Math.round((255 * lo) / mx)]; MAIN[1] = BRIGHT[Math.round((255 * mi) / mx)]; MAIN[2] = BRIGHT[Math.round((255 * hi) / mx)];
    for (let i = 0; i < 3; i++) CORE[i] = lift(MAIN[i]);
    const k = (Math.max(mi, hi) / mx) * 0.55;
    px.bar(x, n, cy - up, cy + down, MAIN, alpha);
    px.bar(x, n, cy - up * k, cy + down * k, CORE, alpha);
    return;
  }
  const colors = STYLES[style] ?? STYLES['3band'];
  const kl = wave ? 1 : lo / mx; const km = (mi / mx) * 0.62; const kh = (hi / mx) * 0.38; // zoomed in, the whole wave
  px.bar(x, n, cy - up * kl, cy + down * kl, colors[0], alpha);
  px.bar(x, n, cy - up * km, cy + down * km, colors[1], alpha);
  px.bar(x, n, cy - up * kh, cy + down * kh, colors[2], alpha);
}

/**
 * The waveform from time t0, one column of the picture = spp seconds: peaks of the bands zoomed out,
 * the real wave zoomed in, the stems in their colours over it when asked.
 * @param {Pixels} px
 * @param {{duration: number, wf: {pps, low, mid, high}|null, fine: {pps, min, max}|null, stems: {env, gains, pps}|null}} src
 * @param {{t0: number, spp: number, dpr: number, style: string, bg: number[]}} view
 */
export function paintWave(px, { duration, wf, fine, stems }, { t0, spp, dpr, style, bg }) {
  const { w, h } = px;
  const cy = h / 2; const hh = h / 2 - 2 * dpr;
  const step = Math.max(1, Math.round(dpr));
  px.clear(bg);
  // before the start and past the end (the play head can go there): a flat line, the edge marked
  const xs = Math.round(-t0 / spp); const xe = Math.round((duration - t0) / spp);
  const white = [255, 255, 255]; const mid = Math.round(cy);
  if (xs > 0) { px.bar(0, Math.min(w, xs), mid, mid + step, white, 0.28); px.bar(xs - step, step, 0, h, white, 0.5); }
  if (xe < w) { px.bar(Math.max(0, xe), w - Math.max(0, xe), mid, mid + step, white, 0.28); px.bar(xe, step, 0, h, white, 0.5); }
  const first = Math.max(0, Math.ceil(-t0 / spp / step) * step);
  const last = Math.min(w, (duration - t0) / spp);
  if (wf) {
    const alpha = stems ? 0.22 : 1;
    const zoomedIn = spp * step * wf.pps < 1.5; // a point of the bands spans more than a column
    const wave = [0, 0];
    for (let x = first; x < last; x += step) {
      const ta = t0 + x * spp; const tb = ta + spp * step;
      if (!zoomedIn) {
        const a = Math.floor(ta * wf.pps); const b = Math.floor(tb * wf.pps);
        column(px, style, x, step, cy, hh, bandMax(wf.low, a, b), bandMax(wf.mid, a, b), bandMax(wf.high, a, b), null, alpha);
        continue;
      }
      const at = ((ta + tb) / 2) * wf.pps;
      let shape = null;
      if (fine) {
        const a = Math.floor(ta * fine.pps); const b = Math.min(fine.max.length, Math.max(a + 1, Math.floor(tb * fine.pps)));
        let top = 0; let bottom = 0;
        for (let i = a; i < b; i++) { if (fine.max[i] > top) top = fine.max[i]; if (fine.min[i] < bottom) bottom = fine.min[i]; }
        wave[0] = top / 127; wave[1] = -bottom / 127; shape = wave;
      }
      column(px, style, x, step, cy, hh, lerpAt(wf.low, at), lerpAt(wf.mid, at), lerpAt(wf.high, at), shape, alpha);
    }
  }
  if (!stems) return;
  const smooth = spp * step * stems.pps < 1.5;
  for (const st of [0, 1, 2, 3]) {
    const env = stems.env[st]; const gain = stems.gains[st];
    const rgb = gain === 0 ? MUTED : STEM_RGB[st]; const alpha = gain === 0 ? 0.55 : 0.35 + 0.55 * gain;
    for (let x = first; x < last; x += step) {
      const ta = t0 + x * spp;
      const v = smooth ? lerpAt(env, (ta + (spp * step) / 2) * stems.pps) : bandMax(env, Math.floor(ta * stems.pps), Math.floor((ta + spp * step) * stems.pps));
      const reach = Math.min(1, (v / 255) * 1.6) * hh;
      if (reach > 0.5) px.bar(x, step, cy - reach, cy + reach, rgb, alpha);
    }
  }
}
