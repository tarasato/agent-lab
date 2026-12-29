// The wild islanders: they live on their own, the viewer can disturb them, and the island of a session takes their place.
import test from 'node:test';
import assert from 'node:assert/strict';
import { COLS, createSandbox, FIELD, HOUSE, ROWS, TILE } from '../public/sandbox.js';

function dice(seed) { let s = seed; return () => { s = (s + 0x9e3779b9) | 0; let h = Math.imul(s ^ s >>> 15, 0x2c1b3c6d); h = Math.imul(h ^ h >>> 12, 0x297a2d39); return ((h ^ h >>> 15) >>> 0) / 2 ** 32; }; }
const mid = { x: COLS * TILE / 2, y: ROWS * TILE / 2 };
const session = (x, y) => Math.abs(x - mid.x) < 400 && Math.abs(y - mid.y) < 300;
function begin(seed = 1) { const w = createSandbox(dice(seed)); w.cover(session); return w; }
const total = (w, key) => w.tribes.reduce((n, t) => n + w.count(t.id)[key], 0);
const run = (w, minutes) => { for (let i = 0; i < minutes * 60; i++) w.step(1); };

test('they farm, build, have children and make their islands bigger, a little at a time', () => {
  const w = begin(), land = total(w, 'land');
  assert.equal(w.tribes.length, 4); assert.equal(w.people.length, 16);
  run(w, 5); const soon = total(w, 'land'); run(w, 25);
  assert.ok(w.people.length > 40 && total(w, 'houses') > 12 && total(w, 'fields') > 20, `${w.people.length} people`);
  assert.ok(soon > land && soon < land * 2.5 && total(w, 'land') > soon * 1.5, `${land} → ${soon} → ${total(w, 'land')}`);
  const before = total(w, 'land'); run(w, 30);
  assert.ok(total(w, 'land') > before, 'and they do not stop');
});

test('nobody is where a session is, and an island that comes over them drives them away', () => {
  const w = begin(2); run(w, 5);
  const free = () => { for (let i = 0; i < w.tile.length; i++) if (w.tile[i]) { const { x, y } = w.mid(i); assert.ok(!session(x, y)); } };
  free();
  const t = w.tribes[0], h = w.mid(t.home), over = (x, y) => session(x, y) || (Math.abs(x - h.x) < 260 && Math.abs(y - h.y) < 260), n = w.people.filter((p) => p.tribe === t.id).length;
  w.cover(over);
  assert.ok(!w.tile[w.at(h.x, h.y)]);
  run(w, 4);
  for (let i = 0; i < w.tile.length; i++) if (w.tile[i]) { const { x, y } = w.mid(i); assert.ok(!over(x, y)); }
  assert.ok(w.people.filter((p) => p.tribe === t.id).length >= n - 1, 'they rowed away');
  assert.ok(w.count(t.id).land > 0, 'and settled again');
});

test('the viewer disturbs them: fire, a hole, food, new land, and nothing where a session is', () => {
  const w = begin(3); run(w, 12);
  assert.equal(w.use('bolt', mid.x, mid.y), false);
  const find = (kind) => w.mid(w.tile.indexOf(kind)), house = find(HOUSE), field = find(FIELD);
  assert.ok(w.use('bolt', house.x, house.y)); assert.ok(w.fire.size > 0);
  w.use('rain', house.x, house.y); w.step(3); assert.equal(w.fire.size, 0, 'the rain puts it out');
  assert.equal(w.tile[w.at(house.x, house.y)], HOUSE);
  w.use('meteor', field.x, field.y); w.step(2); assert.equal(w.tile[w.at(field.x, field.y)], 0);
  const t = w.tribes[0], h = w.mid(t.home), food = t.food; w.use('food', h.x, h.y); assert.equal(t.food, food + 25);
  const p = w.people[0]; w.hold(p); w.step(5); p.x = h.x; p.y = h.y; w.release(p); assert.equal(p.tribe, w.owner[t.home]);
});

test('it goes on where it was left, and begins anew when what was kept is broken', () => {
  const w = begin(4); run(w, 6);
  const text = w.save(1000), v = createSandbox(dice(5));
  assert.equal(v.load(text, 61000), 60); v.cover(session);
  assert.deepEqual([v.people.length, total(v, 'land'), v.tribes.map((t) => t.name)], [w.people.length, total(w, 'land'), w.tribes.map((t) => t.name)]);
  for (const bad of [null, '{', '{"v":1}', text.replace('"tile":"', '"tile":"9x9.')]) { const b = createSandbox(dice(6)); assert.equal(b.load(bad, 0), 0); b.cover(session); assert.equal(b.tribes.length, 4); }
});
