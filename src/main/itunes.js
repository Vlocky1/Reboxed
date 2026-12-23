// Covers and track information from Apple's public search (iTunes Search API): no account, no key.
import { splitMix } from '../shared/autotag.js';

const GAP = 3100; // Apple allows about 20 searches a minute
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The same picture in another size (Apple makes it on request). */
export const coverSize = (url, px) => String(url ?? '').replace(/\/\d+x\d+(bb|cc)?(-\d+)?\.(jpg|png)$/i, `/${px}x${px}bb.jpg`);

export function toFields(r) {
  const { title, mixName } = splitMix(r.trackName ?? '');
  return {
    source: 'itunes', url: r.trackViewUrl ?? '', title, mixName, artist: r.artistName ?? '', album: String(r.collectionName ?? '').replace(/ - (Single|EP)$/, ''),
    albumArtist: r.collectionArtistName ?? '', genre: r.primaryGenreName ?? '', genres: r.primaryGenreName ? [r.primaryGenreName] : [],
    year: Number(String(r.releaseDate ?? '').slice(0, 4)) || 0, trackNumber: r.trackNumber ?? 0, discNumber: r.discNumber ?? 0, label: '',
    duration: Math.round((r.trackTimeMillis ?? 0) / 1000), artworkUrl: r.artworkUrl100 ? coverSize(r.artworkUrl100, 600) : '', thumbUrl: r.artworkUrl100 ? coverSize(r.artworkUrl100, 200) : '',
  };
}

export class ITunes {
  constructor({ fetch: f = fetch, country = () => 'US', gap = GAP } = {}) { this.fetch = f; this.country = country; this.gap = gap; this.next = 0; }

  /** @param {{title?: string, artist?: string, query?: string}} q */
  async lookup(q, { max = 8 } = {}) {
    const now = Date.now(); const at = Math.max(now, this.next); this.next = at + this.gap;
    if (at > now) await wait(at - now);
    const term = (q.query ?? [q.artist, splitMix(q.title ?? '').title].filter(Boolean).join(' ')).trim().slice(0, 200);
    if (!term) return [];
    const c = String(this.country() ?? ''); const p = new URLSearchParams({ term, media: 'music', entity: 'song', limit: String(max), country: /^[A-Z]{2}$/.test(c) ? c : 'US' });
    const res = await this.fetch(`https://itunes.apple.com/search?${p}`);
    if (!res.ok) throw new Error(`Apple Music error ${res.status}`);
    return ((await res.json()).results ?? []).filter((r) => r.trackName).map(toFields);
  }
}
