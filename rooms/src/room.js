// What a room does, whatever carries it (worker.js runs it on Cloudflare, the tests in Node).
// A connection `c` has: role ('host' | 'guest' | null), id, ip, send(object), close(), save().
import { trackKey } from './catalog.js';

export const LIMITS = { list: 200, perGuest: 5, everyMs: 8000, wrong: 8, wrongMs: 600000, guests: 400, burst: 40, burstMs: 10000 };
export const GRACE = 90000; // the DJ's connection may drop for this long
const PASSWORD = /^[A-Za-z0-9]{4,20}$/;
const hash = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const safe = (a, b) => { const x = String(a); const y = String(b); let d = x.length ^ y.length; for (let i = 0; i < y.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i); return d === 0; };

export class Room {
  /** @param {{data?: object, save: (data: object) => any, lookup: Function, conns: () => Iterable<object>, now?: () => number}} o */
  constructor({ data, save, lookup, conns, now = Date.now }) {
    this.d = data ?? { owner: null, name: '', password: '', open: false, lostAt: 0, list: [], blocked: [] };
    this.store = save; this.lookup = lookup; this.conns = conns; this.now = now;
    this.last = new Map(); this.wrong = new Map(); this.bursts = new Map();
  }

  save() { return this.store(this.d); }
  guests() { return [...this.conns()].filter((c) => c.role === 'guest'); }
  hosts() { return [...this.conns()].filter((c) => c.role === 'host'); }
  /** What everyone may see of a request; the DJ also gets who asked, only to be able to block them. */
  item(i, c) { const { voters, by, ...open } = i; return { ...open, votes: voters.length, mine: c.role === 'guest' ? voters.includes(c.id) : undefined, by: c.role === 'host' ? by : undefined }; }
  tell(i) { for (const c of [...this.guests(), ...this.hosts()]) c.send({ t: 'item', item: this.item(i, c) }); }
  count() { const n = this.guests().length; for (const c of this.hosts()) c.send({ t: 'guests', n }); }
  snapshot(c) { c.send({ t: 'room', name: this.d.name, guests: c.role === 'host' ? this.guests().length : undefined, list: this.d.list.map((i) => this.item(i, c)) }); }

  many(map, ip, max, ms) { const t = this.now(); const e = map.get(ip); if (!e || t - e.at > ms) { map.set(ip, { at: t, n: 1 }); return false; } return ++e.n > max; }

  async message(c, m) {
    if (!m || typeof m !== 'object') return;
    if (c.role !== 'host' && this.many(this.bursts, c.ip, LIMITS.burst * 5, LIMITS.burstMs)) { c.send({ t: 'error', code: 'slow' }); return; }
    if (m.t === 'host') return this.host(c, m);
    if (m.t === 'join') return this.join(c, m);
    if (c.role === 'host') return this.command(c, m);
    if (c.role !== 'guest' || !this.d.open) return;
    if (m.t === 'suggest') return this.suggest(c, m);
    if (m.t === 'vote') return this.vote(c, m);
  }

