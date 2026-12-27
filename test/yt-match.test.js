import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchScore, bestYoutubeMatch, youtubeQuery, findOnYoutube, uploadKind } from '../src/shared/yt-match.js';
import { saysLive, isUnwantedLive } from '../src/shared/live-title.js';
import { spotifyLink, embedTracks, embedTrack } from '../src/main/spotify.js';
import { deezerLink, deezerTrack, isDeezerShortLink, Deezer } from '../src/main/deezer.js';

test('Spotify links: track, playlist, album, localized, URI', () => {
  assert.deepEqual(spotifyLink('https://open.spotify.com/intl-fr/playlist/37i9dQZF1DXcBWIGoYBM5M?si=x'), { kind: 'playlist', id: '37i9dQZF1DXcBWIGoYBM5M' });
  assert.deepEqual(spotifyLink('https://open.spotify.com/album/4m2880jivSbbyEGAKfITCa'), { kind: 'album', id: '4m2880jivSbbyEGAKfITCa' });
  assert.deepEqual(spotifyLink('spotify:playlist:37i9dQZF1DXcBWIGoYBM5M'), { kind: 'playlist', id: '37i9dQZF1DXcBWIGoYBM5M' });
  assert.deepEqual(spotifyLink('https://open.spotify.com/track/0dEIca2nhcxDUV8C5QkPYb'), { kind: 'track', id: '0dEIca2nhcxDUV8C5QkPYb' });
  assert.equal(spotifyLink('https://open.spotify.com/artist/0dEIca2nhcxDUV8C5QkPYb'), null);
});

test('Spotify embed page of a track', () => {
  const data = { props: { pageProps: { state: { data: { entity: { name: 'Get Lucky', artists: [{ name: 'Daft Punk' }, { name: 'Pharrell Williams' }], duration: 369626, uri: 'spotify:track:abc' } } } } } };
  const t = embedTrack(`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`);
  assert.deepEqual([t.title, t.artist, t.duration, t.spotifyId], ['Get Lucky', 'Daft Punk, Pharrell Williams', 369.626, 'abc']);
});

test('Deezer links, tracks, search and lists (public API, stand-in fetch)', async () => {
  assert.deepEqual(deezerLink('https://www.deezer.com/fr/playlist/3155776842'), { kind: 'playlist', id: '3155776842' });
  assert.deepEqual(deezerLink('https://www.deezer.com/album/6575789?utm=x'), { kind: 'album', id: '6575789' });
  assert.deepEqual(deezerLink('https://www.deezer.com/en-gb/track/3135556'), { kind: 'track', id: '3135556' });
  assert.equal(deezerLink('https://www.deezer.com/artist/27'), null);
  assert.ok(isDeezerShortLink('https://link.deezer.com/s/30abc') && isDeezerShortLink('https://deezer.page.link/xyz'));
  assert.deepEqual(deezerTrack({ id: 1, title: 'X (Extended Mix)', title_short: 'X', title_version: '(Extended Mix)', artist: { name: 'A' }, duration: 300 }).title, 'X (Extended Mix)');
  const pages = {
    '/playlist/9': { title: 'My list' },
    '/playlist/9/tracks?limit=100&index=0': { data: [{ id: 1, title: 'One', artist: { name: 'A' }, duration: 200 }], next: 'https://api.deezer.com/playlist/9/tracks?limit=100&index=100' },
    '/playlist/9/tracks?limit=100&index=100': { data: [{ id: 2, title: 'Two', artist: { name: 'B' }, duration: 210 }] },
    '/search?limit=25&q=one': { data: [{ id: 1, title: 'One', artist: { name: 'A' }, duration: 200, type: 'track' }] },
  };
  const dz = new Deezer({ fetch: async (url) => ({ ok: true, json: async () => pages[url.replace('https://api.deezer.com', '')] ?? { error: { message: `no ${url}` } } }) });
  const r = await dz.readLink('https://www.deezer.com/playlist/9');
  assert.deepEqual([r.kind, r.name, r.tracks.map((t) => t.title)], ['playlist', 'My list', ['One', 'Two']], 'every page of the playlist');
  assert.equal((await dz.searchTracks('one'))[0].artist, 'A');
  await assert.rejects(dz.readLink('https://example.com/x'), /Not a Deezer/);
});

