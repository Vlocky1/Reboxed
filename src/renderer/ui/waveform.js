// Waveform canvases: scrolling detail view (play head centred) and full-track overview.
import { tx } from '../../shared/i18n.js';
import { waveformArrays } from '../analysis/analyzer.js';
import { PHRASE_COLORS } from '../../shared/dsp/phrase.js';
import { Pixels, bandMax, paintWave, rgbOf } from '../../shared/wave-paint.js';

/** Stem colours, index = [drums, bass, other(inst), vocals]. Used by waveforms and stem buttons. */
export const STEM_COLORS = ['#ffa91f', '#3d8dff', '#3ddc84', '#ff4fa3'];

/** Theme colours used on the canvases (read from the CSS variables, refreshed on theme change). */
const themeColor = { bg: '#0b0c0e', text: '#3a3f45', version: 0 };
function readTheme() {
  const cs = getComputedStyle(document.documentElement);
  themeColor.bg = cs.getPropertyValue('--wave-bg').trim() || '#0b0c0e';
  themeColor.text = cs.getPropertyValue('--faint').trim() || '#3a3f45';
  themeColor.version++;
}
if (typeof window !== 'undefined') { window.addEventListener('reboxed-theme', readTheme); queueMicrotask(readTheme); }

// Sizes on the page, kept by an observer: read at each frame, they would make the browser lay the
// page out again each time a text has changed.
const boxes = new WeakMap();
const boxWatch = typeof ResizeObserver === 'undefined' ? null
  : new ResizeObserver((list) => { for (const { target } of list) boxes.set(target, { w: target.clientWidth, h: target.clientHeight }); });
/** Size of an element, in CSS pixels. */
export function boxOf(el) {
  let b = boxes.get(el);
  if (!b) { b = { w: el.clientWidth, h: el.clientHeight }; boxes.set(el, b); boxWatch?.observe(el); }
  return b;
}

function fitCanvas(canvas) {
  const dpr = devicePixelRatio || 1;
  const box = boxOf(canvas);
  const w = Math.max(1, Math.round(box.w * dpr));
  const hgt = Math.max(1, Math.round(box.h * dpr));
  if (canvas.width !== w || canvas.height !== hgt) { canvas.width = w; canvas.height = hgt; }
  return { w, h: hgt, dpr };
}

/** Stem-coloured waveform: shows what each part does and which parts are muted. */
function stemsShown(deck, opts) {
  const mode = opts.stemMode ?? 'muted';
  return !!deck.stemEnv && mode !== 'off' && (mode === 'always' || deck.stemGains.some((x) => x < 1));
}

// The body of the scrolling waveform is made of small pictures (tiles) laid side by side. Each frame
// shows those in view and prepares at most one more ahead of the play head: nothing big ever has to
// be drawn between two frames, which made the view jerk every few seconds and at each tempo move.
const TILE = 240; // px, a multiple of every column width
const REST_MS = 140; // a tempo that moves stretches the tiles; painted again once it rests
const PAINT_MS = 2.5; // most of the time spent painting in one frame, per deck
const picture = { px: null, data: null }; // shared: the last tile painted

function paintTile(st, k) {
  const el = st.free.pop() ?? document.createElement('canvas');
  if (el.width !== TILE || el.height !== st.h) { el.width = TILE; el.height = st.h; }
  if (picture.px?.h !== st.h) { picture.px = new Pixels(TILE, st.h); picture.data = new ImageData(picture.px.data, TILE, st.h); }
  paintWave(picture.px, st.src, { t0: k * TILE * st.spp, spp: st.spp, dpr: st.dpr, style: st.style, bg: st.bg });
  el.getContext('2d').putImageData(picture.data, 0, 0);
  st.map.set(k, el);
  return el;
}

