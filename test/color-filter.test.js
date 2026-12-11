import test from 'node:test';
import assert from 'node:assert/strict';
import { colorFilter } from '../src/renderer/audio/engine.js';

test('COLOR filter: off in the middle, never silent at the ends, even steps along the travel', () => {
  assert.deepEqual(colorFilter(0), { lpf: 22000, hpf: 10, q: 0.7 });
  const right = colorFilter(1); const left = colorFilter(-1);
  assert.ok(right.hpf > 4000 && right.hpf <= 5000, `hpf ${right.hpf}`);
  assert.ok(left.lpf >= 110 && left.lpf < 140, `lpf ${left.lpf}`);
  assert.ok(right.q <= 2.2);
  // just past the dead zone the filter barely acts: no sudden change
  assert.ok(colorFilter(0.06).hpf < 25 && colorFilter(-0.06).lpf > 17000);
  // each tenth of the travel moves the cutoff by about the same number of octaves
  const oct = [];
  for (let v = 0.2; v <= 1.0001; v += 0.1) oct.push(Math.log2(colorFilter(v).hpf / colorFilter(v - 0.1).hpf));
  assert.ok(Math.max(...oct) - Math.min(...oct) < 0.05, oct.join());
});
