// Genres as tags. A track keeps one text ("Tech House, Techno"): the other DJ software, the USB drives
// and the older versions of Reboxed read it as it is. Here it is a list, each genre with its colour.

/** A comma, a semicolon, a bar, or a slash between spaces ("R&B/Soul" stays one genre). */
const SPLIT = /\s*[,;|\u0000]\s*|\s+\/\s+/;
export const genreKey = (g) => String(g ?? '').trim().toLowerCase();

/** The genres of a track (or of a text), each once, in their order. */
export function genresOf(t) {
  const out = []; const seen = new Set();
  for (const part of String((typeof t === 'object' ? t?.genre : t) ?? '').split(SPLIT)) {
    const g = part.trim().replace(/\s+/g, ' '); const k = genreKey(g);
    if (k && !seen.has(k)) { seen.add(k); out.push(g); }
  }
  return out;
}

export const joinGenres = (list) => genresOf([...list].join(', ')).join(', ');
export const hasGenre = (t, g) => { const k = genreKey(g); return genresOf(t).some((x) => genreKey(x) === k); };
export const addGenres = (text, more) => joinGenres([...genresOf(text), ...genresOf(more)]);
export const removeGenre = (text, g) => genresOf(text).filter((x) => genreKey(x) !== genreKey(g)).join(', ');
/** Another name for a genre ('' takes it off); a track that has both keeps one. */
export const renameGenre = (text, from, to) => joinGenres(genresOf(text).map((x) => (genreKey(x) === genreKey(from) ? to : x)));

const hex = (h, s, l) => { const f = (n) => { const k = (n + h / 30) % 12; return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); }; return `#${f(0)}${f(8)}${f(4)}`; };

/** The colour of a genre: the one chosen, else one of its own drawn from its name. */
export function genreColor(g, chosen = {}) {
  const k = genreKey(g); if (!k) return '#6b6b70';
  if (/^#[0-9a-f]{6}$/i.test(chosen?.[k] ?? '')) return chosen[k];
  let x = 0; for (let i = 0; i < k.length; i++) x = (x * 31 + k.charCodeAt(i)) >>> 0;
  return hex(x % 360, 0.65, 0.58);
}

/** Every genre of the tracks with how many have it, by name; `kept`: names no track has yet. */
export function countGenres(tracks, kept = []) {
  const m = new Map(kept.map((name) => [genreKey(name), { name, n: 0 }]));
  for (const t of tracks) for (const g of genresOf(t)) { const k = genreKey(g); const e = m.get(k); if (e) e.n++; else m.set(k, { name: g, n: 1 }); }
  return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
}
