// When a background job started and when it was over, by the clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

const LIB = new URL('../lib/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) { return s.startsWith('/lib/') ? next(${JSON.stringify(LIB)} + s.slice(5), c) : next(s, c); }`));
const { clock } = await import('../public/runs.js');

test('clock: since when a job runs, from when to when it ran, with seconds inside one minute', () => {
  const at = (h, m, s) => new Date(2026, 0, 2, h, m, s).getTime(), job = (a, b) => ({ id: 'x', at: a, endedAt: b });
  assert.equal(clock(job(at(15, 4, 9), null)).trim(), '15:04 →');
  assert.equal(clock(job(at(15, 4, 9), at(15, 19, 0))), '15:04 → 15:19');
  assert.equal(clock(job(at(15, 4, 9), at(15, 4, 31))), '15:04:09 → 15:04:31');
});
