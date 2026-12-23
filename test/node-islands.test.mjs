import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { applyEvent, createState } from '../lib/state.mjs';
import { buildCity } from '../lib/city.mjs';
import { boardToWorld, opticalPorts, portHit } from '../lib/board.mjs';
import { buildWorld, countries, dcBoard, dcLinks } from '../lib/world.mjs';
import { schedule } from '../parity/demo-schedule.mjs';
import { sanitizeEvent } from '../lib/mapping.mjs';
import { I18N } from '../public/i18n.js';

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

// Clip the complete segment against both axes, including diagonals and stroke clearance.
function crosses(a, b, r, pad = 0) {
  let lo = 0, hi = 1;
  for (const [k, size] of [['x', 'w'], ['y', 'h']]) {
    const min = r[k] - pad, max = r[k] + r[size] + pad, d = b[k] - a[k];
    if (!d) {
      if (a[k] < min || a[k] > max) return false;
    } else {
      const u = (min - a[k]) / d, v = (max - a[k]) / d;
      lo = Math.max(lo, Math.min(u, v));
      hi = Math.min(hi, Math.max(u, v));
    }
  }
  return lo <= hi;
}

test('each edge fans out in bearing order with distinct cage and connector targets', () => {
  for (const n of [1, 2, 3, 6, 12]) for (const side of ['left', 'right', 'top', 'bottom']) {
    const vertical = side === 'left' || side === 'right';
    const d = side === 'left' || side === 'top' ? -1000 : 1000;
    const offsets = Array.from({ length: n }, (_, i) => (n - 1 - 2 * i) * 40);
    const ports = opticalPorts(1200, 688, offsets.map(t => vertical ? { x: d, y: t } : { x: t, y: d }));
    const axis = vertical ? 'y' : 'x';
    ports.forEach((p, i) => {
      assert.equal(p.side, side);
      assert.equal(vertical ? p.x : p.y, d < 0 ? 0 : vertical ? 1200 : 688);
      if (i) assert.ok(Math.abs(ports[i - 1][axis] - p[axis] - p.pitch) < 1);
      const hit = portHit(p);
      for (const depth of [-15, 0, 68]) {
        const q = { x: p.x + p.normal.x * depth, y: p.y + p.normal.y * depth };
        assert.ok(crosses(q, q, hit));
      }
      assert.ok(ports.slice(0, i).every(other => !overlap(hit, portHit(other))));
    });
  }
});

function intersects(a, b, c, d) {
  if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x) ||
      Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y)) return false;
  const turn = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  return turn(a, b, c) * turn(a, b, d) <= 0 && turn(c, d, a) * turn(c, d, b) <= 0;
}

test('city, node and mixed fibres clear the PCB, other ports, islands and one another', () => {
  const seen = new Set();
  for (const policy of ['city', 'node', 'mixed']) for (const n of [1, 2, 3, 6, 12]) {
    const list = Array.from({ length: n }, (_, i) => ({ sid: 'country-' + i, key: 'k' + i, quarters: [], repos: [] }));
    const node = c => N.islandStyle(c.sid, policy) === 'node';
    const w = buildWorld(list, { build: c => node(c) ? N.parcel(N.newBoard(), c.sid) : buildCity([], { seed: c.key }) });
    const b = dcBoard(w);
    const links = dcLinks(w, b, (i, to) => {
      const c = w.countries[i];
      if (node(c)) return N.nodeOutlet(c, N.socket(c, to));
    });
    assert.equal(links.length, n);
    w.countries.forEach((c, i) => Object.assign(c, { sleeping: !!(i % 2), working: 20 - i }));
    assert.deepEqual(dcBoard(w).L.ports, b.L.ports);
    const prev = [];
    for (const l of links) {
      const p = b.L.ports[l.header], a = l.pts.at(-2);
      const dx = a.x - l.to.x, dy = a.y - l.to.y;
      assert.ok(Math.abs(dx * p.normal.y - dy * p.normal.x) < 1e-6);
      assert.ok(dx * p.normal.x + dy * p.normal.y > 45);
      seen.add(p.side);
      const other = w.countries.filter(c => c.sid !== l.sid);
      const sockets = b.L.headers.filter((_, i) => i !== l.header).map(r => boardToWorld(b, r));
      const segs = l.pts.slice(1).map((q, i) => [l.pts[i], q]);
      for (const [u, v] of segs) {
        const msg = policy + '/' + n + '/' + l.sid;
        assert.ok(!crosses(u, v, b, -0.01), 'board ' + msg);
        assert.ok(!other.some(r => crosses(u, v, r)), 'island ' + msg);
        assert.ok(!sockets.some(r => crosses(u, v, r)), 'port ' + msg);
        assert.ok(!prev.some(([a, b]) => intersects(a, b, u, v)), 'fibre ' + msg);
      }
      prev.push(...segs);
    }
  }
  assert.equal(seen.size, 4);
});

