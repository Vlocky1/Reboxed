import test from 'node:test';
import assert from 'node:assert/strict';
import { beatPulse, bpmFits, keyFits, keyColor, SOURCE_COLORS } from '../src/shared/look.js';
import { toBeatgrid } from '../src/shared/beatgrid.js';

test('beat pulse: full on the beat, fades before the next, bars marked', () => {
  const bg = toBeatgrid({ bpm: 120, firstBeat: 0, beat: 1 }); // a beat every 0.5 s, downbeat at 0
  assert.equal(beatPulse(bg, 0).pulse, 1);
  assert.equal(beatPulse(bg, 0).bar, true);
  assert.ok(beatPulse(bg, 0.25).pulse < 0.2);
  assert.equal(beatPulse(bg, 0.5).bar, false);
  assert.equal(beatPulse(bg, 2).bar, true);
  assert.deepEqual(beatPulse(null, 1), { pulse: 0, bar: false });
  assert.equal(beatPulse(bg, -3).pulse, 0);
});

test('tempo and key fit the master deck', () => {
  assert.ok(bpmFits(126, 124));
  assert.ok(bpmFits(62, 124));
  assert.ok(!bpmFits(140, 124));
  assert.ok(!bpmFits(0, 124));
  assert.ok(keyFits('9A', '8A'));
  assert.ok(keyFits('8B', '8A'));
  assert.ok(!keyFits('3A', '8A'));
  assert.ok(!keyFits('', '8A'));
});

test('colours: one hue per key, a colour per source', () => {
  assert.notEqual(keyColor('8A'), keyColor('9A'));
  assert.equal(keyColor('nope'), '#6b6b70');
  assert.deepEqual(Object.keys(SOURCE_COLORS).sort(), ['deezer', 'soundcloud', 'spotify', 'youtube']);
});
