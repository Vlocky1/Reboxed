// Missing covers: tracks without artwork (all of them, or those on one drive / folder, e.g. a USB
// drive prepared by the other DJ software), and the cover a lookup result offers for each.
import { pickMatch } from './autotag.js';

const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** Is this file inside that folder (or drive, "J:\")? Case and slashes ignored. */
export function inFolder(path, root) {
  if (!root) return true;
  const r = norm(root); const p = norm(path);
  return p === r || p.startsWith(`${r}/`);
}

/** Tracks with no cover, optionally only under a folder; the files still there come first. */
export function missingCovers(tracks, root = null) {
  return [...tracks].filter((t) => !t.artwork && t.path && inFolder(t.path, root));
}

/**
 * The cover for a track among lookup candidates: same artist and title (the length does not matter
 * here: an extended mix has the same sleeve as the radio edit). null when nothing fits.
 */
export function coverFor(candidates, t) {
  const withArt = (candidates ?? []).filter((c) => c.artworkUrl);
  const best = pickMatch(withArt, { ...t, duration: 0 });
  return best ? { url: best.candidate.artworkUrl, thumb: best.candidate.thumbUrl || best.candidate.artworkUrl, album: best.candidate.album ?? '', score: best.score } : null;
}
