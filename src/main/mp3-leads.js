// Reads, at the start of music files, how far the other DJ software's times are from the sound (mp3-lead.js).
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { exportLead, gridMadeHere, id3Size, mp3Lead, toTheirClock } from '../shared/mp3-lead.js';

const HEAD = 4096;

/** Seconds for one file (0: same clock), or null when it cannot be read (missing, drive unplugged). */
export async function leadOf(path) {
  let f;
  try {
    f = await open(path, 'r');
    if (extname(path).toLowerCase() !== '.mp3') return 0;
    const buf = Buffer.alloc(HEAD);
    let at = 0;
    for (let k = 0; ; k++) {
      const { bytesRead } = await f.read(buf, 0, HEAD, at);
      const b = buf.subarray(0, bytesRead);
      const skip = k < 4 ? id3Size(b) : 0; // a file can carry more than one tag
      if (!skip) return mp3Lead(b);
      at += skip;
    }
  } catch { return null; } finally { await f?.close().catch(() => {}); }
}

/** For many files, a few at a time: [seconds | null] in the same order. */
export async function leadsOf(paths, { together = 6 } = {}) {
  const out = new Array(paths.length).fill(null);
  let next = 0;
  await Promise.all(Array.from({ length: together }, async () => { while (next < paths.length) { const i = next++; out[i] = await leadOf(String(paths[i] ?? '')); } }));
  return out;
}

/** What clockPatch needs for imported tracks ({id, path, beatgrid}): [{lead: seconds | null, ownGrid}]. */
export async function clocksOf(tracks, getAnalysis) {
  const leads = await leadsOf(tracks.map((t) => t.path));
  const out = [];
  for (const [i, t] of tracks.entries()) out.push({ lead: leads[i], ownGrid: leads[i] ? gridMadeHere(t.beatgrid, await getAnalysis(t.id).catch(() => null)) : false });
  return out;
}

/** Tracks as the other software and its players must get them: grid and cues on their clock, `lead` says by how much. */
export async function onTheirClocks(tracks) {
  const leads = await leadsOf(tracks.map((t) => t.path));
  return tracks.map((t, i) => { const lead = exportLead(t, leads[i]); return { ...toTheirClock(t, lead), lead }; });
}
