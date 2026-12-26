// CUE held then PLAY: the preview goes on once CUE is let go.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Deck } from '../src/renderer/audio/deck.js';

function deck() {
  const posts = [];
  const node = { port: { postMessage: (m) => posts.push(m.type), onmessage: null, addEventListener() {}, start() {} }, connect() {}, parameters: new Map() };
  const d = new Deck({ index: 0, node, engine: { ctx: { currentTime: 0 }, resume() {}, onDeckStarted() {} } });
  Object.defineProperty(d, 'loaded', { value: true });
  d.position = () => 0;
  return { d, posts };
}

test('CUE held: letting go stops the preview', () => {
  const { d, posts } = deck();
  d.cueDown(); assert.equal(d.playing, true);
  d.cueUp(); assert.equal(d.playing, false);
  assert.deepEqual(posts.slice(-3), ['play', 'pause', 'seek']);
});

test('CUE held + PLAY: the music goes on without a stop, and PLAY pauses again afterwards', () => {
  const { d, posts } = deck();
  d.cueDown(); d.playPause();
  assert.equal(d.playing, true);
  d.cueUp();
  assert.equal(d.playing, true);
  assert.deepEqual(posts.filter((p) => p === 'pause' || p === 'seek' || p === 'play'), ['play']);
  d.playPause(); assert.equal(d.playing, false);
});