test('all four fibre lanes reach the controller and clear labels, stations, packages and workflow boards at 0..64', () => {
  for (const workflows of [false, true]) {
    const state = createState(), b = N.newBoard();
    event(state, 'main', 'prompt');
    if (workflows) for (let i = 0; i < 8; i++) {
      event(state, 'w' + i, 'agent_start', { batch: i ? 'wide' : 'first', phase: 'phase' + i });
    }
    for (let n = 0; n <= 64; n++) {
      if (n) event(state, 'a' + n, 'agent_start', { ts: ts + n });
      N.populate(b, state.sessions.s, ts + 100);
      assert.equal(b.expansions.length, workflows ? 2 : 0);
      const labels = [];
      art.nodeLabels({ fillText(s, x, y, w) {
        const h = parseFloat(this.font.split(' ')[1]);
        labels.push({ x: x - w / 2, y: y - h / 2, w, h });
      } }, b, I18N.en.island, 'Main agent', 0.35, 1, () => false, ts, false);
      assert.equal(labels.length, N.blocks.length + n + 1);
      const obstacles = [...N.blocks, ...labels, ...[...b.chips.values()].filter(c => c.slot >= 0).map(c => c.box)];
      for (const e of b.expansions) for (const { input } of e.blocks) {
        for (let i = 1; i < input.length; i++) {
          assert.ok(!obstacles.some(r => crosses(input[i - 1], input[i], r, 4)), 'workflow bus ' + n);
        }
      }
      obstacles.push(...b.expansions.map(e => e.box));
      const wc = { x: 0, y: 0, w: b.width, h: b.height };
      for (const to of [{ x: -200, y: 100 }, { x: b.width + 200, y: 100 }, { x: 400, y: -200 }, { x: 400, y: b.height + 200 }]) {
        const socket = N.socket(wc, to), lane = N.fibreLane(socket), from = N.centre(socket);
        const chip = lane.at(-1);
        assert.deepEqual(lane[0], from);
        assert.ok(crosses(chip, chip, N.main) && !crosses(chip, chip, N.main, -0.01));
        for (let i = 1; i < lane.length; i++) {
          const a = lane[i - 1], p = lane[i], dx = Math.abs(a.x - p.x), dy = Math.abs(a.y - p.y);
          assert.ok((dx || dy) && (!dx || !dy || dx === dy));
          assert.ok(!crosses(a, p, N.main, -0.01));
          assert.ok(!obstacles.some(r => crosses(a, p, r, 12)), JSON.stringify({ n, workflows, a, p }));
        }
        const path = N.fibrePath(socket, { from, pts: [from, to], to });
        assert.deepEqual(path.at(0), chip);
        assert.deepEqual(path.at(path.connector), from);
        assert.deepEqual(path.at(path.length), to);
        for (const d of [-1, 1]) {
          const p = path.at(path.connector + d);
          assert.ok(Math.abs(Math.hypot(p.x - from.x, p.y - from.y) - 1) < 1e-6);
        }
      }
    }
  }
});

test('idle boards and fibres are still, reduced motion uses fixed directional arrows', () => {
  const state = createState(), b = N.newBoard();
  event(state, 'main', 'stop');
  N.populate(b, state.sessions.s, ts);
  const link = { from: N.centre(N.port), ctrl: { x: 500, y: -100 }, to: { x: 700, y: -100 } };
  const path = N.fibrePath(N.port, { ...link, pts: [link.from, link.ctrl, link.to] });
  function paint(time, working, still, messages = []) {
    const calls = [], ctx = new Proxy({}, { get: (_, k) => (...args) => { calls.push([k, ...args]); return ctx; } });
    art.drawNode(ctx, b, ts + time, a => a.station, still, false);
    art.fibre(ctx, path, '#ffffff', time / 1000, 1, working, messages, still);
    return calls;
  }
  assert.deepEqual(paint(20, 0, false), paint(700, 0, false));
  event(state, 'main', 'prompt');
  assert.notDeepEqual(paint(20, 1, false), paint(700, 1, false));
  assert.deepEqual(paint(20, 1, true), paint(700, 1, true));
  const arrows = (u, inbound) => paint(20, 0, true, [{ u, inbound }]).filter(([k]) => k === 'rotate').slice(1);
  assert.equal(arrows(0.1, true).length, 2);
  assert.deepEqual(arrows(0.1, true), arrows(0.9, true));
  assert.equal(arrows(0.1, true)[0][1], Math.PI / 2);
  assert.equal(arrows(0.1, false)[0][1], -Math.PI / 2);
  // The packet head is on the same point in either direction, with its tail behind it.
  for (const inbound of [true, false]) {
    const u = path.connector / path.length;
    const calls = paint(20, 0, false, [{ u, inbound }]).filter(([k]) => k === 'fillRect');
    const [, x, y, w, h] = calls.at(-2);
    assert.ok(Math.abs(x + w / 2 - link.from.x) <= 0.5);
    assert.ok(Math.abs(y + h / 2 - link.from.y) <= 0.5);
    assert.equal(calls.at(-7)[2] < link.from.y, inbound);
  }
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
