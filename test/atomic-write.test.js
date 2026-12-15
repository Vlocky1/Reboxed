// Writes of the same analysis file at once: none fails, the last one stays, no temporary file is left.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryStore } from '../src/main/library-store.js';

test('same file written many times at once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rb-atomic-'));
  try {
    const store = new LibraryStore(dir);
    await Promise.all(Array.from({ length: 25 }, (_, i) => store.putAnalysis('one', { i })));
    assert.equal(JSON.parse(readFileSync(join(dir, 'analysis', 'one.json'), 'utf8')).i, 24);
    assert.deepEqual(readdirSync(join(dir, 'analysis')), ['one.json']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
