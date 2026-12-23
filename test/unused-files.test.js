import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { musicFolders, unusedFiles } from '../src/shared/unused-files.js';
import { needsStems } from '../src/shared/stem-batch.js';
import { deleteFiles } from '../src/main/delete-files.js';

test('music folders: one per place, never a whole drive or a whole user folder', () => {
  assert.deepEqual(musicFolders(['I:\\Tracks\\A\\1.mp3', 'i:\\tracks\\B\\2.mp3']), [{ dir: 'I:\\Tracks', deep: true }]);
  assert.deepEqual(musicFolders(['C:\\Users\\dj\\Music\\a.mp3', 'C:\\Users\\dj\\Downloads\\x\\b.mp3']).map((f) => f.dir), ['C:\\Users\\dj\\Music', 'C:\\Users\\dj\\Downloads\\x']);
  assert.deepEqual(musicFolders(['E:\\a.mp3', 'E:\\House\\b.mp3']), [{ dir: 'E:\\', deep: false }, { dir: 'E:\\House', deep: true }]);
  assert.deepEqual(musicFolders(['\\\\nas\\music\\set\\a.mp3']), [{ dir: '\\\\nas\\music\\set', deep: true }]);
  assert.deepEqual(musicFolders([]), []);
});

test('unused files: not in the collection (any case, any slash), stems left out, no double', () => {
  const f = (path) => ({ path, size: 1 });
  const got = unusedFiles([f('I:\\T\\b.mp3'), f('I:\\T\\A.mp3'), f('I:\\T\\stems\\x\\vocals.mp3'), f('I:\\T\\stems2.mp3'), f('I:\\T\\b.mp3')], { used: ['i:/t/a.mp3', ''], skip: ['I:\\T\\stems', null] });
  assert.deepEqual(got.map((x) => x.path), ['I:\\T\\b.mp3', 'I:\\T\\stems2.mp3']);
});

test('deleting: bin first, for good only when asked, nothing but audio files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rb-del-'));
  try {
    const a = join(dir, 'a.mp3'); const b = join(dir, 'b.mp3'); const c = join(dir, 'c.txt');
    for (const p of [a, b, c]) await writeFile(p, 'x');
    const usb = async () => { throw new Error('no bin'); };
    assert.deepEqual(await deleteFiles([a], { trash: (p) => rm(p) }), { done: [a], noBin: [], failed: [] });
    assert.deepEqual(await deleteFiles([b, c, 'b.mp3', dir], { trash: usb }), { done: [], noBin: [b], failed: [c, 'b.mp3', dir] });
    assert.deepEqual((await readdir(dir)).sort(), ['b.mp3', 'c.txt']);
    assert.deepEqual(await deleteFiles([b, a], { trash: usb, forever: true }), { done: [b, a], noBin: [], failed: [] });
    assert.deepEqual(await readdir(dir), ['c.txt']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a track without stems is never in the list to do', () => {
  assert.equal(needsStems({ duration: 200 }, 'hq'), true);
  assert.equal(needsStems({ duration: 200, noStems: true }, 'hq'), false);
  assert.equal(needsStems({ duration: 200, stems: 'fast', noStems: true }, 'hq'), false);
});
