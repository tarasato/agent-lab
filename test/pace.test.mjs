// How often a picture is drawn: 30 times a second, 60 while the view moves, whatever the screen does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPace, LINGER } from '../public/pace.js';

test('half as often while nothing moves, and never more than 60 times a second', () => {
  for (const hz of [60, 75, 120, 144, 165]) {
    const p = createPace(); let calm = 0, fast = 0;
    for (let i = 0; i < hz * 10; i++) calm += p.due(i * 1000 / hz);
    for (let i = hz * 10; i < hz * 20; i++) { p.stir(i * 1000 / hz); fast += p.due(i * 1000 / hz); }
    assert.ok(Math.abs(calm / 10 - 30) < 2, `${hz} Hz calm ${calm / 10}`); assert.ok(fast / 10 > 54 && fast / 10 < 63, `${hz} Hz fast ${fast / 10}`);
  }
  const p = createPace(); p.stir(0); let n = 0; for (let t = 0; t < LINGER; t += 1000 / 60) n += p.due(t);
  assert.ok(n > 38, 'it stays fast for a moment');
});
