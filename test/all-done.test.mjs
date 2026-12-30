// The alert "nothing left to do": when all sessions have finished, once, and not because a limit stopped them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CALM, doneWatch } from '../public/all-done.js';

const session = (id, main, more = {}) => ({ id, agents: { main: { status: main }, ...more.agents }, background: more.background, ended: more.ended });
const free = () => false;

test('all is done when nobody works in any session, and that is told once', () => {
  const w = doneWatch(), a = (s, more) => session('a', s, more), b = (s) => session('b', s);
  assert.equal(w.step([a('idle')], free, 0), false); assert.equal(w.step([a('idle')], free, CALM * 3), false, 'it was so when the page opened');
  let now = 100_000; const look = (list, later = 0, limited = free) => w.step(list, limited, now += later);
  assert.equal(look([a('working'), b('working')]), false);
  assert.equal(look([a('idle'), b('working')], CALM * 2), false, 'another session works');
  assert.equal(look([a('idle', { agents: { x: { status: 'working' } } }), b('idle')], CALM * 2), false, 'a sub-agent works');
  assert.equal(look([a('idle', { background: [{ endedAt: null }] }), b('idle')], CALM * 2), false, 'a job runs');
  assert.equal(look([a('waiting'), b('idle')], CALM * 2), false, 'it asks for something');
  assert.equal(look([a('idle'), b('idle')], 100), false); assert.equal(look([a('idle'), b('idle')], CALM - 1), false);
  assert.equal(look([a('working'), b('idle')], 0), false, 'it goes on'); assert.equal(look([a('idle'), b('idle')], 100), false);
  assert.equal(look([a('idle'), b('idle')], CALM), true); assert.equal(look([a('idle'), b('idle')], CALM * 9), false, 'once');
  look([a('working')]); look([session('a', 'working', { ended: true })], 1); assert.equal(look([], CALM), true, 'a session that was closed');
});

test('a used up limit stops the work, that is not done; a new start forgets', () => {
  const w = doneWatch(), one = (s) => [session('a', s)];
  w.step(one('working'), free, 0); w.step(one('idle'), () => true, 1);
  assert.equal(w.step(one('idle'), () => true, 1 + CALM), false); assert.equal(w.step(one('idle'), free, 9 * CALM), false);
  w.step(one('working'), free, 10 * CALM); w.reset(); w.step(one('idle'), free, 11 * CALM);
  assert.equal(w.step(one('idle'), free, 13 * CALM), false);
});
