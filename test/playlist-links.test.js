// Linked playlists: an online list ↔ playlists of the collection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listSrc, addLink, removeLink, linkedPlaylists, linkedLists, pruneLinks } from '../src/shared/playlist-links.js';

test('the id of an online list, from its link', () => {
  assert.equal(listSrc('https://open.spotify.com/playlist/37i9dQZF1DX0XUsuxWHRQd?si=1'), 'spotify:37i9dQZF1DX0XUsuxWHRQd');
  assert.equal(listSrc('spotify:playlist:abc123'), 'spotify:abc123');
  assert.equal(listSrc('https://www.deezer.com/fr/playlist/908622995'), 'deezer:908622995');
  assert.equal(listSrc('https://youtube.com/watch?v=x'), null);
});

test('links both ways, no duplicates, removed one by one, pruned with their playlist', () => {
  let links = addLink([], { src: 'spotify:a', name: 'Techno', playlistId: 'p1' });
  links = addLink(links, { src: 'spotify:a', name: 'Techno 2026', playlistId: 'p1' });
  links = addLink(links, { src: 'spotify:a', playlistId: 'p2' });
  links = addLink(links, { src: 'deezer:9', playlistId: 'p1' });
  assert.equal(links.length, 3);
  assert.equal(links.find((l) => l.playlistId === 'p1' && l.src === 'spotify:a').name, 'Techno 2026');
  assert.deepEqual(linkedPlaylists(links, 'spotify:a').sort(), ['p1', 'p2']);
  assert.deepEqual(linkedLists(links, 'p1').map((l) => l.src).sort(), ['deezer:9', 'spotify:a']);
  assert.deepEqual(linkedPlaylists(links, null), []);
  links = removeLink(links, 'spotify:a', 'p2');
  assert.deepEqual(linkedPlaylists(links, 'spotify:a'), ['p1']);
  assert.deepEqual(pruneLinks(links, (id) => id !== 'p1'), []);
  assert.deepEqual(addLink(links, { src: '', playlistId: 'p1' }), links);
});
