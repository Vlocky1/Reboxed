import test from 'node:test';
import assert from 'node:assert/strict';
import { Library } from '../src/renderer/library.js';
import { sourceOf, listPlaylist, tidySourceLists, walkNodes } from '../src/shared/source-folders.js';

const lib = (playlists = []) => {
  const l = new Library({ tracks: [], playlists });
  l.scheduleSave = () => {};
  return l;
};
const top = (l) => l.playlists.map((n) => `${n.type}:${n.name}`);

test('sourceOf: Spotify, Deezer, SoundCloud have a folder; YouTube and local lists do not', () => {
  assert.equal(sourceOf('spotify:37i9'), 'spotify');
  assert.equal(sourceOf('deezer:123'), 'deezer');
  assert.equal(sourceOf('soundcloud:https://soundcloud.com/a/sets/b'), 'soundcloud');
  assert.equal(sourceOf('youtube:https://youtube.com/playlist?list=x'), null);
  assert.equal(sourceOf('downloads'), null);
  assert.equal(sourceOf(undefined), null);
});

test('a downloaded list goes into its source folder, created once', () => {
  const l = lib();
  const a = listPlaylist(l, { name: 'Chill', src: 'spotify:1' });
  const b = listPlaylist(l, { name: 'Club', src: 'spotify:2' });
  const c = listPlaylist(l, { name: 'Sets', src: 'soundcloud:https://soundcloud.com/x/sets/y' });
  const d = listPlaylist(l, { name: 'Top', src: 'deezer:9' });
  assert.deepEqual(top(l), ['folder:Spotify', 'folder:SoundCloud', 'folder:Deezer']);
  assert.deepEqual(l.playlists[0].children.map((n) => n.id), [a.id, b.id]);
  assert.deepEqual(l.playlists[1].children.map((n) => n.id), [c.id]);
  assert.deepEqual(l.playlists[2].children.map((n) => n.id), [d.id]);
  // the same list again: the same playlist
  assert.equal(listPlaylist(l, { name: 'Chill', src: 'spotify:1' }).id, a.id);
  assert.equal(walkNodes(l.playlists).filter((n) => n.type === 'playlist').length, 4);
});

test('YouTube lists keep a plain playlist at the top level (when one is asked for)', () => {
  const l = lib();
  listPlaylist(l, { name: 'Mix', src: 'youtube:https://youtube.com/playlist?list=1' });
  assert.deepEqual(top(l), ['playlist:Mix']);
});

test('a folder the DJ already named "Spotify" is reused; a list moved elsewhere by the DJ stays there', () => {
  const l = lib([{ id: 'f', type: 'folder', name: 'spotify', children: [], open: true }, { id: 'mine', type: 'folder', name: 'Mine', open: true, children: [{ id: 'p', type: 'playlist', name: 'Chill', trackIds: [], src: 'spotify:1' }] }]);
  const p = listPlaylist(l, { name: 'Chill', src: 'spotify:1' });
  assert.equal(p.id, 'p');
  assert.equal(l.findNode('p').parent.id, 'mine');
  listPlaylist(l, { name: 'New', src: 'spotify:2' });
  assert.equal(l.playlists.filter((n) => n.type === 'folder').length, 2);
  assert.equal(l.playlists[0].src, 'folder:spotify');
  assert.equal(l.playlists[0].children[0].name, 'New');
});

test('lists downloaded before the folders existed are tidied into them', () => {
  const l = lib([
    { id: 'a', type: 'playlist', name: 'Chill', trackIds: ['t1'], src: 'spotify:1' },
    { id: 'b', type: 'playlist', name: 'Downloads', trackIds: [], src: 'downloads' },
    { id: 'c', type: 'playlist', name: 'Sets', trackIds: [], src: 'soundcloud:u' },
    { id: 'd', type: 'playlist', name: 'Mine', trackIds: [] },
  ]);
  assert.equal(tidySourceLists(l), 2);
  assert.deepEqual(top(l), ['playlist:Downloads', 'playlist:Mine', 'folder:Spotify', 'folder:SoundCloud']);
  assert.deepEqual(l.findNode('a').node.trackIds, ['t1']);
  assert.equal(tidySourceLists(l), 0);
});
