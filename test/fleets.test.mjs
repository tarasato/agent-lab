// What happens between the villages of the wild islanders: trade, what they learn from it, war and peace.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AIRFIELD, COLS, createSandbox, PORT, ROWS, STEP, TILE } from '../public/sandbox.js';

function dice(seed) { let s = seed; return () => { s = (s + 0x9e3779b9) | 0; let h = Math.imul(s ^ s >>> 15, 0x2c1b3c6d); h = Math.imul(h ^ h >>> 12, 0x297a2d39); return ((h ^ h >>> 15) >>> 0) / 2 ** 32; }; }
const session = (x, y) => Math.abs(x - COLS * TILE / 2) < 400 && Math.abs(y - ROWS * TILE / 2) < 300;
function begin(seed) { const w = createSandbox(dice(seed)); w.cover(session); return w; }
/** Goes on for some minutes, and counts what is seen on the way. */
function run(w, minutes, look = () => {}) {
  const seen = {}, old = new WeakSet();
  for (let i = 0; i < minutes * 60 / STEP; i++) { w.step(STEP); for (const e of w.effects) if (!old.has(e)) { old.add(e); seen[e.kind] = (seen[e.kind] || 0) + 1; } look(); }
  return seen;
}

test('they build harbours, trade, and learn to build better ships and then aeroplanes', () => {
  const w = begin(1), stages = new Set(); let flown = false;
  const early = run(w, 15, () => { for (const c of w.fleets.crafts) stages.add(c.stage); });
  assert.ok(w.tile.includes(PORT)); assert.ok(early.deal >= 5, `${early.deal} deals`);
  assert.ok(stages.has(0) && stages.has(1) && !stages.has(3), [...stages].join());
  const late = run(w, 60, () => { for (const c of w.fleets.crafts) { stages.add(c.stage); if (c.kind === 'plane') flown = true; else assert.ok(!session(c.x, c.y), 'no boat sails through the island of a session'); } });
  assert.ok(late.deal > early.deal && late.learn >= 4); assert.ok(flown && stages.has(2) && w.tile.includes(AIRFIELD));
  assert.ok(w.people.length > 100, 'and no war empties the sea');
  assert.ok(w.save(0).length < 200_000, 'small enough for the server');
});

test('a war the viewer starts is fought, and ends at once when the viewer makes peace', () => {
  const w = begin(2); run(w, 15);
  const t = w.tribes[0], h = w.mid(t.home); for (const o of w.tribes) o.wood += 60;
  assert.equal(w.use('war', 1, 1), false, 'only a village can go to war');
  assert.ok(w.use('war', h.x, h.y)); const [foe] = w.fleets.enemies(t.id); assert.ok(foe && w.fleets.atWar(foe, t.id));
  const seen = run(w, 2); assert.ok(seen.shot >= 3, JSON.stringify(seen));
  w.fleets.incite(t.id); assert.ok(w.fleets.enemies(t.id).length);
  const at = w.mid(t.home); assert.ok(w.use('peace', at.x, at.y)); assert.deepEqual(w.fleets.enemies(t.id), []);
  run(w, 0.1); assert.ok(!w.fleets.crafts.some((c) => c.tribe === t.id && c.war && c.leg !== 'back'), 'the ships go home');
});

test('a war ends by itself, and most villages are still there', () => {
  const w = begin(3); run(w, 15); const n = w.tribes.length, id = w.tribes[0].id; w.fleets.incite(id);
  const foe = w.fleets.enemies(id)[0]; run(w, 3.2);
  assert.ok(!w.fleets.atWar(id, foe)); assert.ok(w.tribes.length >= n - 1);
});

test('ships under way are kept, and a world from before there were ships goes on', () => {
  const closed = session, a = createSandbox(), b = createSandbox(); a.cover(closed); b.cover(closed); run(a, 14);
  a.fleets.incite(a.tribes[0].id); for (let i = 0; i < 4000 && !a.fleets.crafts.length; i++) a.step(STEP);
  assert.ok(a.fleets.crafts.length); b.load(a.save(0), 0); assert.equal(b.save(0), a.save(0));
  run(a, 6); run(b, 6); assert.equal(b.save(0), a.save(0), 'two devices see the same ships and wars');
  const old = JSON.parse(a.save(0)); delete old.fleets; for (const t of old.tribes) { delete t.gold; delete t.know; delete t.stage; } for (const [, c] of old.census) { delete c.port; delete c.airfield; }
  const c = createSandbox(); c.cover(closed); c.load(JSON.stringify(old), 0);
  assert.equal(c.people.length, a.people.length); assert.ok(run(c, 8).deal > 0); assert.ok(c.tribes.every((t) => Number.isFinite(t.gold) && Number.isFinite(t.know)));
});
