// Jog wheel (CDJ style): the platter turns at 33 1/3 RPM with an indicator line, the outer ring
// shows the position in the track (blinking red in the last 30 s), and the centre shows the
// current BPM, the tempo change and the tempo ranges (±6 / ±10 / ±16 / WIDE, click to choose).
// Dragging the platter scratches like vinyl; the mouse wheel nudges (pitch bend).
import { tx } from '../../shared/i18n.js';
import { h, put } from './dom.js';
import { boxOf } from './waveform.js';
import { TEMPO_RANGES } from '../audio/deck.js';

const TICKS_PER_TURN = 720; // the deck's jog resolution (1.8 s of audio per turn)
const RANGE_LABEL = (r) => (r === 100 ? 'WIDE' : `±${r}`);

export class JogWheel {
  /** @param {import('../audio/deck.js').Deck} deck */
  constructor(deck) {
    this.deck = deck;
    this.canvas = h('canvas.jog-canvas');
    this.bpm = h('div.jog-bpm');
    this.pct = h('div.jog-pct');
    this.ranges = TEMPO_RANGES.map((r) => h('button.jog-range', { type: 'button', title: tx`Tempo range ${RANGE_LABEL(r)}`, onclick: (e) => { e.stopPropagation(); deck.setTempoRange(r); } }, r === 100 ? 'W' : String(r)));
    this.el = h('div.jog', { title: tx('Jog: drag to scratch, wheel to nudge') },
      this.canvas,
      h('div.jog-center', {}, this.bpm, this.pct, h('div.jog-ranges', {}, this.ranges)));
    this.touched = false;
    this.color = null; // the deck's, read again when the theme changes
    window.addEventListener('reboxed-theme', () => { this.color = null; });
    this.install();
    this.keepRound();
  }

  /**
   * The platter is as wide as its column, but its height is capped (room for CUE / PLAY): on a
   * short or zoomed screen the box got wider than tall and the circle was stretched into an
   * ellipse. When that happens the box is narrowed to its height, so it stays round (centred).
   */
  keepRound() {
    const fit = () => {
      const el = this.el;
      el.style.width = '';
      const w = el.clientWidth; const hgt = el.clientHeight;
      if (w && hgt && w - hgt > 1) el.style.width = `${hgt}px`;
    };
    // Its column only changes size with the window / layout; resizing the jog does not resize it.
    new ResizeObserver(() => requestAnimationFrame(fit)).observe(this.el);
    queueMicrotask(() => { if (this.el.parentElement) new ResizeObserver(() => requestAnimationFrame(fit)).observe(this.el.parentElement); });
  }

