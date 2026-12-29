// The same map on every device: what is chosen and what happens to the wild islanders passes through the server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createShared, SILENT, SOON, TELL } from '../public/shared.js';
import { COLS, createSandbox, ROWS, STEP, TILE } from '../public/sandbox.js';

/** Pages that look at one server, which does what /api/map does. */
function lab({ edit = () => true, old = false } = {}) {
  const pages = [], kept = { choices: null, world: null };
  const open = (by, own = null) => {
    const got = { choices: [], worlds: [], acts: [] };
    const page = createShared({ by, choices: () => own, onChoices: (c) => got.choices.push(c), onWorld: (w) => got.worlds.push(w), onAct: (a) => got.acts.push(a) }, async (url, init) => {
      assert.equal(url, '/api/map');
      if (old) return { ok: false, status: 404 };
      if (!init) return { ok: true, json: async () => ({ edit: edit(by), ...structuredClone(kept) }) };
      if (!edit(by)) return { ok: false, status: 403 };
      const m = JSON.parse(init.body); for (const k of ['choices', 'world']) if (m[k] !== undefined) kept[k] = m[k];
      for (const p of pages) p.page.hear(m, lab.now);
      return { ok: true };
    });
    const p = { page, got, by }; pages.push(p); return p;
  };
  return { open, kept, pages };
}
lab.now = 0;
const settle = () => new Promise((r) => setTimeout(r));

test('what one page chooses the others get, and a new server takes what the first page has', async () => {
  const l = lab(), a = l.open('a', { map: 1 }), b = l.open('b', { map: 2 });
  await a.page.start(); await settle(); assert.deepEqual(l.kept.choices, { map: 1 });
  await b.page.start(); assert.deepEqual(b.got.choices, [{ map: 1 }]);
  b.page.choose({ map: 3 }); await settle();
  assert.deepEqual([a.got.choices, b.got.choices.length, l.kept.choices], [[{ map: 3 }], 1, { map: 3 }]);
});

test('one page tells how the world is, the next one takes over when it is gone, and of two one goes on', async () => {
  const l = lab(), a = l.open('a'), b = l.open('b'); await a.page.start(); await b.page.start();
  const told = { a: [], b: [] };
  const run = (seconds, who) => { for (let i = 0; i < seconds * 10; i++) { lab.now += 100; for (const p of who) if (p.page.due(lab.now)) { told[p.by].push(lab.now); p.page.tell(`${p.by} ${lab.now}`, lab.now); } } };
  run(60, [a, b]);
  const [one, two] = told.a.length > told.b.length ? [a, b] : [b, a];
  assert.ok(told[one.by].length >= 5 && told[two.by].length <= 1, JSON.stringify(told));
  assert.ok(two.got.worlds.length >= 5);
  const before = told[one.by].length; one.page.act({ poke: 3 }); run(1, [a, b]);
  assert.deepEqual([told[one.by].length, two.got.acts], [before + 1, [{ poke: 3, name: `${one.by} 1` }]], 'at once after something was done');
  const n = told[two.by].length; run((SILENT + 5000) / 1000, [two]);
  assert.ok(told[two.by].length > n); assert.ok(SOON < TELL);
});

test('a page that may not change anything only listens, and an older server is left alone', async () => {
  const l = lab({ edit: (by) => by === 'a' }), a = l.open('a'), b = l.open('b'); await a.page.start(); await b.page.start();
  b.page.choose({ map: 9 }); await settle(); assert.equal(l.kept.choices, null);
  assert.equal(b.page.due(1e9), false);
  const o = lab({ old: true }).open('a', { map: 1 }); await o.page.start(); assert.equal(o.page.live, false); assert.equal(o.page.due(1e9), false);
});

test('two worlds that begin with the same text stay the same', () => {
  const closed = (x, y) => Math.abs(x - COLS * TILE / 2) < 400 && Math.abs(y - ROWS * TILE / 2) < 300;
  const a = createSandbox(), b = createSandbox(); a.cover(closed); for (let i = 0; i < 6 * 60 / STEP; i++) a.step(STEP);
  a.use('meteor', a.people[0].x, a.people[0].y); a.step(STEP); a.hold(a.people[1]);
  b.cover(closed); b.load(a.save(0), 0);
  assert.equal(b.save(0), a.save(0));
  for (let i = 0; i < 5 * 60 / STEP; i++) { a.step(STEP); b.step(STEP); }
  assert.equal(b.save(0), a.save(0));
  assert.ok(!a.people.some((p) => p.held), 'nobody is held for ever');
  assert.ok(a.once('p 1')); assert.ok(!a.once('p 1')); b.load(a.save(0), 0); assert.ok(!b.once('p 1'), 'what the world has seen is not done again');
  a.dirty.clear(); a.load(b.save(0), 0); assert.equal(a.dirty.size, 0, 'the same world is not painted again');
});