function drawBody(g, canvas, deck, wf, opts, { t0, spp, w, h, dpr }) {
  const st = canvas._tiles ??= { map: new Map(), free: [], key: '' };
  const now = performance.now();
  const drop = () => { for (const el of st.map.values()) if (st.free.length < 24) st.free.push(el); st.map.clear(); };
  const stems = stemsShown(deck, opts);
  const key = `${deck.track?.id}|${deck.duration}|${h}|${dpr}|${opts.style}|${themeColor.version}|${stems ? `${deck.stemGains.join()}|${(deck.stemRanges ?? []).length}|${deck.stemCoverage?.().toFixed(4)}` : '-'}`;
  if (st.key !== key || st.wf !== wf || st.fine !== deck.fine || st.env !== deck.stemEnv) {
    drop();
    Object.assign(st, { key, wf, fine: deck.fine, env: deck.stemEnv, spp, want: spp, h, dpr, style: opts.style, bg: rgbOf(themeColor.bg),
      src: { duration: deck.duration, wf, fine: deck.fine, stems: stems ? { env: deck.stemEnv, gains: [...deck.stemGains], pps: deck.stemEnvPps ?? 150 } : null } });
  } else if (st.spp !== spp) {
    if (st.want !== spp) { st.want = spp; st.wantAt = now; }
    const stretch = st.spp / spp;
    if (stretch > 1.25 || stretch < 0.8 || now - st.wantAt > REST_MS) { drop(); st.spp = spp; }
  }
  const sec = TILE * st.spp;
  const k0 = Math.floor(t0 / sec + 1e-6); const k1 = Math.floor((t0 + w * spp) / sec - 1e-6);
  const mid = (k0 + k1) / 2;
  // missing pieces: from the play head outwards, as many as the time of a frame allows, then the next ones
  const missing = [];
  for (let k = k0; k <= k1; k++) if (!st.map.has(k)) missing.push(k);
  missing.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
  for (const [i, k] of missing.entries()) { if (i > 1 && performance.now() - now > PAINT_MS) break; paintTile(st, k); }
  if (!missing.length && deck.playing) { const next = [k1 + 1, k1 + 2, k0 - 1].find((k) => !st.map.has(k)); if (next !== undefined) paintTile(st, next); }
  for (const k of st.map.keys()) if (k < k0 - 2 || k > k1 + 4) { st.free.push(st.map.get(k)); st.map.delete(k); }

  const xOf = (k) => Math.round((k * sec - t0) / spp);
  for (let k = k0; k <= k1; k++) {
    const x = xOf(k); const x1 = xOf(k + 1); const el = st.map.get(k);
    if (el) g.drawImage(el, 0, 0, TILE, h, x, 0, x1 - x, h);
    else { g.fillStyle = themeColor.bg; g.fillRect(x, 0, x1 - x, h); }
  }
}

/**
 * Detail waveform. Called every animation frame.
 * @param {HTMLCanvasElement} canvas
 * @param {import('../audio/deck.js').Deck} deck
 * @param {{style: string, spanSec: number, color: string}} opts
 */
