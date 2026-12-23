// The catalogues: exact names come from here, never from what a visitor typed.
const strip = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** The same music asked twice is one request: "(Radio Edit)" and the guests do not count. */
export const trackKey = (artist, title) => `${strip(artist).split(/,|&|\bfeat\b|\bft\b/)[0].replace(/[^\p{L}\p{N}]+/gu, '')}|${strip(title)
  .replace(/[([](feat|ft|with|avec|radio|original|album|single|remaster|clean|explicit)[^)\]]*[)\]]/g, '').replace(/ - (radio edit|original mix|remaster).*$/, '').replace(/[^\p{L}\p{N}]+/gu, '')}`;
const text = (s, n = 160) => String(s ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, n);

export function fromDeezer(t) {
  if (!t?.id || !t.title) return null;
  const artists = (t.contributors ?? []).map((c) => c.name).filter(Boolean);
  return { source: 'deezer', id: String(t.id), title: text(t.title), artist: text([...new Set(artists.length ? artists : [t.artist?.name])].filter(Boolean).join(', ')), album: text(t.album?.title),
    duration: Number(t.duration) || 0, cover: /^https:\/\/[a-z0-9-]+\.dzcdn\.net\//.test(t.album?.cover_medium ?? '') ? t.album.cover_medium : '', url: `https://www.deezer.com/track/${t.id}` };
}
export function fromApple(t) {
  if (!t?.trackId || !t.trackName || (t.kind && t.kind !== 'song')) return null;
  return { source: 'apple', id: String(t.trackId), title: text(t.trackName), artist: text(t.artistName), album: text(t.collectionName), duration: Math.round((t.trackTimeMillis ?? 0) / 1000),
    cover: /^https:\/\/[a-z0-9-]+\.mzstatic\.com\//.test(t.artworkUrl100 ?? '') ? t.artworkUrl100.replace('100x100', '200x200') : '', url: `https://music.apple.com/song/${t.trackId}` };
}

const json = async (f, url, ttl) => { const r = await f(url, { cf: { cacheTtl: ttl, cacheEverything: true }, signal: AbortSignal.timeout(6000) }); if (!r.ok) throw new Error(`catalogue ${r.status}`); return r.json(); };
/** The track of an identifier, read from its catalogue; null when there is none. */
export async function lookup(source, id, f = fetch) {
  if (!/^\d{1,15}$/.test(String(id))) return null;
  if (source === 'deezer') return fromDeezer(await json(f, `https://api.deezer.com/track/${id}`, 86400));
  if (source === 'apple') return fromApple((await json(f, `https://itunes.apple.com/lookup?id=${id}`, 86400)).results?.[0]);
  return null;
}
export async function search(q, f = fetch) {
  const d = await json(f, `https://api.deezer.com/search?limit=15&q=${encodeURIComponent(q)}`, 3600);
  return (d.data ?? []).map(fromDeezer).filter(Boolean);
}
