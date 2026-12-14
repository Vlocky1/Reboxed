// Remashed (extension): the sets it prepares are JSON files in <database>/remashed/. Reboxed reads
// them (read only) and keeps each one as a playlist with its transitions, so the Automix plays them.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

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