export function drawDetail(canvas, deck, opts) {
  const { w, h, dpr } = fitCanvas(canvas);
  const g = canvas.getContext('2d');
  const wf = waveformArrays(deck.analysis);
  const cx = Math.round(w / 2);
  if (!deck.loaded) {
    g.fillStyle = themeColor.bg;
    g.fillRect(0, 0, w, h);
    g.fillStyle = themeColor.text; g.font = `${12 * dpr}px system-ui`; g.textAlign = 'center';
    g.fillText(deck.loading ? tx('Loading…') : tx`Deck ${deck.index + 1} — drop a track`, cx, h / 2 + 4 * dpr);
    return;
  }
  const pos = deck.shownPosition();
  const span = opts.spanSec;
  const secPerPx = span / w;
  // Nothing moved: a deck at rest is drawn 20 times a second (its cues, its grid may change).
  const still = `${pos}|${span}|${w}|${h}`;
  const now = performance.now();
  if (canvas._still === still && now - canvas._at < 50) return;
  canvas._still = still; canvas._at = now;
  // Whole device pixels: the picture stays sharp (no resampling).
  const t0 = Math.round((pos - cx * secPerPx) / secPerPx) * secPerPx;

  drawBody(g, canvas, deck, wf, opts, { t0, spp: secPerPx, w, h, dpr });

  if (!wf) {
    g.fillStyle = themeColor.text; g.font = `${11 * dpr}px system-ui`; g.textAlign = 'center';
    g.fillText(tx('Analyzing…'), cx, 14 * dpr);
  }

  // Beat grid: bar lines (every 4 beats) in red, beats in white.
  // Phrase band along the top edge.
  for (const p of deck.analysis?.phrases?.phrases ?? []) {
    const a = (p.start - t0) / secPerPx; const b = (p.end - t0) / secPerPx;
    if (b < 0 || a > w) continue;
    g.fillStyle = PHRASE_COLORS[p.label] ?? '#888';
    g.globalAlpha = 0.85;
    g.fillRect(a, 0, b - a - dpr, 4 * dpr);
    g.globalAlpha = 1;
    if (a > -200) {
      g.font = `bold ${9 * dpr}px system-ui`; g.textAlign = 'left';
      g.fillText(`${p.label}${p.num > 1 ? ` ${p.num}` : ''}`, Math.max(a, 0) + 3 * dpr, 14 * dpr);
    }
  }

  // Vocal positions (from the vocal stem) along the bottom edge.
  g.fillStyle = 'rgba(255,63,160,0.85)';
  for (const [a, b] of deck.vocals ?? []) {
    const xa = (a - t0) / secPerPx; const xb = (b - t0) / secPerPx;
    if (xb < 0 || xa > w) continue;
    g.fillRect(xa, h - 3 * dpr, xb - xa, 3 * dpr);
  }

  const bg = deck.bg;
  if (bg) {
    const first = Math.ceil(deck.beatIndexAt(t0));
    const last = Math.floor(deck.beatIndexAt(t0 + span));
    for (let b = first; b <= last; b++) {
      const x = Math.round((deck.beatTime(b) - t0) / secPerPx);
      const bar = bg.isDownbeat(b);
      // Faint full-height line through the waveform, plus bright ticks top and bottom (bars in red).
      g.fillStyle = bar ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.1)';
      g.fillRect(x, 0, dpr, h);
      g.fillStyle = bar ? 'rgba(255,70,70,1)' : 'rgba(255,255,255,0.7)';
      g.fillRect(x, 0, bar ? 2 * dpr : dpr, bar ? 9 * dpr : 5 * dpr);
      g.fillRect(x, h - (bar ? 9 : 5) * dpr, bar ? 2 * dpr : dpr, (bar ? 9 : 5) * dpr);
    }
  }

  // Saved loops (hot cues and memory cues with an end): a tinted stretch with a bracket at its end.
  for (const c of deck.track.cues ?? []) {
    if (c.end === undefined) continue;
    const a = (c.start - t0) / secPerPx; const b = (c.end - t0) / secPerPx;
    if (b < 0 || a > w) continue;
    g.fillStyle = c.kind === 'hot' ? (c.color ?? '#3fdc5a') : '#ff3b3b';
    g.globalAlpha = 0.2;
    g.fillRect(a, 0, b - a, h);
    g.globalAlpha = 0.95;
    g.fillRect(Math.round(b) - dpr, 0, 2 * dpr, h);
    g.fillRect(a, 0, b - a, 2 * dpr);
    g.fillRect(a, h - 2 * dpr, b - a, 2 * dpr);
    g.globalAlpha = 1;
  }

  // Cues
  for (const c of deck.track.cues ?? []) {
    const x = (c.start - t0) / secPerPx;
    if (x < -20 || x > w + 20) continue;
    if (c.kind === 'mixin' || c.kind === 'mixout') {
      const col = c.kind === 'mixin' ? '#3fdc5a' : '#ff3fa0';
      g.fillStyle = col;
      g.fillRect(Math.round(x), 0, dpr, h);
      g.fillRect(Math.round(x) - (c.kind === 'mixout' ? 22 * dpr : 0), h - 12 * dpr, 22 * dpr, 12 * dpr);
      g.fillStyle = '#000'; g.font = `bold ${9 * dpr}px system-ui`; g.textAlign = 'center';
      g.fillText(c.kind === 'mixin' ? 'IN' : 'OUT', Math.round(x) + (c.kind === 'mixout' ? -11 : 11) * dpr, h - 3 * dpr);
      continue;
    }
    const color = c.kind === 'hot' ? (c.color ?? '#3fdc5a') : '#ff3b3b';
    g.fillStyle = color;
    g.fillRect(Math.round(x), 0, dpr, h);
    if (c.kind === 'hot') {
      g.fillRect(Math.round(x), 0, 14 * dpr, 12 * dpr);
      g.fillStyle = '#000'; g.font = `bold ${10 * dpr}px system-ui`; g.textAlign = 'left';
      g.fillText(String.fromCharCode(65 + c.slot), x + 3 * dpr, 10 * dpr);
    } else {
      g.beginPath(); g.moveTo(x - 5 * dpr, h); g.lineTo(x + 5 * dpr, h); g.lineTo(x, h - 7 * dpr); g.fill();
    }
  }
  // Cue point (orange triangle on top)
  {
    const x = (deck.cuePoint - t0) / secPerPx;
    g.fillStyle = '#ff9a1f';
    g.beginPath(); g.moveTo(x - 5 * dpr, 0); g.lineTo(x + 5 * dpr, 0); g.lineTo(x, 7 * dpr); g.fill();
  }
  // Slip ghost play head
  const slip = deck.slipPosition(deck.engine.shownTime);
  if (slip !== null) {
    g.fillStyle = 'rgba(80,200,255,0.8)';
    g.fillRect(Math.round((slip - t0) / secPerPx), 0, dpr, h);
  }
  drawLoop(g, deck, t0, secPerPx, w, h, dpr);
  // Play head
  g.fillStyle = opts.color ?? '#fff';
  g.fillRect(cx - dpr, 0, 2 * dpr, h);
}

