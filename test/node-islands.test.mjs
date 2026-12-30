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
const { LEDS, colors } = await import('../public/runs.js');
const { DOT, callSign, key, keyed, message, tape } = await import('../public/morse.js');
const ts = 1_700_000_000_000;
const event = (state, aid, type, extra = {}) => applyEvent(state, { sid: 's', ts, aid, type, ...extra });
/** Bold letters, about as wide as they are in the browser. */
function measureText(s) { return { width: String(s).length * parseFloat(this.font.split(' ')[1]) * 0.56 }; }
/** Which of these lines flash right now, and which are dark for a moment. */
function blinking(draw, lines) {
  const key = pts => pts.map(p => p.x + ',' + p.y).join(' '), seen = { '#ffffff': new Set(), '#07101ce0': new Set() };
  let ink = '', path = [], dash = false;
  const g = new Proxy({}, {
    set: (_, k, v) => { if (k === 'strokeStyle') ink = v; return true; },
    get: (_, k) => (...a) => {
      if (k === 'setLineDash') dash = a[0].length > 0;
      else if (k === 'beginPath') path = [];
      else if (k === 'moveTo' || k === 'lineTo') path.push({ x: a[0], y: a[1] });
      else if (k === 'stroke') { assert.ok(!dash, 'never a dashed line'); seen[ink]?.add(key(path)); }
      return g;
    },
  });
  draw(g);
  return Object.values(seen).map(set => Object.keys(lines).filter(n => set.has(key(lines[n]))).join());
}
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

test('a fibre clears the PCB, other ports, islands and one another; a ley-line crosses the sky, but not the board', () => {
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
      const p = b.L.ports[l.header], a = l.pts.at(-2), msg = policy + '/' + n + '/' + l.sid;
      const dx = a.x - l.to.x, dy = a.y - l.to.y, out = dx * p.normal.x + dy * p.normal.y;
      seen.add(p.side);
      const segs = l.pts.slice(1).map((q, i) => [l.pts[i], q]);
      for (const [u, v] of segs) assert.ok(!crosses(u, v, b, -0.01), 'board ' + msg);
      assert.equal(l.ley, !node(w.countries[l.header]));
      if (l.ley) { assert.ok(out > Math.hypot(dx, dy) * 0.95, 'into the port ' + msg); continue; }
      assert.ok(Math.abs(dx * p.normal.y - dy * p.normal.x) < 1e-6);
      assert.ok(out > 45);
      const other = w.countries.filter(c => c.sid !== l.sid);
      const sockets = b.L.headers.filter((_, i) => i !== l.header).map(r => boardToWorld(b, r));
      for (const [u, v] of segs) {
        assert.ok(!other.some(r => crosses(u, v, r)), 'island ' + msg);
        assert.ok(!sockets.some(r => crosses(u, v, r)), 'port ' + msg);
        assert.ok(!prev.some(([a, b]) => intersects(a, b, u, v)), 'fibre ' + msg);
      }
      prev.push(...segs);
    }
  }
  assert.equal(seen.size, 4);
});

