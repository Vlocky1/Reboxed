// Missing covers: which tracks, and the cover chosen among lookup results.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inFolder, missingCovers, coverFor } from '../src/shared/covers.js';

test('tracks without a cover, on one drive or everywhere', () => {
  const tracks = [
    { id: 'a', path: 'J:\\Contents\\Artist\\a.mp3', artwork: '' },
    { id: 'b', path: 'j:/Contents/b.mp3', artwork: 'art/b.jpg' },
    { id: 'c', path: 'C:\\Music\\c.mp3' },
    { id: 'd', path: 'J:\\Contentsx\\d.mp3' },
  ];
  assert.deepEqual(missingCovers(tracks).map((t) => t.id), ['a', 'c', 'd']);
  assert.deepEqual(missingCovers(tracks, 'J:\\').map((t) => t.id), ['a', 'd']);
  assert.deepEqual(missingCovers(tracks, 'J:\\Contents').map((t) => t.id), ['a']);
  assert.ok(inFolder('C:\\Music\\c.mp3', null));
});

test('the cover of the same track, whatever its length; none for another track', () => {
  const t = { title: 'Strobe (Extended Mix)', artist: 'deadmau5', duration: 637 };
  const cands = [
    { title: 'Ghosts n Stuff', artist: 'deadmau5', duration: 300, artworkUrl: 'https://x/1.jpg' },
    { title: 'Strobe', mixName: 'Radio Edit', artist: 'deadmau5', duration: 200, artworkUrl: 'https://x/2.jpg', thumbUrl: 'https://x/2s.jpg' },
    { title: 'Strobe', mixName: 'Extended Mix', artist: 'deadmau5', duration: 630 },
  ];
  assert.equal(coverFor(cands, t).url, 'https://x/2.jpg');
  assert.equal(coverFor(cands, t).thumb, 'https://x/2s.jpg');
  assert.equal(coverFor(cands, { title: 'Other', artist: 'Someone' }), null);
  assert.equal(coverFor([], t), null);
});
