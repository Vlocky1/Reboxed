// The Automix running on stand-in decks: it waits for its first track, skips the files it cannot read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Automix, eqKnob } from '../src/renderer/automix.js';
import { SHAPES } from '../src/shared/mix-plan.js';
import { Beatgrid } from '../src/shared/beatgrid.js';
import { eqDb } from '../src/renderer/audio/engine.js';

/** Decks whose tracks load when the test says so. */
function room(broken = []) {
  const deck = (index) => ({
    index, track: null, playing: false, pos: 0, duration: 200, period: 0.5, currentBpm: 120, originalBpm: 120, sync: false, stemsReady: false, bg: null, analysis: null,
    get loaded() { return !!this.track; },
    position() { return this.pos; }, seek(t) { this.pos = t; }, play() { this.playing = true; }, pause() { this.playing = false; },
    toggleSync() { this.sync = !this.sync; }, mixPoint: () => null,
  });
  const decks = [deck(0), deck(1)];
  const asked = []; // {deck, id, done()}
  const app = {
    engine: { decks, setAssign() {}, setMasterDeck() {}, setCrossfader() {} }, mixer: null,
    loadTrack: (i, id) => new Promise((resolve) => asked.push({ deck: i, id, done() {
      if (!broken.includes(id)) Object.assign(decks[i], { track: { id }, pos: 0, playing: false });
      asked.splice(asked.indexOf(this), 1); resolve();
    } })),
  };
  const mix = new Automix(app);
  mix.settings = { mixBeats: 4, repeat: false, shuffle: false };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { mix, decks, asked, settle };
}

test('while the first track loads, the old one still on the deck starts nothing', async () => {
  const { mix, decks, asked, settle } = room();
  decks[0].track = { id: 'old' }; decks[0].pos = 199; // near its end
  const started = mix.start(['a', 'b']);
  await settle();
  for (let i = 0; i < 5; i++) mix.tick();
  assert.deepEqual(asked.map((x) => x.id), ['a'], 'nothing else is loaded meanwhile');
  asked[0].done(); await started;
  assert.equal(decks[0].playing, true);
  assert.equal(mix.index, 0);
  decks[0].pos = 180; mix.tick();
  assert.deepEqual(asked.map((x) => `${x.deck} ${x.id}`), ['1 b']);
});

test('a file that cannot be read is skipped, at the start and further on', async () => {
  const { mix, decks, asked, settle } = room(['x', 'y', 'z']);
  const started = mix.start(['x', 'a', 'y', 'z', 'b']);
  await settle(); asked[0].done(); await settle();
  assert.deepEqual(asked.map((x) => x.id), ['a']);
  asked[0].done(); await started;
  assert.equal(decks[0].track.id, 'a');
  decks[0].pos = 180;
  for (const id of ['y', 'z', 'b']) { mix.tick(); assert.deepEqual(asked.map((x) => x.id), [id]); asked[0].done(); await settle(); }
  decks[0].pos = 199; mix.tick();
  assert.equal(decks[1].playing, true);
  assert.deepEqual(mix.queue, ['a', 'b']);
});

test('nothing can be read: it stops instead of trying for ever', async () => {
  const { mix, asked, settle } = room(['x', 'y']);
  const started = mix.start(['x', 'y']);
  await settle(); asked[0].done(); await settle(); asked[0].done(); await started;
  assert.equal(mix.active, false);
});

test('stopped, then started again while a track is loading: only the last start plays', async () => {
  const { mix, decks, asked, settle } = room();
  const one = mix.start(['a', 'b']); await settle();
  mix.stop();
  const two = mix.start(['c', 'd']); await settle();
  asked.find((x) => x.id === 'a').done(); await one;
  assert.equal(decks[0].playing, false);
  mix.tick();
  asked.find((x) => x.id === 'c').done(); await two;
  assert.equal(decks[0].playing, true);
  assert.equal(decks[0].track.id, 'c');
  assert.equal(mix.queue[mix.index], 'c');
});

// ---- on the blocks of 32 beats ------------------------------------------------------------------

/** Decks on a grid of 120 BPM whose transition is given; everything the Automix sets is kept. */
function blockRoom(plan) {
  const r = room(); const { mix, decks } = r; const set = {}; const gains = [];
  for (const d of decks) Object.assign(d, { bg: new Beatgrid({ bpm: 120, firstBeat: 0, beat: 1 }), rate: 1, tempoPct: 0, partIso: false, setTempoPct(p) { this.tempoPct = p; }, stemsReady: true, setStemGains(g) { gains.push(g); } });
  const controls = new Map(['ch1', 'ch2'].flatMap((c) => ['low', 'mid', 'hi', 'color'].map((k) => [`${c}.${k}`, { apply: (v) => { set[`${c}.${k}`] = v; } }])));
  const node = () => ({ gain: { value: 0, setTargetAtTime() {} }, delayTime: {}, frequency: {}, connect() {} });
  Object.assign(mix.app, { mixer: { controls }, library: { get: (id) => ({ id }) } });
  Object.assign(mix.app.engine, { ctx: { createGain: node, createDelay: node, createBiquadFilter: node, currentTime: 0 }, channels: [{ insert: { out: node() } }, { insert: { out: node() } }], crossfaderCurve: 'cut', setCrossfaderCurve(c) { this.crossfaderCurve = c; }, setCrossfader(x) { set.x = x; } });
  mix.settings = { mixBeats: 16, blocks: true, play: 'whole', repeat: false, shuffle: false }; mix.think = async () => plan;
  return { ...r, set, gains, async go() { const s = mix.start(['a', 'b']); await r.settle(); r.asked[0].done(); await s; mix.tick(); await r.settle(); decks[0].pos = 60; mix.tick(); r.asked[0].done(); await r.settle(); }, to(t) { decks[0].pos = t; if (decks[1].playing) decks[1].pos = t; mix.tick(); } };
}
const plan = (kind, o) => ({ kind, line: { a: 100, b: 40 }, per: 1, mute: false, free: !!SHAPES[kind](...o).free, ...SHAPES[kind](...o), outAt: 100 - o[0] / 2, inAt: 40 - o[0] / 2 });

