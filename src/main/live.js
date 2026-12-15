// Live link for visual apps (Relighted): the decks (beat, bar, BPM, level, stems), the mixer and
// every controller event, ~30 times a second, as a Server-Sent Events stream on 127.0.0.1
// (first free port of 47820–47829). Only programs on this computer can listen; web pages are
// refused (they send an Origin header, or a Host that is not this computer when a site's name was made
// to point at 127.0.0.1). Frames are only built while someone listens.
import http from 'node:http';
import { localHost } from './rpc.js';

export const LIVE_PORTS = Array.from({ length: 10 }, (_, i) => 47820 + i);

export class LiveServer {
  /** @param {{version: string, onClients: (n: number) => void}} o */
  constructor({ version, onClients }) {
    this.version = version; this.onClients = onClients;
    this.clients = new Set();
    this.server = null; this.port = null;
  }

  async start(ports = LIVE_PORTS) {
    if (this.server) return this.port;
    for (const port of ports) {
      try {
        await new Promise((resolve, reject) => {
          const s = http.createServer((req, res) => this.handle(req, res));
          s.once('error', reject);
          s.listen(port, '127.0.0.1', () => { this.server = s; this.port = port; resolve(); });
        });
        return port;
      } catch { /* taken: next */ }
    }
    return null;
  }

  stop() {
    for (const c of this.clients) c.end();
    this.clients.clear();
    this.server?.close(); this.server = null; this.port = null;
    this.onClients?.(0);
  }

  handle(req, res) {
    if (req.headers.origin || !localHost(req.headers.host, this.port)) { res.writeHead(403); res.end(); return; }
    if (req.method !== 'GET') { res.writeHead(405); res.end(); return; }
    if (req.url === '/hello') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ app: 'Reboxed', version: this.version, live: 1 })); return; }
    if (req.url !== '/live') { res.writeHead(404); res.end(); return; }
    if (this.clients.size >= 8) { res.writeHead(503); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': reboxed\n\n');
    this.clients.add(res);
    this.onClients?.(this.clients.size);
    req.on('close', () => { this.clients.delete(res); this.onClients?.(this.clients.size); });
  }

  /** One frame from the page, to every listener (a listener too slow to keep up is dropped). */
  send(frame) {
    if (!this.clients.size) return;
    const msg = `data: ${JSON.stringify(frame)}\n\n`;
    for (const c of this.clients) {
      if (c.writableLength > 1 << 20) { c.end(); this.clients.delete(c); continue; }
      c.write(msg);
    }
  }
}
