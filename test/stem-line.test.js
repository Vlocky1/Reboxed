import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StemLine } from '../src/main/stem-line.js';

/** An engine that notes what it is told; the test says when things happen. */
function line() {
  const log = [];
  const l = new StemLine({ start: (j) => log.push(`start ${j.id}`), hold: (j) => log.push(`hold ${j.id}`), go: (j) => log.push(`go ${j.id}`) });
  const job = (id, how = {}) => ({ id, canHold: true, ...how });
  return { l, log, job, take: () => log.splice(0) };
}

test('one job at a time, in the order asked; two calls at once start one job', () => {
  const { l, job, take } = line();
  l.add(job('a')); l.pump(); l.pump(); l.add(job('b')); l.add(job('c'));
  assert.deepEqual(take(), ['start a']);
  assert.equal(l.size, 3);
  l.out(l.current);
  assert.deepEqual(take(), ['start b']);
  l.out(l.find('c')); // removed while it waits
  assert.deepEqual(take(), []);
  l.out(l.current);
  assert.equal(l.size, 0);
});

test('a deck, then what was asked by hand, then the background', () => {
  const { l, job, take } = line();
  l.add(job('running', { urgent: true }));
  l.add(job('all 1', { background: true })); l.add(job('all 2', { background: true }));
  l.add(job('hand 1')); l.add(job('hand 2'));
  l.add(job('deck 1', { urgent: true })); l.add(job('deck 2', { urgent: true }));
  assert.deepEqual(l.queue.map((j) => j.id), ['deck 2', 'deck 1', 'hand 1', 'hand 2', 'all 1', 'all 2']);
  assert.deepEqual(take(), ['start running'], 'a deck does not push another deck aside');
});

test('a deck asks: the job at work stands aside, then goes on where it was', () => {
  const { l, job, take } = line();
  const all = job('all', { background: true });
  l.add(all);
  l.add(job('deck', { urgent: true }));
  assert.deepEqual(take(), ['start all'], 'not before the engine has the job');
  l.sent(all);
  l.pump(); l.pump();
  assert.deepEqual(take(), ['hold all'], 'asked once');
  l.held(all);
  assert.deepEqual(take(), ['start deck']);
  l.add(job('hand'));
  l.out(l.current);
  assert.deepEqual(take(), ['start hand'], 'what was asked by hand goes before the background');
  l.out(l.current);
  assert.deepEqual(take(), ['go all']);
  assert.equal(l.current, all);
  l.out(all);
  assert.equal(l.size, 0);
});

test('the job at work ends before it stood aside: the deck goes next', () => {
  const { l, job, take } = line();
  const all = job('all', { background: true });
  l.add(all); l.sent(all); l.add(job('deck', { urgent: true }));
  assert.deepEqual(take(), ['start all', 'hold all']);
  l.out(all);
  l.held(all); // said too late
  assert.deepEqual(take(), ['start deck']);
  assert.equal(l.aside, null);
});

test('a job aside can end there (its files were being written)', () => {
  const { l, job, take } = line();
  const all = job('all', { background: true });
  l.add(all); l.sent(all); l.add(job('deck', { urgent: true })); l.held(all);
  take();
  l.out(all);
  assert.equal(l.aside, null);
  l.out(l.current);
  assert.deepEqual(take(), []);
});

test('one job aside at most: the next deck waits for the one at work', () => {
  const { l, job, take } = line();
  const all = job('all', { background: true }); const hand = job('hand');
  l.add(all); l.sent(all); l.add(hand);
  assert.deepEqual(take(), ['start all', 'hold all']);
  l.held(all); l.sent(hand); l.add(job('deck', { urgent: true }));
  assert.deepEqual(take(), ['start hand']);
  l.out(hand);
  assert.deepEqual(take(), ['start deck']);
});

test('hush: the background waits, the rest goes on', () => {
  const { l, job, take } = line();
  const all = job('all 1', { background: true });
  l.add(all); l.sent(all); l.add(job('all 2', { background: true }));
  l.hush(true); l.held(all);
  assert.deepEqual(take(), ['start all 1', 'hold all 1']);
  l.add(job('hand'));
  assert.deepEqual(take(), ['start hand']);
  l.out(l.current);
  assert.deepEqual(take(), [], 'nothing of the background while it is hushed');
  l.hush(false);
  assert.deepEqual(take(), ['go all 1']);
  // hushed then not, before the job had time to stand aside
  l.hush(true); l.hush(false); l.held(all);
  assert.deepEqual(take(), ['hold all 1', 'go all 1']);
});

test('a job whose process died goes back in front of its kind', () => {
  const { l, job, take } = line();
  l.add(job('deck', { urgent: true })); l.add(job('all 1', { background: true })); l.add(job('all 2', { background: true }));
  l.add(job('all 0', { background: true }), { first: true });
  assert.deepEqual(l.queue.map((j) => j.id), ['all 0', 'all 1', 'all 2']);
  take();
});