  install() {
    const d = this.deck;
    let last = null;
    const angle = (e) => { const r = this.canvas.getBoundingClientRect(); return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)); };
    this.canvas.addEventListener('pointerdown', (e) => {
      if (!d.loaded) return;
      e.preventDefault();
      this.canvas.setPointerCapture(e.pointerId);
      last = angle(e);
      this.touched = true;
      this.search = e.shiftKey;
      if (!this.search) d.scratchStart();
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (last === null) return;
      const a = angle(e);
      let delta = a - last;
      if (delta > Math.PI) delta -= 2 * Math.PI;
      if (delta < -Math.PI) delta += 2 * Math.PI;
      last = a;
      const ticks = (delta / (2 * Math.PI)) * TICKS_PER_TURN;
      if (this.search) d.jogSearch(ticks / 20);
      else d.scratchFollow(ticks);
    });
    const up = () => { if (last === null) return; last = null; this.touched = false; if (!this.search) d.scratchEnd(); };
    this.canvas.addEventListener('pointerup', up);
    this.canvas.addEventListener('pointercancel', up);
    this.el.addEventListener('wheel', (e) => { if (!d.loaded) return; e.preventDefault(); d.jogBend(e.deltaY > 0 ? -6 : 6); }, { passive: false });
  }

  /**
   * What does not change while the platter turns (the disc, the lit needle), drawn once per size and
   * colour: the frames only copy and turn them. A gradient and a glow for each frame cost far more.
   */
  parts(size, dpr) {
    const key = `${size}|${dpr}|${this.color}`;
    if (this.partsKey === key) return this.ready;
    this.partsKey = key;
    const r = size / 2;
    const ringW = Math.max(3 * dpr, r * 0.08);
    const ringR = r - ringW / 2 - dpr;
    const paper = (w, hgt) => { const c = document.createElement('canvas'); c.width = Math.ceil(w); c.height = Math.ceil(hgt); return [c, c.getContext('2d')]; };
    const disc = (light) => {
      const [c, g] = paper(size, size);
      const plate = g.createRadialGradient(r, r * 0.8, r * 0.1, r, r, r);
      plate.addColorStop(0, light); plate.addColorStop(0.75, '#141418'); plate.addColorStop(1, '#0b0b0e');
      g.fillStyle = plate;
      g.beginPath(); g.arc(r, r, r - dpr, 0, Math.PI * 2); g.fill();
      g.strokeStyle = 'rgba(255,255,255,.06)'; g.lineWidth = dpr;
      for (const k of [0.62, 0.78]) { g.beginPath(); g.arc(r, r, r * k, 0, Math.PI * 2); g.stroke(); }
      g.lineWidth = ringW; g.strokeStyle = 'rgba(255,255,255,.08)';
      g.beginPath(); g.arc(r, r, ringR, 0, Math.PI * 2); g.stroke();
      return c;
    };
    const inner = r * 0.36; const outer = ringR - ringW / 2 - 2 * dpr; const pad = 24 * dpr;
    const needle = (color, glow) => { // lying along the x axis, the centre of the platter at x = pad - inner
      const [c, g] = paper(outer - inner + 2 * pad, 2 * pad);
      g.lineCap = 'round'; g.strokeStyle = color; g.lineWidth = Math.max(2 * dpr, r * 0.035);
      g.shadowColor = this.color; g.shadowBlur = glow;
      g.beginPath(); g.moveTo(pad, pad); g.lineTo(pad + outer - inner, pad); g.stroke();
      return c;
    };
    this.ready = { r, ringW, ringR, inner, pad, disc: disc('#202026'), held: disc('#2c2c34'), lit: needle('#ffffff', 10 * dpr), touched: needle('#ffffff', 0), dim: needle('rgba(255,255,255,.75)', 0) };
    return this.ready;
  }

  /** Called every animation frame. */
  draw() {
    const d = this.deck;
    const c = this.canvas;
    const dpr = devicePixelRatio || 1;
    const box = boxOf(c);
    const size = Math.round(Math.min(box.w, box.h || box.w) * dpr);
    if (!size) return;
    if (!this.color && this.el.isConnected) this.color = getComputedStyle(this.el).getPropertyValue('--deck').trim() || '#3d8dff';
    const pos = d.loaded && d.duration ? d.shownPosition() : 0;
    const ending = d.loaded && d.duration - pos < 30;
    const blinkOff = ending && Math.floor(performance.now() / 400) % 2;
    const key = `${size}|${this.color}|${d.loaded}|${d.duration}|${pos}|${blinkOff}|${this.touched}|${d.playing}|${d.cuePoint}`;
    if (key !== this.drawn) {
      this.drawn = key;
      if (c.width !== size || c.height !== size) { c.width = size; c.height = size; }
      const g = c.getContext('2d');
      const { r, ringW, ringR, inner, pad, ...art } = this.parts(size, dpr);
      g.clearRect(0, 0, size, size);
      g.drawImage(this.touched ? art.held : art.disc, 0, 0);
      if (d.loaded && d.duration) {
        // Position ring: elapsed part of the track.
        const frac = Math.max(0, Math.min(1, pos / d.duration));
        g.lineWidth = ringW; g.lineCap = 'butt';
        g.strokeStyle = ending ? (blinkOff ? 'rgba(250,35,59,.35)' : '#fa233b') : this.color;
        g.beginPath(); g.arc(r, r, ringR, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2); g.stroke();
        // Rotating indicator: 33 1/3 RPM, follows scratching and nudges (it is the playback position).
        g.save();
        g.translate(r, r);
        g.rotate((pos / 1.8) * Math.PI * 2 - Math.PI / 2);
        g.drawImage(d.playing ? art.lit : this.touched ? art.touched : art.dim, inner - pad, -pad);
        g.restore();
        // Cue point mark on the ring.
        if (Number.isFinite(d.cuePoint)) {
          const a = -Math.PI / 2 + (d.cuePoint / d.duration) * Math.PI * 2;
          g.fillStyle = '#ff9a1f';
          g.beginPath(); g.arc(r + Math.cos(a) * ringR, r + Math.sin(a) * ringR, ringW * 0.45, 0, Math.PI * 2); g.fill();
        }
      }
    }

    // Centre text.
    put(this.bpm, d.originalBpm ? d.currentBpm.toFixed(1) : '--.-');
    put(this.pct, `${d.tempoPct >= 0 ? '+' : ''}${d.tempoPct.toFixed(2)}%`);
    if (this.rangeOn !== d.tempoRange) { this.rangeOn = d.tempoRange; this.ranges.forEach((b, i) => b.classList.toggle('on', TEMPO_RANGES[i] === d.tempoRange)); }
  }
}