/** Active loop colour: not the waveform's orange, so it reads on every waveform style. */
export const LOOP_COLOR = '#ffd400';

const loopLabel = (loop) => {
  if (!loop.beats) return 'LOOP';
  return `LOOP ${loop.beats >= 1 ? loop.beats : `1/${Math.round(1 / loop.beats)}`}`;
};

/**
 * The active loop stands out from anything: the rest of the track is dimmed, the loop is lit between
 * thick edges, with its length on a tab. A loop just left (RELOOP brings it back) keeps a dashed outline.
 */
function drawLoop(g, deck, t0, secPerPx, w, h, dpr) {
  const loop = deck.loop ?? deck.lastLoop;
  if (!loop) return;
  const a = (loop.start - t0) / secPerPx; const b = (loop.end - t0) / secPerPx;
  if (!deck.loop) {
    if (b < 0 || a > w) return;
    g.strokeStyle = LOOP_COLOR; g.globalAlpha = 0.7; g.lineWidth = dpr;
    g.setLineDash([5 * dpr, 4 * dpr]);
    g.strokeRect(a, dpr / 2, b - a, h - dpr);
    g.setLineDash([]); g.globalAlpha = 1;
    return;
  }
  g.fillStyle = 'rgba(0,0,0,0.55)';
  if (a > 0) g.fillRect(0, 0, Math.min(a, w), h);
  if (b < w) g.fillRect(Math.max(b, 0), 0, w - Math.max(b, 0), h);
  if (b < 0 || a > w) return;
  g.fillStyle = 'rgba(255,212,0,0.2)';
  g.fillRect(a, 0, b - a, h);
  g.fillStyle = LOOP_COLOR;
  const edge = 3 * dpr;
  g.fillRect(Math.round(a) - edge / 2, 0, edge, h);
  g.fillRect(Math.round(b) - edge / 2, 0, edge, h);
  g.fillRect(a, 0, b - a, edge);
  g.fillRect(a, h - edge, b - a, edge);
  // Length tab, kept on screen while the loop start is off the left side.
  const text = loopLabel(deck.loop);
  g.font = `bold ${10 * dpr}px system-ui`; g.textAlign = 'left';
  const tw = g.measureText(text).width + 10 * dpr;
  const tx = Math.max(0, Math.min(a, w - tw));
  g.fillRect(tx, 0, tw, 15 * dpr);
  g.fillStyle = '#000';
  g.fillText(text, tx + 5 * dpr, 11 * dpr);
}

/** Overview: pre-rendered waveform image + live play head and markers. */
export class Overview {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas, deck, onSeek) {
    this.canvas = canvas;
    this.deck = deck;
    this.cacheKey = '';
    this.image = null;
    // Click to jump, hold and drag to slide through the track (a slider over the whole track).
    canvas.style.cursor = 'pointer';
    canvas.addEventListener('pointerdown', (e) => {
      if (!deck.loaded || e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      const seekAt = (ev) => {
        const r = canvas.getBoundingClientRect();
        onSeek(Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * deck.duration);
      };
      seekAt(e);
      const up = () => { canvas.removeEventListener('pointermove', seekAt); canvas.removeEventListener('pointerup', up); canvas.removeEventListener('pointercancel', up); };
      canvas.addEventListener('pointermove', seekAt);
      canvas.addEventListener('pointerup', up);
      canvas.addEventListener('pointercancel', up);
    });
  }

