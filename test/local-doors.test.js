// The local doors (AI agent RPC, live link for Relighted) answer this computer only, and yt-dlp never
// takes a link for one of its options.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RpcServer, localHost, sameSecret } from '../src/main/rpc.js';
import { LiveServer } from '../src/main/live.js';
import { downloadArgs, ytTarget } from '../src/main/downloader.js';

const ask = (port, { method = 'GET', path = '/hello', headers = {}, body = null } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
    let text = ''; res.setEncoding('utf8');
    res.on('data', (d) => { text += d; });
    res.on('end', () => resolve({ status: res.statusCode, text }));
  });
  req.on('error', reject);
  if (body) req.write(body);
  req.end();
});

test('Host header: this computer only, on our port', () => {
  assert.equal(localHost('127.0.0.1:47850', 47850), true);
  assert.equal(localHost('localhost:47850', 47850), true);
  assert.equal(localHost('LOCALHOST', 47850), true);
  assert.equal(localHost(undefined, 47850), true); // not a browser
  assert.equal(localHost('evil.example:47850', 47850), false); // DNS rebinding
  assert.equal(localHost('127.0.0.1.evil.example:47850', 47850), false);
  assert.equal(localHost('127.0.0.1:80', 47850), false);
  assert.equal(localHost('', 47850), false);
});

test('secrets compared whole', () => {
  assert.equal(sameSecret('abc123', 'abc123'), true);
  assert.equal(sameSecret('abc12', 'abc123'), false);
  assert.equal(sameSecret('abc124', 'abc123'), false);
  assert.equal(sameSecret(undefined, 'abc123'), false);
  assert.equal(sameSecret('', ''), false);
});

test('agent door: a rebound site name, a page or a wrong token get nothing', async () => {
  const rpc = new RpcServer({ file: join(tmpdir(), `rb-rpc-test-${process.pid}.json`), call: async (m, p) => ({ m, p }) });
  const port = await rpc.start(Array.from({ length: 10 }, (_, i) => 47970 + i));
  try {
    const call = (headers) => ask(port, { method: 'POST', path: '/rpc', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ method: 'get_state', params: { a: 1 } }) });
    assert.equal((await call({ Host: `evil.example:${port}`, 'x-reboxed-token': rpc.token })).status, 403);
    assert.equal((await call({ Origin: 'https://evil.example', 'x-reboxed-token': rpc.token })).status, 403);
    assert.equal((await call({ 'x-reboxed-token': `${rpc.token.slice(0, -1)}${rpc.token.endsWith('0') ? 1 : 0}` })).status, 401);
    const ok = await call({ 'x-reboxed-token': rpc.token });
    assert.equal(ok.status, 200);
    assert.deepEqual(JSON.parse(ok.text), { result: { m: 'get_state', p: { a: 1 } } });
  } finally { rpc.stop(); }
});

test('live link: refused to a rebound site name, open to this computer', async () => {
  const live = new LiveServer({ version: 'test', onClients: () => {} });
  const port = await live.start(Array.from({ length: 10 }, (_, i) => 47980 + i));
  try {
    assert.equal((await ask(port, { headers: { Host: `evil.example:${port}` } })).status, 403);
    const hello = await ask(port);
    assert.equal(hello.status, 200);
    assert.equal(JSON.parse(hello.text).app, 'Reboxed');
  } finally { live.stop(); }
});

test('yt-dlp: the link comes last, after "--", and never reads as an option', () => {
  const args = downloadArgs('https://www.youtube.com/watch?v=abcdefghijk', 'mp3', 'C:\\out\\%(title)s.%(ext)s', ['--force-ipv4']);
  assert.deepEqual(args.slice(-2), ['--', 'https://www.youtube.com/watch?v=abcdefghijk']);
  assert.equal(args.indexOf('--'), args.length - 2);
  const real = downloadArgs('https://www.youtube.com/watch?v=abcdefghijk', 'mp3', 'x', [], { real: true });
  assert.match(real[real.indexOf('-f') + 1], /^download\/bestaudio\[ext=m4a\]/, 'real size: the file of the site');
  assert.match(real[real.indexOf('--audio-format') + 1], /^wav>mp3.*\/best$/, 'kept as it is, unless nothing else reads it');
  assert.ok(args.includes('320K') && args[args.indexOf('--audio-format') + 1] === 'mp3', 'off: converted');
  assert.throws(() => downloadArgs('--exec=calc.exe', 'mp3', 'x'), /Not a YouTube or SoundCloud link/);
  assert.equal(ytTarget(' ytsearch20:artist - title '), 'ytsearch20:artist - title');
  assert.equal(ytTarget('scsearch5:-dash first'), 'scsearch5:-dash first');
  for (const bad of ['-U', '--batch-file=x', 'file:///C:/x', 'C:\\x.txt', '', null]) assert.throws(() => ytTarget(bad));
});
