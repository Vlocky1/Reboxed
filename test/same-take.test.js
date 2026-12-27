// A better file takes the place of a fake 320: same recording or not, by how much later, and the lists around it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameTake } from '../src/shared/dsp/same-take.js';
import { isFake320 } from '../src/shared/quality.js';
import { splitOwn } from '../src/shared/source-folders.js';
import { Library } from '../src/renderer/library.js';

const RATE = 11025;
/** Something like music: a kick on each beat, notes that change, a little noise. speed: played faster. */
function song({ seconds = 60, seed = 7, late = 0, speed = 1, dirt = 0, flat = false } = {}) {
  let s = seed; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const notes = Array.from({ length: 400 }, () => [110 * 2 ** (Math.floor(rnd() * 24) / 12), rnd() > 0.3 || flat ? 0.4 : 0.05]);
  const x = new Float32Array(Math.round((seconds + late) * RATE)); let q = 99;
  for (let i = 0; i < x.length; i++) {
    const t = (i / RATE - late) * speed; q = (q * 16807) % 2147483647;
    if (t < 0) continue;
    const beat = t % 0.5; const [f, a] = notes[Math.floor(t / 0.25) % 400];
    x[i] = 0.6 * Math.exp(-beat * 18) * Math.sin(2 * Math.PI * 55 * beat) + a * Math.exp(-(t % 0.25) * 6) * Math.sin(2 * Math.PI * f * t) + dirt * (q / 2147483647 - 0.5);
  }
  return x;
}

test('the same recording, found with the time it starts later', () => {
  const a = song();
  for (const late of [0, 0.0261, 1.5]) {
    const r = sameTake(a, song({ late, dirt: 0.05 }), RATE);
    assert.ok(r.same && Math.abs(r.shift - late) < 0.001, `${late}: ${JSON.stringify(r)}`);
  }
  const back = sameTake(song({ late: 1.5 }), a, RATE);
  assert.ok(back.same && Math.abs(back.shift + 1.5) < 0.001, `earlier: ${JSON.stringify(back)}`);
  assert.ok(sameTake(a, song().map((v) => -v), RATE).same, 'upside down');
});

test('a steady beat does not hide the right place', () => {
  const r = sameTake(song({ flat: true, seconds: 30 }), song({ flat: true, seconds: 30, late: 0.5 }), RATE);
  assert.ok(r.same && Math.abs(r.shift - 0.5) < 0.001, JSON.stringify(r));
});

test('another version is refused', () => {
  const a = song();
  assert.equal(sameTake(a, song({ seed: 1234 }), RATE).same, false, 'other notes on the same tempo');
  assert.equal(sameTake(a, song({ speed: 1.01 }), RATE).same, false, 'one percent faster');
  assert.equal(sameTake(a, song({ seconds: 40 }), RATE).same, false, 'cut short');
  assert.equal(sameTake(a, new Float32Array(60 * RATE), RATE).same, false, 'silence');
});

test('the Fake 320 list, and an import after a replacement', () => {
  const cut = { bitrate: 320, quality: { cut: 16000, cliff: 40 } };
  const lib = new Library({}); lib.scheduleSave = () => {};
  const [a, b] = lib.addScanned([{ path: 'C:\\m\\a.mp3', title: 'A', ...cut }, { path: 'C:\\m\\b.mp3', title: 'B', bitrate: 320, quality: { cut: 20000, cliff: 40 } }]);
  assert.deepEqual(lib.rowsFor('fake320').map((r) => r.track.id), [a]);
  lib.relink(a, 'C:\\new\\a.mp3'); lib.update(a, { replacedPath: 'C:\\m\\a.mp3', cues: [{ kind: 'hot', slot: 0, start: 2 }] });
  assert.equal(isFake320(lib.get(a)), false);
  lib.update(b, { bitrate: 264, bitrateRead: true });
  lib.importRekordbox({ tracks: [{ path: 'C:\\m\\a.mp3', title: 'A', cues: [{ kind: 'hot', slot: 0, start: 9 }] }, { path: 'C:\\m\\b.mp3', title: 'B', bitrate: 32, cues: [] }],
    playlists: [{ type: 'playlist', name: 'P', paths: ['C:\\m\\a.mp3', 'C:\\m\\b.mp3'] }] });
  assert.equal(lib.tracks.size, 2, 'the old file does not come back as another track');
  assert.equal(lib.get(a).path, 'C:\\new\\a.mp3'); assert.equal(lib.get(a).cues[0].start, 2);
  assert.equal(lib.get(b).bitrate, 264, 'the bitrate read in the file stays');
  assert.deepEqual(lib.playlists.at(-1).children[0].trackIds, [a, b]);
  assert.deepEqual(lib.addScanned([{ path: 'C:\\m\\a.mp3' }]), []);
});

test("Reboxed's own lists come first, in their order", () => {
  const n = (name, src) => ({ type: 'playlist', name, src });
  const { own, rest } = splitOwn([n('Mine'), n('Recordings'), n('Remashed', 'mashups'), n('Downloads', 'downloads'), n('Demandes', 'requests')]);
  assert.deepEqual([own.map((x) => x.name), rest.map((x) => x.name)], [['Demandes', 'Remashed', 'Recordings'], ['Mine', 'Downloads']]);
});
