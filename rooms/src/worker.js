// Reboxed rooms on Cloudflare: one Durable Object per room, asleep while nobody talks.
import { DurableObject } from 'cloudflare:workers';
import { lookup, search } from './catalog.js';
import { GRACE, Room } from './room.js';

const CODE = /^[A-HJ-NP-Z2-9]{6}$/;
const KEEP = 60 * 86400000; // a room nobody opens for 60 days is forgotten

export default {
  async fetch(req, env) {
    const url = new URL(req.url); const origin = req.headers.get('Origin');
    const ok = !origin || env.ORIGINS.split(',').includes(origin);
    const cors = { 'Access-Control-Allow-Origin': ok && origin ? origin : 'null', Vary: 'Origin' };
    if (!ok) return new Response('not allowed', { status: 403 });
    if (url.pathname === '/search') {
      const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
      if (q.length < 2) return Response.json([], { headers: cors });
      try { return Response.json(await search(q), { headers: { ...cors, 'Cache-Control': 'public, max-age=600' } }); } catch { return Response.json([], { status: 502, headers: cors }); }
    }
    const room = /^\/room\/([A-Z0-9]+)$/.exec(url.pathname);
    if (room && CODE.test(room[1]) && req.headers.get('Upgrade') === 'websocket') return env.ROOMS.get(env.ROOMS.idFromName(room[1])).fetch(req);
    return url.pathname === '/' ? new Response('Reboxed rooms') : new Response('not found', { status: 404, headers: cors });
  },
};

export class RoomObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); this.wraps = new Map();
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      this.room = new Room({ data: await ctx.storage.get('room'), lookup, save: (d) => ctx.storage.put('room', d), conns: () => ctx.getWebSockets().filter((w) => w.readyState === 1).map((w) => this.wrap(w)) });
    });
  }

  /** The connection as Room knows it; what it is survives the object's sleep. */
  wrap(ws) {
    let c = this.wraps.get(ws);
    if (!c) {
      const a = ws.deserializeAttachment() ?? {};
      c = { role: a.role ?? null, id: a.id ?? null, ip: a.ip ?? '', send: (m) => { try { ws.send(JSON.stringify(m)); } catch { /* gone */ } }, close: () => { try { ws.close(1000, 'bye'); } catch { /* gone */ } }, save: () => ws.serializeAttachment({ role: c.role, id: c.id, ip: c.ip }) };
      this.wraps.set(ws, c);
    }
    return c;
  }

  async fetch(req) {
    if (this.ctx.getWebSockets().length > 500) return new Response('full', { status: 503 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ ip: req.headers.get('CF-Connecting-IP') ?? '' });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 2000) return;
    let m; try { m = JSON.parse(raw); } catch { return; }
    const c = this.wrap(ws);
    if (m.t === 'join') await this.checkHost();
    await this.room.message(c, m);
    if (m.t === 'host' && c.role === 'host') await this.ctx.storage.setAlarm(Date.now() + KEEP);
  }

  /** A DJ whose computer went off without a word: no ping for a while. */
  async checkHost() {
    for (const ws of this.ctx.getWebSockets()) {
      const c = this.wrap(ws); if (c.role !== 'host') continue;
      const seen = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
      if (seen && Date.now() - seen > GRACE) { try { ws.close(1001, 'silent'); } catch { /* gone */ } c.role = null; await this.room.close(); }
    }
  }

  async webSocketClose(ws) { const c = this.wrap(ws); this.wraps.delete(ws); if (await this.room.left(c)) await this.ctx.storage.setAlarm(Date.now() + GRACE); }
  async webSocketError(ws) { await this.webSocketClose(ws); }

  async alarm() {
    if (this.room.d.open) { await this.room.tick(); await this.ctx.storage.setAlarm(Date.now() + KEEP); return; }
    if (!this.ctx.getWebSockets().length) { await this.ctx.storage.deleteAll(); this.ctx.abort('forgotten'); }
  }
}
