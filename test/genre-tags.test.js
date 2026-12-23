import test from 'node:test';
import assert from 'node:assert/strict';
import { addGenres, countGenres, genreColor, genresOf, hasGenre, joinGenres, removeGenre, renameGenre } from '../src/shared/genre-tags.js';
import { compileSmartList } from '../src/shared/smartlist.js';
import { findRelated } from '../src/shared/related.js';
import { changesFor } from '../src/shared/autotag.js';
import { compileTrackFilter } from '../src/search/filters.js';
import { coverSize, toFields, ITunes } from '../src/main/itunes.js';
import { isCoverUrl } from '../src/main/spotify.js';

test('a genre text is a list of tags; names with & or / inside stay whole', () => {
  assert.deepEqual(genresOf({ genre: 'Tech House, techno; Drum & Bass | R&B/Soul / Tech house' }), ['Tech House', 'techno', 'Drum & Bass', 'R&B/Soul']);
  assert.deepEqual(genresOf({}), []); assert.deepEqual(genresOf(null), []);
  assert.equal(joinGenres(['House', 'house', ' Techno ']), 'House, Techno');
  assert.equal(addGenres('House', 'Techno, HOUSE'), 'House, Techno'); assert.equal(removeGenre('House, Techno', 'house'), 'Techno');
  assert.equal(renameGenre('House, Tekno, Techno', 'tekno', 'Techno'), 'House, Techno'); assert.equal(renameGenre('House, Techno', 'House', ''), 'Techno');
  assert.ok(hasGenre({ genre: 'Tech House' }, 'tech house') && !hasGenre({ genre: 'Tech House' }, 'House'));
});

test('colours: one per name, or the one chosen', () => {
  assert.match(genreColor('Techno'), /^#[0-9a-f]{6}$/); assert.equal(genreColor('Techno'), genreColor(' techno ')); assert.notEqual(genreColor('Techno'), genreColor('House'));
  assert.equal(genreColor('Techno', { techno: '#ff0000' }), '#ff0000'); assert.equal(genreColor('Techno', { techno: 'url(x)' }), genreColor('Techno'));
  assert.deepEqual(countGenres([{ genre: 'House, Techno' }, { genre: 'techno' }]), [{ name: 'House', n: 1 }, { name: 'Techno', n: 2 }]);
  assert.deepEqual(countGenres([{ genre: 'techno' }], ['Techno', 'Dub']), [{ name: 'Dub', n: 0 }, { name: 'Techno', n: 1 }]);
});

test('lists, filter, related tracks and auto-tag work on each tag', () => {
  const a = { id: 'a', genre: 'Tech House, Techno' }; const b = { id: 'b', genre: 'Techno' }; const c = { id: 'c', genre: 'Pop' };
  const is = compileSmartList({ match: 'all', conditions: [{ field: 'genre', op: 'is', value: 'techno' }] }); assert.deepEqual([a, b, c].map(is), [true, true, false]);
  const not = compileSmartList({ match: 'all', conditions: [{ field: 'genre', op: 'isNot', value: 'Techno' }] }); assert.deepEqual([a, b, c].map(not), [false, false, true]);
  assert.deepEqual(findRelated([b, c], a, { match: 'all', genre: { on: true } }).map((r) => r.track.id), ['b']);
  const both = compileTrackFilter({ genre: { enabled: true, tags: ['Techno', 'Tech House'], mode: 'all' } }); assert.deepEqual([a, b, c].map(both), [true, false, false]);
  assert.equal(changesFor(a, { genre: 'House' }, { fields: ['genre'] })[0].to, 'Tech House, Techno, House');
  assert.equal(changesFor(b, { genre: 'House' }, { fields: ['genre'] })[0].to, 'House');
});

test('Apple Music: the fields and the large cover; only its pictures are fetched', async () => {
  const r = { trackName: 'Song (Extended Mix)', artistName: 'A', collectionName: 'Song - Single', primaryGenreName: 'Dance', releaseDate: '2024-03-01T08:00:00Z', trackTimeMillis: 200400, artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/Music/x.jpg/100x100bb.jpg' };
  const f = toFields(r); assert.equal(f.title, 'Song'); assert.equal(f.mixName, 'Extended Mix'); assert.equal(f.album, 'Song'); assert.equal(f.duration, 200); assert.equal(f.year, 2024);
  assert.equal(f.artworkUrl, 'https://is1-ssl.mzstatic.com/image/thumb/Music/x.jpg/600x600bb.jpg'); assert.ok(isCoverUrl(f.artworkUrl)); assert.ok(!isCoverUrl('https://evil.example/is1-ssl.mzstatic.com/a.jpg'));
  assert.equal(coverSize('https://x/no-size.jpg', 600), 'https://x/no-size.jpg');
  let asked; const it = new ITunes({ gap: 0, country: () => 'FR', fetch: async (u) => { asked = u; return { ok: true, json: async () => ({ results: [r, {}] }) }; } });
  assert.equal((await it.lookup({ title: 'Song (Extended Mix)', artist: 'A' })).length, 1); assert.match(asked, /term=A\+Song&.*country=FR/);
});