test('Spotify embed page: name and tracks', () => {
  const data = { props: { pageProps: { state: { data: { entity: { name: 'Mix', trackList: [
    { title: 'One More Time', subtitle: 'Daft Punk', duration: 320000, uri: 'spotify:track:abc' }, { title: '', subtitle: 'x' }] } } } } } };
  const r = embedTracks(`<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></html>`);
  assert.deepEqual(r, { name: 'Mix', tracks: [{ title: 'One More Time', artist: 'Daft Punk', duration: 320, spotifyId: 'abc' }] });
  assert.throws(() => embedTracks('<html></html>'), /not understood/);
});

const track = { title: 'expectations (feat. Chappell Roan)', artist: 'Olivia Rodrigo, Chappell Roan', duration: 224 };

test('query: first artist, title without the featured artist, "audio"', () => {
  assert.equal(youtubeQuery(track), 'Olivia Rodrigo expectations audio');
  assert.equal(youtubeQuery({ title: 'Shadows', artist: 'AKKI (DE)' }, { words: '' }), 'AKKI Shadows');
});

test('the studio track wins; other versions and other lengths are left out', () => {
  const results = [
    { id: 'live', title: 'Olivia Rodrigo - expectations (Live at Glastonbury)', channel: 'BBC', duration: 230 },
    { id: 'sped', title: 'expectations - sped up', channel: 'Speedy', duration: 180 },
    { id: 'lyr', title: 'Olivia Rodrigo, Chappell Roan - Expectations (Lyrics)', channel: 'Vibe Music', duration: 225 },
    { id: 'topic', title: 'expectations (feat. Chappell Roan)', channel: 'Olivia Rodrigo - Topic', duration: 224 },
    { id: 'other', title: 'Expectations', channel: 'Someone Else', duration: 140 },
  ];
  assert.equal(bestYoutubeMatch(track, results).item.id, 'topic', 'the label upload beats a lyrics re-upload');
  assert.ok(matchScore(track, results[0]) < 0.6, 'live');
  assert.equal(matchScore(track, results[4]), -1, 'another length');
  assert.equal(bestYoutubeMatch(track, [results[0], results[1]]), null);
});

test('club music: when only the Extended Mix is on YouTube, it is taken (second search)', async () => {
  const t = { title: 'Obsidian', artist: 'Kevin de Vries, Juan Elvadin', duration: 203 };
  const asked = [];
  const search = async (q) => { asked.push(q); return [
    { id: 'ext', title: 'Kevin de Vries & Juan Elvadin – Obsidian (Original Mix)', channel: 'Drumcode', duration: 325 },
    { id: 'set', title: 'Kevin de Vries @ Awakenings - Obsidian', channel: 'Awakenings', duration: 3600 },
  ]; };
  const best = await findOnYoutube(t, search);
  assert.equal(best.item.id, 'ext');
  assert.equal(best.longer, true);
  assert.deepEqual(asked, ['Kevin de Vries Obsidian audio', 'Kevin de Vries Obsidian lyrics', 'Kevin de Vries Obsidian']);
});

test('a title says it is live, or only has the word in its name', () => {
  for (const x of ['Song (Live)', 'Song - Live at Wembley', 'Song - 2012 Live Version', 'Song [MTV Unplugged]', 'Chanson (en concert)', 'Song - Live', 'Canción (En Vivo)']) assert.ok(saysLive(x), x);
  for (const x of ['Live Forever', 'Long Live', 'Live Your Life (feat. Rihanna)', 'Alive', 'Live and Let Die - Remastered 2018', 'The Way I Live']) assert.ok(!saysLive(x), x);
});

