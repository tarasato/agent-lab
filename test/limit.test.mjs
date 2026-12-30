// The barrier tape around a computer node whose quota is used up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

const lib = new URL('../lib/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export function resolve(s, c, next) { return next(s.startsWith('/lib/') ? ${JSON.stringify(lib)} + s.slice(5) : s, c); }`));
const { limitOf, limitLamps, limitLabel, tape } = await import('../public/limit.js');
const { newBoard } = await import('../public/node.js');
const { I18N } = await import('../public/i18n.js');

const now = 1_800_000_000_000, soon = now / 1000 + 3600, later = now / 1000 + 86400;
const session = (five, seven) => ({ sl: { at: now, five, seven } });

test('a limit counts from 100 % to its reset, and the week comes first', () => {
  const of = s => limitOf(s, { s }, now);
  assert.equal(of(session({ pct: 99.4, resets: soon })), null, 'the card still says 99 %');
  assert.deepEqual(of(session({ pct: 100, resets: soon })), { of: 'five', resets: soon });
  assert.deepEqual(of(session({ pct: 100, resets: soon }, { pct: 100, resets: later })), { of: 'seven', resets: later });
  assert.equal(limitOf(session({ pct: 100, resets: soon }), {}, soon * 1000), null, 'over at the reset');
  assert.equal(of({ sl: null }), null); assert.equal(limitOf(null, {}, now), null);
});

test('a session that heard nothing learns it from another one of the same account only', () => {
  const quiet = session({ pct: 80, resets: soon });
  assert.deepEqual(limitOf(quiet, { quiet, a: session({ pct: 100, resets: soon }) }, now), { of: 'five', resets: soon });
  assert.equal(limitOf(quiet, { quiet, a: session({ pct: 100, resets: soon + 700 }) }, now), null);
});

test('the tape lies around the board, closed, and moves', () => {
  for (const H of [452, 580, 900]) {
    const at = [0, 1, 2].map(n => tape(H, n)), all = new Set(at[0].map(d => d[0] + ',' + d[1]));
    assert.ok(at[0].every(([x, y]) => !(x > 110 && x < 890 && y > 34 && y < H - 14)), 'nothing on the board');
    for (const [x, y] of [[500, 20], [500, H - 4], [12, H / 2 & ~3], [984, H / 2 & ~3]]) assert.ok(all.has(x + ',' + y), [H, x, y].join());
    assert.notDeepEqual(at[0], at[1]);
    assert.deepEqual(tape(H, 10), at[0], 'ten steps are a round');
    const share = at[0].filter(d => d[2]).length / at[0].length; assert.ok(share > 0.25 && share < 0.6, String(share));
  }
});

test('the lights blink together, or stay on with reduced motion; the plate tells the time', () => {
  const b = newBoard(), limit = { of: 'seven', resets: soon }, on = (t, still) => limitLamps(b, limit, t, still).map(l => l.x + ',' + l.y);
  assert.deepEqual([on(0), on(450), on(900), on(450, true)].map(l => l.length), [8, 0, 8, 8]);
  const said = []; limitLabel({ measureText: s => ({ width: s.length * 12 }), fillRect() {}, fillText(s) { said.push(s); } }, b, limit, I18N.en.island.limit, now);
  assert.deepEqual(said, ['WEEKLY LIMIT · resets in 1h 00m 00s']);
  const at = rings => { const dots = []; limitLabel({ measureText: () => ({ width: 300 }), fillRect(...r) { dots.push(r.join()); }, fillText() {} }, b, limit, I18N.en.island.limit, now, rings); return dots.join(' '); };
  assert.notEqual(at(true), at(false), 'the plate shows whether the alarm is on');
});
