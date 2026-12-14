// Reboxed MCP server: your own AI agent (Claude Code…) instead of a Gemini key. It answers the AI
// requests Reboxed makes (AI Automix, ✦ suggestions) and can read and drive the library and decks.
// Claude Code starts it (stdio, one JSON-RPC message per line); it forwards each call to the running
// Reboxed through its local door (127.0.0.1, port + secret token in <Reboxed folder>/mcp.json).
// Run with Reboxed's own executable: ELECTRON_RUN_AS_NODE=1 Reboxed.exe server.mjs
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import http from 'node:http';

const VERSION = '1.51.0';
const dir = process.env.REBOXED_DIR || join(process.env.APPDATA || join(process.env.HOME || '', '.config'), 'Reboxed');

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

export const TOOLS = [
  { name: 'get_requests', description: 'AI requests waiting in Reboxed (AI Automix plans, ✦ track suggestions). Each has an id, a kind and a full prompt that says exactly what to answer (JSON). Answer each with answer_request.', inputSchema: obj({}) },
  { name: 'answer_request', description: 'Answer a waiting request with the text it asks for (usually JSON). Reboxed then carries on (plays the AI set, shows the picks…).', inputSchema: obj({ id: str('request id'), answer: str('the answer text, as the prompt asks') }, ['id', 'answer']) },
  { name: 'get_state', description: 'Decks (track, BPM, key, position, playing), master deck, crossfader, Automix state.', inputSchema: obj({}) },
  { name: 'search_tracks', description: 'Search the collection: text (title, artist, genre…), BPM range, key (Camelot like 8A), genre. Returns compact rows with ids.', inputSchema: obj({ query: str('words to find'), bpmMin: num('lowest BPM'), bpmMax: num('highest BPM'), key: str('Camelot key, e.g. 8A'), genre: str('genre contains'), limit: num('rows, default 50, max 300') }) },
  { name: 'get_track', description: 'One track: tags, BPM, key, energy, length, rating, comment, cue and phrase summary.', inputSchema: obj({ id: str('track id') }, ['id']) },
  { name: 'suggest_next', description: "Reboxed's own matches for a track (sound, key, tempo, energy, history), best first.", inputSchema: obj({ id: str('track id (default: the master deck)'), limit: num('how many, default 20') }) },
  { name: 'list_playlists', description: 'Playlists (with folders in the label) and their ids.', inputSchema: obj({}) },
  { name: 'get_playlist', description: 'Tracks of a playlist (or "collection", "tag-list", a history id).', inputSchema: obj({ id: str('playlist id') }, ['id']) },
  { name: 'create_playlist', description: 'Make a new playlist with these tracks, in this order.', inputSchema: obj({ name: str('playlist name'), trackIds: { type: 'array', items: { type: 'string' } } }, ['name', 'trackIds']) },
  { name: 'load_track', description: 'Load a track on a deck (1-4). Refused on a playing deck unless Reboxed allows it.', inputSchema: obj({ deck: num('1-4'), id: str('track id') }, ['deck', 'id']) },
  { name: 'start_automix', description: 'Play these tracks with Automix, in this order.', inputSchema: obj({ trackIds: { type: 'array', items: { type: 'string' } } }, ['trackIds']) },
];

async function door() {
  const cfg = JSON.parse(await readFile(join(dir, 'mcp.json'), 'utf8').catch(() => 'null'));
  if (!cfg?.port || !cfg?.token) throw new Error('Reboxed is not running: start it, then try again.');
  return cfg;
}

async function call(method, params) {
  const { port, token } = await door();
  const body = JSON.stringify({ method, params });
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/rpc', method: 'POST', headers: { 'Content-Type': 'application/json', 'x-reboxed-token': token, 'Content-Length': Buffer.byteLength(body) }, timeout: 60000 }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { data += d; });
      res.on('end', () => {
        try { const j = JSON.parse(data); if (j.error) reject(new Error(j.error)); else resolve(j.result); } catch { reject(new Error(`Reboxed answered ${res.statusCode}`)); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Reboxed did not answer')));
    req.on('error', (e) => reject(e.code === 'ECONNREFUSED' ? new Error('Reboxed is not running: start it, then try again.') : e));
    req.end(body);
  });
}

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);

async function onMessage(m) {
  const reply = (result) => m.id !== undefined && send({ jsonrpc: '2.0', id: m.id, result });
  switch (m.method) {
    case 'initialize':
      return reply({
        protocolVersion: m.params?.protocolVersion || '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'reboxed', version: VERSION },
        instructions: 'Reboxed is DJ software. When the user asks you to answer Reboxed, call get_requests and answer each with answer_request, following its prompt exactly. You can also read the collection, decks and playlists, and build playlists or Automix sets.',
      });
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: TOOLS });
    case 'tools/call': {
      const name = m.params?.name;
      if (!TOOLS.some((t) => t.name === name)) return reply({ content: [{ type: 'text', text: `Unknown tool ${name}` }], isError: true });
      try {
        const r = await call(name, m.params?.arguments ?? {});
        return reply({ content: [{ type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r, null, 1) }] });
      } catch (err) { return reply({ content: [{ type: 'text', text: String(err.message ?? err) }], isError: true }); }
    }
    default:
      if (m.method?.startsWith('notifications/')) return undefined;
      return m.id !== undefined && send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } });
  }
}

let buf = '';
let chain = Promise.resolve();
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let m; try { m = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    chain = chain.then(() => onMessage(m)).catch(() => {});
  }
});
process.stdin.on('end', () => chain.then(() => process.exit(0)));
