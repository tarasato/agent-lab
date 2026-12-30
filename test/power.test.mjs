// What goes out at a used up limit, what comes back, and boards that change their size slowly.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

const lib = new URL('../lib/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export function resolve(s, c, next) { return next(s.startsWith('/lib/') ? ${JSON.stringify(lib)} + s.slice(5) : s, c); }`));
const { powerWatch } = await import('../public/power.js');
const { BOOT, DOWN, bootUp, goesOut } = await import('../public/power-sounds.js');
const { GLIDE_MS, eased, linesBetween, sizeAt } = await import('../public/glide.js');
const { powerless } = await import('../public/node-art.js');

const agent = (id, status, more) => ({ id, kind: id === 'main' ? 'head' : 'sub', status, ...more });
const session = (id, agents, background = [], sl = { five: { pct: 40 } }) => ({ id, sl, background, agents: Object.fromEntries(agents.map(a => [a.id, a])) });
const limit = { of: 'five', resets: 9 };
function watch() { const w = powerWatch(); let at = 1000; return { w, step: (list, full) => w.step(list, () => full ? limit : null, at += 250).map(n => n.what + (n.lifted ? '+' : '')) }; }

test('at a limit each part goes out by itself and the main agent last; then all of it boots', () => {
  const { w, step } = watch(), flow = { batch: 'r', phase: 'p' }, on = 'working';
  const all = session('s', [agent('main', on), agent('a', on), agent('b', on), agent('c', on, flow), agent('d', on, flow)], [{ id: 'j', endedAt: null }]);
  assert.deepEqual(step([all], false), []);
  assert.deepEqual(step([all], true), [], 'they may still work');
  assert.deepEqual(step([session('s', [agent('main', on), agent('b', on), agent('c', on, flow), agent('d', 'done', flow)], [{ id: 'j', endedAt: null }])], true), ['sub'], 'a workflow runs as long as one of its agents does');
  assert.deepEqual(step([session('s', [agent('main', 'idle')], [{ id: 'j', endedAt: 5 }])], true), ['sub', 'run', 'job', 'main']);
  assert.equal(w.of('s').dark, true);
  assert.deepEqual(step([session('s', [agent('main', on)])], true), ['boot'], 'somebody works again');
  assert.deepEqual(step([session('s', [agent('main', 'idle')])], true), ['main']);
  assert.deepEqual(step([session('s', [agent('main', 'idle')])], false), ['boot+']);
});

test('no news: without a limit, at the first look, for a session that begins at its limit, or goes away', () => {
  const { w, step } = watch(), idle = session('s', [agent('main', 'idle')]);
  step([session('s', [agent('main', 'working'), agent('a', 'working')])], false);
  assert.deepEqual(step([idle], false), []);
  w.reset(); assert.deepEqual(step([idle], true), []); assert.equal(w.of('s').at, -Infinity);
  assert.deepEqual(step([], true), []); assert.equal(w.of('s'), undefined);
  assert.deepEqual(step([session('n', [agent('main', 'idle')], [], null)], false), []);
  assert.deepEqual(step([session('n', [agent('main', 'idle')])], true), []);
});

test('the sounds: short ones that differ, a boot as long as the lights, all of them end in silence', () => {
  const rate = 8000, waves = ['sub', 'job', 'run'].map(p => goesOut(p, rate)), boot = bootUp(rate);
  for (const w of [...waves, boot]) { assert.ok(w.every(Number.isFinite)); assert.ok(Math.max(...w) > 0.3); assert.ok(Math.abs(w.at(-1)) < 0.01); }
  assert.equal(new Set(waves.map(w => w.length)).size, 3); assert.ok(waves.every(w => w.length < 2 * rate));
  assert.ok(boot.length / rate * 1000 > BOOT.end); assert.ok(BOOT.block(9) < BOOT.main && DOWN.block(9) < DOWN.main);
  assert.deepEqual([powerless(true, 0), powerless(true, 3000), powerless(false, 0), powerless(false, 3000)], [false, true, true, false]);
});

test('a board and its lines glide to their new size and place', () => {
  assert.deepEqual([0, GLIDE_MS / 2, GLIDE_MS, 9e9].map(eased), [0, 0.5, 1, 1]);
  assert.deepEqual(sizeAt({ base: 452, all: 452 }, { base: 580, all: 780 }, 0.5), { base: 516, all: 616 });
  const a = [{ x: 0, y: 0 }, { x: 10, y: 0 }], b = [{ x: 0, y: 10 }, { x: 20, y: 0 }];
  assert.deepEqual(linesBetween(a, b, 0.5), [{ x: 0, y: 5 }, { x: 15, y: 0 }]);
  assert.equal(linesBetween([a[0]], b, 0.5), b); assert.equal(linesBetween(a, b, 1), b);
});
