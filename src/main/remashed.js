// Remashed (extension): the mashups it exports are MP3 files in <database>/remashed/mashups/, each one with
// a JSON file that says what it is (title, tempo, exact beatgrid). Reboxed reads them (read only) and adds
// them to the collection. The sets of older versions (<database>/remashed/*.json) come in as playlists with
// their transitions, played by the Automix.
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parseKey } from '../shared/keys.js';

const MAX_FILE = 2 * 1024 * 1024;
const STYLES = new Set(['fade', 'bass_swap', 'filter', 'cut', 'mashup']);
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** A set file checked: {id, name, updated, trackIds, transitions} or null. */
export function checkSet(data) {
  if (!data || data.app !== 'Remashed' || typeof data.id !== 'string' || !/^[\w-]{1,64}$/.test(data.id)) return null;
  const trackIds = (Array.isArray(data.trackIds) ? data.trackIds : []).filter((x) => typeof x === 'string' && x.length < 100).slice(0, 2000);
  const transitions = {};
  for (const [k, v] of Object.entries(data.transitions && typeof data.transitions === 'object' ? data.transitions : {})) {
    if (!/^[^>]{1,100}>[^>]{1,100}$/.test(k) || !v || typeof v !== 'object') continue;
    transitions[k] = {
      outAt: num(v.outAt), inAt: num(v.inAt), beats: num(v.beats),
      style: STYLES.has(v.style) ? v.style : 'fade',
      ...(v.why ? { why: String(v.why).slice(0, 200) } : {}),
    };
  }
  return { id: data.id, name: String(data.name || 'Remashed set').slice(0, 120), updated: Number(data.updated) || 0, trackIds, transitions };
}

const text = (v, n = 200) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const within = (v, a, b) => { const x = num(v); return x !== null && x >= a && x <= b ? x : null; };

/** What the file of a mashup says, checked: {id, file, updated, title, artist, genre, key, bpm, beatgrid, cues, project} or null. */
export function checkMashup(data) {
  if (!data || data.app !== 'Remashed' || data.kind !== 'mashup' || typeof data.id !== 'string' || !/^[\w-]{1,64}$/.test(data.id)) return null;
  const file = text(data.file, 255); if (!file || file !== basename(file) || /[\\/:]/.test(file) || !/\.(mp3|wav)$/i.test(file)) return null; // of its own folder only
  const bpm = within(data.grid?.bpm, 40, 400); const firstBeat = within(data.grid?.firstBeat, -10, 600);
  const cues = (Array.isArray(data.cues) ? data.cues : []).slice(0, 8).map((c) => ({ name: text(c?.name, 40), start: within(c?.start, 0, 86400) })).filter((c) => c.start !== null);
  return {
    id: data.id, file, updated: Number(data.updated) || 0, title: text(data.title) || file.replace(/\.\w+$/, ''), artist: text(data.artist), genre: text(data.genre, 80),
    key: parseKey(text(data.key, 8)) ? text(data.key, 8) : '', project: text(data.project, 600), cues,
    beatgrid: bpm && firstBeat !== null ? { bpm, firstBeat, beat: [1, 2, 3, 4].includes(data.grid.beat) ? data.grid.beat : 1 } : null,
  };
}

/** The mashups of the folder whose sound file is there, with its path. */
export async function readMashups(dir) {
  const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.json')).slice(0, 5000); const out = [];
  for (const f of files) {
    try {
      const p = join(dir, f); if ((await stat(p)).size > MAX_FILE) continue;
      const m = checkMashup(JSON.parse(await readFile(p, 'utf8'))); if (!m) continue;
      const { file, ...rest } = m; const path = join(dir, file);
      if ((await stat(path)).size > 1000) out.push({ ...rest, path });
    } catch { /* unreadable, or its sound is not there: skipped */ }
  }
  return out.sort((a, b) => a.updated - b.updated);
}

/** Every set of the folder (missing folder: none). */
export async function readSets(dir) {
  const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.json')).slice(0, 500);
  const out = [];
  for (const f of files) {
    try {
      const p = join(dir, f);
      if ((await stat(p)).size > MAX_FILE) continue;
      const set = checkSet(JSON.parse(await readFile(p, 'utf8')));
      if (set) out.push(set);
    } catch { /* unreadable: skipped */ }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
