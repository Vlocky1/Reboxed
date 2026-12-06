import test from 'node:test';
import assert from 'node:assert/strict';
import { Downloader, toItem, nameFromScUrl } from '../src/main/downloader.js';

const flat = [
  { id: '11', url: 'https://soundcloud.com/monstercat/vncnt-i-can-not-wait-2', ie_key: 'Soundcloud', title: null },
  { id: '12', url: 'https://api-v2.soundcloud.com/tracks/12', ie_key: 'Soundcloud', title: null },
  { id: '13', url: 'https://soundcloud.com/someone/gone-track', ie_key: 'Soundcloud', title: null },
];

test('a SoundCloud playlist entry without a name gets one from its address, never a bare number', () => {
  const [a, b] = flat.map(toItem);
  assert.equal(a.title, 'Vncnt I Can Not Wait');
  assert.equal(a.channel, 'monstercat');
  assert.equal(a.untitled, true);
  assert.equal(b.title, 'SoundCloud 12');
  assert.deepEqual(nameFromScUrl('https://soundcloud.com/a/b-c', '1'), { title: 'B C', channel: 'a' });
  assert.equal(toItem({ id: '5', title: 'Real', url: 'https://soundcloud.com/a/real', ie_key: 'Soundcloud' }).untitled, undefined);
});

test('fillNames reads the real names in batches; an unreadable track keeps its guessed name', async () => {
  const d = new Downloader(() => {});
  d.base = async () => ({ exe: 'yt-dlp', args: [] });
  const calls = [];
  d.exec = async (_exe, args) => {
    calls.push(args);
    const urls = args.filter((a) => a.startsWith('https://'));
    const out = urls.filter((u) => !u.includes('gone')).map((u) => {
      const id = u.endsWith('/12') ? '12' : '11';
      return JSON.stringify({ id, title: id === '12' ? 'Stariah - Only U' : 'VNCNT - I Can Not Wait', uploader: 'Monstercat', duration: 180, webpage_url: `https://soundcloud.com/monstercat/t${id}`, extractor_key: 'Soundcloud' });
    }).join('\n');
    return { code: 0, out, err: '' };
  };
  const progress = [];
  const items = await d.fillNames(flat.map(toItem), (done, total) => progress.push(`${done}/${total}`));
  assert.deepEqual(items.map((it) => it.title), ['VNCNT - I Can Not Wait', 'Stariah - Only U', 'Gone Track']);
  assert.equal(items[0].channel, 'Monstercat');
  assert.equal(items[0].untitled, undefined);
  assert.equal(items[2].untitled, true);
  assert.equal(calls.length, 2); // 3 tracks: 2 per call, side by side
  assert.ok(calls[0].includes('--no-playlist') && calls[0].includes('-j'));
  assert.equal(progress.at(-1), '3/3');
});

test('fillNames does nothing for lists that already have their names', async () => {
  const d = new Downloader(() => {});
  d.base = async () => { throw new Error('must not be called'); };
  const items = [toItem({ id: 'abcdefghijk', title: 'A YouTube video', ie_key: 'Youtube' })];
  assert.equal(await d.fillNames(items), items);
});