  async host(c, m) {
    if (typeof m.key !== 'string' || m.key.length < 32 || m.key.length > 128 || !PASSWORD.test(m.password ?? '')) { c.send({ t: 'error', code: 'bad' }); return; }
    const owner = await hash(m.key);
    if (this.d.owner && !safe(owner, this.d.owner)) { c.send({ t: 'error', code: 'taken' }); c.close(); return; }
    for (const o of this.hosts()) if (o !== c) { o.send({ t: 'error', code: 'elsewhere' }); o.role = null; o.close(); }
    const fresh = !this.d.open;
    this.d = { ...this.d, owner, name: String(m.name ?? '').replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 40), password: m.password, open: true, lostAt: 0, ...(fresh ? { list: [], blocked: [] } : {}) };
    c.role = 'host'; await c.save(); await this.save();
    this.snapshot(c);
    if (fresh) for (const x of this.conns()) if (x.role === null) x.send({ t: 'open' });
  }

  async join(c, m) {
    if (!this.d.open) { c.send({ t: 'closed' }); return; }
    const w = this.wrong.get(c.ip);
    if (w && w.n >= LIMITS.wrong && this.now() - w.at < LIMITS.wrongMs) { c.send({ t: 'error', code: 'wait' }); return; }
    if (!safe(String(m.password ?? '').toUpperCase(), this.d.password.toUpperCase())) { this.many(this.wrong, c.ip, LIMITS.wrong, LIMITS.wrongMs); c.send({ t: 'error', code: 'password' }); return; }
    if (this.guests().length >= LIMITS.guests) { c.send({ t: 'error', code: 'full' }); return; }
    if (typeof m.id !== 'string' || !/^[\w-]{16,64}$/.test(m.id)) { c.send({ t: 'error', code: 'bad' }); return; }
    c.role = 'guest'; c.id = (await hash(m.id)).slice(0, 12); await c.save();
    this.snapshot(c); this.count();
  }

  async suggest(c, m) {
    if (this.d.blocked.includes(c.id)) { c.send({ t: 'error', code: 'blocked' }); return; }
    const t = this.now();
    if (t - (this.last.get(c.id) ?? -1e9) < LIMITS.everyMs) { c.send({ t: 'error', code: 'slow' }); return; }
    const waiting = this.d.list.filter((i) => i.status === 'new');
    if (waiting.filter((i) => i.by === c.id).length >= LIMITS.perGuest) { c.send({ t: 'error', code: 'many' }); return; }
    if (this.d.list.length >= LIMITS.list) { c.send({ t: 'error', code: 'fulllist' }); return; }
    this.last.set(c.id, t);
    let track = null;
    try { track = await this.lookup(m.source, m.id); } catch { /* said below */ }
    if (!track) { this.last.delete(c.id); c.send({ t: 'error', code: 'track' }); return; }
    if (!this.d.open) return;
    const key = trackKey(track.artist, track.title);
    const had = this.d.list.find((i) => i.key === key);
    if (had) { if (!had.voters.includes(c.id)) { had.voters.push(c.id); await this.save(); this.tell(had); } c.send({ t: 'sent', key, already: true }); return; }
    const item = { key, ...track, at: t, status: 'new', by: c.id, voters: [c.id] };
    this.d.list.push(item); await this.save(); this.tell(item); c.send({ t: 'sent', key });
  }

  async vote(c, m) {
    const i = this.d.list.find((x) => x.key === m.key);
    if (!i || this.d.blocked.includes(c.id)) return;
    if (i.voters.includes(c.id)) i.voters = i.voters.filter((v) => v !== c.id); else i.voters.push(c.id);
    await this.save(); this.tell(i);
  }

  async drop(items) {
    if (!items.length) return;
    this.d.list = this.d.list.filter((i) => !items.includes(i)); await this.save();
    const keys = items.map((i) => i.key);
    for (const c of [...this.guests(), ...this.hosts()]) c.send({ t: 'gone', keys });
  }

  async command(c, m) {
    const i = this.d.list.find((x) => x.key === m.key);
    if (m.t === 'status' && i && ['new', 'yes', 'played'].includes(m.status)) { i.status = m.status; await this.save(); this.tell(i); }
    if (m.t === 'remove' && i) await this.drop([i]);
    if (m.t === 'clear') await this.drop([...this.d.list]);
    if (m.t === 'block' && i) { this.d.blocked = [...new Set([...this.d.blocked, i.by])].slice(-500); await this.drop(this.d.list.filter((x) => x.by === i.by)); }
    if (m.t === 'stop') { await this.close(); c.role = null; c.close(); }
  }

  /** The end of the session: nothing of it is kept but the owner of the room. */
  async close() {
    this.d = { ...this.d, open: false, lostAt: 0, password: '', name: '', list: [], blocked: [] }; await this.save();
    for (const c of this.guests()) { c.role = null; await c.save(); c.send({ t: 'closed' }); }
  }

  /** A connection ended. @returns {Promise<boolean>} true: call tick() after GRACE */
  async left(c) {
    const role = c.role; c.role = null;
    if (role === 'guest') this.count();
    if (role !== 'host' || !this.d.open || this.hosts().length) return false;
    this.d.lostAt = this.now(); await this.save(); return true;
  }

  async tick() { if (this.d.open && this.d.lostAt && !this.hosts().length && this.now() - this.d.lostAt >= GRACE - 1000) await this.close(); }
}
