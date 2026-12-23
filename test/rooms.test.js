import test from 'node:test';
import assert from 'node:assert/strict';
import { fromApple, fromDeezer, lookup, trackKey } from '../rooms/src/catalog.js';
import { GRACE, LIMITS, Room } from '../rooms/src/room.js';

const KEY = 'k'.repeat(40);
function setup() {
  const conns = new Set(); const s = { t: 1e6, conns };
  const tracks = { 1: ['Daft Punk', 'One More Time'], 2: ['Avicii', 'Levels'], 3: ['Avicii', 'Levels (Radio Edit)'] };
  s.room = new Room({ save: () => {}, conns: () => conns, now: () => s.t, lookup: async (source, id) => { const x = tracks[id] ?? (id > 100 ? ['A', `Song ${id}`] : null); return x && { source, id: String(id), artist: x[0], title: x[1], cover: '', duration: 1 }; } });
  s.conn = (ip = '1') => { const c = { role: null, id: null, ip, got: [], send: (m) => c.got.push(structuredClone(m)), close: () => { c.closed = true; }, save: () => {} }; c.last = (t) => c.got.filter((m) => m.t === t).at(-1); conns.add(c); return c; };
  s.host = async (o = {}) => { const c = s.conn('dj'); await s.room.message(c, { t: 'host', key: KEY, name: 'DJ', password: 'ABCD23', ...o }); return c; };
  s.guest = async (n = 1, password = 'ABCD23', ip) => { const c = s.conn(ip ?? `g${n}`); await s.room.message(c, { t: 'join', password, id: `guest-number-${String(n).padStart(8, '0')}` }); return c; };
  return s;
}

test('no session until the DJ starts it; then the page is told, and told again at the end', async () => {
  const s = setup(); const early = await s.guest(1); assert.deepEqual(early.got, [{ t: 'closed' }]);
  const dj = await s.host(); assert.equal(early.got.at(-1).t, 'open');
  const g = await s.guest(2); assert.equal(g.last('room').name, 'DJ'); assert.equal(dj.last('guests').n, 1);
  await s.room.message(dj, { t: 'stop' }); assert.equal(g.got.at(-1).t, 'closed'); assert.ok(dj.closed);
  assert.equal(s.room.d.password, ''); assert.deepEqual(s.room.d.list, []);
});

test('the password is asked, and guessing is stopped', async () => {
  const s = setup(); await s.host();
  assert.equal((await s.guest(1, 'abcd23')).role, 'guest', 'small letters are fine');
  const bad = await s.guest(2, 'nope', 'x'); assert.equal(bad.got.at(-1).code, 'password'); assert.equal(bad.role, null);
  await s.room.message(bad, { t: 'suggest', source: 'deezer', id: 1 }); assert.equal(s.room.d.list.length, 0);
  for (let i = 0; i < LIMITS.wrong; i++) await s.guest(3, 'nope', 'x');
  assert.equal((await s.guest(4, 'ABCD23', 'x')).got.at(-1).code, 'wait'); assert.equal((await s.guest(5)).role, 'guest');
});

test('a room belongs to its DJ', async () => {
  const s = setup(); await s.host(); const thief = await s.host({ key: 'z'.repeat(40) });
  assert.equal(thief.got.at(-1).code, 'taken'); assert.equal(thief.role, null);
  const again = await s.host(); assert.equal(again.role, 'host'); assert.equal(s.room.hosts().length, 1);
});

test('requests: exact names, the same track counts as a vote, votes, status, removal', async () => {
  const s = setup(); const dj = await s.host(); const a = await s.guest(1); const b = await s.guest(2);
  await s.room.message(a, { t: 'suggest', source: 'deezer', id: 2, title: 'levlz' });
  await s.room.message(b, { t: 'suggest', source: 'deezer', id: 3 });
  assert.equal(s.room.d.list.length, 1); const i = dj.last('item').item; assert.equal(i.title, 'Levels'); assert.equal(i.votes, 2); assert.ok(i.by);
  assert.equal(a.last('item').item.by, undefined); assert.equal(a.last('item').item.mine, true); assert.equal(b.last('sent').already, true);
  await s.room.message(b, { t: 'vote', key: i.key }); assert.equal(dj.last('item').item.votes, 1);
  await s.room.message(b, { t: 'remove', key: i.key }); assert.equal(s.room.d.list.length, 1, 'a visitor has no command');
  await s.room.message(dj, { t: 'status', key: i.key, status: 'played' }); assert.equal(a.last('item').item.status, 'played');
  await s.room.message(dj, { t: 'remove', key: i.key }); assert.deepEqual(a.last('gone').keys, [i.key]);
  s.t += 1e5; await s.room.message(a, { t: 'suggest', source: 'deezer', id: 99 }); assert.equal(a.got.at(-1).code, 'track');
});

test('too many requests are refused; a blocked visitor loses theirs', async () => {
  const s = setup(); const dj = await s.host(); const a = await s.guest(1);
  await s.room.message(a, { t: 'suggest', source: 'deezer', id: 101 }); await s.room.message(a, { t: 'suggest', source: 'deezer', id: 102 }); assert.equal(a.got.at(-1).code, 'slow');
  for (let i = 0; i < LIMITS.perGuest; i++) { s.t += LIMITS.everyMs; await s.room.message(a, { t: 'suggest', source: 'deezer', id: 110 + i }); }
  assert.equal(a.got.at(-1).code, 'many'); assert.equal(s.room.d.list.length, LIMITS.perGuest);
  await s.room.message(dj, { t: 'block', key: s.room.d.list[0].key }); assert.equal(s.room.d.list.length, 0);
  s.t += LIMITS.everyMs; await s.room.message(a, { t: 'suggest', source: 'deezer', id: 1 }); assert.equal(a.got.at(-1).code, 'blocked');
});

test('a short network cut keeps the session, a long one ends it', async () => {
  const s = setup(); let dj = await s.host(); const a = await s.guest(1); await s.room.message(a, { t: 'suggest', source: 'deezer', id: 1 });
  s.conns.delete(dj); assert.equal(await s.room.left(dj), true); s.t += 5000; await s.room.tick(); assert.ok(s.room.d.open);
  dj = await s.host(); assert.equal(dj.last('room').list.length, 1);
  s.conns.delete(dj); await s.room.left(dj); s.t += GRACE; await s.room.tick(); assert.equal(s.room.d.open, false); assert.equal(a.got.at(-1).t, 'closed');
});

test('catalogue answers: only known picture hosts, numbers as identifiers', async () => {
  assert.equal(fromDeezer({ id: 1, title: 'T', artist: { name: 'A' }, album: { cover_medium: 'https://evil.example/x.jpg' } }).cover, '');
  assert.equal(fromApple({ trackId: 1, trackName: 'T', artistName: 'A', artworkUrl100: 'https://is1-ssl.mzstatic.com/a/100x100bb.jpg' }).cover, 'https://is1-ssl.mzstatic.com/a/200x200bb.jpg');
  assert.equal(await lookup('deezer', '1/../x', () => assert.fail()), null); assert.equal(await lookup('other', '1', () => assert.fail()), null);
  assert.equal(trackKey('Beyoncé, Jay-Z', 'Déjà Vu (feat. Jay-Z)'), trackKey('Beyonce', 'Deja vu')); assert.notEqual(trackKey('A', 'X (Remix)'), trackKey('A', 'X'));
});
