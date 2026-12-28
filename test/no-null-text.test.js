// replaceChildren() and append() write "null" on the screen for an empty child, where h() leaves it out:
// no call of the interface may give them one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const ROOT = new URL('../src/renderer/', import.meta.url);

/** The arguments of the call that opens just before `i`. */
function args(s, i) {
  const out = []; let depth = 0; let quote = null; let from = i;
  for (; i < s.length; i++) {
    const c = s[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue; }
    if ('\'"`'.includes(c)) quote = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) { if (!depth) break; depth--; }
    else if (c === ',' && !depth) { out.push(s.slice(from, i)); from = i + 1; }
  }
  return [...out, s.slice(from, i)].map((a) => a.trim());
}

test('nothing writes "null" in place of an empty child', () => {
  const bad = []; let calls = 0;
  for (const f of readdirSync(ROOT, { recursive: true }).map(String).filter((n) => n.endsWith('.js'))) {
    const s = readFileSync(new URL(f.replaceAll('\\', '/'), ROOT), 'utf8');
    for (const m of s.matchAll(/\.(?:append|prepend|replaceChildren|before|after|replaceWith)\(/g)) {
      calls++;
      for (const a of args(s, m.index + m[0].length)) {
        if (!a.startsWith('...') && /:\s*(?:null|undefined|false)$/.test(a)) bad.push(`${f}:${s.slice(0, m.index).split('\n').length}`);
      }
    }
  }
  assert.ok(calls > 100, `${calls} calls read`);
  assert.deepEqual(bad, []);
});
