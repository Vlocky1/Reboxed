// The memory of a track that left a deck comes back at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { letGo } from '../src/shared/pcm.js';
import { isFake320, isIrreplaceable } from '../src/shared/quality.js';

test('letGo empties buffers, views and decoded sounds, and accepts nothing', () => {
  const a = new Float32Array(1000); const b = new ArrayBuffer(64); const ch = [new Float32Array(500), new Float32Array(500)];
  letGo(a, b, null, undefined, { numberOfChannels: 2, getChannelData: (c) => ch[c] });
  assert.equal(a.length, 0); assert.equal(b.byteLength, 0); assert.ok(ch.every((c) => c.length === 0));
  letGo(a, b); // twice is harmless
});

test('IR: a fake 320 searched with nothing better found keeps both marks; a failed download does not', () => {
  const t = { bitrate: 320, path: 'a.mp3', kind: 'mp3', quality: { cut: 16000, cliff: 60 } };
  assert.ok(isFake320(t)); assert.ok(!isIrreplaceable(t));
  for (const noBetter of ['none', 'other', 'same']) { assert.ok(isFake320({ ...t, noBetter })); assert.ok(isIrreplaceable({ ...t, noBetter })); }
  assert.ok(!isIrreplaceable({ ...t, noBetter: 'error' }));
  assert.ok(!isIrreplaceable({ ...t, noBetter: 'none', replacedPath: 'b.mp3' }));
});
