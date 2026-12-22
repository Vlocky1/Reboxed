import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The whole stem service with its real process, an engine that does no work, and no Electron.
const here = new URL('./fixtures/stem-engine/', import.meta.url);
const able = !!nodeModule.registerHooks;
if (able) nodeModule.registerHooks({ resolve: (id, ctx, next) => (id === 'electron' ? { url: new URL('electron.js', here).href, shortCircuit: true } : next(id, ctx)) });
process.env.REBOXED_ORT = fileURLToPath(new URL('ort.cjs', here));
const RATE = 44100;
const dirs = [];
after(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

async function service() {
  const { StemService } = await import('../src/main/stems.js');
  const { children, blocker } = await import(new URL('electron.js', here).href);
  const dir = await mkdtemp(join(tmpdir(), 'rb-stems-'));
  dirs.push(dir);
  const log = [];
  const s = new StemService(dir, { stemsRoot: join(dir, 'stems'), databaseDir: dir, cfg: {} }, (ch, ...a) => {
    if (ch === 'stems:block') log.push({ what: 'block', id: a[0], start: a[2], length: a[3], pcm: a[4], done: a[6], total: a[7] });
    else if (ch === 'stems:job') log.push({ what: a[2], id: a[0] });
    else log.push({ what: ch, id: a[0], ep: a[1] });
  });
  s.hasModel = async () => true;
  /** Send a track (seconds) as the page does, piece by piece. */
  const ask = (id, sec, how = {}) => {
    const n = Math.round(sec * RATE);
    const l = Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin(i / 20));
    for (let at = 0; at < n; at += 65536) s.feed(id, n, at, l.slice(at, at + 65536), l.slice(at, at + 65536));
    return s.separate(id, { quality: 'hq', format: 'wav', trackPath: `X:\\music\\${id}.mp3`, ...how });
  };
  const until = async (fn, ms = 15000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error(`waited too long: ${fn}`); await new Promise((r) => setTimeout(r, 5)); } };
  const stop = async () => { for (const c of children.splice(0)) c.kill(); };
  /** The blocks of a track cover it once, no more. */
  const once = (id, sec) => { const parts = log.filter((e) => e.what === 'block' && e.id === id).sort((a, b) => a.start - b.start); let at = 0; for (const p of parts) { assert.equal(p.start, at, `${id}: hole or repeat at ${at}`); at += p.length; } assert.equal(at, Math.round(sec * RATE)); };
  return { s, log, ask, until, stop, once, children, blocker, dir };
}

test('a deck passes in front of the background, which then goes on where it was', { skip: !able }, async () => {
  const { s, log, ask, until, stop, once, blocker, dir } = await service();
  const all = ask('all', 60, { background: true, quiet: true });
  await until(() => log.filter((e) => e.what === 'block' && e.id === 'all').length >= 2);
  assert.equal(blocker.on, 1, 'the computer does not go to sleep meanwhile');
  const deck = ask('deck', 20, { urgent: true });
  await deck;
  assert.ok(!log.some((e) => e.what === 'done' && e.id === 'all'), 'the deck did not wait for the end of the other track');
  const meta = await all;
  assert.equal(meta.frames, 60 * RATE);
  once('all', 60); once('deck', 20);
  assert.ok(log.filter((e) => e.what === 'block' && e.id === 'all').every((e) => e.pcm === null), 'no sound travels when no deck listens');
  assert.ok(log.filter((e) => e.what === 'block' && e.id === 'deck').every((e) => e.pcm.length === 4));
  assert.equal(s.line.size, 0); assert.equal(blocker.on, 0);
  assert.deepEqual((await readdir(join(dir, 'stems'))).sort(), ['all', 'deck']);
  await stop();
});

test('a deck takes a track of the background: it gets the sound from there on', { skip: !able }, async () => {
  const { s, log, ask, until, stop, once } = await service();
  const all = ask('all', 60, { background: true, quiet: true });
  await until(() => log.filter((e) => e.what === 'block').length >= 2);
  s.listen('all');
  await all;
  once('all', 60);
  assert.ok(log.filter((e) => e.what === 'block').at(-1).pcm?.length === 4);
  await stop();
});

test('hush: the background stops at once and goes on later; what is asked by hand is done meanwhile', { skip: !able }, async () => {
  const { s, log, ask, until, stop, once } = await service();
  const all = ask('all', 60, { background: true, quiet: true });
  await until(() => log.filter((e) => e.what === 'block').length >= 2);
  s.hush(true);
  await until(() => s.line.aside);
  const n = log.length;
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(log.length, n, 'nothing moves');
  await ask('hand', 12);
  s.hush(false);
  await all;
  once('all', 60); once('hand', 12);
  await stop();
});

test('cancel: the one at work, the one aside, one that waits', { skip: !able }, async () => {
  const { s, log, ask, until, stop, once } = await service();
  const all = ask('all', 60, { background: true }); const next = ask('next', 12, { background: true });
  await until(() => log.some((e) => e.what === 'block'));
  assert.equal(s.cancel('next'), true);
  await assert.rejects(next, /cancelled/);
  const deck = ask('deck', 30, { urgent: true });
  await until(() => s.line.aside);
  s.cancel('all');
  await assert.rejects(all, /cancelled/);
  await deck; // was not disturbed
  once('deck', 30);
  const last = ask('last', 60);
  await until(() => log.some((e) => e.what === 'block' && e.id === 'last'));
  s.cancel('last');
  await assert.rejects(last, /cancelled/);
  assert.equal(s.line.size, 0);
  const again = await ask('again', 12); // its process was stopped: another one starts
  assert.equal(again.frames, 12 * RATE);
  await stop();
});

test('a driver that dies: the track goes on with the processor, the one aside starts again', { skip: !able }, async () => {
  const { log, ask, until, stop } = await service();
  const all = ask('all', 30, { background: true });
  await until(() => log.some((e) => e.what === 'block'));
  const deck = await ask('deck', 40, { urgent: true, ep: 'dml' });
  assert.equal(deck.ep, 'cpu');
  assert.deepEqual(log.filter((e) => e.what === 'stems:fallback').map((e) => e.ep), ['dml']);
  assert.equal((await all).frames, 30 * RATE);
  await stop();
});

test('tracks sent at the same moment are all done', { skip: !able }, async () => {
  const { s, ask, stop } = await service();
  const metas = await Promise.all(['a', 'b', 'c', 'd'].map((id, i) => ask(id, 9, { urgent: i === 3 })));
  assert.deepEqual(metas.map((m) => m.frames), [9, 9, 9, 9].map((x) => x * RATE));
  assert.equal(s.line.size, 0);
  await assert.rejects(s.separate('nothing sent', { quality: 'hq' }), /no sound/);
  await stop();
});
