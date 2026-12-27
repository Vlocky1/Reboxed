// Which YouTube result is a Spotify track: same title, same artist, same length, and not another
// version (cover, sped up, karaoke…) unless the track itself is one. A live version is never taken
// when the title does not say it is live, nor a music video: its sound often has effects, talking or
// pauses. The official audio, a lyrics video or a visualizer hold the track itself.
import { similarity, artistList, splitMix, norm } from './autotag.js';
import { isUnwantedLive, saysLive } from './live-title.js';

/** Words that mean another version than the studio track. */
const OTHER_VERSION = ['cover', 'karaoke', 'instrumental', 'sped up', 'speed up', 'slowed', 'reverb', 'nightcore', '8d', 'acoustic',
  'remix', 'bass boosted', 'reaction', 'tutorial', 'lesson', 'piano version', 'extended', 'mashup', 'loop', '1 hour', '10 hours'];
/** Words of an upload that holds the track itself. */
const AUDIO = /\b(audio|lyrics?|letras?|paroles|testo|songtext|visuali[sz]er|visuali[sz]ador|art track)\b/;
/** Words of a music video. "Video" alone counts too, once the lyrics videos are set apart. */
const CLIP = /\b(video|videoclip|video ?clip|clip|clipe|mv|m v|videoklip|short film|court metrage|behind the scenes|making of)\b/;

const has = (text, word) => ` ${norm(text)} `.includes(` ${norm(word)} `);

/** "Song (feat. X)" -> "Song": videos often leave the featured artist out of the title. */
const noFeat = (s) => s.replace(/\s*[([]\s*(?:feat\.?|ft\.?|featuring|with)\s[^)\]]*[)\]]/gi, '').replace(/\s+(?:feat\.?|ft\.?)\s.*$/i, '').trim();

/**
 * YouTube search query for a track ("audio" brings the official uploads up, then "lyrics"; the
 * last search, for club music, goes without a word). "AKKI (DE)" is searched as "AKKI".
 */
export const youtubeQuery = (t, { words = 'audio' } = {}) => `${(artistList(t.artist)[0] ?? '').replace(/\s*\([^)]*\)$/, '')} ${noFeat(splitMix(t.title).title)} ${splitMix(t.title).mixName}${words ? ` ${words}` : ''}`.replace(/\s+/g, ' ').trim();

/**
 * What an upload is: 'audio' (official audio, lyrics, visualizer, the label's "Topic" upload), 'clip'
 * (a music video) or 'plain' (its title does not say).
 * @param {{title: string}} t the track looked for: a word of its own title says nothing
 * @param {{title: string, channel?: string}} r
 */
export function uploadKind(t, r) {
  if (/ - Topic$/i.test(r.channel ?? '')) return 'audio';
  const own = norm(t.title);
  const text = ` ${norm(r.title)} `.replace(own ? ` ${own} ` : /$^/, ' ');
  if (AUDIO.test(text)) return 'audio';
  // VEVO channels hold the music videos: one without a word about it is a video as well
  return CLIP.test(text) || /VEVO$/i.test(r.channel ?? '') ? 'clip' : 'plain';
}

