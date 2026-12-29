// AudioWorklet deck player: owns the decoded PCM and the play head.
// - direct mode: resampling read at `rate` (vinyl: tempo changes pitch)
// - stretch mode (master tempo and/or key shift): two overlapping Hann grains read the source
//   at `pitch` speed while the play head advances at `rate` (granular time-stretch). Each new grain
//   starts where its waveform best continues the grain still sounding (WSOLA), so the overlaps add
//   up instead of cancelling: no level wobble, no "robot" voice. The attacks (kicks, claps, hats)
//   come out exactly on time: two tracks in sync have their kicks together with master tempo on.
// - sample-accurate loops, reverse, slip (shadow position that keeps running)

const GRAIN = 2048;
const WSOLA_SEARCH = 512;   // frames either side of the play head where a grain may start (~12 ms)
const WSOLA_STEP = 8;       // correlation computed every 8th frame of the overlap (cheap, accurate enough)
const CELL = 64;            // frames of a cell where attacks are looked for (1.5 ms)
const CELLS = 128;          // cells kept: the grains overlap
const CLEAR = 3;          // how much louder an attack is than the 13 ms before it (energy of the changes)
const TIGHT = 44;           // frames an attack may be from its place (1 ms)
const HOLD = 5;             // how much more an attack in its place counts than a waveform that goes on well
const STEM_BLOCK = 4096; // granularity of the "stems ready" map (stem frames)
const REPORT_EVERY = 512; // frames between position reports (~86/s at 44.1 kHz)

/** Seconds the play head may go before the track's start and after its end (silence there). */
const EDGE_SEC = 30;

class DeckProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.channels = null;
    this.pcmScale = 1;     // low memory mode: Int16 samples, back to audio with this factor
    this.length = 0;
    this.srcRate = sampleRate;
    this.pos = 0;          // source frames (fractional)
    this.slipPos = 0;
    this.playing = false;
    this.rate = 1;         // tempo (play-head speed)
    this.bend = 1;         // temporary pitch bend / nudge factor
    this.keyLock = false;
    this.keyShift = 0;     // semitones
    this.reverse = false;
    this.slip = false;
    this.slipActive = false;
    this.loop = null;      // {start, end} in source frames
    this.grains = [{ start: 0, n: 0 }, { start: 0, n: GRAIN / 2 }];
    this.stretching = false; // the grains are at work; false: they start again at the play head
    this.leaving = 0;        // grains still to start in place before the direct reading takes over
    this.grainSpeed = 1;
    this.window = new Float32Array(GRAIN);
    this.wsRef = new Float32Array(GRAIN / 2 / WSOLA_STEP); // what the sounding grain plays next
    this.cells = new Float64Array(CELLS); this.cellOf = new Int32Array(CELLS).fill(-1e9);
    this.hits = new Float64Array(8); this.force = new Float32Array(8);
    for (let i = 0; i < GRAIN; i++) this.window[i] = Math.sin((Math.PI * i) / GRAIN) ** 2;
    this.sinceReport = 0;
    this.gain = 1;         // de-click ramp
    // Stems: 4 interleaved stereo Int16 arrays [drums, bass, other, vocals] at stemRate.
    this.stems = null;
    this.stemRate = 44100;
    this.stemGains = [1, 1, 1, 1];
    this.stemTarget = [1, 1, 1, 1];
    this.blend = 0;        // 0 = original mix, 1 = sum of stems
    // Groove Circuit on the drum stem: gain (drum swap), roll, trans gate, release FX.
    this.drum = { gain: 1, target: 1, roll: null, trans: null, rel: null };
    // FX PART SELECT: stems sent to output 1 (through the channel's Beat FX), the rest on output 0.
    this.fxMask = [false, false, false, false];
    this.fxAny = false;
    this.lastPart = 0;     // part value of the last sample() call (int16 scale x blend / 32768)
    this.curW = 1;         // grain window weight of the current sample() call
    this.relAcc = [0, 0];  // drum part summed over grains, for the per-frame release FX
    // Vinyl scratch: while the jog is touched the play head follows the jog speed.
    this.scratching = false;
    this.scratchRate = 0;
    // Jog released while it turns: the platter keeps its speed and the motor brings it back to the
    // play speed (or to a stop) in spinSec, like a backspin / frontspin on a turntable.
    this.spinning = false;
    this.spinSlope = 0;
    this.scratchTarget = 0;
    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  get drumActive() { const d = this.drum; return d.target < 1 || d.gain < 1 || d.roll || d.trans || d.rel; }

  /** Release FX that read the drum stem at their own position (the others filter it per frame). */
  get relPositional() { const t = this.drum.rel?.type; return t === 'BRAKE' || t === 'BACKSPIN' || t === 'ROLL'; }

  /** ROLL ECHO: rolls the drum slice (read position) and fades it into echoes (per-frame stage). */
  get relRolls() { const t = this.drum.rel?.type; return t === 'ROLL' || t === 'ROLL ECHO'; }

  /** Drum stem sample at stem frame sx (with roll / trans / positional release FX / gain applied). */
  drumSample(ch, sx) {
    const d = this.drum;
    const rel = d.rel;
    let pos = sx;
    if (d.roll && sx >= d.roll.start) pos = d.roll.start + ((sx - d.roll.start) % d.roll.len);
    if (rel && (rel.type === 'BRAKE' || rel.type === 'BACKSPIN')) pos = rel.pos;
    if (rel && this.relRolls && sx >= rel.start) pos = rel.start + ((sx - rel.start) % rel.slice);
    const i = Math.floor(pos);
    const len = this.stems[0].length / 2;
    if (i < 0 || i + 1 >= len) return 0;
    const f = pos - i;
    const a = this.stems[0][2 * i + ch]; const b = this.stems[0][2 * (i + 1) + ch];
    let g = d.gain * this.stemGains[0];
    if (d.trans) g *= d.trans.open ? 1 : 0;
    if (rel && this.relPositional) g *= rel.gain;
    return g * (a + (b - a) * f);
  }

  /** ECHO / ROLL ECHO / FILTER release FX on the drum part, once per output frame (int16 scale in and out). */
  releasePost(ch, v) {
    const rel = this.drum.rel;
    if (rel.type === 'FILTER') {
      rel.lp[ch] += rel.coef * (v - rel.lp[ch]);
      rel.lp2[ch] += rel.coef * (rel.lp[ch] - rel.lp2[ch]);
      return rel.lp2[ch] * rel.gain;
    }
    // ECHO: the dry drums fade out fast, beat-synced echoes keep ringing. ROLL ECHO: the dry part is
    // the roll, fading over a beat, so the drums leave as a roll dissolving into echoes.
    const buf = rel.buf[ch];
    const r = (rel.w - rel.delay + buf.length) % buf.length;
    const echo = buf[r];
    const dry = v * rel.dry;
    buf[rel.w] = dry + echo * 0.55;
    return dry + echo;
  }

  /** Mix or stems at source position x (source frames), channel ch. */
  sample(ch, x) {
    const mix = this.read(Math.min(ch, this.channels.length - 1), x); // mono files: reuse channel 0
    this.lastPart = 0;
    if (!this.stems || this.blend <= 0) return mix;
    const sx = (x * this.stemRate) / this.srcRate;
    const i = Math.floor(sx);
    const f = sx - i;
    const len = this.stems[0].length / 2;
    if (i < 0 || i + 1 >= len) return mix * (1 - this.blend);
    // Progressive separation: where stems aren't computed yet, keep playing the original mix.
    if (this.stemReady && !this.stemReady[Math.floor(i / STEM_BLOCK)]) return mix;
    let s = 0;
    let p = 0;
    const mask = this.fxMask;
    const drumFx = this.drumActive;
    for (let k = drumFx ? 1 : 0; k < 4; k++) {
      const g = this.stemGains[k];
      if (g < 1e-4) continue;
      const d = this.stems[k];
      const a = d[2 * i + ch]; const b = d[2 * (i + 1) + ch];
      if (mask[k]) p += g * (a + (b - a) * f); else s += g * (a + (b - a) * f);
    }
    if (drumFx) {
      const v = this.drumSample(ch, sx);
      if (this.drum.rel && !this.relPositional) this.relAcc[ch] += v * this.curW;
      else if (mask[0]) p += v; else s += v;
    }
    this.lastPart = (p / 32768) * this.blend;
    return mix * (1 - this.blend) + (s / 32768) * this.blend;
  }

  /** Per-sample ramps for stem gains and the mix<->stems blend. */
  rampStems() {
    if (!this.stems) return;
    let anyMuted = false;
    for (let k = 0; k < 4; k++) {
      const t = this.stemTarget[k];
      const g = this.stemGains[k];
      if (g !== t) this.stemGains[k] = Math.abs(t - g) < 1 / 512 ? t : g + Math.sign(t - g) / 512;
      if (t < 1) anyMuted = true;
    }
    const d = this.drum;
    if (d.gain !== d.target) d.gain = Math.abs(d.target - d.gain) < 1 / 256 ? d.target : d.gain + Math.sign(d.target - d.gain) / 256;
    if (d.trans) { d.trans.n++; d.trans.open = d.trans.n % d.trans.len < d.trans.len / 2; }
    const rel = d.rel;
    if (rel) {
      rel.t++;
      const k = rel.t / rel.len; // beats since the release FX started
      switch (rel.type) {
        case 'BRAKE': rel.speed = Math.max(0, 1 - k); rel.gain = rel.speed; rel.pos += rel.speed * (this.stemRate / sampleRate); break;
        case 'BACKSPIN': rel.speed = -3 * Math.max(0, 1 - k / 1.5); rel.gain = Math.max(0, 1 - k / 1.5); rel.pos = Math.max(0, rel.pos + rel.speed * (this.stemRate / sampleRate)); break;
        case 'ROLL': rel.gain = Math.max(0, 1 - k / 2) ** 1.5; break;
        case 'FILTER': {
          const fc = Math.max(40, 16000 * 2 ** (-k * 8));
          rel.coef = 1 - Math.exp((-2 * Math.PI * fc) / sampleRate);
          rel.gain = k < 1 ? 1 : Math.max(0, 2 - k);
          break;
        }
        case 'ECHO': rel.dry = Math.max(0, rel.dry - 1 / (0.03 * sampleRate)); rel.w = (rel.w + 1) % rel.buf[0].length; break;
        case 'ROLL ECHO': rel.dry = Math.max(0, 1 - k) ** 1.5; rel.w = (rel.w + 1) % rel.buf[0].length; break;
        default: break;
      }
    }
    const bt = anyMuted || this.drumActive || this.fxAny ? 1 : 0;
    if (this.blend !== bt) this.blend = Math.abs(bt - this.blend) < 1 / 1024 ? bt : this.blend + Math.sign(bt - this.blend) / 1024;
  }

  toFrames(sec) { return sec * this.srcRate; }
  /** Play head range: the track plus EDGE_SEC of silence either side. */
  clampEdge(x) { const e = EDGE_SEC * this.srcRate; return Math.max(-e, Math.min(this.length - 1 + e, x)); }

  /**
   * Buffers let go of (old track, old stems) go back to the main thread to be freed there: freeing
   * hundreds of MB is the garbage collector's work, and here it would run on the audio thread.
   */
  release(...bufs) {
    const list = [];
    for (const b of bufs.flat()) if (b?.buffer && b.buffer.byteLength) list.push(b.buffer);
    if (list.length) this.port.postMessage({ type: 'free', n: list.length, bufs: list }, list);
  }

  onMessage(m) {
    if (m.seq !== undefined) this.seq = m.seq;
    switch (m.type) {
      case 'load':
        this.release(this.channels, this.stems);
        this.channels = m.channels;
        this.pcmScale = m.scale ?? 1;
        this.length = m.channels[0].length;
        this.srcRate = m.sampleRate;
        this.pos = 0; this.slipPos = 0; this.playing = false; this.loop = null; this.slipActive = false;
        this.stretching = false; this.cellOf.fill(-1e9);
        this.stems = null; this.blend = 0;
        break;
      case 'unload': this.release(this.channels, this.stems); this.channels = null; this.length = 0; this.playing = false; this.stems = null; break;
      case 'stems': // complete stems (from the cache)
        this.release(this.stems);
        this.stems = m.stems;
        this.stemRate = m.rate;
        this.stemReady = null; // null = everything ready
        break;
      case 'stemsInit': { // progressive separation: empty buffers + a map of ready blocks
        this.release(this.stems);
        this.stems = m.stems ?? [0, 1, 2, 3].map(() => new Int16Array(m.frames * 2));
        this.stemRate = m.rate;
        const blocks = Math.ceil(m.frames / STEM_BLOCK);
        this.stemReady = new Uint8Array(blocks);
        this.stemFill = new Uint32Array(blocks);
        this.stemFrames = m.frames;
        break;
      }
      case 'stemsPatch': {
        if (!this.stems) break;
        const { start, pcm } = m;
        const len = pcm[0].length / 2;
        for (let s = 0; s < 4; s++) this.stems[s].set(pcm[s], start * 2);
        this.release(pcm);
        if (this.stemReady) {
          for (let b = Math.floor(start / STEM_BLOCK); b <= Math.floor((start + len - 1) / STEM_BLOCK); b++) {
            const a = Math.max(start, b * STEM_BLOCK); const z = Math.min(start + len, (b + 1) * STEM_BLOCK);
            this.stemFill[b] += z - a;
            if (this.stemFill[b] >= Math.min(STEM_BLOCK, this.stemFrames - b * STEM_BLOCK)) this.stemReady[b] = 1;
          }
        }
        break;
      }
      case 'stemGains':
        this.stemTarget = m.gains.slice();
        break;
      case 'drum': {
        // {gain?, roll?: {start (s), len (s)} | null, trans?: {len (s)} | null, brake?: {len (s)} | null}
        const d = this.drum;
        if (m.gain !== undefined) d.target = m.gain;
        if (m.roll !== undefined) d.roll = m.roll && { start: m.roll.start * this.stemRate, len: Math.max(64, m.roll.len * this.stemRate) };
        if (m.trans !== undefined) d.trans = m.trans && { len: Math.max(64, Math.round(m.trans.len * sampleRate)), n: 0, open: true };
        // release: {type: BRAKE|BACKSPIN|ROLL|FILTER|ECHO, beat: s of output time, beatTrack: s of track time} | null
        if (m.release !== undefined) {
          const x = m.release;
          const at = (this.pos * this.stemRate) / this.srcRate;
          d.rel = x && {
            type: x.type, t: 0, len: Math.max(64, x.beat * sampleRate), pos: at, speed: 1, gain: 1,
            start: at, slice: Math.max(64, (x.beatTrack / 8) * this.stemRate),
            lp: [0, 0], lp2: [0, 0], coef: 1, dry: 1,
            buf: x.type === 'ECHO' || x.type === 'ROLL ECHO' ? [new Float32Array(sampleRate * 3), new Float32Array(sampleRate * 3)] : null,
            w: 0, delay: Math.min(sampleRate * 3 - 1, Math.round(0.75 * x.beat * sampleRate)),
          };
        }
        break;
      }
      case 'fxParts':
        this.fxMask = m.mask.slice();
        this.fxAny = this.fxMask.some(Boolean);
        break;
      case 'scratch': {
        const wasSpinning = this.spinning;
        this.spinning = false;
        this.scratching = m.on;
        if (m.on) { this.scratchRate = wasSpinning ? this.scratchRate : this.playing ? this.rate : 0; this.scratchTarget = this.scratchRate; }
        else if (m.spin > 0) {
          // only a real flick spins: faster than the play speed, or backwards
          const target = this.playing ? this.rate * this.bend : 0;
          if (this.scratchRate > target + 0.8 || this.scratchRate < -0.8) {
            this.spinning = true;
            this.spinSlope = Math.abs(this.scratchRate - target) / (m.spin * sampleRate);
          }
        }
        this.scratchGoal = null;
        break;
      }
      case 'scratchRate': if (this.scratchGoal == null) this.scratchTarget = m.rate; break;
      // mouse on the platter: a position to reach (frames), followed in ~20 ms
      case 'scratchGoal': this.scratchGoal = this.toFrames(m.pos); break;
      case 'play': this.playing = true; this.slipPos = this.pos; this.gain = 0; break;
      case 'pause': this.playing = false; break;
      case 'seek':
        this.spinning = false;
        this.pos = this.clampEdge(this.toFrames(m.pos));
        if (!this.slipActive) this.slipPos = this.pos;
        this.gain = 0;
        this.stretching = false;
        break;
      case 'rate': this.rate = m.rate; break;
      case 'bend': this.bend = m.bend; break;
      case 'keyLock': case 'keyShift': {
        const was = this.keyLock || this.keyShift !== 0;
        if (m.type === 'keyLock') this.keyLock = m.on; else this.keyShift = m.semitones;
        this.leaving = was && !this.keyLock && this.keyShift === 0 ? 2 : 0;
        break;
      }
      case 'slip':
        this.slip = m.on;
        if (!m.on && this.slipActive) this.endSlip();
        break;
      case 'reverse':
        if (m.on && this.slip) this.beginSlip();
        if (!m.on && this.slipActive && !this.loop) this.endSlip();
        this.reverse = m.on;
        break;
      case 'loop':
        if (m.loop) {
          if (this.slip && !this.slipActive) this.beginSlip();
          this.loop = { start: this.toFrames(m.loop.start), end: this.toFrames(m.loop.end) };
          if (m.jump) { this.pos = this.loop.start; this.gain = 0; this.stretching = false; }
        } else {
          this.loop = null;
          if (this.slipActive && !this.reverse) this.endSlip();
        }
        break;
      default: break;
    }
    this.report(true);
  }

  /** Mono mix at source frame x (alignment of the grains only). */
  mono(x) {
    const i = Math.floor(x);
    if (i < 0 || i + 1 >= this.length) return 0;
    const f = x - i;
    let v = 0;
    for (const d of this.channels) v += d[i] + (d[i + 1] - d[i]) * f;
    return v;
  }

  /** Energy of what changes from one frame to the next, over a cell: the clicks of drums stand out in it. */
  cell(k) {
    const at = k & (CELLS - 1);
    if (this.cellOf[at] === k) return this.cells[at];
    const from = Math.max(1, k * CELL); const to = Math.min(this.length, (k + 1) * CELL);
    let e = 0;
    for (const d of this.channels) for (let i = from; i < to; i++) { const v = d[i] - d[i - 1]; e += v * v; }
    this.cellOf[at] = k; this.cells[at] = e;
    return e;
  }

  /** Attacks (kicks, claps, hats) between two source frames: `hits` holds their place, `force` how clear they are (0..1). */
  listen(from, to) {
    const floor = (1e-4 / this.pcmScale) ** 2 * CELL;
    let n = 0; let last = -9; let lastR = 0;
    for (let k = Math.floor(from / CELL); k * CELL < to; k++) {
      const now = this.cell(k) + this.cell(k + 1);
      let before = 0;
      for (let j = 2; j <= 9; j++) before = Math.max(before, this.cell(k - j) + this.cell(k - j + 1));
      const r = now / (before + floor);
      if (r < CLEAR) continue;
      const f = Math.min(1, Math.log2(r / CLEAR) / 2 + 0.25);
      if (k - last <= 6) { if (r > lastR) { lastR = r; last = k; this.hits[n - 1] = k * CELL; this.force[n - 1] = f; } continue; } // the same one, clearer here
      if (n === this.hits.length) break;
      this.hits[n] = k * CELL; this.force[n] = f; n++; last = k; lastR = r;
    }
    return n;
  }

  /**
   * Where a new grain starts, near the play head. Where nothing attacks: where its waveform best goes on
   * with `other`, the grain still sounding (WSOLA), the best being `other` going on by itself. An attack
   * comes out when the play head is on it: moved by the few ms of the search, the kicks of two tracks in
   * sync fell beside each other. speed: read speed of a grain, head: of the play head.
   */
  alignedStart(other, target, speed, head) {
    if (this.leaving > 0) { this.leaving--; return target; } // master tempo off: back in place, then read directly
    const half = GRAIN / 2;
    const n = head > speed / 4 ? this.listen(target - WSOLA_SEARCH, target + GRAIN * head + WSOLA_SEARCH) : 0;
    const w = (x) => (x > 0 && x < GRAIN ? this.window[x | 0] : 0);
    const own = (i) => (this.hits[i] - target) * (1 - speed / head); // the start that plays attack i on time
    // what the attacks that this grain plays, or should play, lose with a start at d
    const lost = (d) => {
      let s = 0;
      for (let i = 0; i < n; i++) {
        const a = this.hits[i] - target;
        s += this.force[i] * Math.max(w((a - d) / speed), w(a / head)) * Math.min(1, ((d - own(i)) / TIGHT) ** 2);
      }
      return s;
    };
    const base = other.start + other.n * speed; const on = base - target;
    if (Math.abs(on) <= WSOLA_SEARCH && lost(on) < 0.05) return this.clampEdge(base);
    const ref = this.wsRef; let er = 1e-9;
    for (let k = 0, j = 0; k < half; k += WSOLA_STEP, j++) { const v = this.mono(base + k * speed); ref[j] = v; er += v * v; }
    const score = (d) => {
      let c = 0; let e = 1e-9;
      for (let k = 0, j = 0; k < half; k += WSOLA_STEP, j++) { const v = this.mono(target + d + k * speed); c += ref[j] * v; e += v * v; }
      return c / Math.sqrt(e * er) - HOLD * lost(d);
    };
    let best = 0; let bestScore = -Infinity;
    const attempt = (d) => { const sc = score(d); if (sc > bestScore) { bestScore = sc; best = d; } };
    for (let d = -WSOLA_SEARCH; d <= WSOLA_SEARCH; d += 16) attempt(d);
    for (let i = 0; i < n; i++) attempt(own(i));
    const coarse = best;
    for (let d = coarse - 15; d <= coarse + 15; d++) attempt(d);
    return this.clampEdge(target + best);
  }

  beginSlip() { this.slipActive = true; this.slipPos = this.pos; }
  endSlip() { this.slipActive = false; this.pos = this.slipPos; this.gain = 0; this.stretching = false; }

  /** Both grains on the play head: what follows a jump sounds as it is, from its first frame. */
  resetGrains(speed) { this.grains[0] = { start: this.pos, n: 0 }; this.grains[1] = { start: this.pos - (GRAIN / 2) * speed, n: GRAIN / 2 }; }

  read(ch, x) {
    const i = Math.floor(x);
    if (i < 0 || i + 1 >= this.length) return 0;
    const f = x - i;
    const d = this.channels[ch];
    return (d[i] + (d[i + 1] - d[i]) * f) * this.pcmScale;
  }

  report(force = false) {
    if (!force && this.sinceReport < REPORT_EVERY) return;
    this.sinceReport = 0;
    this.port.postMessage({
      type: 'pos', pos: this.pos / this.srcRate, slipPos: this.slipPos / this.srcRate,
      slipActive: this.slipActive, playing: this.playing, scratching: this.scratching || this.spinning, speed: this.scratchRate, t: currentTime, seq: this.seq,
    });
  }

  process(_inputs, outputs) {
    try { return this.render(outputs); } catch (err) { return this.fault(err, outputs); }
  }

  /** The browser drops a processor whose process() throws: the deck would stay silent for good. */
  fault(err, outputs) {
    for (const o of outputs) for (const c of o) c.fill(0);
    if (this.drum) this.drum.rel = null;
    if (currentTime - (this.faultAt ?? -9) > 1) { this.faultAt = currentTime; this.port.postMessage({ type: 'fault', message: String(err?.stack ?? err).slice(0, 300) }); }
    return true;
  }

  render(outputs) {
    const out = outputs[0];
    const part = outputs[1];
    const frames = out[0].length;
    if (part) for (const c of part) c.fill(0);
    if (!this.channels || (!this.playing && !this.scratching && !this.spinning)) {
      for (const c of out) c.fill(0);
      this.sinceReport += frames;
      this.report();
      return true;
    }
    const nch = this.channels.length;
    const ratio = this.srcRate / sampleRate;
    const dir = this.reverse ? -1 : 1;
    let speed = this.rate * this.bend * ratio * dir;
    const pitch = 2 ** (this.keyShift / 12);
    const stretch = (this.keyLock || this.keyShift !== 0 || this.leaving > 0) && !this.reverse && !this.scratching && !this.spinning;
    if (this.scratching) {
      // Mouse on the platter: the speed that reaches the platter's position in ~20 ms.
      if (this.scratchGoal != null) this.scratchTarget = Math.max(-24, Math.min(24, (this.scratchGoal - this.pos) / (0.02 * sampleRate) / ratio));
      // Smooth the jog speed (a few ms) so discrete jog ticks don't crackle.
      this.scratchRate += (this.scratchTarget - this.scratchRate) * 0.08;
      speed = this.scratchRate * ratio;
    } else if (this.spinning) {
      const target = this.playing ? this.rate * this.bend * dir : 0;
      const d = target - this.scratchRate;
      const stepv = this.spinSlope * frames;
      if (Math.abs(d) <= stepv) { this.scratchRate = target; this.spinning = false; } else this.scratchRate += Math.sign(d) * stepv;
      speed = this.scratchRate * ratio;
    }
    // Grain read speed: with master tempo the pitch ignores the tempo; without it, tempo bends pitch.
    const grainSpeed = (this.keyLock ? 1 : this.rate * this.bend) * pitch * ratio;
    if (!stretch) this.leaving = 0;
    else if (!this.stretching) this.resetGrains(grainSpeed);
    else if (grainSpeed !== this.grainSpeed) for (const g of this.grains) g.start += g.n * (this.grainSpeed - grainSpeed); // each one goes on from where it reads
    this.stretching = stretch; this.grainSpeed = grainSpeed;

    for (let i = 0; i < frames; i++) {
      if (this.gain < 1) this.gain = Math.min(1, this.gain + 1 / 128);
      this.rampStems();
      let l = 0;
      let r = 0;
      let pl = 0;
      let pr = 0;
      if (stretch) {
        for (const g of this.grains) {
          const w = this.window[g.n];
          this.curW = w;
          const x = g.start + g.n * grainSpeed;
          const a = this.sample(0, x);
          l += a * w; pl += this.lastPart * w;
          if (nch > 1 || this.stems) { r += this.sample(1, x) * w; pr += this.lastPart * w; } else { r += a * w; pr += this.lastPart * w; }
          g.n++;
          if (g.n >= GRAIN) { g.n = 0; g.start = this.alignedStart(g === this.grains[0] ? this.grains[1] : this.grains[0], this.pos, grainSpeed, speed); }
        }
        this.curW = 1;
      } else {
        l = this.sample(0, this.pos); pl = this.lastPart;
        if (nch > 1 || this.stems) { r = this.sample(1, this.pos); pr = this.lastPart; } else { r = l; pr = pl; }
      }
      if (this.drum.rel && !this.relPositional && this.stems) {
        const k = this.blend / 32768;
        const dl = this.releasePost(0, this.relAcc[0]) * k;
        const dr = this.releasePost(1, this.relAcc[1]) * k;
        if (this.fxMask[0]) { pl += dl; pr += dr; } else { l += dl; r += dr; }
      }
      this.relAcc[0] = 0; this.relAcc[1] = 0;
      out[0][i] = l * this.gain;
      if (out[1]) out[1][i] = r * this.gain;
      if (part) { part[0][i] = pl * this.gain; if (part[1]) part[1][i] = pr * this.gain; }

      this.pos += speed;
      if (this.slipActive && this.playing) this.slipPos += this.rate * this.bend * ratio;
      if (this.loop && !this.scratching && dir > 0 && this.pos >= this.loop.end) this.pos -= this.loop.end - this.loop.start;
      if (this.loop && !this.scratching && dir < 0 && this.pos < this.loop.start) this.pos += this.loop.end - this.loop.start;
      if (this.scratching || this.spinning) {
        this.pos = this.clampEdge(this.pos);
      } else if (this.pos >= this.length - 1 || this.pos < -EDGE_SEC * this.srcRate) {
        // a track plays into the silence before its start (cued early), not past its end
        this.pos = this.clampEdge(this.pos);
        this.playing = false;
        this.port.postMessage({ type: 'ended', seq: this.seq });
        for (let j = i + 1; j < frames; j++) { out[0][j] = 0; if (out[1]) out[1][j] = 0; }
        if (part) for (const c of part) c.fill(0, i + 1);
        break;
      }
    }
    this.sinceReport += frames;
    this.report();
    return true;
  }
}

registerProcessor('deck-processor', DeckProcessor);