  draw(style) {
    const { canvas, deck } = this;
    const { w, h, dpr } = fitCanvas(canvas);
    const wf = waveformArrays(deck.analysis);
    const key = `${deck.track?.id}|${w}|${h}|${style}|${!!wf}|${themeColor.version}`;
    // The play head crosses a pixel here a few times a second: nothing to draw in between (its cues
    // and its loop are looked at ten times a second).
    const pos = deck.shownPosition();
    const at = deck.loaded ? Math.round((pos / deck.duration) * w) : 0;
    const now = performance.now();
    if (key === this.cacheKey && at === this.at && now - this.drawn < 100) return;
    this.at = at; this.drawn = now;
    const g = canvas.getContext('2d');
    if (key !== this.cacheKey) {
      this.cacheKey = key;
      this.image = document.createElement('canvas');
      this.image.width = w; this.image.height = h;
      const ig = this.image.getContext('2d');
      const px = new Pixels(w, h);
      px.clear(rgbOf(themeColor.bg));
      if (wf && deck.duration) {
        const n = wf.low.length;
        for (let x = 0; x < w; x++) {
          const a = Math.floor((x / w) * n); const b = Math.floor(((x + 1) / w) * n);
          // Overview drawn from the baseline up, like a CDJ overview.
          px.column(style, x, 1, h, h - 1, bandMax(wf.low, a, b), bandMax(wf.mid, a, b), bandMax(wf.high, a, b));
        }
      }
      ig.putImageData(new ImageData(px.data, w, h), 0, 0);
    }
    g.drawImage(this.image, 0, 0);
    if (!deck.loaded) return;
    const px = (t) => (t / deck.duration) * w;
    for (const p of deck.analysis?.phrases?.phrases ?? []) {
      g.fillStyle = PHRASE_COLORS[p.label] ?? '#888';
      g.fillRect(px(p.start), 0, Math.max(dpr, px(p.end) - px(p.start) - dpr), 3 * dpr);
    }
    g.fillStyle = 'rgba(255,63,160,0.9)';
    for (const [a, b] of deck.vocals ?? []) g.fillRect(px(a), h - 2 * dpr, Math.max(dpr, px(b) - px(a)), 2 * dpr);
    // Stem coverage while separating: where stems are already usable.
    if (deck.stemRanges?.length && !deck.stemsComplete) {
      g.fillStyle = 'rgba(0,0,0,0.6)';
      g.fillRect(0, h - 4 * dpr, w, 4 * dpr);
      g.fillStyle = '#25e6d6';
      for (const [a, b] of deck.stemRanges) g.fillRect(px(a / 44100), h - 4 * dpr, Math.max(dpr, px(b / 44100) - px(a / 44100)), 4 * dpr);
    }
    g.fillStyle = 'rgba(0,0,0,0.45)';
    g.fillRect(0, 0, px(pos), h);
    // Saved loops: a tinted band, wide enough to see even when it lasts a few beats.
    for (const c of deck.track.cues ?? []) {
      if (c.end === undefined) continue;
      g.fillStyle = c.kind === 'hot' ? (c.color ?? '#3fdc5a') : '#ff3b3b';
      g.globalAlpha = 0.55;
      g.fillRect(px(c.start), 0, Math.max(3 * dpr, px(c.end) - px(c.start)), h);
      g.globalAlpha = 1;
    }
    // Active loop: a short loop is only a pixel or two wide here, so it gets a marker on top.
    if (deck.loop) {
      const a = px(deck.loop.start); const lw = Math.max(4 * dpr, px(deck.loop.end) - a);
      g.fillStyle = 'rgba(255,212,0,0.45)';
      g.fillRect(a, 0, lw, h);
      g.fillStyle = LOOP_COLOR;
      g.fillRect(a - dpr, 0, 2 * dpr, h);
      g.fillRect(a + lw - dpr, 0, 2 * dpr, h);
      const mid = a + lw / 2; const m = 6 * dpr;
      g.beginPath(); g.moveTo(mid - m, 0); g.lineTo(mid + m, 0); g.lineTo(mid, m); g.fill();
      g.beginPath(); g.moveTo(mid - m, h); g.lineTo(mid + m, h); g.lineTo(mid, h - m); g.fill();
    }
    // Cues in their colours: a full-height line with a flag (hot cues on top, memory cues below);
    // a saved loop also has its band above, and its end marked.
    for (const c of deck.track.cues ?? []) {
      const col = c.kind === 'hot' ? (c.color ?? (c.end !== undefined ? '#ffd400' : '#3fdc5a')) : c.kind === 'mixin' ? '#3fdc5a' : c.kind === 'mixout' ? '#ff3fa0' : '#ff3b3b';
      const x = px(c.start); const f = 5 * dpr;
      g.fillStyle = col;
      g.globalAlpha = 0.85;
      g.fillRect(x, 0, Math.max(1, dpr * 1.5), h);
      if (c.end !== undefined) g.fillRect(px(c.end), 0, Math.max(1, dpr), h);
      g.globalAlpha = 1;
      g.beginPath();
      if (c.kind === 'hot') { g.moveTo(x, 0); g.lineTo(x + f, 0); g.lineTo(x, f); }
      else { g.moveTo(x, h); g.lineTo(x + f, h); g.lineTo(x, h - f); }
      g.fill();
    }
    g.fillStyle = '#fff';
    g.fillRect(px(pos) - dpr / 2, 0, dpr, h);
  }
}