/** Longer club versions a DJ is glad to get when the playlist has the radio edit. */
const LONG_VERSION = /\b(extended|original mix|club mix|extended mix|12" ?mix|dub mix)\b/i;

/**
 * Score of a YouTube result for a track (higher is better), or -1 when it is not this track.
 * @param {{title: string, artist: string, duration?: number}} t
 * @param {{title: string, channel?: string, duration?: number}} r
 * @param {{extended?: boolean}} [opts] extended: an Extended / Original Mix longer than the track is
 *   accepted (Spotify playlists often hold the radio edit of club tracks)
 */
export function matchScore(t, r, { extended = false } = {}) {
  if (isUnwantedLive(t, r)) return -1;
  const kind = uploadKind(t, r);
  if (kind === 'clip') return -1;
  const longer = extended && LONG_VERSION.test(r.title) && !LONG_VERSION.test(t.title) && r.duration > (t.duration || 0);
  const want = splitMix(t.title);
  want.title = noFeat(want.title);
  const text = `${r.title} ${r.channel ?? ''}`;
  // The title of the video has the track's title somewhere ("Artist - Title (Official Video)").
  const plain = norm(r.title).replace(/\b(official|music|video|audio|lyrics?|clip|officiel|hd|hq|4k)\b/g, ' ');
  const titleSim = Math.max(similarity(r.title, want.title), norm(plain).includes(norm(want.title)) ? 0.95 : 0,
    ...r.title.split(/\s[-–|:]\s/).map((part) => similarity(part, want.title)));
  if (titleSim < 0.55) return -1;
  const artists = artistList(t.artist);
  const artistHit = artists.some((a) => has(text, a) || similarity(r.channel?.replace(/ - Topic$|VEVO$/i, '') ?? '', a) > 0.8) ? 1 : 0;
  let s = 0.5 * titleSim + 0.25 * artistHit;
  if (longer) {
    if (r.duration > Math.max(600, (t.duration || 0) * 2.5)) return -1; // a DJ set, not the track
    s += 0.1;
  } else if (t.duration && r.duration) {
    const d = Math.abs(t.duration - r.duration);
    if (d > 30) return -1; // another edit, a mix, a compilation
    s += 0.2 * Math.max(0, 1 - d / 15);
  }
  for (const w of OTHER_VERSION) if (has(r.title, w) && !has(t.title, w) && !(longer && w === 'extended')) s -= 0.4;
  // Official uploads first: the "Artist - Topic" channel (the label's own upload of the studio
  // track, best audio), the artist's channel, then "Official Audio"; lyrics re-uploads come last.
  const channel = (r.channel ?? '').replace(/ - Topic$|VEVO$|\s*official$/i, '').trim();
  if (/ - Topic$/i.test(r.channel ?? '')) s += 0.15;
  else if (artists.some((a) => similarity(channel, a) > 0.85)) s += 0.12;
  if (/\baudio\b/.test(norm(r.title))) s += 0.08;
  else if (kind === 'audio') s += 0.03;
  if (saysLive(t.title)) s += liveIn(r) ? 0.1 : -0.3; // a live track asked for by its title: the live one
  return s;
}

const liveIn = (r) => isUnwantedLive({ title: '' }, r);

/**
 * Results good enough for a track, best first: the uploads known to hold the track itself, then the
 * ones that do not say what they are, then the longer club versions. extended: see matchScore.
 */
export function rankYoutube(t, results, opts = {}) {
  const seen = new Set();
  return results.map((item) => {
    const s = matchScore(t, item, opts);
    const longer = !!opts.extended && LONG_VERSION.test(item.title) && item.duration > (t.duration || 0) + 30;
    return { item, s, score: Math.round(s * 100) / 100, longer, kind: uploadKind(t, item), rank: longer ? 2 : uploadKind(t, item) === 'audio' ? 0 : 1 };
  }).filter((c) => c.s >= 0.6 && !seen.has(c.item.id ?? c.item) && seen.add(c.item.id ?? c.item))
    .sort((a, b) => a.rank - b.rank || b.s - a.s)
    .map(({ item, score, longer, kind }) => ({ item, score, longer, kind }));
}

/** Best result for a track, or null when none is good enough. */
export const bestYoutubeMatch = (t, results, opts = {}) => rankYoutube(t, results, opts)[0] ?? null;

/**
 * Find a track on YouTube: its official audio first, else a lyrics video, else (club music) a third
 * search where the Extended / Original Mix counts too. `others`: the next ones, for when the page of
 * the first says it is a live version after all.
 * @param {(q: string) => Promise<object[]>} search
 */
export async function findOnYoutube(t, search) {
  const all = [];
  const pick = (opts) => { const [best, ...others] = rankYoutube(t, all, opts); return best && { ...best, others: others.slice(0, 4).map((c) => c.item) }; };
  for (const words of ['audio', 'lyrics']) {
    all.push(...await search(youtubeQuery(t, { words })));
    const best = pick();
    if (best?.kind === 'audio') return best;
  }
  all.push(...await search(youtubeQuery(t, { words: '' })));
  return pick({ extended: true }) ?? null;
}
