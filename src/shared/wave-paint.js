// The body of the waveforms, written straight into a picture in memory: many times faster than as
// many small rectangles on a canvas, so a piece of it can be made between two frames. No DOM.
import { spanMax } from './dsp/waveform.js';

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

  /** One column of waveform outline between two positions of `env` (in points), `cy` its middle. */
  column(style, x, cy, hh, env, a, b) { column(this, style, x, cy, hh, env, a, b, null, 0, 1); }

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

const RGB_SLICES = 4; const COLOR_SEC = 0.025;
const slices = Array.from({ length: RGB_SLICES }, () => ({ lo: 0, mi: 0, hi: 0, up: 0, down: 0 }));

/**
 * One column, the same music in the same colours at every zoom: the height of a layer only depends on
 * its own band (low full, mids and highs inside it). In RGB each moment has one colour: a column that
 * spans several moments shows them all, the tallest behind, instead of mixing them into a new colour.
 * @param {{low, mid, high}} env outline of the bands, read from `a` to `b` (points)
 * @param {{bands, at: number, to: number}|null} wave the real waves, read from `at` to `to`
 * @param {number} real 0 = the outline, 1 = the real waves
 */
function column(px, style, x, cy, hh, env, a, b, wave, real, alpha) {
  const reach = (band, k, from, to, wa, wb, sign) => {
    const e = spanMax(band, from, to) / 255;
    return wave && real > 0 ? e * (1 - real) + (Math.max(0, spanMax(sign > 0 ? wave.bands[k].max : wave.bands[k].min, wa, wb, sign)) / 127) * real : e;
  };
  if (style !== 'rgb') {
    const colors = STYLES[style] ?? STYLES['3band'];
    for (let k = 0; k < 3; k++) {
      const band = k === 0 ? env.low : k === 1 ? env.mid : env.high; const size = hh * (k === 0 ? 1 : k === 1 ? 0.62 : 0.38);
      const up = reach(band, k, a, b, wave?.at, wave?.to, 1) * size; const down = wave && real > 0 ? reach(band, k, a, b, wave.at, wave.to, -1) * size : up;
      if (up + down > 0.05) px.bar(x, 1, cy - up, cy + down, colors[k], alpha);
    }
    return;
  }
  const n = Math.max(1, Math.min(RGB_SLICES, Math.ceil(b - a - 0.25)));
  for (let i = 0; i < n; i++) {
    const s = slices[i]; const f0 = i / n; const f1 = (i + 1) / n; const from = a + (b - a) * f0; const to = a + (b - a) * f1;
    const c0 = from - env.pps * COLOR_SEC; // the colour follows the last moments: no stripes
    s.lo = spanMax(env.low, c0, to); s.mi = spanMax(env.mid, c0, to); s.hi = spanMax(env.high, c0, to);
    if (wave && real > 0) {
      const wa = wave.at + (wave.to - wave.at) * f0; const wb = wave.at + (wave.to - wave.at) * f1; s.up = 0; s.down = 0;
      for (let k = 0; k < 3; k++) { const band = k === 0 ? env.low : k === 1 ? env.mid : env.high; s.up = Math.max(s.up, reach(band, k, from, to, wa, wb, 1)); s.down = Math.max(s.down, reach(band, k, from, to, wa, wb, -1)); }
    } else s.up = s.down = Math.max(spanMax(env.low, from, to), spanMax(env.mid, from, to), spanMax(env.high, from, to)) / 255;
  }
  const order = n > 1 ? slices.slice(0, n).sort((p, q) => q.up + q.down - p.up - p.down) : slices;
  for (let i = 0; i < n; i++) {
    const { lo, mi, hi, up, down } = order[i]; const mx = Math.max(lo, mi, hi);
    if (!mx || up + down <= 0) continue;
    MAIN[0] = BRIGHT[Math.round((255 * lo) / mx)]; MAIN[1] = BRIGHT[Math.round((255 * mi) / mx)]; MAIN[2] = BRIGHT[Math.round((255 * hi) / mx)];
    for (let k = 0; k < 3; k++) CORE[k] = lift(MAIN[k]);
    const core = (Math.max(mi, hi) / mx) * 0.55;
    px.bar(x, 1, cy - up * hh, cy + down * hh, MAIN, alpha);
    px.bar(x, 1, cy - up * hh * core, cy + down * hh * core, CORE, alpha);
  }
}

/**
 * The waveform from time t0, one column of the picture = spp seconds: the outline of the bands zoomed
 * out, which opens into their real waves zoomed in, the stems in their colours over it when asked.
 * @param {Pixels} px
 * @param {{duration: number, wf: {pps, low, mid, high}|null, fine: {pps, bands, env}|null, stems: {env, gains, pps}|null}} src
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
  const first = Math.max(0, xs);
  const last = Math.min(w, (duration - t0) / spp);
  const env = fine?.env ?? wf;
  if (env) {
    const alpha = stems ? 0.22 : 1;
    const swing = 0.02 / spp / dpr; // one swing of a 50 Hz bass on the screen: under 5 px it is only a blur
    const real = fine ? Math.max(0, Math.min(1, (swing - 5) / 7)) : 0;
    const wave = real > 0 ? { bands: fine.bands, at: 0, to: 0 } : null;
    for (let x = first; x < last; x++) {
      const ta = Math.max(0, t0 + x * spp); const tb = ta + spp;
      if (wave) { wave.at = ta * fine.pps; wave.to = tb * fine.pps; }
      column(px, style, x, cy, hh, env, ta * env.pps, tb * env.pps, wave, real, alpha);
    }
  }
  if (!stems) return;
  for (const st of [0, 1, 2, 3]) {
    const part = stems.env[st]; const gain = stems.gains[st];
    const rgb = gain === 0 ? MUTED : STEM_RGB[st]; const alpha = gain === 0 ? 0.55 : 0.35 + 0.55 * gain;
    for (let x = first; x < last; x++) {
      const ta = Math.max(0, t0 + x * spp); const v = spanMax(part, ta * stems.pps, (ta + spp) * stems.pps);
      const reach = Math.min(1, (v / 255) * 1.6) * hh;
      if (reach > 0.5) px.bar(x, 1, cy - reach, cy + reach, rgb, alpha);
    }
  }
}
