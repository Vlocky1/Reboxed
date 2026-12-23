import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Requests } from '../src/main/requests.js';
import { qrCode } from '../src/shared/qr.js';
import { Room } from '../rooms/src/room.js';

/** Reboxed's side against the real rules of the room, without a network. */
async function setup({ taken = false } = {}) {
  const rooms = new Map(); const urls = [];
  const get = (code) => { if (!rooms.has(code)) { const conns = new Set(); const room = new Room({ save: () => {}, conns: () => conns, lookup: async (source, id) => ({ source, id, artist: 'A', title: `T${id}`, cover: '', duration: 1 }) }); if (taken && !rooms.size) room.d.owner = 'x'.repeat(64); rooms.set(code, { room, conns }); } return rooms.get(code); };
  class Socket {
    constructor(url) { urls.push(url); this.readyState = 0; const r = get(url.split('/').at(-1)); this.r = r; this.c = { role: null, id: null, ip: '1', send: (m) => queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(m) })), close: () => this.close(), save: () => {} }; setTimeout(() => { this.readyState = 1; r.conns.add(this.c); this.onopen?.(); }); }
    send(t) { if (t !== 'ping') this.r.room.message(this.c, JSON.parse(t)); }
    close() { if (this.readyState === 3) return; this.readyState = 3; this.r.conns.delete(this.c); this.r.room.left(this.c); setTimeout(() => this.onclose?.()); }
  }
  const file = join(await mkdtemp(join(tmpdir(), 'rq-')), 'requests.json'); const states = [];
  const rq = new Requests({ file, server: 'https://rooms.example', Socket, wait: [5], onChange: (s) => states.push(s) });
  return { rq, rooms, urls, states, file, get, until: async (f) => { for (let i = 0; i < 100; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 5)); } assert.fail('never happened'); } };
}

test('start, receive, answer, stop: the requests stay in Reboxed, not in the room', async () => {
  const { rq, get, until, urls, file } = await setup(); await rq.start(); await until(() => rq.live);
  assert.match(rq.state().link, /^https:\/\/reboxed\.github\.io\/live\.html#[A-Z2-9]{6}\.[A-Z2-9]{6}$/); assert.match(urls[0], /^wss:\/\/rooms\.example\/room\/[A-Z2-9]{6}$/);
  const { room, conns } = get(rq.room.code); const g = { role: null, ip: '2', got: [], send: (m) => g.got.push(m), close() {}, save() {} }; conns.add(g);
  await room.message(g, { t: 'join', password: rq.room.password, id: 'visitor-0000000001' }); await room.message(g, { t: 'suggest', source: 'deezer', id: '7' });
  await until(() => rq.list.length === 1); assert.equal(rq.guests, 1); assert.equal(rq.list[0].title, 'T7');
  rq.command({ t: 'status', key: rq.list[0].key, status: 'played' }); await until(() => rq.list[0].status === 'played');
  rq.stop(); await until(() => g.got.at(-1).t === 'closed'); assert.equal(rq.state().on, false); assert.equal(rq.list.length, 1); assert.equal(room.d.list.length, 0);
  const kept = JSON.parse(await readFile(file, 'utf8')); assert.equal(kept.code, rq.room.code); assert.equal('key' in rq.state(), false, 'the owner key never reaches the page');
});

test('a cut: it comes back by itself, with the requests', async () => {
  const { rq, until } = await setup(); await rq.start(); await until(() => rq.live); rq.ws.close(); await until(() => rq.error === 'lost'); await until(() => rq.live && !rq.error); rq.stop();
});

test('a code that is somebody else\'s: another one is taken', async () => {
  const { rq, until, urls } = await setup({ taken: true }); await rq.start(); await until(() => rq.live); assert.equal(urls.length, 2); assert.notEqual(urls[0], urls[1]); rq.stop();
});

test('no server yet: said, and the session does not pretend to run', async () => {
  const { rq } = await setup(); rq.server = ''; rq.fetch = async () => ({ json: async () => ({}) }); await rq.start(); assert.equal(rq.state().on, false); assert.equal(rq.state().error, 'soon');
});

test('a password: 4 to 20 letters or digits, or a new one drawn', async () => {
  const { rq } = await setup(); await rq.set({ password: 'party2026', name: '  DJ  ' }); assert.equal(rq.room.password, 'party2026'); assert.equal(rq.room.name, 'DJ');
  await rq.set({ password: 'é!' }); assert.equal(rq.room.password, 'party2026'); await rq.set({ password: '' }); assert.match(rq.room.password, /^[A-Z2-9]{6}$/);
});

test('QR code: size, corners, limit', () => {
  const m = qrCode('https://reboxed.github.io/live.html#ABC234.XYZ789'); assert.equal(m.length, 33); assert.ok(m.flat().every((c) => typeof c === 'boolean'));
  for (const [y, x] of [[0, 0], [0, 26], [26, 0]]) assert.deepEqual(m[y].slice(x, x + 7), Array(7).fill(true));
  assert.throws(() => qrCode('x'.repeat(200)));
});
