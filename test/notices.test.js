import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// notices.js draws in the page: only its pure part is read here
const src = readFileSync(new URL('../src/renderer/ui/notices.js', import.meta.url), 'utf8');
const pure = src.slice(src.indexOf('const KEPT'), src.indexOf('const STORE')) + src.slice(src.indexOf('const STANDING'), src.indexOf('/** What a click')) + src.slice(src.indexOf('export function addNotice'), src.indexOf('const when'));
const { addNotice } = await import(`data:text/javascript,${encodeURIComponent(pure)}`);

test('the bell: one line per subject, the newest on top', () => {
  let l = addNotice([], { key: 'stems', text: 'a', at: 1 });
  l = addNotice(l, { key: 'update', text: 'b', at: 2 });
  l = addNotice(l, { key: 'stems', text: 'c', at: 3 });
  assert.deepEqual(l.map((n) => n.text), ['c', 'b']);
});

test('the bell: what stays true is not said again once read, the end of a job is', () => {
  const read = (l) => l.map((n) => ({ ...n, read: true }));
  const update = read(addNotice([], { key: 'update', text: 'v2', at: 1 }));
  assert.equal(addNotice(update, { key: 'update', text: 'v2', at: 9 }), update);
  assert.equal(addNotice(update, { key: 'update', text: 'v3', at: 9 })[0].read, false);
  const job = read(addNotice([], { key: 'better', text: '3 of 5', at: 1 }));
  assert.equal(addNotice(job, { key: 'better', text: '3 of 5', at: 9 })[0].read, false);
});

test('the bell keeps 30 lines', () => {
  let l = [];
  for (let i = 0; i < 50; i++) l = addNotice(l, { key: `k${i}`, text: 'x', at: i });
  assert.equal(l.length, 30);
});