test('all four fibre lanes reach the controller and clear labels, stations, packages and the boards below at 0..64', () => {
  for (const workflows of [false, true]) for (const background of [false, true]) {
    const state = createState(), b = N.newBoard();
    event(state, 'main', 'prompt');
    if (background) for (let i = 0; i < 3; i++) event(state, 'main', 'background', { station: 'flask', runState: 'running', bg: { id: 'j' + i } });
    if (workflows) for (let i = 0; i < 8; i++) {
      event(state, 'w' + i, 'agent_start', { batch: i ? 'wide' : 'first', phase: 'phase' + i });
    }
    for (let n = 0; n <= 64; n++) {
      if (n) event(state, 'a' + n, 'agent_start', { ts: ts + n });
      N.populate(b, state.sessions.s, ts + 100);
      assert.deepEqual([b.expansions.length, b.bay?.slots.length], [workflows ? 2 : 0, background ? 3 : undefined]);
      const labels = [], lower = [...b.expansions, ...(b.bay ? [b.bay] : [])];
      art.nodeLabels({ measureText, fillText(s, x, y, w) {
        const h = parseFloat(this.font.split(' ')[1]);
        labels.push({ x: x - w / 2, y: y - h / 2, w, h });
      } }, b, I18N.en.island, 'Main agent', 0.35, 1, () => false, ts, false);
      assert.equal(labels.length, N.blocks.length + n + 1);
      const obstacles = [...N.blocks, ...labels, ...[...b.chips.values()].filter(c => c.slot >= 0).map(c => c.box)];
      for (const e of lower) for (const bus of [e.feed, ...(e.blocks || []).map(p => p.input)]) {
        for (let i = 1; i < bus.length; i++) {
          assert.ok(!obstacles.some(r => crosses(bus[i - 1], bus[i], r, 4)), 'feed or bus ' + n);
        }
      }
      obstacles.push(...lower.map(e => e.box));
      const wc = { x: 0, y: 0, w: b.width, h: b.height };
      for (const to of [{ x: -200, y: 100 }, { x: b.width + 200, y: 100 }, { x: 400, y: -200 }, { x: 400, y: b.height + 200 }]) {
        const feed = lower[0]?.feed, straight = feed?.length === 2;
        assert.equal(straight, !!lower.length && !n);
        const socket = N.socket(wc, to), lane = N.fibreLane(socket), from = N.centre(socket);
        const chip = lane.at(-1);
        assert.deepEqual(lane[0], from);
        assert.deepEqual(chip, { x: 500, y: N.main.y }, 'the middle of the top of the chip, wherever the fibre comes from');
        for (let i = 1; i < lane.length; i++) {
          const a = lane[i - 1], p = lane[i], dx = Math.abs(a.x - p.x), dy = Math.abs(a.y - p.y);
          assert.ok((dx || dy) && (!dx || !dy || dx === dy));
          assert.ok(!crosses(a, p, N.main, -0.01));
          assert.ok(!obstacles.some(r => crosses(a, p, r, 7)), JSON.stringify({ n, workflows, a, p }));
          if (straight) assert.ok(!intersects(a, p, ...feed), 'the fibre keeps clear of the feed');
        }
        const path = N.linePath(socket, { from, pts: [from, to], to });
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

test('a run board is a tree: one line down the middle of its name plate, a branch to every step, the feed clear of all', () => {
  for (const chips of [0, 5]) {
    const state = createState(), b = N.newBoard();
    event(state, 'main', 'prompt');
    for (let i = 0; i < chips; i++) event(state, 'a' + i, 'agent_start');
    for (let n = 1; n <= 9; n++) for (let i = 0; i < n + 6; i++) event(state, n + '/' + i, 'agent_start', { ts: ts + n, batch: 'w' + n, phase: 'P' + (i % n) });
    N.populate(b, state.sessions.s, ts + 100);
    assert.deepEqual(b.expansions.map(e => e.blocks.length), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const inside = (r, o) => r.x >= o.x && r.y >= o.y && r.x + r.w <= o.x + o.w && r.y + r.h <= o.y + o.h;
    const legs = pts => pts.slice(1).map((p, i) => [pts[i], p]);
    b.expansions.forEach((e, k) => {
      const mid = N.centre(e.title).x, cards = e.blocks.map(p => p.box);
      assert.deepEqual(e.feed[0], { x: 500, y: N.main.y + N.main.h });
      assert.equal(e.feed.length === 2, !k && !chips, 'straight down when nothing is in between');
      const plug = e.feed.at(-1);
      assert.ok(crosses(plug, plug, e.box) && !cards.some(r => crosses(plug, plug, r)));
      for (const [p, q] of legs(e.feed)) assert.ok(!b.expansions.some(o => (o !== e && crosses(p, q, o.box)) || o.blocks.some(c => crosses(p, q, c.box))));
      e.blocks.forEach((p, i) => {
        const top = { x: N.centre(p.box).x, y: p.box.y };
        assert.ok(inside(p.box, e.box) && p.box.y > e.title.y + e.title.h + 60, 'well below the name plate');
        assert.deepEqual([p.input[0].x, p.input.at(-1)], [Math.abs(top.x - mid) < 24 ? top.x : mid, top]);
        for (const [a, z] of legs(p.input)) assert.ok(!cards.some((r, j) => crosses(a, z, r, j === i ? -1 : 0)));
        assert.deepEqual(p.next && [p.next[0], p.next.at(-1)], cards[i + 1] ? [top, { x: N.centre(cards[i + 1]).x, y: top.y }] : null);
        for (const c of p.chips) for (const [a, z] of legs(c.path)) {
          assert.ok(!cards.some(r => crosses(a, z, r, -1)), 'below the cards');
          assert.ok(!e.blocks.some(o => o.chips.some(x => crosses(a, z, x.box, -1))), 'around the other agents');
        }
      });
    });
  }
});

test('agents side by side share the wire between them, with a branch to the left and to the right', () => {
  for (const [crew, cols] of [[1, 1], [3, 1], [5, 1], [12, 2], [30, 3], [64, 4]]) {
    const state = createState(), b = N.newBoard(), msg = crew + ' agents';
    for (let i = 0; i < crew; i++) event(state, 'a' + i, 'agent_start', { ts: ts + i, batch: 'w', phase: 'P' });
    for (let i = 0; i < 6; i++) event(state, 'z' + i, 'agent_start', { ts: ts + 99, batch: 'w', phase: 'Q' + i });
    N.populate(b, state.sessions.s, ts + 1000);
    const { box, chips } = b.expansions[0].blocks[0], xs = [...new Set(chips.map(c => c.box.x))].sort((p, q) => p - q);
    assert.equal(xs.length, cols, msg);
    const wires = xs.map(x => { // the side where each column is plugged in, and where its wire runs down
      const own = chips.filter(c => c.box.x === x).map(({ box: r, path }) => {
        const end = path.at(-1).x, down = path.filter((p, i) => i && p.x === path[i - 1].x).at(-1);
        return [end === r.x ? 'left' : end === r.x + r.w ? 'right' : 'top', Math.round(down.x)];
      });
      for (const one of own) assert.deepEqual(one, own[0], msg + ': one wire per column');
      return own[0];
    });
    if (crew === 1) { assert.deepEqual(wires, [['top', Math.round(N.centre(box).x)]]); continue; }
    wires.forEach(([side, at], c) => {
      const pair = (c | 1) < cols;
      assert.equal(side, pair && !(c % 2) ? 'right' : 'left', msg);
      if (pair) assert.equal(at, wires[c | 1][1], msg + ': the two share it');
      assert.ok(chips.every(({ box: r }) => at < r.x - 9 || at > r.x + r.w + 9), msg + ': with room on both sides');
    });
    if (cols === 2) assert.equal(wires[0][1], Math.round(N.centre(box).x), 'straight down from the card');
  }
});

test('the state of a step is a mark, a word and a colour; only a step at work has a moving light', () => {
  const state = createState(), b = N.newBoard(), t = I18N.en.runs;
  event(state, 'main', 'prompt');
  ['Build', 'Read', 'Mend', 'Ship'].forEach(phase => event(state, 'main', 'workflow', { batch: 'w', phase, runState: 'running' }));
  event(state, 'a', 'agent_start', { batch: 'w', phase: 'Build' });
  event(state, 'a', 'agent_stop', { ts: ts + 1000 });
  event(state, 'b', 'agent_start', { ts: ts + 1000, batch: 'w', phase: 'Read' });
  event(state, 'c', 'agent_start', { ts: ts + 1000, batch: 'w', phase: 'Mend' });
  event(state, 'c', 'wait', { ts: ts + 1000 });
  N.populate(b, state.sessions.s, ts + 2000);
  const paint = now => {
    const calls = [], ctx = new Proxy({}, { get: (_, k) => (...args) => { calls.push([k, ...args]); } });
    art.drawExpansions(ctx, b, t, now, false, false);
    return calls;
  };
  const words = paint(ts + 9000).filter(([k]) => k === 'fillText').map(([, s]) => s);
  for (const s of ['01  done', '02  running', '03  waiting', '04  queued']) assert.ok(words.includes(s), s);
  assert.notDeepEqual(paint(ts + 9000), paint(ts + 9300));
  event(state, 'b', 'agent_stop', { ts: ts + 9000 });
  event(state, 'c', 'agent_stop', { ts: ts + 9000 });
  N.populate(b, state.sessions.s, ts + 9000);
  assert.notDeepEqual(paint(ts + 9010), paint(ts + 9200), 'the end of a step is sent on');
  assert.deepEqual(paint(ts + 19000), paint(ts + 19200), 'between two steps nothing moves');
});

test('what runs has a matrix of lights: random colours and some dark, each at its own pace and none red; every other mark stands still', () => {
  const paint = (state, now, x = 100) => {
    const out = [], g = { fillStyle: '', beginPath() {}, fill() {}, rect: (...r) => out.push([g.fillStyle, ...r]), fillRect: (...r) => out.push([g.fillStyle, ...r]) };
    art.stateMark(g, state, x, 0, 3, '#04121f', now);
    return out;
  };
  for (const state of ['done', 'coming', 'waiting', 'failed', 'stopped']) assert.deepEqual(paint(state, ts), paint(state, ts + 300), state);
  const pictures = Array.from({ length: 2000 }, (_, i) => paint('running', ts + i * 50)), places = p => p.map(([, ...r]) => r);
  const field = places(pictures[0]);
  assert.equal(field.length, 16);
  assert.ok(field.every(([x, y, w, h], i) => x >= 100 && y >= 0 && x + w <= 121.01 && y + h <= 21.01 && field.slice(0, i).every(([a, b]) => Math.abs(a - x) >= w || Math.abs(b - y) >= h)), 'none on top of another');
  assert.ok(pictures.every(p => { assert.deepEqual(places(p), field); return true; }), 'they stay at their places');
  const lit = p => p.map(([c]) => LEDS.includes(c) ? c : null), seen = pictures.map(lit);
  for (let i = 0; i < 16; i++) assert.equal(new Set(seen.map(p => p[i])).size, LEDS.length + 1, 'every colour, and none');
  const dark = seen.flat().filter(c => !c).length / seen.flat().length;
  assert.ok(dark > 0.2 && dark < 0.4, 'dark: ' + dark);
  const news = seen.slice(1).map((p, k) => p.filter((c, i) => c !== seen[k][i]).length);
  assert.ok(Math.max(...news) < 9, 'never all at once');
  assert.ok(news.filter(n => n).length > 1000, 'there is always something going on');
  assert.notDeepEqual(lit(paint('running', ts)), lit(paint('running', ts, 300)), 'another panel shows something else');
  assert.ok(!LEDS.includes(colors.failed), 'red means that something failed');
});

test('a small terminal: the whole text in a type that can be read, or its beginning', () => {
  const read = (text, w, h) => { const out = [], g = { font: '', fillRect() {}, strokeRect() {}, measureText: s => ({ width: s.length * Number(g.font.match(/([\d.]+)px/)[1]) * 0.6 }), fillText: s => out.push(s) }; art.terminal(g, text, { x: 0, y: 0, w, h }, 18, 12, '#53edff'); return out; };
  assert.deepEqual(read('report 14: ferry times are one hour late', 252, 37), ['report 14: ferry times are', 'one hour late'], 'between words');
  assert.deepEqual(read('warning: 2 images without a size in src/map.ts', 190, 37), ['warning: 2 images witho', 'ut a size in src/map.ts'], 'anywhere, when it all fits that way');
  for (const [w, h] of [[190, 37], [620, 37], [90, 28]]) for (const n of [1, 9, 18, 33, 47, 120]) {
    const text = Array.from({ length: n }, (_, i) => i % 7 === 5 ? ' ' : 'abcdefg'[i % 7]).join('').trim(), lines = [];
    const size = () => Number(g.font.match(/([\d.]+)px/)[1]), wide = s => s.length * size() * 0.55;
    const g = { font: '', fillRect() {}, strokeRect() {}, measureText: s => ({ width: wide(s) }), fillText: (s, x, y) => lines.push({ s, x, y, size: size(), w: wide(s) }) };
    art.terminal(g, text, { x: 10, y: 20, w, h }, 18, 12, '#53edff');
    const msg = [w, n].join('/'), all = lines.map(l => l.s).join('').replaceAll(' ', ''), plain = text.replaceAll(' ', '');
    assert.ok(lines.every(l => l.size >= 12 && l.size <= 18 && l.x > 10 && l.x + l.w <= 10 + w && l.y - l.size / 2 >= 20 && l.y + l.size / 2 <= 20 + h + 1), msg);
    assert.ok(all === plain || (all.endsWith('…') && plain.startsWith(all.slice(0, -1)) && lines[0].size === 12), msg + ' ' + all);
    if (n * 12 * 0.55 < w - 20) assert.equal(all, plain, msg);
  }
});

test('the agents of a step stand well below its card, each with room for its whole name', () => {
  const name = 'review:the longest name that a run can give to it';
  const plain = s => s.replaceAll(' ', '');
  for (const [steps, crew] of [[1, 1], [1, 5], [1, 64], [2, 3], [3, 9], [9, 2]]) {
    const state = createState(), b = N.newBoard(), msg = steps + ' steps of ' + crew;
    for (let i = 0; i < steps * crew; i++) event(state, 'a' + i, 'agent_start', { ts: ts + i, batch: 'w', phase: 'P' + (i % steps), label: name.slice(0, 48) });
    N.populate(b, state.sessions.s, ts + 1000);
    const words = [], g = new Proxy({ measureText, fillText(s, x, y) { words.push({ s: String(s), x, y, size: parseFloat(this.font.split(' ')[1]) }); } }, { get: (o, k) => k in o ? o[k] : () => {} });
    art.drawExpansions(g, b, I18N.en.runs, ts + 9000, true, false);
    for (const p of b.expansions[0].blocks) for (const { box: r } of p.chips) {
      assert.ok(r.y - (p.box.y + p.box.h) >= 60, msg);
      assert.ok(r.w >= 130 && r.x >= p.box.x && r.x + r.w <= p.box.x + p.box.w + 0.01, `${msg}: ${r.w} wide, below its own step`);
      const lines = words.filter(t => t.x > r.x && t.x < r.x + r.w && t.y > r.y && t.y < r.y + r.h);
      assert.equal(plain(lines.map(t => t.s).join('')), plain(name.slice(0, 48)), msg);
      for (const t of lines) assert.ok(t.size >= 6 && t.s.length * t.size * 0.56 <= r.w - 20, `${msg}: "${t.s}" is not squeezed`);
    }
  }
});

test('a sub-agent chip shows its whole name at every zoom, on a full rack too', () => {
  const state = createState(), b = N.newBoard(), name = 'check the second table';
  event(state, 'main', 'prompt');
  for (let i = 0; i < 52; i++) event(state, 'a' + i, 'agent_start', { ts: ts + i, label: name });
  N.populate(b, state.sessions.s, ts + 100);
  for (const scale of [2, 0.2]) {
    const list = [];
    art.nodeLabels({ measureText, fillText(s) { list.push(s); } }, b, I18N.en.island, 'Main agent', scale, 1, () => false, ts, false);
    assert.equal(list.slice(N.blocks.length + 1).join(' '), Array(52).fill(name).join(' '));
  }
});

test('a trace is lit from end to end and steady; all of it blinks after a call or a new state, never on a fresh page or with reduced motion', () => {
  const state = createState(), b = N.newBoard();
  const paint = now => {
    const calls = [], ctx = new Proxy({}, { get: (_, k) => (...args) => { calls.push([k, ...args]); return ctx; } });
    art.drawNode(ctx, b, now, a => a.station, false, false);
    return calls;
  };
  const steady = now => assert.deepEqual(paint(now), paint(now + 200));
  const blinks = (now, station, msg) => {
    N.populate(b, state.sessions.s, now);
    const lines = { it: N.toStation(N.main, N.blocks[N.stations.indexOf(station)]) };
    const look = (dt, still = false) => blinking(g => art.drawNode(g, b, now + dt, a => a.station, still, false), lines);
    const on = ['it', ''], off = ['', 'it'];
    assert.deepEqual([10, 200, 300, 450, 600, 700, 800, 1000].map(dt => look(dt)), [on, off, on, off, on, off, on, off], msg);
    assert.deepEqual([look(10, true), look(N.BURST)], [['', ''], ['', '']], 'reduced motion, and when it is over');
  };
  event(state, 'main', 'tool_start', { tool: 'Bash', station: 'flask' });
  N.populate(b, state.sessions.s, ts + 500);
  steady(ts + 510);
  const path = N.toStation(N.main, N.blocks[N.stations.indexOf('flask')]);
  assert.ok(paint(ts + 510).some(([k, x, y]) => k === 'lineTo' && x === path.at(-1).x && y === path.at(-1).y), 'all the way to the station');
  N.populate(b, state.sessions.s, ts + 3000);
  steady(ts + 3010);
  event(state, 'main', 'tool_start', { ts: ts + 5000, tool: 'Bash', station: 'flask' });
  blinks(ts + 5000, 'flask', 'the same tool again');
  steady(ts + 5001 + N.BURST);
  event(state, 'main', 'tool_start', { ts: ts + 8000, tool: 'Edit', station: 'computer' });
  blinks(ts + 8000, 'computer', 'another station');
  steady(ts + 8001 + N.BURST);
  event(state, 'main', 'wait', { ts: ts + 11000 });
  blinks(ts + 11000, 'computer', 'asks for approval, on the trace it was on');
});

test('a call blinks all the way from the controller to the agent of a run; the lines that agents share rest in between', () => {
  const state = createState(), b = N.newBoard();
  const at = (t, id, type, more) => { event(state, id, type, { ts: ts + t, ...more }); N.populate(b, state.sessions.s, ts + t); };
  const look = (t, still = false) => {
    const [e] = b.expansions;
    return blinking(g => art.drawExpansions(g, b, I18N.en.runs, ts + t, still, false),
      { feed: e.feed, step: e.blocks[0].input, a: b.jobs.get('a').path, b: b.jobs.get('b').path });
  };
  const none = ['', ''];
  event(state, 'main', 'prompt');
  for (const phase of ['Read', 'Mend']) event(state, 'main', 'workflow', { batch: 'w', phase, runState: 'running' });
  event(state, 'a', 'agent_start', { batch: 'w', phase: 'Read' });
  at(100, 'b', 'agent_start', { batch: 'w', phase: 'Read' });
  assert.deepEqual(look(110), none, 'a page that just opened');
  at(5000, 'a', 'tool_start', { tool: 'Bash', station: 'flask' });
  assert.deepEqual([look(5010), look(5200)], [['feed,step,a', ''], ['', 'feed,step,a']], 'a call');
  assert.deepEqual([look(5010, true), look(5000 + N.BURST)], [none, none], 'reduced motion, and when it is over');
  at(6500, 'b', 'tool_start', { tool: 'Bash', station: 'flask' });
  assert.deepEqual(look(6510), ['b', ''], 'another call so soon: only the wire of that agent');
  at(5000 + N.REST, 'b', 'tool_start', { tool: 'Bash', station: 'flask' });
  assert.deepEqual(look(5010 + N.REST), ['feed,step,b', ''], 'then the shared lines blink again');
  at(12000, 'a', 'agent_stop');
  assert.deepEqual(look(12010), ['feed,step,a', ''], 'one of two is done');
  at(13500, 'b', 'agent_stop');
  assert.deepEqual(look(13510), ['feed,step,b', ''], 'the step is done: such news does not wait');
});

test('a board tells once when a line starts to blink, and whether it is for a failed call', () => {
  const state = createState(), b = N.newBoard();
  const at = (t, id, type, more) => { event(state, id, type, { ts: ts + t, ...more }); N.populate(b, state.sessions.s, ts + t); return b.sent; };
  const call = { tool: 'Bash', station: 'flask' };
  assert.equal(at(0, 'main', 'tool_start', call), null, 'a page that just opened has missed nothing');
  assert.equal(at(2000, 'main', 'tool_start', call), 'call');
  N.populate(b, state.sessions.s, ts + 2100);
  assert.equal(b.sent, null, 'only once');
  assert.equal(at(3000, 'main', 'tool_end', { ...call, ok: true }), null, 'an answer does not blink');
  assert.equal(at(4000, 'main', 'tool_end', { ...call, ok: false }), 'failed');
  assert.equal(at(9000, 'a', 'agent_start'), null, 'a chip that just came has no line yet');
  assert.equal(at(10000, 'a', 'tool_start', call), 'call');
  event(state, 'main', 'tool_end', { ts: ts + 12000, ...call, ok: false });
  assert.equal(at(12000, 'a', 'tool_start', call), 'failed', 'bad news goes first');
  at(20000, 'main', 'workflow', { batch: 'w', phase: 'Read', runState: 'running' }); at(20000, 'w1', 'agent_start', { batch: 'w', phase: 'Read' });
  assert.equal(at(25000, 'w1', 'tool_start', call), 'call', 'an agent of a run');
});

test('the board for background jobs stands below all runs, each job on a card of its own', () => {
  const inside = (r, o) => r.x >= o.x && r.y >= o.y && r.x + r.w <= o.x + o.w && r.y + r.h <= o.y + o.h;
  for (const chips of [0, 5]) for (const runs of [0, 2]) for (let n = 1; n <= 9; n++) {
    const state = createState(), b = N.newBoard();
    event(state, 'main', 'prompt');
    for (let i = 0; i < chips; i++) event(state, 'a' + i, 'agent_start');
    for (let i = 0; i < runs; i++) event(state, 'w' + i, 'agent_start', { batch: 'w' + i, phase: 'Read' });
    N.populate(b, state.sessions.s, ts + 100);
    const before = b.signature;
    assert.equal(b.bay, null);
    for (let i = 0; i < n; i++) event(state, 'main', 'background', { ts: ts + i, station: 'flask', runState: 'running', bg: { id: 'j' + i } });
    N.populate(b, state.sessions.s, ts + 100);
    const { bay } = b, cards = bay.slots.map(p => p.box), above = b.expansions.at(-1)?.box;
    assert.notEqual(b.signature, before, 'the island is built anew');
    assert.deepEqual([bay.slots.map(p => p.job.id), bay.more], [Array.from({ length: Math.min(n, 8) }, (_, i) => 'j' + i), Math.max(0, n - 8)]);
    assert.ok(bay.box.y > (above ? above.y + above.h : N.main.y + N.main.h) && bay.box.y + bay.box.h < b.height && bay.box.x + bay.box.w < b.width);
    assert.ok([...b.chips.values()].every(c => !overlap(c.box, bay.box)));
    assert.equal(bay.feed.length === 2, !chips && !runs, 'straight down when nothing is in between');
    const plug = bay.feed.at(-1);
    assert.ok(crosses(plug, plug, bay.box) && !cards.some(r => crosses(plug, plug, r)));
    for (const [i, r] of cards.entries()) {
      assert.ok(inside(r, bay.box) && r.y >= bay.title.y + bay.title.h && cards.slice(0, i).every(o => !overlap(o, r)));
      assert.equal(r.w, n === 1 ? 848 : 416);
    }
  }
});

test('a background job keeps its place; what is over makes room, first what ended first; the board stays', () => {
  const state = createState(), b = N.newBoard();
  const at = (sec, id, runState = 'running') => { if (id) event(state, 'main', 'background', { ts: ts + sec * 1000, station: 'flask', runState, bg: { id } }); N.populate(b, state.sessions.s, ts + sec * 1000); return b.bay.slots.map(p => p.job?.id || '').join(' ') + (b.bay.more ? ' +' + b.bay.more : ''); };
  event(state, 'main', 'prompt');
  assert.equal(at(1, 'a'), 'a');
  assert.equal(at(2, 'b'), 'a b');
  assert.equal(at(10, 'a', 'done'), 'a b', 'still there, and still on the left');
  assert.equal(at(30, 'c'), 'a b c', 'what has just ended stays when there is room');
  assert.equal(at(80, 'd'), 'd b c', 'over for more than a minute: that place is free');
  assert.equal(at(81, 'b', 'failed'), 'd b c');
  assert.equal(at(82, 'e'), 'd b c e');
  assert.equal(at(83, 'f'), 'd f c e', 'a full board: at once');
  for (const id of 'ghij') at(84, id);
  assert.equal(at(85, 'k'), 'd f c e g h i j +1', 'more than four only when all of them run');
  assert.equal(at(86, 'c', 'done'), 'd f k e g h i j', 'the next one takes its place');
  for (const id of 'dfkeghij') at(90, id, 'stopped');
  const { signature, height } = b;
  assert.ok(b.next <= ts + 90_000 + 600_000, 'the board asks to be looked at again when it is time');
  assert.equal(at(90 + 601), '');
  assert.ok(b.bay && b.height < height && b.signature !== signature, 'an empty place is left, so that the next command moves no island');
  assert.equal(at(700, 'l'), 'l');
  // a page that opens now shows what ran lately, not only the last twenty seconds
  const page = N.newBoard();
  for (const [i, id] of ['m', 'n', 'o', 'p', 'q'].entries()) { at(710 + i, id); at(720 + i, id, 'done'); }
  N.populate(page, state.sessions.s, ts + 900_000);
  assert.deepEqual(page.bay.slots.map(p => p.job.id), ['l', 'q', 'p', 'o']);
});

test('the feed of the background board blinks when a job starts or ends, not for old news; only the lights of what runs change', () => {
  const state = createState(), b = N.newBoard();
  const job = (sec, id, runState, more = {}) => event(state, 'main', 'background', { ts: ts + sec * 1000, station: 'flask', runState, label: 'Job ' + id, bg: { id, ...more } });
  const look = (ms, still = false) => { N.populate(b, state.sessions.s, ts + ms); const sent = b.sent; return [sent, blinking(g => art.drawBay(g, b.bay, I18N.en, () => 'Helper', ts + ms, still, () => false), { feed: b.bay.feed })[0]]; };
  const paint = (ms, still = false) => { const calls = [], g = new Proxy({}, { set: (o, k, v) => { o[k] = v; return true; }, get: (o, k) => (...a) => { calls.push([k, ...a, o.fillStyle]); return k === 'measureText' ? { width: String(a[0]).length * 10 } : g; } }); art.drawBay(g, b.bay, I18N.en, () => 'Helper', ts + ms, still, () => false); return calls; };
  const words = ms => paint(ms).filter(([k]) => k === 'fillText').map(([, s]) => s);
  /** The matrix of each job that runs, and the lights or the bar of the rest of its card. */
  const parts = (ms, still) => { const all = paint(ms, still).filter(([k]) => k === 'fillRect'); return { matrix: all.filter(([,,, w, h]) => w === 9 && h === 9), bars: all.filter(([,,,, h]) => h === 12), strip: all.filter(([,,, w, h]) => w === h && w > 9 && w < 26) }; };
  event(state, 'main', 'prompt');
  job(0, 'a', 'running');
  assert.deepEqual(look(10), [null, ''], 'a page that just opened');
  job(30, 'b', 'running', { n: 3, of: 12 });
  assert.deepEqual(look(30_010), ['call', 'feed']);
  assert.deepEqual(look(30_210), [null, ''], 'dark in between');
  assert.deepEqual(look(33_000), [null, '']);
  job(33, 'b', 'running', { n: 4, of: 12 });
  assert.deepEqual(look(33_010), [null, ''], 'getting further is no news');
  assert.ok(['Background   ·   2 running', 'Job a', 'Job b', '0:33', '0:03', 'no output yet', '4/12'].every(s => words(33_010).includes(s)), words(33_010).join(' | '));
  const [p, q] = [parts(36_010), parts(36_510)];
  assert.deepEqual([p.matrix.length, p.bars.length], [2 * 24, 2]);
  assert.ok(p.strip.length > 5);
  assert.notDeepEqual(p.strip, q.strip, 'the lights of a job that does not say how far it is');
  assert.notDeepEqual(p.matrix, q.matrix); assert.deepEqual(p.bars, q.bars, 'a bar with numbers stands still');
  assert.deepEqual(parts(36_010, true), parts(36_510, true), 'reduced motion: no light changes');
  job(40, 'a', 'done');
  assert.deepEqual(look(40_010), ['call', 'feed']);
  assert.equal(parts(42_100).matrix.length, 24, 'one that is over has its mark instead');
  job(50, 'b', 'failed', { n: 9, of: 12 });
  assert.deepEqual(look(50_010), ['failed', 'feed']);
  assert.deepEqual(look(50_020, true), [null, ''], 'reduced motion');
  assert.ok(words(52_000).includes('Background   ·   nothing running · 1 done · 1 failed'));
  assert.ok(words(52_000).some(s => /^\d\d:\d\d(:\d\d)? → \d\d:\d\d(:\d\d)? · 9\/12$/.test(s)), 'from when to when, and how far it came');
  assert.deepEqual(paint(52_100), paint(52_500), 'nothing runs, nothing moves');
  job(55, 'old', 'running');
  assert.deepEqual(look(120_000), [null, ''], 'the lab learned late of a job that started a minute ago');
  event(state, 'x', 'background', { ts: ts + 121_000, station: 'flask', runState: 'running', bg: { id: 'c' } });
  const alone = N.newBoard(); state.sessions.s.background = state.sessions.s.background.filter(j => j.id === 'c'); N.populate(alone, state.sessions.s, ts + 122_000); b.bay = alone.bay;
  assert.ok(words(122_000).includes('Helper  ·  no output yet'), 'a card alone has room for the one who started it');
  const line = 'warning: 2 images without a size in src/map.ts';
  Object.assign(state.sessions.s.background[0], { said: ts + 119_000, last: line });
  assert.ok(['Helper  ·  last output', line, '3s ago'].every(s => words(122_000).includes(s)), words(122_000).join(' | '));
  assert.equal(parts(125_000).strip.length, 0, 'its text stands where the lights were');
  event(state, 'x', 'background', { ts: ts + 123_000, station: 'flask', runState: 'failed', bg: { id: 'c' } }); N.populate(alone, state.sessions.s, ts + 124_000); b.bay = alone.bay;
  assert.ok(['Helper  ·  failed', line].every(s => words(127_000).includes(s)) && !words(127_000).some(s => s.endsWith(' ago')), words(127_000).join(' | '));
});

test('what runs at a node: the stations with an open call, each for a moment at least', () => {
  const state = createState();
  const at = (t, id, type, more) => event(state, id, type, { ts: ts + t, ...more }), running = t => Object.fromEntries(N.running(state.sessions.s, ts + t));
  at(0, 'main', 'prompt');
  assert.deepEqual(running(10), {}, 'thinking about the first call');
  at(1000, 'main', 'tool_start', { tool: 'Bash', station: 'flask' });
  for (const id of ['a', 'b']) { at(1000, id, 'agent_start'); at(1000, id, 'tool_start', { tool: 'Read', station: 'microscope' }); }
  assert.deepEqual(running(1010), { flask: 1, microscope: 2 });
  at(1100, 'a', 'tool_end', { tool: 'Read', station: 'microscope', ok: true });
  assert.deepEqual([running(1200), running(2500)], [{ flask: 1, microscope: 2 }, { flask: 1, microscope: 1 }], 'a quick call is still heard');
  assert.deepEqual([running(600_000), running(1_000_000)], [{ flask: 1, microscope: 1 }, {}], 'a long one as long as it takes, unless its session was killed');
  at(600_000, 'main', 'wait', { tool: 'Bash' });
  at(600_000, 'b', 'agent_stop');
  assert.deepEqual(running(600_010), {}, 'waiting for approval, and done');
});

const { createFlow, flowOn } = await import('../public/magic.js');
test('idle boards and fibres are still, reduced motion uses fixed directional arrows', () => {
  const state = createState(), b = N.newBoard();
  event(state, 'main', 'stop');
  N.populate(b, state.sessions.s, ts);
  const link = { from: N.centre(N.port), ctrl: { x: 500, y: -100 }, to: { x: 700, y: -100 } };
  const path = N.linePath(N.port, { ...link, pts: [link.from, link.ctrl, link.to] });
  function paint(time, working, still, messages = []) {
    const calls = [], ctx = new Proxy({}, { get: (_, k) => (...args) => { calls.push([k, ...args]); return ctx; } });
    art.drawNode(ctx, b, ts + time, a => a.station, still, false);
    const flow = createFlow(0); flowOn(flow, 0, working, 0.32); flowOn(flow, time / 1000, working, 0.32);
    art.fibre(ctx, path, '#ffffff', flow, 1, working, messages, still);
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

/** Strokes as dots and dashes, a space between letters, / between words, < where the other side answers. */
const read = strokes => strokes.map((s, i) => {
  const gap = i ? Math.round((s.on - strokes[i - 1].off) / DOT) : 0;
  return (s.back && !strokes[i - 1]?.back ? ' < ' : gap === 7 ? ' / ' : gap === 3 ? ' ' : '') + (s.off - s.on === DOT ? '.' : '-');
}).join('');

test('Morse: the code of the operators, and nothing of what was said', () => {
  assert.equal(read(key('SOS')), '... --- ...');
  assert.equal(read(message('HQ', 'K')), '.... --.- / -.- < .-.');
  assert.deepEqual(['Ann', 'éva 2', 'QA-7 of the harbour', 'สมชาย', ''].map(n => callSign(n)), ['ANN', 'EVA', 'QA7', 'AG', 'AG']);
  const [first] = key('A');
  assert.deepEqual([-1, 0, DOT - 1, DOT, 2 * DOT, 6 * DOT].map(age => keyed(key('A'), age)), [null, true, true, false, true, null]);
  assert.equal(first.on, 0);
  const say = message('ANN', 'K'), rate = 8000, wave = tape(say, rate, () => 0.5), loud = (from, to) => Math.max(...wave.subarray(from * rate / 1000 | 0, to * rate / 1000 | 0).map(Math.abs));
  for (const { on, off } of say) assert.ok(loud(on + 20, off - 10) > 0.3);
  assert.ok(wave.every(v => Math.abs(v) <= 1.5));
});

test('Morse: agents with each other, the user with the main agent, and nobody else', () => {
  const state = createState(), b = N.newBoard(), said = (at, ...links) => { N.populate(b, state.sessions.s, at, undefined, links); return b.said.map(m => [m.from, m.to, read(m.strokes).split(' / ')[1].split(' < ')[0]]); };
  event(state, 'main', 'prompt');
  event(state, 'a1', 'agent_start', { label: 'Ann' }); event(state, 'a2', 'agent_start', { label: 'Bob' });
  const { s } = state.sessions, K = '-.-';
  s.talk = { from: 'a1', to: 'a2', kind: 'chat', at: ts };
  assert.deepEqual(said(ts), [], 'a page that just opened has missed it');
  s.talk = { from: 'a1', to: 'a2', kind: 'chat', at: ts + 100 };
  assert.deepEqual(said(ts + 100), [['a1', 'a2', K]]);
  assert.deepEqual(said(ts + 200), [], 'once');
  s.talk = { from: 'a1', to: 'a2', kind: 'chat', at: ts + 300 };
  assert.deepEqual(said(ts + 300), [], 'the same two in one breath are one message');
  s.talk = { from: 'a2', to: 'main', kind: 'report', at: ts + 400 };
  assert.deepEqual(said(ts + 400).map(m => m.slice(0, 2)), [['a2', 'main']]);
  assert.ok(b.talk[1].at >= b.talk[0].end, 'one after the other');
  s.mail = { at: ts + 60_000, source: 'terminal' };
  assert.deepEqual(said(ts + 60_000), [[N.USER, 'main', K]]);
  s.mail = { at: ts + 65_000, source: 'telegram' };
  assert.deepEqual(said(ts + 65_000), [[N.USER, 'main', K]], 'a message from the phone');
  event(state, 'main', 'tool_start', { ts: ts + 70_000, tool: 'mcp__plugin_telegram_telegram__reply', station: 'tube' });
  event(state, 'main', 'tool_start', { ts: ts + 70_001, tool: 'Bash', station: 'flask' });
  assert.deepEqual(said(ts + 70_001), [['main', N.USER, K]], 'and the answer, although another call came right after it');
  event(state, 'main', 'tool_start', { ts: ts + 75_000, tool: 'mcp__plugin_telegram_telegram__react', station: 'tube' });
  assert.deepEqual(said(ts + 75_000), []);
  s.agents.main.status = 'waiting';
  assert.deepEqual(said(ts + 80_000), [['main', N.USER, '..--..']]);
  s.agents.main.status = 'working'; said(ts + 81_000); s.agents.main.status = 'idle';
  assert.deepEqual(said(ts + 90_000), [['main', N.USER, '... -.-']]);
  const link = (from, to, at) => ({ k: 'k' + at, from: { sid: from, aid: 'main' }, to: { sid: to, aid: 'main' }, kind: 'xsession', at });
  assert.deepEqual(said(ts + 100_000, link('s', 'other', ts + 100_000)), [['main', N.FAR, K]]);
  assert.equal(b.talk.at(-1).sid, 'other', 'and which session it is');
  assert.deepEqual(said(ts + 110_000, link('other', 's', ts + 110_000), link('x', 'y', ts + 110_000)), [[N.FAR, 'main', K]]);
});

test('Morse: both lines are lit while the key is down, and dark in between; reduced motion shows neither', () => {
  const state = createState(), b = N.newBoard();
  event(state, 'main', 'prompt'); event(state, 'a1', 'agent_start', { label: 'Ann' });
  const { s } = state.sessions; N.populate(b, s, ts);
  s.talk = { from: 'main', to: 'a1', kind: 'chat', at: ts + 2000 }; N.populate(b, s, ts + 2000);
  const chat = N.blocks.find(k => k.id === 'talk'), lines = { main: N.toStation(N.main, chat), ann: N.toStation(b.chips.get('a1').box, chat) };
  const at = (ms, still = false) => blinking(g => art.drawNode(g, b, ts + 2000 + ms, a => a.station, still), lines);
  assert.deepEqual(at(10), ['main,ann', ''], 'the dot of A');
  assert.deepEqual(at(DOT + 10), ['', 'main,ann']);
  assert.deepEqual(at(10, true), ['', '']);
});

test('the ends of a cable blink when an order goes through it and when the answer comes back', () => {
  const state = createState();
  for (const sid of ['a', 'b']) applyEvent(state, sanitizeEvent({ ts, sid, aid: 'main', type: 'session' }));
  const word = () => N.lastWord('a', 'b', state.sessions, state.links);
  assert.equal(word().at, 0, 'nothing was said');
  applyEvent(state, sanitizeEvent({ ts: ts + 1000, sid: 'b', aid: 'main', type: 'prompt' }));
  assert.deepEqual(word(), { at: ts + 1000, back: false });
  applyEvent(state, sanitizeEvent({ ts: ts + 2000, sid: 'b', aid: 'main', type: 'tool_start', tool: 'Read', station: 'microscope' }));
  assert.deepEqual(word(), { at: ts + 1000, back: false }, 'work is not talk');
  applyEvent(state, sanitizeEvent({ ts: ts + 9000, sid: 'b', aid: 'main', type: 'stop' }));
  assert.deepEqual(word(), { at: ts + 9000, back: true });
  const link = (from, to, at) => ({ k: from + at, from: { sid: from, aid: 'main' }, to: { sid: to, aid: 'main' }, kind: 'chat', at });
  assert.deepEqual(N.lastWord('a', 'b', state.sessions, [link('b', 'x', ts + 99000), link('a', 'b', ts + 12000)]), { at: ts + 12000, back: false });
  const seen = Array.from({ length: 400 }, (_, i) => art.talking({ age: i * 10, back: false }, false));
  assert.ok(seen.includes(true) && seen.slice(0, 300).includes(false) && !seen.slice(320).includes(true), 'it blinks, and stops');
  assert.ok(art.talking({ age: 200, back: false }, true), 'reduced motion: lit, no blinking'); assert.equal(art.talking(null, true), false);
});

test('the face of the main agent looks to its work, blinks, and keeps still when it has to', () => {
  const state = createState();
  applyEvent(state, sanitizeEvent({ ts, sid: 's', aid: 'main', type: 'session' }));
  const see = (type, fields, ms, still = false, asleep = false) => {
    if (type) applyEvent(state, sanitizeEvent({ ts: ts + ms, sid: 's', aid: 'main', type, ...fields }));
    const b = N.newBoard();
    N.populate(b, state.sessions.s, ts + ms);
    return Array.from({ length: 200 }, (_, i) => {
      const rects = []; let fillStyle = '';
      art.drawFace({ set fillStyle(c) { fillStyle = c; }, fillRect: (...r) => rects.push([fillStyle, ...r].join()) }, b, ts + ms + 5000 + i * 50, a => a.station, still, asleep, 'blue');
      return rects.join(' ');
    });
  };
  const kinds = list => new Set(list).size;
  const left = see('tool_start', { tool: 'Read', station: 'microscope' }, 10), right = see('tool_start', { tool: 'Edit', station: 'computer' }, 20);
  assert.ok(kinds(left) > 3 && kinds(right) > 3);
  assert.notDeepEqual(left, right);
  assert.ok(left.every(f => f.includes('#62edff,')) && right.every(f => f.includes('#ff9b63,')), 'the colour of the tool');
  assert.equal(kinds(see('', {}, 30, true)), 1, 'reduced motion');
  assert.equal(kinds(see('', {}, 30, false, true)), 1, 'asleep');
});

test('a line shows who talks to whom, and where the user is', () => {
  const state = createState(), b = N.newBoard();
  event(state, 'main', 'prompt'); event(state, 'a1', 'agent_start', { label: 'Ann' });
  const { s } = state.sessions, chat = N.blocks.find(k => k.id === 'talk');
  // the name at the end outside of the board, or whether a line reaches the chip of Ann
  const seen = (at, links) => {
    N.populate(b, s, at, undefined, links); const list = [], pts = [], put = (x, y) => pts.push([x, y].join());
    const g = { measureText, fillText(t) { list.push(t); }, fillRect() {}, strokeRect() {}, beginPath() {}, stroke() {}, moveTo: put, lineTo: put };
    art.nodeLabels(g, b, I18N.en.island, 'Main agent', 1, 1, () => false, at + 10, false, sid => 'Session ' + sid);
    art.drawTalk(g, b, at + 10, false, false);
    const ann = N.toStation(b.chips.get('a1').box, chat)[0];
    return list.slice(Object.keys(N.blocks).length + 2).join() || (pts.includes([ann.x, ann.y].join()) ? '-> Ann' : pts.length ? 'lost' : '');
  };
  assert.equal(seen(ts), '');
  s.talk = { from: 'main', to: 'a1', kind: 'task', at: ts + 100 };
  assert.equal(seen(ts + 100), '-> Ann');
  assert.equal(seen(ts + 60_000), '', 'gone after a while');
  s.mail = { at: ts + 70_000, source: 'telegram' };
  assert.equal(seen(ts + 70_000), 'Telegram');
  s.mail = { at: ts + 90_000, source: 'terminal' };
  assert.equal(seen(ts + 90_000), 'Terminal');
  event(state, 'main', 'tool_start', { ts: ts + 110_000, tool: 'mcp__plugin_telegram_telegram__reply', station: 'tube' });
  assert.equal(seen(ts + 110_000), 'Telegram', 'the answer goes where the tool sends it');
  s.talk = { from: 'main', to: '', kind: 'task', at: ts + 130_000 };
  assert.equal(seen(ts + 130_000), 'Another agent');
  assert.equal(seen(ts + 130_500, [{ k: 'k', from: { sid: 's', aid: 'main' }, to: { sid: 'x', aid: 'main' }, kind: 'xsession', at: ts + 130_400 }]), 'Session x', 'the link tells it a moment later');
});

test('the picture of every tool moves while it is used, and only then', () => {
  for (const { id } of N.blocks) {
    const state = createState(), b = N.newBoard();
    event(state, 'main', 'tool_start', { tool: 'X', station: id }); N.populate(b, state.sessions.s, ts);
    const look = (now, still = false, asleep = false) => { const list = []; art.drawTools({ set fillStyle(c) { list.push(c); }, fillRect: (...r) => list.push(r.join()) }, b, now, a => a.station, still, asleep); return list.join(' '); };
    const { x, y, w, h } = N.blocks.find(k => k.id === id), all = Array.from({ length: 60 }, (_, i) => look(ts + i * 130));
    assert.ok(new Set(all).size > 1, id); assert.equal(look(ts, true) + look(ts, false, true), '');
    for (const r of all.join(' ').split(' ').filter(p => p.includes(',')).map(p => p.split(',').map(Number))) assert.ok(r[0] >= x && r[1] >= y && r[0] + r[2] <= x + w && r[1] + r[3] <= y + h, id + ' stays in its block');
  }
});

test('the face of the main agent shows that its last call failed', () => {
  const state = createState(), b = N.newBoard(), { s } = (event(state, 'main', 'tool_start', { tool: 'X', station: 'flask' }), state.sessions);
  const look = now => { const list = []; art.drawFace({ set fillStyle(c) { list.push(c); }, fillRect: (...r) => list.push(r.join()), beginPath() {}, rect: (...r) => list.push(r.join()), fill() {} }, b, now, a => a.station, true, false, 'cyan'); return list.join(' '); };
  N.populate(b, s, ts); const well = look(ts);
  event(state, 'main', 'tool_end', { ts: ts + 100, tool: 'X', station: 'flask', ok: false }); N.populate(b, s, ts + 100);
  assert.notEqual(look(ts + 200), well); assert.equal(look(ts + 5000), well, 'and gets over it');
});
