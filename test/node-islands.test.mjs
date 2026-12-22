import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { applyEvent, createState } from '../lib/state.mjs';
import { buildWorld, countries } from '../lib/world.mjs';
import { schedule } from '../parity/demo-schedule.mjs';
import { sanitizeEvent } from '../lib/mapping.mjs';

const lib = new URL('../lib/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export function resolve(s, c, next) { return next(s.startsWith('/lib/') ? ${JSON.stringify(lib)} + s.slice(5) : s, c); }`));
const N = await import('../public/node.js');
const art = await import('../public/node-art.js');
const ts = 1_700_000_000_000;
const event = (state, aid, type, extra = {}) => applyEvent(state, { sid: 's', ts, aid, type, ...extra });
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test('island choice is stable per session, overrides survive global policy', () => {
  const ids = Array.from({ length: 100 }, (_, i) => 's' + i);
  const styles = ids.map(s => N.islandStyle(s, 'mixed'));
  assert.equal(new Set(styles).size, 2);
  assert.deepEqual(ids.reverse().map(s => N.islandStyle(s, 'mixed')).reverse(), styles);
  for (const style of ['city', 'node']) {
    assert.equal(N.islandStyle('s', 'mixed', style), style);
    assert.equal(N.islandStyle('s', style, style === 'city' ? 'node' : 'city'), style);
  }
});

test('0..64 independent packages and branches, no overlaps, stable sockets, only extras share +N', () => {
  const state = createState(), b = N.newBoard(), positions = new Map();
  event(state, 'main', 'prompt');
  for (let n = 0; n <= 70; n++) {
    if (n) event(state, 'a' + n, 'agent_start', { ts: ts + n });
    N.populate(b, state.sessions.s, ts + 100);
    assert.equal(b.chips.size, Math.min(64, n) + 1);
    assert.equal(b.more.length, Math.max(0, n - 64));
    const boxes = [...N.blocks, ...(b.more.length ? [b.overflow] : [])];
    const paths = new Set();
    for (const [id, chip] of b.chips) {
      const r = chip.box, p = N.centre(r);
      if (positions.has(id)) assert.deepEqual(p, positions.get(id));
      positions.set(id, p);
      assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 1000 && r.y + r.h < b.height);
      assert.ok(!boxes.some(o => overlap(o, r)), n + '/' + id);
      boxes.push(r);
      paths.add(JSON.stringify(N.toStation(r, N.blocks[0])));
    }
    assert.equal(paths.size, b.chips.size);
  }
  event(state, 'a3', 'agent_stop');
  N.populate(b, state.sessions.s, ts + 200);
  assert.equal(b.more.length, 5);
  assert.ok(b.chips.has('a65'));
  for (const [id, c] of b.chips) if (positions.has(id)) assert.deepEqual(N.centre(c.box), positions.get(id));
  const w = buildWorld(Array.from({ length: 12 }, (_, i) => ({ sid: String(i), repos: [], quarters: [] })), { build: c => N.parcel(b, c.sid) });
  w.countries.forEach((c, i) => assert.ok(![w.dc, ...w.countries.slice(0, i)].some(other => overlap(c, other))));
});

test('finished tasks cannot evict a live rack at the 120-agent retention cap', () => {
  const state = createState();
  event(state, 'main', 'prompt');
  for (let i = 0; i < 64; i++) event(state, 'live' + i, 'agent_start');
  for (let i = 0; i < 90; i++) {
    event(state, 'job' + i, 'agent_start', { ts: ts + i });
    event(state, 'job' + i, 'agent_stop', { ts: ts + i });
  }
  const b = N.newBoard();
  N.populate(b, state.sessions.s, ts + 1000);
  assert.equal(Object.keys(state.sessions.s.agents).length, 121);
  for (let i = 0; i < 64; i++) assert.ok(b.chips.has('live' + i));
});

test('nested spawn is tied to its tool caller, then reports, powers down and releases only its socket', () => {
  const state = createState(), b = N.newBoard();
  event(state, 'main', 'prompt');
  event(state, 'p', 'agent_start');
  event(state, 'p', 'tool_start', { tool: 'Agent', station: 'summon', toolUseId: 'tool1', spawnLabel: 'audit' });
  event(state, 'q', 'agent_start', { parentToolUseId: 'tool1' });
  N.populate(b, state.sessions.s, ts);
  assert.equal(b.chips.get('q').parent, 'p');
  const pos = N.centre(b.chips.get('p').box);
  event(state, 'q', 'agent_stop');
  event(state, 'other', 'agent_start');
  N.populate(b, state.sessions.s, ts + 2000);
  assert.equal(b.chips.get('q').end, ts + 2000);
  assert.notEqual(b.chips.get('q').slot, b.chips.get('other').slot);
  N.populate(b, state.sessions.s, ts + 3500);
  assert.ok(!b.chips.has('q'));
  assert.deepEqual(N.centre(b.chips.get('p').box), pos);
});

test('idle boards and fibres are still, reduced motion freezes working lights', () => {
  const state = createState(), b = N.newBoard();
  event(state, 'main', 'stop');
  N.populate(b, state.sessions.s, ts);
  const link = { from: { x: 1, y: 1 }, ctrl: { x: 60, y: 0 }, to: { x: 100, y: 70 } };
  function paint(time, working, still) {
    const calls = [], ctx = new Proxy({}, { get: (_, k) => (...args) => { calls.push([k, ...args]); return ctx; } });
    art.drawNode(ctx, b, ts + time, a => a.station, still, false);
    art.fibre(ctx, link, '#ffffff', time / 1000, 1, working, [], still);
    return calls;
  }
  assert.deepEqual(paint(20, 0, false), paint(700, 0, false));
  event(state, 'main', 'prompt');
  assert.notDeepEqual(paint(20, 1, false), paint(700, 1, false));
  assert.deepEqual(paint(20, 1, true), paint(700, 1, true));
});

test('world and swarm demos put 3 and 50 working sub-agents on nodes alongside a city', () => {
  for (const scenario of ['world', 'swarm']) {
    const state = createState();
    for (const [off, events] of schedule(scenario, 1, ts)) {
      if (off > 7000) break;
      for (const ev of events) applyEvent(state, sanitizeEvent(ev));
    }
    const list = countries(state, ts + 7000);
    assert.ok(list.some(c => N.islandStyle(c.sid, 'mixed') === 'city'));
    const sizes = list.filter(c => N.islandStyle(c.sid, 'mixed') === 'node').map(c =>
      Object.values(state.sessions[c.sid].agents).filter(a => a.kind !== 'head' && a.status === 'working').length);
    assert.ok(sizes.includes(3) && sizes.includes(50));
  }
});