test('a drop on the line: it comes in under the last block, without bass, and takes over on the beat', async () => {
  const r = blockRoom(plan('drop', [16])); await r.go(); const [A, B] = r.decks;
  r.to(91.9); assert.equal(B.playing, false); r.to(92.01); assert.equal(B.playing, true); assert.ok(Math.abs(B.pos - 32.01) < 0.02); assert.equal(B.sync, true);
  assert.equal(r.mix.app.engine.crossfaderCurve, 'smooth', 'a fader set to cut would not blend');
  r.to(96); assert.ok(r.set.x > -1 && r.set.x < 0.01); assert.equal(r.set['ch2.low'], 0); assert.equal(r.set['ch1.low'], 0.5);
  r.to(99.5); assert.equal(r.set['ch1.low'], 0); assert.ok(r.set.x > 0.3); assert.ok(r.set['ch1.color'] > 0.5);
  r.to(99.96); assert.ok(r.set['ch2.low'] > 0.2, 'its bass opens just before the line');
  r.to(100.01); assert.equal(A.playing, false); assert.equal(B.playing, true); assert.equal(r.set.x, 1); assert.equal(r.mix.cur, 1); assert.equal(r.mix.index, 1);
  for (const c of ['ch1', 'ch2']) for (const k of ['low', 'mid', 'hi', 'color']) assert.equal(r.set[`${c}.${k}`], 0.5, `${c}.${k}`);
  assert.equal(r.mix.app.engine.crossfaderCurve, 'cut'); assert.deepEqual(r.mix.kinds, ['drop']);
});

test('drops exchanged: the other runs a beat before, unheard; echo: at its own tempo, not synced', async () => {
  const r = blockRoom(plan('swap', [0])); await r.go(); const B = r.decks[1];
  r.to(99.4); assert.equal(B.playing, false); r.to(99.52); assert.equal(B.playing, true); assert.ok(Math.abs(B.pos - 39.52) < 0.02); assert.equal(r.set.x, -1);
  r.to(99.9); assert.equal(r.set.x, -1); r.to(100); assert.equal(r.set.x, 1); assert.equal(r.mix.cur, 1);
  const e = blockRoom(plan('echo', [0])); await e.go(); e.decks[1].tempoPct = 4; e.to(100.01); assert.equal(e.decks[1].sync, false); assert.equal(e.decks[1].tempoPct, 0); assert.ok(e.decks[1].pos < 40.02); e.to(100.1); assert.equal(e.mix.cur, 1);
});

test('its own tempo comes back slowly, and not when the DJ takes it; stopped in the middle, the mixer is put back', async () => {
  const r = blockRoom(plan('blend', [16, 16])); await r.go(); const B = r.decks[1];
  r.to(92.01); B.tempoPct = 1.5; r.to(108.1); assert.equal(r.mix.cur, 1); assert.ok(r.mix.home); r.mix.home.at -= 1000; r.mix.settle(); assert.ok(B.tempoPct < 1.5 && B.tempoPct > 1.3, String(B.tempoPct));
  B.tempoPct = 3; r.mix.settle(); assert.equal(r.mix.home, null); assert.equal(B.tempoPct, 3);
  const s = blockRoom(plan('blend', [16, 16])); await s.go(); s.to(92.01); s.to(99); s.mix.stop(); assert.equal(s.set['ch2.low'], 0.5); assert.equal(s.mix.app.engine.crossfaderCurve, 'cut');
});

test('moved past its way out: another one is made; an EQ knob for each level', async () => {
  const r = blockRoom(plan('drop', [16])); let asked = 0; r.mix.think = async () => { asked++; return asked === 1 ? plan('drop', [16]) : { ...plan('drop', [16]), line: { a: 150, b: 40 }, outAt: 142 }; };
  const s = r.mix.start(['a', 'b']); await r.settle(); r.asked[0].done(); await s; r.mix.tick(); await r.settle(); assert.equal(r.mix.auto.start, 92);
  r.to(120); await r.settle(); assert.equal(asked, 2); assert.equal(r.mix.auto.start, 142);
  for (const g of [0.02, 0.1, 0.35, 0.7, 0.95]) assert.ok(Math.abs(10 ** (eqDb(eqKnob(g)) / 20) - g) < 0.002); assert.equal(eqKnob(0), 0); assert.equal(eqKnob(1), 0.5);
});
