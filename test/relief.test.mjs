// What the shader is told about the islands: heights and lights.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

const LIB = new URL('../lib/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) { return s.startsWith('/lib/') ? next(${JSON.stringify(LIB)} + s.slice(5), c) : next(s, c); }`));
const { drawTall, greyOf } = await import('../public/relief.js');
const { hourAt } = await import('../public/shader.js');
const N = await import('../public/node.js'), art = await import('../public/node-art.js');
const { createState, applyEvent } = await import('../lib/state.mjs');

test('relief: what is higher is lighter, and painted later', () => {
  assert.equal(greyOf(0), 'rgb(0,0,0)'); assert.equal(greyOf(20), 'rgb(60,60,60)'); assert.equal(greyOf(500), 'rgb(255,255,255)');
  const seen = [], g = { set fillStyle(c) { seen.push(c); }, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {} };
  drawTall(g, [{ x: 0, y: 0, w: 9, h: 9, z: 30 }, { x: 0, y: 0, w: 50, h: 50, z: 10, cut: 4 }]);
  assert.deepEqual(seen, [greyOf(10), greyOf(30)]);
});
test('relief: lamps are for the dark', () => {
  assert.deepEqual(['day', 'sunset', 'night'].map(l => hourAt(l, 0).lamp > 0), [false, true, true]);
});
test('relief: on a computer node the packages stand on the board, and what works gives light', () => {
  const state = createState(), b = N.newBoard(), ts = 1e12, ev = (aid, type, more) => applyEvent(state, { sid: 's', aid, type, ts, cwd: '/x/demo', ...more });
  ev('main', 'session'); N.populate(b, state.sessions.s, ts);
  const tall = art.nodeTall(b), board = tall[0];
  assert.ok(tall.slice(1, 12).every(t => t.z > board.z));
  const lamps = asleep => art.nodeLamps(b, ts, a => a.station, asleep, 'blue'), calm = lamps(false).length;
  ev('main', 'tool_start', { tool: 'Bash', station: 'flask' }); N.populate(b, state.sessions.s, ts);
  assert.equal(lamps(false).length, calm + 1, 'the block where it works');
  for (const aid of ['k1', 'k2']) { ev(aid, 'agent_start'); ev(aid, 'tool_start', { tool: 'Bash', station: 'flask' }); }
  N.populate(b, state.sessions.s, ts);
  assert.equal(lamps(false).length, calm + 3, 'two more chips, and still one light for the block');
  assert.equal(lamps(true).length, calm, 'asleep: only the boards');
});
