// The island to try things on: its buttons tell the page what a real session would.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

const lib = new URL('../lib/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export function resolve(s, c, next) { return next(s.startsWith('/lib/') ? ${JSON.stringify(lib)} + s.slice(5) : s, c); }`));
const { TEST_SID, acts, testSession } = await import('../public/test-island.js');
const { limitOf } = await import('../public/limit.js');
const { soundEvents } = await import('../public/sounds.js');
const { applyEvent, createState } = await import('../lib/state.mjs');

function island() {
  let at = 1_800_000_000_000; const state = createState(), sounds = soundEvents(), heard = [], timers = [];
  sounds.reset(at - 1, {});
  const it = testSession(evs => { for (const ev of evs) { const kind = sounds.event(ev, state.sessions[ev.sid]); if (kind) heard.push(kind); applyEvent(state, ev); } }, () => at, (act, ms) => timers.push([at + ms, act]));
  const run = ms => { const end = at + ms; for (;;) { timers.sort((a, b) => a[0] - b[0]); if (!timers.length || timers[0][0] > end) break; const [when, act] = timers.shift(); at = when; act(); } at = end; };
  const s = () => state.sessions[TEST_SID], take = () => heard.splice(0);
  return { it, run, s, take, state, sounds, limit: () => limitOf(s(), state.sessions, at)?.of ?? null, now: () => at };
}

test('it comes, works, and goes without a trace', () => {
  const { it, run, s, take, state } = island();
  it.press('work'); assert.equal(s(), undefined, 'not before it is there');
  it.show(); run(1000);
  assert.equal(s().hasActivity, true); assert.equal(s().agents.main.status, 'idle'); take();
  it.press('work'); assert.equal(it.on('work'), true); run(17000);
  assert.ok(Object.keys(s().agents.main.tools).length >= 6); assert.equal(s().agents.main.status, 'working');
  it.press('spawn'); it.press('spawn'); run(3000);
  assert.deepEqual(take(), ['spawn', 'spawn']); assert.equal(Object.values(s().agents).filter(a => a.id !== 'main' && a.status === 'working').length, 2);
  it.press('done'); assert.deepEqual(take(), ['sub', 'sub', 'main']);
  it.press('broken'); assert.deepEqual(take(), ['failed']);
  it.press('ask'); assert.equal(s().agents.main.status, 'waiting'); it.press('ask'); assert.equal(s().agents.main.status, 'idle');
  for (const a of acts) it.press(a);
  it.hide(); run(60000); assert.deepEqual(state.sessions, {});
});

test('a limit is reached in steps and sounds every time; the work stops there', () => {
  const { it, run, s, take, limit } = island();
  it.show(); run(1000); it.press('work'); it.press('spawn'); run(1000); take();
  it.press('five'); assert.equal(limit(), null); run(3000);
  assert.equal(limit(), 'five'); assert.ok(take().includes('quota')); assert.equal(s().agents.main.status, 'idle'); assert.equal(it.on('work'), false);
  it.press('seven'); run(3000); assert.equal(limit(), 'seven'); assert.ok(take().includes('week'));
  it.press('seven'); assert.equal(limit(), 'five'); it.press('five'); assert.equal(limit(), null); assert.equal(it.on('five'), false);
  it.press('five'); run(3000); assert.ok(take().includes('quota'), 'and once more');
});

test('a real session with a window of its own does not get in the way', () => {
  const { it, run, take, sounds, now } = island();
  const real = () => sounds.event({ sid: 'r', aid: 'main', type: 'statusline', ts: now(), sl: { five: { pct: 40, resets: now() / 1000 + 90000 | 0 } } });
  it.show(); run(1000); real(); it.press('five'); run(800); real(); run(3000);
  assert.ok(take().includes('quota'));
});

test('a job and a workflow run until they are stopped, or a limit stops them', () => {
  const { it, run, s } = island(), jobs = () => (s().background || []).filter(j => j.endedAt === null).length, flow = () => Object.values(s().agents).filter(a => a.batch && a.status !== 'done').length;
  it.show(); run(1000);
  it.press('job'); it.press('flow'); assert.deepEqual([jobs(), flow()], [1, 3]); assert.ok(it.on('job') && it.on('flow'));
  it.press('flow'); assert.deepEqual([jobs(), flow()], [1, 0]); it.press('flow'); it.press('five'); run(3000);
  assert.deepEqual([jobs(), flow(), it.on('job'), it.on('flow')], [0, 0, false, false]);
});
