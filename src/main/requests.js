// REQUESTS: the DJ's side of a room of the website (rooms/). The room (code, owner key, password) is
// this computer's own and stays the same from one session to the next.
import { randomBytes, randomInt } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0 O 1 I
const word = (n) => Array.from({ length: n }, () => LETTERS[randomInt(LETTERS.length)]).join('');
const PAGE = 'https://reboxed.github.io/live.html';
const CONFIG = 'https://reboxed.github.io/app-config.json';
export const PASSWORD = /^[A-Za-z0-9]{4,20}$/;

export class Requests {
  /** @param {{file: string, onChange: (state: object) => void, fetch?: Function, server?: string, Socket?: any, wait?: number[]}} o server: for tests */
  constructor({ file, onChange, fetch: f = fetch, server = '', Socket = globalThis.WebSocket, wait = [1000, 2000, 5000, 10000] }) {
    Object.assign(this, { file, onChange, fetch: f, server, Socket, wait });
    this.room = null; this.on = false; this.live = false; this.error = ''; this.guests = 0; this.list = []; this.tries = 0;
  }

  async load() {
    if (this.room) return;
    try { const r = JSON.parse(await readFile(this.file, 'utf8')); if (/^[A-Z2-9]{6}$/.test(r.code) && r.key?.length >= 32 && PASSWORD.test(r.password)) this.room = r; } catch { /* first time */ }
    if (!this.room) { this.room = { code: word(6), key: randomBytes(32).toString('hex'), password: word(6), name: '' }; await this.save(); }
  }

  save() { return writeFile(this.file, JSON.stringify(this.room)); }
  state() { const r = this.room; return { on: this.on, live: this.live, error: this.error, guests: this.guests, list: this.list, code: r?.code ?? '', password: r?.password ?? '', name: r?.name ?? '', link: r ? `${PAGE}#${r.code}.${r.password}` : '', page: PAGE.replace('https://', '') }; }
  changed() { this.onChange(this.state()); }

  async address() {
    if (this.server) return this.server;
    const cfg = await (await this.fetch(`${CONFIG}?t=${Date.now()}`, { signal: AbortSignal.timeout(8000) })).json();
    if (!/^https:\/\/[a-z0-9.-]+$/.test(cfg.roomsUrl ?? '')) throw new Error('soon');
    return (this.server = cfg.roomsUrl);
  }

  /** Name shown to the visitors, password: saved, and given at once to a session that runs. */
  async set({ name, password }) {
    await this.load();
    if (typeof name === 'string') this.room.name = name.trim().slice(0, 40);
    if (password === '') this.room.password = word(6); else if (PASSWORD.test(password ?? '')) this.room.password = password;
    await this.save(); if (this.live) this.hello(); this.changed(); return this.state();
  }

  async start() {
    await this.load(); if (this.on) return this.state();
    this.on = true; this.error = ''; this.list = []; this.guests = 0; this.tries = 0; this.changed();
    await this.connect(); return this.state();
  }

  hello() { this.say({ t: 'host', key: this.room.key, name: this.room.name, password: this.room.password }); }
  say(m) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m)); }

  async connect() {
    let at; try { at = await this.address(); } catch (err) { if (this.on) { if (err.message === 'soon') this.fail('soon'); else this.again(); } return; }
    if (!this.on) return;
    const ws = new this.Socket(`${at.replace(/^http/, 'ws')}/room/${this.room.code}`); this.ws = ws;
    ws.onopen = () => { if (this.ws !== ws) return; this.hello(); let heard = true; clearInterval(this.beat); this.beat = setInterval(() => { if (!heard) { ws.close(); this.lost(ws); return; } heard = false; ws.send('ping'); }, 25000); ws.heard = () => { heard = true; }; };
    ws.onmessage = (e) => { ws.heard?.(); if (this.ws === ws && e.data !== 'pong') { try { this.message(JSON.parse(e.data)); } catch { /* not for us */ } } };
    ws.onclose = () => this.lost(ws); ws.onerror = () => {};
  }

  lost(ws) { if (this.ws !== ws) return; this.ws = null; clearInterval(this.beat); this.live = false; if (this.on) this.again(); }
  again() { this.error = 'lost'; this.changed(); clearTimeout(this.timer); this.timer = setTimeout(() => this.on && this.connect(), this.wait[Math.min(this.tries++, this.wait.length - 1)]); }
  fail(error) { this.on = false; this.live = false; this.error = error; const ws = this.ws; this.ws = null; clearInterval(this.beat); ws?.close(); this.changed(); }

  message(m) {
    if (m.t === 'room') { this.live = true; this.error = ''; this.tries = 0; this.list = m.list; this.guests = m.guests ?? 0; }
    else if (m.t === 'item') { const i = this.list.findIndex((x) => x.key === m.item.key); if (i < 0) this.list = [...this.list, m.item]; else this.list = this.list.with(i, m.item); }
    else if (m.t === 'gone') this.list = this.list.filter((x) => !m.keys.includes(x.key));
    else if (m.t === 'guests') this.guests = m.n;
    else if (m.t === 'error' && m.code === 'taken') { this.room.code = word(6); this.save(); const ws = this.ws; this.ws = null; clearInterval(this.beat); ws?.close(); this.connect(); return; } // somebody else's room: another code
    else if (m.t === 'error') { this.fail(m.code); return; }
    this.changed();
  }

  /** status / remove / block / clear, as rooms/src/room.js takes them. */
  command(m) { if (['status', 'remove', 'block', 'clear'].includes(m?.t)) this.say({ t: m.t, key: m.key, status: m.status }); }

  /** The visitors see "no session"; the requests stay here until the next one. */
  stop() { this.say({ t: 'stop' }); this.on = false; this.live = false; this.error = ''; this.guests = 0; clearTimeout(this.timer); clearInterval(this.beat); const ws = this.ws; this.ws = null; setTimeout(() => ws?.close(), 500); this.changed(); return this.state(); }
}
