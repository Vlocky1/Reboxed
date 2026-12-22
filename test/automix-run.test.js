// The Automix running on stand-in decks: it waits for its first track, skips the files it cannot read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Automix } from '../src/renderer/automix.js';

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
