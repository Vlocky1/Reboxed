// Is it a concert recording? Asked of a playlist's title (does it say so itself?) and of what a
// search finds (does it say so when the playlist does not?).
import { norm } from './autotag.js';

/** Words of a recording made in front of people, or for a live programme. */
const LIVE = ['live', 'en vivo', 'ao vivo', 'dal vivo', 'en directo', 'en direct', 'en concert', 'in concert', 'en concierto', 'concert', 'concierto', 'unplugged',
  'tiny desk', 'kexp', 'live lounge', 'a colors show', 'taratata', 'on tour', 'world tour', 'tour video', 'livestream', 'soundcheck', 'setlist'];
/** Channels that only publish live sessions: their titles do not always say so. */
const LIVE_CHANNELS = /^(kexp|npr music|colors|la blogotheque|taratata|audiotree live|austin city limits.*|live lounge|bbc radio 1 live lounge|mtv unplugged|live from .*|.* live sessions?|vevo live)$/;

const count = (text, word) => ` ${text} `.split(` ${word} `).length - 1;
const liveWords = (text) => LIVE.reduce((n, w) => n + count(text.replace(/ /g, '  '), w.replace(/ /g, '  ')), 0);

/**
 * The title itself says it is a live version: "Song (Live)", "Song - Live at Wembley", "Song [MTV
 * Unplugged]". "Live Forever" or "Long Live" do not: there the word belongs to the name.
 */
export function saysLive(title) {
  const s = String(title ?? '');
  const parts = [...s.matchAll(/[([]([^)\]]*)[)\]]?/g)].map((m) => m[1]);
  const [, ...after] = s.replace(/[([][^)\]]*[)\]]?/g, ' ').split(/\s[-–—|:•]\s/);
  return [...parts, ...after].some((p) => liveWords(norm(p)) > 0);
}

/**
 * What was found is a live version of a track whose own title does not say so. Every live word the
 * wanted title does not have itself counts: a studio version refused by mistake only means another one is taken.
 * @param {{title: string, artist?: string}} want
 * @param {{title: string, channel?: string, album?: string, description?: string}} got
 */
export function isUnwantedLive(want, got) {
  if (saysLive(want.title)) return false;
  let title = norm(got.title);
  // a band called "Live": its name in front of the title is not the word
  for (const a of String(want.artist ?? '').split(/\s*,\s*/).map(norm)) if (a && title.startsWith(`${a} `)) { title = title.slice(a.length + 1); break; }
  if (liveWords(title) > liveWords(norm(want.title))) return true;
  if (LIVE_CHANNELS.test(norm(got.channel))) return true;
  // The album, known once the page is read: "Live at…", "… (Live)". "Live Through This" is a studio album.
  if (got.album && (saysLive(got.album) || /^live$|^live (at|from|in|on|a|au|aux) |\blive (19|20)\d\d$|\bunplugged\b|\ben (concert|vivo)\b|\bin concert\b|\bao vivo\b/.test(norm(got.album)))) return true;
  return /\b(recorded|performed|filmed|captured|enregistree?|grabado) (live|en (live|public|concert|direct|vivo))\b/.test(norm(got.description));
}
