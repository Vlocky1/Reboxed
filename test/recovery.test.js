// What carries on after a failure (shared/recovery.js, main/recovery.js, renderer/guard.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FramePace, Restarts, deckMark, engineRate, placeNow } from '../src/shared/recovery.js';
import { Recovery, withoutFolders } from '../src/main/recovery.js';
import { Recordings } from '../src/main/recordings.js';

test('a sound card set to 96 or 192 kHz does not make every track heavier', () => {
  assert.deepEqual([44100, 48000, 88200, 96000, 192000].map(engineRate), [44100, 48000, 44100, 44100, 44100]);
});

test('a deck takes over where the music would be', () => {
  const mark = { id: 'a', pos: 60, playing: true, speed: 1.02, loop: null };
  assert.equal(placeNow(mark, 3), 63.06);
  assert.equal(placeNow({ ...mark, playing: false }, 3), 60);
  // in a loop it goes round in it; a loop behind the play head changes nothing
  assert.ok(Math.abs(placeNow({ ...mark, speed: 1, loop: { start: 59, end: 61 } }, 4.5) - 60.5) < 1e-9);
  assert.equal(placeNow({ ...mark, speed: 1, loop: { start: 10, end: 12 } }, 2), 62);
  const deck = { loaded: true, track: { id: 'x' }, position: () => 12, playing: true, rate: 1, tempoPct: 0, stemGains: [1, 1, 1, 0], loop: null };
  assert.deepEqual(deckMark(deck).stems, [1, 1, 1, 0]);
  assert.equal(deckMark({ loaded: false }), null);
});

test('a page that falls again and again is not opened for ever', () => {
  const r = new Restarts({ most: 3, within: 1000 });
  assert.deepEqual([0, 10, 20, 30].map((t) => r.ask(t)), [true, true, true, false]);
  assert.equal(r.ask(2000), true);
});

test('fewer lights only when the pictures stay slow, and back once they are quick again', () => {
  const run = (p, fps, sec, from) => { const said = []; for (let i = 0; i < fps * sec; i++) { const s = p.add(from + (1000 * i) / fps); if (s) said.push(s); } return said; };
  const p = new FramePace({ window: 1000, after: 2, back: 3, most: 2 });
  assert.deepEqual(run(p, 144, 10, 0), []);
  assert.deepEqual(run(p, 60, 10, 10000), []);
  assert.deepEqual(run(p, 25, 5, 20000), ['less']);
  assert.deepEqual(run(p, 60, 6, 25000), ['more']);
  assert.deepEqual(run(p, 25, 5, 31000), ['less']);
  assert.deepEqual(run(p, 60, 20, 36000), [], 'the lights would go on and off for ever');
  const one = new FramePace({ window: 1000, after: 2 });
  assert.deepEqual([...run(one, 60, 3, 0), ...run(one, 60, 3, 60000)], [], 'a window that was away is not a slow one');
});

test('the page that opens after a crash gets what was playing, once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'reboxed-recovery-'));
  const r = new Recovery({ file: join(dir, 'reboxed.log') });
  assert.equal(r.take(), null);
  r.note({ decks: [{ id: 'a' }], t: 5 });
  assert.equal(r.fell([{ path: 'mix.wav' }]), true);
  assert.deepEqual(r.take(), { mark: { decks: [{ id: 'a' }], t: 5 }, recordings: [{ path: 'mix.wav' }] });
  assert.equal(r.take(), null);
  r.note('not a mark'); r.fell(); assert.equal(r.take(), null);
  await r.log('page: crashed\n  at C:\\Users\\someone\\Music\\a b\\x.js:3');
  const text = await readFile(join(dir, 'reboxed.log'), 'utf8');
  assert.match(text, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d page: crashed at …\/x\.js:3\n$/);
  assert.equal(withoutFolders('at frame (app://rb/renderer/app.js:12:3)'), 'at frame (app:/…/app.js:12:3)');
});

test('a mix being recorded opens even when it was never ended', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'reboxed-rec-'));
  const rec = new Recordings(() => dir);
  const { id, path } = await rec.start('my mix/1', 48000);
  const part = Int16Array.from({ length: 24000 }, (_, i) => i % 1000);
  for (let i = 0; i < 9; i++) rec.write(id, part);
  await rec.write(id, part);
  const cut = await readFile(path);
  assert.match(path, /my_mix_1\.wav$/);
  assert.equal(cut.length, 44 + 10 * 48000);
  assert.equal(cut.toString('latin1', 0, 4), 'RIFF');
  assert.equal(cut.readUInt32LE(24), 48000);
  assert.equal(cut.readUInt32LE(40), 8 * 48000, 'the header is two seconds late at most');
  assert.equal(cut.readInt16LE(44 + 2 * 777), 777);
  assert.deepEqual(await rec.endAll(), [{ path, bytes: 10 * 48000 }]);
  assert.equal((await readFile(path)).readUInt32LE(40), 10 * 48000);
  assert.equal(await rec.end(id), null);
});

test('one part of a picture that fails does not stop the others nor the next picture', async () => {
  const src = await readFile(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const frame = src.slice(src.indexOf('  frame(now = performance.now()) {'), src.indexOf('  /** What goes on even when nothing is drawn'));
  assert.ok(frame.length > 500);
  const first = frame.split('\n').slice(1).find((l) => l.trim() && !l.trim().startsWith('//'));
  assert.match(first, /requestAnimationFrame/, 'the next picture is asked for before anything can fail');
  for (const part of ['drawDetail(', '.frame(style)', 'mixer.frame()', 'padView.frame()', 'updateLeds()']) {
    const at = frame.indexOf(part); assert.ok(at > 0, part);
    const line = frame.lastIndexOf('guard.run(', at); assert.ok(line > 0 && at - line < 260, `${part} runs under the guard`);
  }
});
