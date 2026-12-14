// Your own AI agent instead of Gemini (Preferences > Accounts > AI agent). Reboxed's AI requests
// (AI Automix, ✦ suggestions) wait here with the same prompt Gemini would get; the agent reads them
// through the MCP server (get_requests) and answers (answer_request). The agent can also read the
// collection, decks and playlists, and build playlists / Automix sets.
import { h, toast } from './ui/dom.js';
import { tx } from '../shared/i18n.js';
import { energyOf } from '../shared/suggest-ai.js';

const WAIT_MS = 15 * 60 * 1000;
const round = (x, d = 2) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);

export class AgentBridge {
  constructor(app) {
    this.app = app;
    this.requests = new Map();
    this.seq = 0;
    window.rb.agent?.onCall((m) => this.rpc(m));
  }

  /** Queue a request for the agent; resolves with its answer text. */
  ask(prompt, { kind = 'ask', title = 'AI request' } = {}) {
    const id = `r${Date.now().toString(36)}${++this.seq}`;
    return new Promise((resolve, reject) => {
      const say = tx('In Claude Code (or your agent), say: "answer the Reboxed requests"');
      const note = toast(tx`Waiting for your AI agent: ${title}. ${say}`, WAIT_MS);
      const copy = h('button.dbtn.small', { onclick: (e) => { e.stopPropagation(); navigator.clipboard.writeText('answer the Reboxed requests'); copy.textContent = tx('Copied'); } }, tx('Copy'));
      const cancel = h('button.dbtn.small', { onclick: (e) => { e.stopPropagation(); done(); reject(new Error(tx('Cancelled'))); } }, tx('Cancel'));
      note?.append?.(' ', copy, ' ', cancel);
      const timer = setTimeout(() => { done(); reject(new Error(tx('Your AI agent did not answer in 15 minutes'))); }, WAIT_MS);
      const done = () => { clearTimeout(timer); this.requests.delete(id); note?.remove?.(); };
      this.requests.set(id, { id, kind, title, prompt, at: Date.now(), resolve: (text) => { done(); resolve(text); } });
    });
  }

  brief(t) {
    if (!t) return null;
    return { id: t.id, title: t.title, artist: t.artist, bpm: round(t.bpm), key: t.key ?? null, genre: t.genre || null, length: round(t.duration ?? t.length, 0), rating: t.rating || 0, energy: t.features ? round(energyOf(t.features), 2) : null };
  }

  api() {
    const app = this.app; const lib = app.library;
    const track = (id) => { const t = lib.get(id); if (!t) throw new Error(`No track ${id}`); return t; };
    return {
      get_requests: () => [...this.requests.values()].map(({ id, kind, title, prompt, at }) => ({ id, kind, title, waitingSeconds: Math.round((Date.now() - at) / 1000), prompt })),
      answer_request: ({ id, answer }) => {
        const r = this.requests.get(id);
        if (!r) throw new Error(`No waiting request ${id} (answered, cancelled or too old)`);
        r.resolve(String(answer ?? ''));
        return 'Thanks: Reboxed carries on.';
      },
      get_state: () => ({
        decks: app.engine.decks.slice(0, 4).map((d, i) => ({ deck: i + 1, track: this.brief(d.track), playing: !!d.playing, position: round(d.position?.(), 1), bpm: round(d.currentBpm), tempo: round(d.tempoPct, 2) })),
        master: app.engine.masterDeckIndex === null ? null : app.engine.masterDeckIndex + 1,
        crossfader: round(app.mixer?.values?.crossfader, 2),
        automix: !!app.automix?.active,
        collection: lib.all().length,
      }),
      search_tracks: ({ query = '', bpmMin, bpmMax, key, genre, limit = 50 } = {}) => {
        const words = String(query).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/\s+/).filter(Boolean);
        const n = Math.max(1, Math.min(300, +limit || 50));
        const out = [];
        for (const t of lib.all()) {
          if (bpmMin && !(t.bpm >= bpmMin)) continue;
          if (bpmMax && !(t.bpm <= bpmMax)) continue;
          if (key && String(t.key ?? '').toUpperCase() !== String(key).toUpperCase()) continue;
          if (genre && !String(t.genre ?? '').toLowerCase().includes(String(genre).toLowerCase())) continue;
          if (words.length) {
            const hay = `${t.title} ${t.artist} ${t.album ?? ''} ${t.genre ?? ''} ${t.comment ?? ''} ${t.label ?? ''}`.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
            if (!words.every((w) => hay.includes(w))) continue;
          }
          out.push(this.brief(t));
          if (out.length >= n) break;
        }
        return out;
      },
      get_track: ({ id }) => {
        const t = track(id);
        return { ...this.brief(t), album: t.album || null, label: t.label || null, year: t.year || null, comment: t.comment || null, color: t.color ?? null, cues: (t.cues ?? []).map((c) => ({ name: c.name || null, time: round(c.time, 2), hot: c.num ?? null, loop: c.end ? round(c.end - c.time, 2) : null })), bar1: t.bar1 ?? null };
      },
      suggest_next: ({ id, limit = 20 } = {}) => {
        const seed = id ? track(id) : (app.engine.masterDeck ?? app.engine.decks.find((d) => d.playing))?.track;
        if (!seed) throw new Error('No track given and no deck playing');
        return app.browser.localSuggestions(seed, Math.max(1, Math.min(100, +limit || 20))).map((r) => ({ ...this.brief(r.track), why: r.reasons }));
      },
      list_playlists: () => lib.playlistList(),
      get_playlist: ({ id }) => lib.rowsFor(id).map((r) => this.brief(r.track)),
      create_playlist: ({ name, trackIds }) => {
        const ids = (trackIds ?? []).filter((x) => lib.get(x));
        if (!ids.length) throw new Error('None of these track ids are in the collection');
        const node = lib.createNode('playlist', String(name || 'AI playlist').slice(0, 80));
        lib.addToPlaylist(node.id, ids);
        return { id: node.id, tracks: ids.length };
      },
      load_track: async ({ deck, id }) => { track(id); await app.loadTrack(Math.max(0, Math.min(3, (+deck || 1) - 1)), id); return `Deck ${deck}: ${lib.get(id).title}`; },
      start_automix: async ({ trackIds }) => {
        const ids = (trackIds ?? []).filter((x) => lib.get(x));
        if (ids.length < 2) throw new Error('Give at least 2 tracks of the collection');
        await app.automix.start(ids, 0);
        return `Automix: ${ids.length} tracks`;
      },
    };
  }

  async rpc({ id, method, params }) {
    try {
      const fn = this.api()[method];
      if (!fn) throw new Error(`Unknown call ${method}`);
      window.rb.agent.reply({ id, result: await fn(params ?? {}) });
    } catch (err) { window.rb.agent.reply({ id, error: String(err?.message ?? err) }); }
  }
}