test('a live version is never taken unless the title says so', () => {
  const t = { title: 'Yellow', artist: 'Coldplay', duration: 266 };
  const live = [
    { id: 'a', title: 'Coldplay - Yellow (Live in Madrid 2011) (Official Audio)', channel: 'Coldplay', duration: 266 },
    { id: 'b', title: 'Yellow (Live)', channel: 'Coldplay - Topic', duration: 266 },
    { id: 'c', title: 'Coldplay Yellow live audio', channel: 'fan', duration: 266 },
    { id: 'd', title: 'Coldplay - Yellow (En Vivo) letra', channel: 'fan', duration: 266 },
    { id: 'e', title: 'Coldplay - Yellow lyrics', channel: 'KEXP', duration: 266 }];
  for (const r of live) assert.equal(matchScore(t, r), -1, r.title);
  assert.equal(bestYoutubeMatch(t, live, { extended: true }), null);
  // the word belongs to the name
  const oasis = { title: 'Live Forever', artist: 'Oasis', duration: 276 };
  assert.equal(bestYoutubeMatch(oasis, [
    { id: 'k', title: 'Oasis - Live Forever (Live at Knebworth) [Audio]', channel: 'Oasis', duration: 276 },
    { id: 's', title: 'Oasis - Live Forever (Lyrics)', channel: 'x', duration: 276 }]).item.id, 's');
  assert.equal(isUnwantedLive({ title: 'Lightning Crashes', artist: 'Live' }, { title: 'Live - Lightning Crashes (Audio)' }), false, 'a band called Live');
  assert.equal(isUnwantedLive({ title: 'Lightning Crashes', artist: 'Live' }, { title: 'Live - Lightning Crashes (Live at Pinkpop)' }), true);
  // asked for by its title: the live one
  const wanted = { title: 'Yellow - Live in Madrid', artist: 'Coldplay', duration: 266 };
  assert.equal(bestYoutubeMatch(wanted, [{ id: 'st', title: 'Yellow', channel: 'Coldplay - Topic', duration: 266 }, live[0]]).item.id, 'a');
});

test('the page read before the download: the album or the text says it is live', () => {
  const t = { title: 'Yellow', artist: 'Coldplay' };
  const page = (o) => isUnwantedLive(t, { title: 'Yellow', channel: 'Coldplay - Topic', ...o });
  assert.ok(page({ album: 'Live 2012' })); assert.ok(page({ album: 'Live in Buenos Aires' })); assert.ok(page({ album: 'Love in Tokyo (Live)' }));
  assert.ok(page({ description: 'Coldplay, recorded live at the BBC' }));
  assert.ok(!page({ album: 'Parachutes', description: 'See Coldplay live on tour this summer' }));
  assert.ok(!page({ album: 'Live Through This' }), 'a studio album');
});

test('official audio, lyrics and visualizer, never a music video', async () => {
  const t = { title: 'Yellow', artist: 'Coldplay', duration: 266 };
  const r = (title, channel = 'Coldplay') => ({ id: title + channel, title, channel, duration: 266 });
  for (const x of ['Coldplay - Yellow (Official Video)', 'Coldplay - Yellow (Clip officiel)', 'Coldplay - Yellow [MV]', 'Coldplay - Yellow (Video Oficial)', 'Coldplay - Yellow (Official Music Video) 4K']) {
    assert.equal(uploadKind(t, r(x)), 'clip', x); assert.equal(matchScore(t, r(x)), -1, x);
  }
  assert.equal(uploadKind(t, r('Coldplay - Yellow', 'ColdplayVEVO')), 'clip');
  for (const x of ['Coldplay - Yellow (Official Audio)', 'Coldplay - Yellow (Official Lyric Video)', 'Coldplay - Yellow (Visualizer)', 'Coldplay - Yellow (Paroles)']) assert.equal(uploadKind(t, r(x)), 'audio', x);
  assert.equal(uploadKind({ title: 'Video Games' }, r('Lana Del Rey - Video Games')), 'plain', 'a word of its own title');
  // an upload that says nothing waits for the lyrics search
  const asked = [];
  const best = await findOnYoutube(t, async (q) => { asked.push(q); return / lyrics$/.test(q) ? [r('Coldplay - Yellow (Lyrics)', 'Vibes')] : [r('Coldplay - Yellow'), r('Coldplay - Yellow (Official Video)')]; });
  assert.equal(best.item.title, 'Coldplay - Yellow (Lyrics)');
  assert.deepEqual(best.others.map((x) => x.title), ['Coldplay - Yellow']);
  assert.equal(asked.length, 2);
});
