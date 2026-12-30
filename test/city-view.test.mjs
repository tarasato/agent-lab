// The stateful world renderer (public/city.js) driven in Node with a tiny fake DOM / canvas:
// relayout invalidation, arrivals, the info card, drag-vs-click, what the overlay draws, and the
// world of countries (one per session): repo districts, messengers, sleeping countries.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { I18N } from '../public/i18n.js';

// the browser loads '/lib/x.mjs' from the server root: map it to the repo's lib/
const LIB = new URL('../lib/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) { return s.startsWith('/lib/') ? next(${JSON.stringify(LIB)} + s.slice(5), c) : next(s, c); }`));

const texts = [];
/** What was filled as high as a beam into the sky: [x, y, width, height]. */
const beams = [];
/** What got an outline: [x, y, width, height, ink]. */
const outlines = [];
function fakeCtx() {
  const store = {};
  const p = new Proxy(store, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'measureText') return (s) => ({ width: String(s).length * 6 });
      if (k === 'fillText') return (s, x, y) => texts.push({ s: String(s), x, y, ink: t.fillStyle });
      if (k === 'fillRect') return (...r) => { if (r[3] > 500 && r[2] > 20 && r[2] < 200) beams.push(r); };
      if (k === 'strokeRect') return (...r) => outlines.push([...r, t.strokeStyle]);
      if (k === 'getImageData' || k === 'createImageData') return (x, y, w = 1, h = 1) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h });
      return () => p;
    },
    set(t, k, v) { t[k] = v; return true; },
  });
  return p;
}
function fakeEl(tag) {
  const handlers = {};
  let html = '';
  const el = {
    tag, style: {}, hidden: false, className: '', children: [], width: 300, height: 150, textContent: '', dataset: {},
    innerHTMLSets: 0,
    get innerHTML() { return html; },
    set innerHTML(v) { html = v; el.innerHTMLSets++; el.timeEl = { textContent: '' }; },
    setAttribute(k, v) { el[k] = v; },
    append(...xs) { el.children.push(...xs); for (const x of xs) x.parentElement = el; },
    addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
    fire(type, e) { for (const fn of handlers[type] || []) fn(e); },
    querySelector(sel) { if (sel === '.time') return html.includes('class="time"') ? el.timeEl : null; return fakeEl('x'); },
    getContext() { return el.ctx ||= fakeCtx(); },
    getBoundingClientRect() { return { left: 0, top: 0, right: el.width, bottom: tag === 'div' ? 30 : el.height, width: el.width, height: el.height }; },
    setPointerCapture() {},
    showModal() { el.open = true; },
    close() { el.open = false; },
    focus() {}, scrollIntoView() {}, querySelectorAll() { return []; },
  };
  return el;
}
const winHandlers = {};
globalThis.document = { createElement: (t) => fakeEl(t), activeElement: null };
globalThis.window = { devicePixelRatio: 1, addEventListener: (t, fn) => { (winHandlers[t] ||= []).push(fn); } };
globalThis.matchMedia = () => ({ matches: false });
globalThis.localStorage = { getItem: () => null, setItem() {} };

const { createWorld, MSG_MAX } = await import('../public/city.js');
const { lightOf, riverFlow } = await import('../public/city-art.js');
const { buildCity, pathClear } = await import('../lib/city.mjs');
const M = await import('../public/magic.js');
const N = await import('../public/node.js');

function harness({ w = 1280, h = 720, board = null, islands = false, mountJob } = {}) {
  let clock = 1_000_000;
  const state = { sessions: {}, links: [] };
  const view = fakeEl('canvas'); view.width = w; view.height = h;
  const wrap = fakeEl('div'); wrap.append(view);
  const intervals = [];
  const tips = [];
  const acts = [];
  const thoughts = [];
  const sent = [];
  let hides = 0;
  const realSetInterval = globalThis.setInterval;
  globalThis.setInterval = (fn) => { intervals.push(fn); return 0; };
  const city = createWorld({
    islands, view, T: I18N.en, now: () => clock,
    looks: () => ({ coat: '#336699', skin: '#ffddaa', hair: '#222222', phase: 0, hairStyle: 'short', goggles: null }),
    getState: () => state, getSession: (sid) => state.sessions[sid] || null, getNames: () => ({}), effectiveStation: (ag) => ag.station || 'console',
    showTip: (text, x, y) => tips.push({ text, x, y }), onAct: (act) => acts.push(act),
    openThoughts: (sid, aid) => thoughts.push([sid, aid]), hideTip: () => { hides++; },
    onSent: (...a) => sent.push(a), mountJob,
    ...(board ? { board } : {}),
  });
  globalThis.setInterval = realSetInterval;
  const [bar, card] = wrap.children.slice(1);
  city.setActive(true);
  return {
    city, view, card, bar, tips, acts, thoughts, sent, state, get hides() { return hides; },
    /** One session on the map (replaces all others). */
    set session(s) { state.sessions = s ? { [s.id]: s } : {}; }, get session() { return Object.values(state.sessions)[0] || null; },
    set sessions(list) { state.sessions = Object.fromEntries(list.map((s) => [s.id, s])); },
    get clock() { return clock; },
    tick(ms = 16, n = 1) { for (let i = 0; i < n; i++) { clock += ms; city.frame(ms / 1000); } },
    advance(ms) { clock += ms; },
    interval() { for (const fn of intervals) fn(); },
    touch(type, x, y, id = 1) { view.fire(type, { type, pointerId: id, pointerType: 'touch', clientX: x, clientY: y }); },
    /** A finger's tap, and the moment it waits for a second one. */
    tap(x, y) { this.touch('pointerdown', x, y); this.touch('pointerup', x, y); this.tick(16, 18); },
    board(sid) { return city.debug.banners.find((b) => b.sid === sid); },
    screenOf(key, dy = -10) { const p = city.debug.toScreen(key); return { x: p.x, y: p.y + dy * (view.width / city.debug.cam.w) }; },
  };
}

const agent = (id, i, extra = {}) => ({ id, kind: 'researcher', agentType: '', phase: '', batch: '', label: '', status: 'working', startedAt: 1_000_000 - 60_000 + i, tools: {}, station: 'console', ...extra });
const mkSession = (id, list, extra = {}) => {
  const agents = { main: { id: 'main', kind: 'head', status: 'working', startedAt: 1, station: 'console', tools: {} } };
  for (const a of list) agents[a.id] = a;
  return { id, agents, hasActivity: true, cwd: '/x', title: '', startedAt: 1, lastAt: 1_000_000, ended: false, repos: {}, homeRepo: '', ...extra };
};
const live = (h) => Object.values(h.session.agents).filter((a) => a.kind !== 'head' && a.status !== 'done');

test('workflow phase opens a timeline, finished rows open cards, then the board folds without clock rebuilds', () => {
  const h = harness({ islands: true, w: 1400, h: 960 });
  const sid = 'world-brimstone';
  h.session = mkSession(sid, [agent('a', 0, { label: 'audit', batch: 'wf_1', phase: 'Review' })]);
  h.tick(80, 20);
  const K = h.city.debug.countries.get(sid);
  Object.assign(h.session.agents.a, { status: 'done', outcome: 'failed', endedAt: h.clock });
  h.tick(80, 18);
  assert.equal(K.layerBuilds, 1);
  const dialog = h.view.parentElement.children.find(el => el.tag === 'dialog');
  const r = K.node.expansions[0].blocks[0].box, cam = h.city.debug.cam, k = h.view.width / cam.w;
  h.tap((K.wc.x + r.x + r.w / 2 - cam.x) * k, (K.wc.y + r.y + r.h / 2 - cam.y) * k);
  assert.ok(dialog.open);
  assert.match(dialog.innerHTML, /failed 1/);
  dialog.fire('click', { target: { closest: () => ({ dataset: { agent: 'a' } }) } });
  assert.equal(dialog.open, false);
  assert.match(h.card.innerHTML, /audit/);
  assert.match(h.card.innerHTML, /failed/);
  h.advance(600_000); h.tick();
  assert.equal(K.node.expansions.length, 0);
  h.bar.children.at(-1).fire('click', {});
  assert.match(dialog.innerHTML, /Recent runs/);
  assert.match(dialog.innerHTML, /wf_1/);
});

test('a block of a computer node tells what it stands for, who is there and which tools it counts; so does a house of a village', () => {
  const h = harness({ islands: true, w: 1500, h: 940 }), picker = h.bar.children[0], { stations, does } = I18N.en.island;
  const style = (v) => { picker.value = v; picker.fire('change'); h.tick(80, 20); };
  h.session = mkSession('s1', [agent('a', 0, { label: 'audit', station: 'talk' }), agent('b', 1, { label: 'page 2', station: 'talk', batch: 'wf_1', phase: 'Review' }), agent('c', 2, { label: 'gone', station: 'talk', status: 'done' })]);
  style('node');
  const at = (r) => { const { cam, countries } = h.city.debug, { wc } = [...countries.values()][0], k = h.view.width / cam.w; return [(wc.x + r.x + r.w / 2 - cam.x) * k, (wc.y + r.y + r.h / 2 - cam.y) * k]; };
  const block = (id) => N.blocks.find((b) => b.id === id);
  const mouse = (type, r) => { const [x, y] = at(r); h.view.fire(type, { type, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y }); };
  const click = (r) => { mouse('pointermove', r); mouse('pointerdown', r); mouse('pointerup', r); return h.card.innerHTML; };
  for (const b of N.blocks) {
    mouse('pointermove', b);
    assert.equal(h.tips.at(-1).text, `${stations[b.id]} — ${does[b.id]}`);
    outlines.length = 0; h.tick();
    assert.deepEqual(outlines.filter((r) => r[4] === '#eef8ff'), [[b.x, b.y, b.w, b.h, '#eef8ff']], b.id + ' alone has the white outline');
  }
  assert.match(click(block('talk')), /<b>Chat<\/b>[\s\S]*Talk to another agent[\s\S]*Here now \(2\)[\s\S]*audit[\s\S]*page 2[\s\S]*SendMessage/);
  assert.doesNotMatch(h.card.innerHTML, /gone/);
  assert.equal(h.city.debug.flySid, null, 'the view stays where it is');
  assert.match(click(block('microscope')), /<b>Read<\/b>[\s\S]*Nobody here[\s\S]*Grep/);
  assert.match(click(block('centrifuge')), /<b>Test<\/b>[\s\S]*Triggered by[\s\S]*npm test/);
  // the block of thinking says another word while the context is compacted
  assert.match(click(block('console')), /<b>Think<\/b>[\s\S]*Main agent/);
  h.session.agents.main.station = 'recycle'; h.tick(80, 2); h.interval();
  assert.match(h.card.innerHTML, /<b>Compact<\/b>[\s\S]*Main agent[\s\S]*PreCompact/);
  mouse('pointermove', block('flask')); mouse('pointermove', block('console'));
  assert.match(h.tips.at(-1).text, /^Compact — Shorten the context/);
  // the same island as a village: no block is left, and a house explains itself in the same way
  style('city');
  assert.ok(h.card.hidden);
  mouse('pointermove', h.city.debug.countries.get('s1').city.byId.guild);
  assert.match(h.tips.at(-1).text, /^Guild hall — Sub-agents are called here/);
});

test('a finger flies to a computer node first, then its blocks are large enough to tap or to hold', () => {
  const h = harness({ islands: true, w: 390, h: 700 }), picker = h.bar.children[0];
  h.sessions = ['a', 'b', 'c'].map((id, i) => mkSession(id, [agent('x', 1)], { startedAt: i }));
  picker.value = 'node'; picker.fire('change'); h.tick(80, 20); h.city.onKey({ key: '0' }); h.tick(80, 40);
  const at = (id) => { const { cam, countries } = h.city.debug, { wc } = countries.get('a'), k = h.view.width / cam.w, b = N.blocks.find((x) => x.id === id); return [(wc.x + b.x + b.w / 2 - cam.x) * k, (wc.y + b.y + b.h / 2 - cam.y) * k]; };
  const [x, y] = at('talk');
  h.view.fire('pointermove', { type: 'pointermove', pointerId: 9, pointerType: 'mouse', clientX: x, clientY: y });
  assert.match(h.tips.at(-1).text, /^Chat — /, 'a mouse is fine enough at any size');
  h.tap(x, y);
  assert.equal(h.city.debug.flySid, 'a');
  assert.deepEqual(h.acts, [], 'the socket beside it does not answer either');
  assert.doesNotMatch(h.card.innerHTML, /<b>Chat<\/b>/);
  h.tick(80, 60);
  h.tap(...at('talk'));
  assert.match(h.card.innerHTML, /<b>Chat<\/b>/);
  const timers = [], realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => { timers.push(fn); return 0; };
  try {
    h.touch('pointerdown', ...at('tube'));
    timers.shift()(); // held long enough
  } finally { globalThis.setTimeout = realSetTimeout; }
  assert.match(h.tips.at(-1).text, /^MCP — Use a tool of another program/);
  h.touch('pointerup', ...at('tube')); h.tick(16, 30);
  assert.match(h.card.innerHTML, /<b>Chat<\/b>/, 'holding is no tap');
});

test('node: no actors, paths or walkers, stable cached packages, chip, board and +N taps', () => {
  const h = harness({ islands: true, w: 1500, h: 940 });
  const sid = 'world-brimstone';
  h.session = mkSession(sid, Array.from({ length: 67 }, (_, i) => agent('a' + i, i, { label: 'worker ' + i })));
  h.state.links.push({ k: 'local', at: h.clock, kind: 'send', from: { sid, aid: 'main' }, to: { sid, aid: 'a5' } });
  h.tick(80, 18);
  const K = h.city.debug.countries.get(sid);
  assert.equal(K.node.chips.size, 65);
  assert.equal(K.node.more.length, 3);
  assert.equal(K.actors.size + K.spawnQueue.length + K.spots.size + K.city.grid.walk.length + K.city.roads.length, 0);
  assert.equal(K.layerBuilds, 1);
  const tap = ({ x, y }) => h.tap(x, y);
  const local = (x, y) => {
    const cam = h.city.debug.cam, k = h.view.width / cam.w;
    return { x: (K.wc.x + x - cam.x) * k, y: (K.wc.y + y - cam.y) * k };
  };
  tap(h.city.debug.toScreen(sid + '/a5'));
  assert.deepEqual(h.thoughts.at(-1), [sid, 'a5']);
  assert.match(h.card.innerHTML, /worker 5/);
  tap(h.city.debug.toScreen(sid + '/main'));
  assert.deepEqual(h.thoughts.at(-1), [sid, 'main']);
  const r = K.node.overflow;
  tap(local(r.x + r.w / 2, r.y + r.h / 2));
  assert.equal(h.city.debug.selected.kind, 'overflow');
  assert.match(h.card.innerHTML, /worker 66/);
  tap(local(370, 310));
  assert.equal(h.city.debug.flySid, sid);
  assert.match(h.card.innerHTML, /data-style="random"/);
  const click = style => h.card.fire('click', { target: { closest: () => ({ dataset: { style } }) } });
  click('city'); h.tick();
  assert.ok(K.actors.size && !K.node);
  click('random'); h.tick();
  assert.equal(K.actors.size, 0);
  assert.equal(K.node.chips.size, 65);
  const picker = h.bar.children[0];
  picker.value = 'city'; picker.fire('change'); h.tick();
  assert.ok(!K.node);
  picker.value = 'node'; picker.fire('change'); h.tick();
  assert.equal(K.actors.size, 0);
});

test('node: its lines and what runs there can be heard, a town and a sleeping node cannot', () => {
  const h = harness({ islands: true, w: 1500, h: 940 }), sid = 'world-brimstone';
  h.session = mkSession(sid, [agent('a', 0), agent('b', 1)]);
  h.tick(80, 6);
  const { a, b } = h.session.agents, work = () => h.city.ears(0.5)[1].find((p) => p.sid === sid).work;
  /** Something happens now. */
  const news = (f) => { h.advance(100); f(h.clock); h.session.lastAt = h.clock; h.city.frame(0.1); };
  assert.deepEqual([h.sent, work()], [[], []], 'nothing yet');
  news((at) => { Object.assign(a, { station: 'computer', toolAt: at }); Object.assign(b, { station: 'microscope', toolAt: at }); });
  assert.equal(h.sent.length, 1, 'two lines that blink at once are one signal');
  const [from, flashes, failed] = h.sent[0], K = h.city.debug.countries.get(sid), [read, edit] = ['microscope', 'computer'].map((id) => work().find((w) => w.station === id));
  assert.deepEqual([from, failed, flashes.length, work().length, read.calls, edit.calls], [sid, false, 4, 2, 1, 1]);
  assert.ok(K.wc.x < read.x && read.x < edit.x && edit.x < K.wc.x + K.city.w, 'each where its station is');
  h.tick(80, 20);
  assert.equal(h.sent.length, 1, 'once for each call');
  news((at) => { a.result = { station: 'computer', ok: false, at }; });
  assert.deepEqual([h.sent.length, h.sent[1][2]], [2, true]);
  assert.deepEqual(work().map((w) => w.station), ['microscope'], 'this one is over');
  const all = (status) => { for (const x of Object.values(h.session.agents)) x.status = status; };
  all('idle'); h.session.lastAt = 1; h.advance(700_000); h.city.frame(0.1);
  assert.deepEqual([h.sent.length, work()], [2, undefined], 'quiet for long: it sleeps');
  const picker = h.bar.children[0]; picker.value = 'city'; picker.fire('change');
  news(() => all('working'));
  news((at) => { a.toolAt = at; });
  assert.deepEqual([h.sent.length, work()], [2, undefined], 'a town has bells instead');
});

test('city view: a pruned agent replaced by a new one (same street size) gets the new one a house', () => {
  const h = harness();
  h.session = mkSession('s1', [agent('a1', 1), agent('a2', 2)]);
  h.tick(16, 30);
  for (const a of live(h)) assert.ok(h.city.debug.city.houses[a.id], `house for ${a.id}`);
  // prune drops a1 while a3 is spawned: the commons is still 2
  h.session = mkSession('s1', [agent('a2', 2), agent('a3', 3)]);
  h.tick(16, 60);
  const { city, actors } = h.city.debug;
  assert.ok(city.houses.a3, 'the new agent has a house');
  assert.equal(city.houses.a1, undefined, 'the pruned agent has none');
  const a3 = actors.get('s1/a3');
  assert.ok(a3, 'a3 arrived');
  assert.equal(a3.destKey, 'home', 'a3 walks home, not to the guild portal');
});

test('city view: switching to another session of the same shape houses its agents', () => {
  const h = harness();
  h.session = mkSession('s1', [agent('a1', 1), agent('a2', 2), agent('a3', 3)]);
  h.tick(16, 40);
  h.session = mkSession('s2', [agent('b1', 1), agent('b2', 2), agent('b3', 3)]);
  h.tick(16, 60);
  const { city, actors } = h.city.debug;
  for (const id of ['b1', 'b2', 'b3']) {
    assert.ok(city.houses[id], `house for ${id}`);
    assert.equal(actors.get('s2/' + id).destKey, 'home', `${id} goes home`);
  }
  assert.equal([...actors.keys()].filter((k) => k.startsWith('s1/')).length, 0, 'the old session left');
});

test('city view: the workflow quarter sign is drawn even when zoomed out to the whole city', () => {
  const h = harness({ w: 800, h: 450 });
  const list = Array.from({ length: 24 }, (_, i) => agent('w' + i, i, { phase: ['Build', 'Review', 'Fix'][i % 3], batch: 'wf1', label: 'impl:A' + i }));
  h.session = mkSession('s1', list);
  h.tick(16, 10);
  h.city.onKey({ key: '0' }); // overview
  texts.length = 0;
  h.tick(16, 1);
  const drawn = texts.map((t) => t.s);
  assert.ok(drawn.some((s) => s.startsWith('WORKFLOW 1')), `quarter sign drawn (got ${drawn.filter((s) => /WORKFLOW|BUILD|REVIEW|FIX/.test(s)).join(' | ')})`);
  for (const ph of ['BUILD', 'REVIEW', 'FIX']) assert.ok(drawn.some((s) => s.startsWith(ph)), `${ph} plaque drawn`);
  assert.ok(!drawn.some(s => s.includes('failed 0')));
  for (const a of list) if (a.phase === 'Build') Object.assign(a, { status: 'done', endedAt: h.clock });
  list[0].outcome = 'failed';
  h.session.lastAt = h.clock;
  texts.length = 0;
  h.tick(100);
  const build = texts.find(t => t.s.startsWith('BUILD')).s;
  assert.match(build, /failed 1/);
  assert.doesNotMatch(build, /working 0/);
  assert.ok(texts.some(t => /^WORKFLOW 1 .*failed 1/.test(t.s)));
});

test('city view: a workflow run shows its own name on the sign, the board and the card, also when the name comes later', () => {
  const h = harness();
  const id = 'wf_100797c5-2b6';
  h.session = mkSession('s1', [agent('a1', 1, { phase: 'Build', batch: id })]);
  h.tick(16, 10);
  h.city.focusAgent('a1');
  h.city.onKey({ key: '0' }); // the board stands on the map: in view with its whole island
  const drawn = () => { h.advance(5000); h.tick(16, 2); texts.length = 0; h.tick(16, 1); h.interval(); return texts.map((t) => t.s); };
  let now = drawn();
  assert.ok(now.some((s) => s.startsWith('WORKFLOW 1 · ')) && now.includes(id + ' '), 'without a name: a number on the map, the whole id on the board');
  assert.match(h.card.innerHTML, /Workflow 1/);
  h.session.workflow = [{ ts: h.clock, batch: id, label: 'records-last-mends' }];
  now = drawn();
  assert.ok(now.some((s) => s.startsWith('RECORDS-LAST-MENDS · ')), 'sign on the map');
  assert.ok(now.includes('records-last-mends '), 'row on the board');
  assert.match(h.card.innerHTML, /records-last-mends/);
  assert.doesNotMatch(h.card.innerHTML, /Workflow 1/);
});

test('village: every house has a sign in the words of a computer node; it is lit while somebody works there, and at once when a call comes in', () => {
  const h = harness();
  const words = { ...I18N.en.island.stations, ...I18N.en.island.places };
  const people = [agent('a', 0, { station: 'microscope' }), agent('b', 1, { station: 'microscope' }), agent('c', 2)];
  h.session = mkSession('s1', people);
  h.tick(50, 600); // both readers have walked to the library
  const signs = () => { texts.length = 0; h.tick(); return Object.fromEntries(Object.entries(words).map(([id, w]) => [id, texts.find((t) => t.s === w || t.s.startsWith(w + ' ×'))]).filter(([, t]) => t)); };
  let on = signs();
  assert.deepEqual(Object.keys(on).sort(), ['antenna', 'centrifuge', 'computer', 'console', 'flask', 'gate', 'microscope', 'rocket', 'summon', 'tavern', 'tube'], 'no house without its sign');
  assert.match(on.microscope.s, /×2$/, 'two agents read');
  const lit = on.microscope.ink;
  assert.notEqual(on.rocket.ink, lit, 'nobody ships: a plain sign');
  assert.notEqual(on.flask.ink, lit);
  Object.assign(h.session.agents.c, { station: 'flask', toolAt: h.clock });
  on = signs();
  assert.equal(on.flask.ink, lit, 'lit before the agent has walked there');
  assert.equal(on.microscope.ink, lit);
  assert.notEqual(on.rocket.ink, lit);
});

const job = (id, more = {}) => ({ id, aid: 'main', kind: 'shell', label: 'Job ' + id, station: 'flask', at: 1_000_000 - 65_000, endedAt: null, state: 'running', ...more });
/** What the page writes on the map at this moment. */
const written = (h) => { texts.length = 0; h.tick(); return texts.map((t) => t.s); };

test('village: every job in the background has a golem in the yard, with a board that tells more from close by', () => {
  const h = harness(), run = I18N.en.island.stations.flask, test = I18N.en.island.stations.centrifuge, title = I18N.en.jobs.title;
  h.session = mkSession('s1', [agent('a', 0, { station: 'console', label: 'Chef' })]);
  h.tick(50, 40);
  h.city.onKey({ key: '0' });
  h.tick(16, 40);
  const ink = (word) => { written(h); return texts.find((t) => t.s === word || t.s.startsWith(word + ' ×'))?.ink; };
  const plain = ink(run), K = h.city.debug.countries.get('s1');
  assert.equal(K.city.yard, null, 'no yard before the first job');
  h.session.background = [job('b1', { aid: 'a', n: 6, of: 24 }), job('b2', { said: h.clock - 5000 }), job('t', { station: 'centrifuge', said: h.clock - 5000, last: 'map 7 of the harbour is drawn' })];
  h.session.lastAt = h.clock; h.tick(16, 40);
  h.city.onKey({ key: '0' }); h.tick(16, 1);
  const { yard } = K.city;
  assert.ok(yard && written(h).includes(title + ' ×3'));
  assert.notEqual(ink(run), plain, 'the house of that work is lit, although no agent stands there');
  assert.equal(ink(run), ink(test));
  assert.deepEqual(K.seats.map((j) => j?.id), ['b1', 'b2', 't']);
  assert.ok(!pathClear(K.city.grid, { x: yard.x - 8, y: yard.y + 40 }, [{ x: yard.x + yard.w + 4, y: yard.y + 40 }]), 'nobody walks through it');
  /** Close up at a golem. */
  const near = (id) => { h.city.focusJob(id); h.tick(16, 60); return written(h); };
  const seen = near('b1');
  for (const s of ['Job b1', '6/24']) assert.ok(seen.includes(s), s + ' in ' + seen.join(' | '));
  assert.ok(!seen.some((s) => /%|~|left/.test(s)), 'no estimate for the one that does not say');
  assert.match(h.card.innerHTML, /Job b1/);
  assert.match(h.card.innerHTML, /running · 6\/24/);
  assert.match(h.card.innerHTML, /Started by Chef/);
  assert.ok(near('b2').some((s) => /^last output \d+s ago$/.test(s)));
  const told = near('t'), text = told.slice(told.indexOf('Job t'));
  assert.ok(text.includes('map 7 of the harbour is drawn') && text.some((s) => /^\d+s ago$/.test(s)), text.join(' | '));
  assert.match(h.card.innerHTML, /<code [^>]*>map 7 of the harbour is drawn</);
  near('b1');
  // its end rings at the house; the golem stays at its place for ten minutes, and nobody else moves
  const { rang } = K, before = rang?.alchemy ?? -Infinity;
  Object.assign(h.session.background[0], { state: 'failed', endedAt: h.clock }); h.session.lastAt = h.clock; h.tick(16, 2);
  assert.ok((K.rang.alchemy ?? -Infinity) > before, 'the sign blinks');
  assert.ok(written(h).includes('failed · 6/24'));
  h.advance(601_000); h.session.lastAt = h.clock; h.tick(16, 2);
  assert.deepEqual(K.seats.map((j) => j?.id), [undefined, 'b2', 't']);
  h.session.background.push(job('b9', { at: h.clock })); h.tick(16, 2);
  assert.deepEqual(K.seats.map((j) => j?.id), ['b9', 'b2', 't'], 'a new one takes the free plate');
  h.session.background = []; h.session.lastAt = h.clock; h.tick(16, 2);
  assert.equal(K.city.yard, null, 'nothing is left to tell');
});

/** A village whose animations follow the clock of the test. `result`: how the last call of its main agent ended. */
function village(t, list = [], result) {
  const h = harness();
  t.mock.method(performance, 'now', () => h.clock);
  h.session = mkSession('s1', list);
  h.session.agents.main.result = result;
  h.tick(); h.city.onKey({ key: '0' }); // all of it in view
  const K = () => h.city.debug.countries.get('s1');
  /** Time goes by, and somebody does something every now and then. */
  const pass = (ms) => { for (const end = h.clock + ms; h.clock < end;) { h.session.lastAt = h.clock; h.tick(Math.min(20, end - h.clock)); } };
  return { h, K, pass, main: h.session.agents.main, beam: () => { beams.length = 0; pass(20); return beams.length > 0; } };
}

test('village: the pad of the skyport charges while something is pushed, then its light goes up into the sky, once; a failed push sends nothing', (t) => {
  const { h, K, pass, main, beam } = village(t, [], { station: 'rocket', ok: true, at: 999_000 }), ship = I18N.en.island.stations.rocket;
  const ink = () => { written(h); return texts.find((x) => x.s === ship).ink; };
  const start = () => { Object.assign(main, { station: 'rocket', toolAt: h.clock }); return h.clock; };
  const end = (ok) => { main.result = { station: 'rocket', ok, at: h.clock }; main.station = 'console'; };
  pass(3000);
  const plain = ink();
  assert.deepEqual([K().port.charge, K().port.shots, beam()], [null, [], false], 'what was over before the page opened is no news');
  // it runs
  const from = start();
  pass(5000);
  assert.deepEqual([K().port.charge, beam()], [from, false]);
  assert.notEqual(ink(), plain, 'the sign is lit, wherever the agent stands');
  // it is over
  end(true); pass(40);
  assert.equal(K().port.charge, null, 'all of it is let go');
  pass(300);
  assert.ok(beam());
  const pad = M.padOf(K().city.byId.skyport), [x, y, w, high] = beams[0];
  assert.ok(Math.abs(x + w / 2 - pad.x) <= 1 && Math.abs(y + high - pad.y) <= 1, 'it stands on the pad');
  pass(M.BEAM_MS);
  assert.ok(!beam());
  pass(M.TRIP_MS);
  assert.deepEqual([K().port.shots, beam()], [[], false], 'once');
  // over in no time: it is charged for a moment first
  start(); h.advance(30); end(true); pass(M.CHARGE_MIN - 200);
  assert.ok(K().port.charge !== null && !beam());
  pass(600);
  assert.ok(beam());
  pass(M.TRIP_MS);
  // failed
  start(); pass(2000); end(false); pass(300);
  assert.deepEqual([K().port.shots.map((s) => s.ok), K().port.charge, beam()], [[false], null, false]);
  pass(M.TRIP_MS);
  // a page in the background sees nothing for a while: no light for old news
  start(); pass(100); end(true); h.advance(60_000); pass(3000);
  assert.deepEqual([K().port.shots, K().port.charge, beam()], [[], null, false]);
});

test('village: a push in the background charges the pad until it is over, however early its call returned', (t) => {
  const { h, K, pass, main, beam } = village(t);
  pass(100);
  Object.assign(main, { station: 'rocket', toolAt: h.clock }); const at = h.clock;
  pass(M.CHARGE_MIN + 3000); // its call is over since long, without a result, and the lab has not looked for jobs yet
  assert.deepEqual([K().port.shots, K().port.charge, beam()], [[], at, false], 'nobody knows how it ends');
  h.session.background = [job('d', { station: 'rocket', at })]; main.station = 'console';
  pass(20_000);
  assert.deepEqual([K().port.charge, beam()], [at, false]);
  Object.assign(main, { station: 'rocket', toolAt: h.clock }); pass(2000);
  main.result = { station: 'rocket', ok: true, at: h.clock }; main.station = 'console'; const pushed = h.clock; pass(300);
  assert.ok(beam() && K().port.charge >= pushed, 'a push meanwhile: its light goes up, and the pad starts again');
  pass(M.TRIP_MS);
  Object.assign(h.session.background[0], { state: 'done', endedAt: h.clock - 6000 }); pass(300);
  assert.ok(beam(), 'the news of its end may be some seconds old');
  pass(M.TRIP_MS);
  h.session.background.push(job('e', { station: 'rocket', at: h.clock })); pass(2000);
  assert.ok(K().port.charge);
  Object.assign(h.session.background[1], { state: 'stopped', endedAt: h.clock }); pass(300);
  assert.deepEqual([K().port.shots, K().port.charge, beam()], [[], null, false], 'stopped: the light just goes out');
  h.session.background.push(job('f', { station: 'rocket', at: h.clock })); pass(2000);
  Object.assign(h.session.background[2], { state: 'failed', endedAt: h.clock }); pass(300);
  assert.deepEqual([K().port.shots.map((s) => s.ok), beam()], [[false], false]);
});

test('while a push runs its light stays at the pad: only a success goes up into the sky', () => {
  /** How far a picture reaches above the pad. */
  const reach = (draw) => {
    const p = { x: 200, y: 900 }, kept = [], light = { addColorStop() {} };
    let ty = 0, sy = 1, top = p.y;
    const up = (y) => { top = Math.min(top, ty + y * sy); }, at = (_, y) => up(y);
    const calls = {
      save: () => kept.push([ty, sy]), restore: () => { [ty, sy] = kept.pop(); }, translate: (_, y) => { ty += y * sy; }, scale: (_, y) => { sy *= y; },
      fillRect: at, moveTo: at, lineTo: at, ellipse: (x, y, rx, ry) => up(y - ry), createRadialGradient: () => light, createLinearGradient: () => light,
    };
    draw(new Proxy({}, { get: (_, k) => calls[k] || (() => {}), set: () => true }), p);
    return p.y - top;
  };
  for (const still of [false, true]) {
    for (let ms = 0; ms < 60_000; ms = ms * 1.3 + 40) for (const draw of [M.drawPadCharge, M.drawGathering]) assert.ok(reach((g, p) => draw(g, p, ms, still)) < 100, `${draw.name} at ${ms}`);
    assert.ok(reach((g, p) => M.drawBeam(g, p, 1000, still)) >= M.BEAM_H);
    assert.ok(reach((g, p) => M.drawMisfire(g, p, 100, still)) < 100);
  }
});

test('village: called agents rise out of a magic circle, each on a place of its own, and go to work when they stand', (t) => {
  const { h, K, pass } = village(t, [agent('old', 0)]);
  pass(400);
  assert.ok(!K().circle && K().actors.get('s1/old').riseAt === undefined, 'who was there before is at home');
  const call = (...ids) => ids.forEach((id, i) => { h.session.agents[id] = agent(id, i, { startedAt: h.clock, station: 'microscope', label: 'Smith ' + id }); });
  const from = h.clock, { portal } = K().city;
  call('a', 'b', 'c');
  pass(860);
  const crew = ['a', 'b', 'c'].map((id) => K().actors.get('s1/' + id)), places = () => crew.map((a) => [a.x, a.y]), first = places();
  assert.ok(K().circle.from - from <= 40, 'the circle opens at once');
  assert.ok(crew[0].riseAt >= K().circle.from + M.OPEN_MS, 'and the first one comes when it is drawn');
  assert.ok(crew.every((a, i) => !i || a.riseAt - crew[i - 1].riseAt >= 160), 'one after another');
  assert.ok(K().circle.turn > 0.2 && K().circle.turn < 1.3, 'it turns slowly, however long the page is open');
  assert.ok(first.every(([x, y]) => Math.hypot((x - portal.x) / 46, (y - portal.y - 8) / 16) < 1), 'inside of it');
  assert.ok(first.every(([x, y], i) => first.every(([p, q], j) => i === j || Math.hypot(x - p, y - q) >= 6)), 'nobody in somebody else');
  pass(crew[0].riseAt + M.RISE_MS + M.STAND_MS - h.clock - 60);
  assert.deepEqual(places(), first, 'nobody walks before they stand');
  pass(crew[2].riseAt + M.RISE_MS + M.STAND_MS - h.clock + M.CLOSE_MS + 60);
  assert.equal(K().circle, null, 'it closes behind the last one');
  pass(4000);
  assert.ok(places().every(([x, y], i) => Math.hypot(x - first[i][0], y - first[i][1]) > 40), 'off to work');
  // the name comes with the head, not before
  call('d');
  pass(M.OPEN_MS + 150);
  assert.ok(!written(h).includes('Smith d'));
  pass(M.RISE_MS * 0.8);
  assert.ok(written(h).includes('Smith d'));
});

test('the light of a push is one steady picture with reduced motion; who is called leaps out of the ground', () => {
  const paint = (draw) => { const calls = [], g = new Proxy({}, { get: (_, k) => (...a) => { calls.push([k, ...a]); return g; }, set: (_, k, v) => { calls.push([k, typeof v === 'object' ? 'light' : v]); return true; } }); draw(g); return calls; };
  const at = { x: 200, y: 900 }, pictures = {
    pad: (g, ms, still) => M.drawPadCharge(g, at, 600_000 + ms, still), gathering: (g, ms, still) => M.drawGathering(g, at, 600_000 + ms, still), beam: (g, ms, still) => M.drawBeam(g, at, 500 + ms, still),
  };
  for (const [name, draw] of Object.entries(pictures)) {
    assert.notDeepEqual(paint((g) => draw(g, 100, false)), paint((g) => draw(g, 400, false)), name + ' moves');
    assert.deepEqual(paint((g) => draw(g, 100, true)), paint((g) => draw(g, 400, true)), name + ' stands still');
  }
  assert.deepEqual([paint((g) => M.drawBeam(g, at, -1, false)), paint((g) => M.drawBeam(g, at, M.BEAM_MS, false))], [[], []]);
  // the light streams in: from one picture to the next hardly any of it jumps, also after an hour
  const motes = (ms) => paint((g) => M.drawGathering(g, at, ms, false)).filter(([k, , , w, h]) => k === 'fillRect' && w === 3 && h === 3);
  for (const ms of [100, 1500, 3_600_000]) {
    const now = motes(ms), next = motes(ms + 16), on = now.filter(([, x, y]) => next.some(([, p, q]) => Math.hypot(x - p, y - q) <= 4)).length;
    assert.ok(now.length >= 16 && on >= now.length * 0.9, `${on} of ${now.length} at ${ms}`);
  }
  // out of the ground, a little too far, and down on it
  const way = Array.from({ length: 21 }, (_, i) => M.riseOf(M.RISE_MS * i / 20));
  assert.deepEqual([M.riseOf(-5), way[0], way[20], M.riseOf(9999)].map((v) => Math.round(v * 1000) / 1000), [0, 0, 1, 1]);
  assert.ok(Math.max(...way) > 1.02 && Math.max(...way) < 1.12);
});

test('ley-line: a comet for every agent at work, faster with the load, one back for the network; dim and still asleep', () => {
  const path = { pts: [{ x: 0, y: 0 }, { x: 1000, y: 0 }], length: 1000, connector: 0, at: (d) => ({ x: d, y: 0 }) };
  /** The picture, how far along the white heads are, and the widest stroke. */
  const paint = (seconds, extra, still = false, line = path) => {
    const calls = [], heads = [], s = {};
    const g = new Proxy({}, { set: (_, k, v) => { s[k] = v; return true; }, get: (_, k) => (...a) => {
      if (k === 'fillRect' && s.fillStyle === 'rgba(255,255,255,1)') heads.push(Math.round(a[0] + a[2] / 2));
      calls.push([k, ...a, String(s.strokeStyle), s.lineDashOffset]); s.widest = Math.max(s.widest || 0, s.lineWidth || 0);
      return { addColorStop() {} };
    } });
    M.drawLeyLine(g, line, seconds, { color: '#336699', sleeping: false, working: 0, cpu: 0, down: 0, messages: [], flow: M.createFlow(0), unit: 1, ...extra }, still);
    return { calls, heads, widest: s.widest };
  };
  assert.deepEqual(paint(0, {}).heads, []);
  assert.deepEqual(paint(0, { working: 4 }).heads.sort((a, b) => a - b), [0, 250, 500, 750]);
  assert.equal(paint(0, { working: 40 }).heads.length, 6);
  // one line, a picture every 40 ms: whatever the load, the agents and the network do, nothing on it ever jumps
  const run = (n, extra, flow = M.createFlow(0), from = 0) => { let p; for (let i = 0; i <= n; i++) p = paint(5000 + from + i * 0.04, { flow, ...(typeof extra === 'function' ? extra(i) : extra) }).heads; return p; };
  assert.ok(run(20, { working: 1, cpu: 1 })[0] > run(20, { working: 1 })[0], 'faster under load');
  assert.ok(run(10, { down: 1 })[0] > run(20, { down: 1 })[0], 'the network runs back');
  const flow = M.createFlow(0.3); let was = null;
  for (let i = 0; i < 3000; i++) {
    M.flowOn(flow, 5000 + i * 0.04, Math.floor(i / 40) % 7, 0.12 + 0.35 * ((i * 7 % 10) / 10), (i >> 6) % 2);
    const at = [...flow.out, flow.back].map((c) => ({ ...c }));
    was?.forEach((c, j) => { const d = at[j].u - c.u; assert.ok((d >= 0 && d < 0.03) || at[j].u < 0.03, 'a jump'); if (at[j].on !== c.on) assert.ok(at[j].u < 0.03, 'it comes and goes at an end'); });
    was = at;
  }
  M.flowOn(flow, 9999, 1, 0.12); assert.ok(flow.out.every((c, j) => (c.u - was[j].u + 1) % 1 <= 0.031), 'nor after the page slept');
  assert.deepEqual(paint(3, { messages: [{ u: 0.3, inbound: true }] }).heads, [300]);
  assert.equal(paint(0, { unit: 3 }).widest, 3 * paint(0, {}).widest, 'it shows from afar');
  assert.equal(paint(0, { unit: 9 }, false, { ...path, length: 440 }).widest, 2 * paint(0, {}).widest, 'but its light never covers a short line');
  const busy = { working: 2, down: 1, messages: [{ u: 0.3, inbound: true }] };
  assert.notDeepEqual(run(5, busy), run(15, busy));
  assert.deepEqual(paint(1, busy, true).calls, paint(2, busy, true).calls, 'reduced motion: one picture');
  assert.equal(paint(1, busy, true).heads.length, 4);
  assert.deepEqual(paint(1, { ...busy, sleeping: true }).calls, paint(2, { ...busy, sleeping: true }).calls);
  assert.deepEqual(paint(1, { ...busy, sleeping: true }).heads, []);
});

test('a village has a ley-line that ends in a crystal of the Datacenter, a computer node a fibre with a plug; only the fibres are in the way of a board', async () => {
  const h = harness({ islands: true, w: 2560, h: 1440 }), picker = h.bar.children[0];
  h.sessions = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => mkSession(id, [agent('x', 1)], { startedAt: i, country: { name: id, key: 'k' + id } }));
  const show = (style) => { picker.value = style; picker.fire('change'); h.tick(16, 30); h.city.onKey({ key: '0' }); h.tick(16, 60); return h.city.debug.links.map((l) => l.ley); };
  assert.deepEqual(show('node'), Array(6).fill(false));
  assert.deepEqual(show('city'), Array(6).fill(true));
  const { cam, countries, board } = h.city.debug, k = h.view.width / cam.w;
  for (const { sid, wc, city } of countries.values()) assert.ok(Math.abs(h.board(sid).x - (wc.x + city.land.x - cam.x) * k) < 1.5, sid + ': on the west end of its coast, whatever crosses the sky');
  const { renderBoardAt, createHistory } = await import('../public/btop.js');
  const inks = (country) => {
    const seen = new Set(), g = new Proxy({ measureText: () => ({ width: 10 }) }, { get: (o, key) => o[key] ?? (() => ({ addColorStop() {} })), set: (_, key, v) => { if (key === 'fillStyle') seen.add(v); return true; } });
    renderBoardAt(g, { x: 0, y: 0, s: 1 }, board.L, createHistory(), { t: 1, countries: [{ sid: 'a', name: 'a', color: '#123456', working: 1, idle: 0, waiting: 0, sleeping: false, ...country }] });
    return ['#b8862e', '#9aaabd', '#123456'].map((ink) => seen.has(ink)); // gold, steel, the colour of the country
  };
  assert.deepEqual([inks({ ley: true }), inks({ ley: true, sleeping: true }), inks({})], [[true, false, true], [true, false, false], [false, true, true]]);
});

test('village: a sleeping town shows the houses where something still runs, and only those', () => {
  const h = harness(), { flask, microscope } = I18N.en.island.stations;
  h.session = mkSession('s1', [agent('a', 0, { status: 'done', endedAt: 1 })], { lastAt: 1, background: [job('b1')] });
  h.session.agents.main.status = 'idle';
  h.tick(50, 40); h.city.onKey({ key: '0' }); h.tick(16, 40);
  const K = h.city.debug.countries.get('s1');
  assert.ok(K.sleeping);
  const now = written(h);
  assert.ok(now.some((s) => s.startsWith(flask)) && !now.some((s) => s.startsWith(microscope)), now.join(' | '));
  assert.ok(K.golems.has('b1') && now.some((s) => s.startsWith(I18N.en.jobs.title)), 'and the golem works on');
  Object.assign(h.session.background[0], { state: 'done', endedAt: h.clock - 61_000 }); h.tick(16, 2);
  assert.ok(!written(h).some((s) => s.startsWith(flask)));
});

test('background jobs: a row each on the herald board and a card each on a node; a tap tells more', () => {
  for (const islands of [false, true]) {
    const h = harness({ islands, w: 1500, h: 940 }), sid = 'world-brimstone', tapped = (r) => { h.tap(r.x + r.w / 2, r.y + r.h / 2); return h.card.innerHTML; };
    h.session = mkSession(sid, [agent('a', 0)], { background: [job('b1', { n: 6, of: 24 }), job('b2', { label: 'A name that is much too long for one row of the board' }), job('b3', { state: 'done', endedAt: 1_000_000 - 5000, last: 'all maps are drawn' }), job('b4', { state: 'done', endedAt: 1_000_000 - 9000 }), job('b5', { state: 'done', endedAt: 1_000_000 - 70_000 })] });
    h.tick(80, 20); h.city.onKey({ key: '0' }); h.tick(16, 40);
    const now = written(h), rows = now.filter((s) => s.startsWith('⚙ '));
    assert.deepEqual([rows.length, rows[0], rows[2]], [3, '⚙ Job b1 ', '⚙ Job b3 ']);
    assert.match(rows[1], /^⚙ A name .*… $/);
    assert.ok(now.includes(' +1'), 'one more: the one that ended over a minute ago is no longer told');
    const last = now.indexOf('⚙ Job b3 ');
    assert.deepEqual(now.slice(last + 2, last + 6), ['[', 'all maps are drawn', '] ', 'done']);
    const at = (word) => texts.find((t) => t.s === word), hit = (t) => ({ x: t.x + 4, y: t.y - 1, w: 2, h: 2 });
    assert.match(tapped(hit(at('⚙ Job b1 '))), /Job b1[\s\S]*running · 6\/24[\s\S]*Started by/);
    if (!islands) continue;
    const K = h.city.debug.countries.get(sid), { slots } = K.node.bay;
    assert.deepEqual(slots.map((p) => p.job.id), ['b1', 'b2', 'b3', 'b4']);
    const onScreen = (r) => { const cam = h.city.debug.cam, k = h.view.width / cam.w; return { x: (K.wc.x + r.x - cam.x) * k, y: (K.wc.y + r.y - cam.y) * k, w: r.w * k, h: r.h * k }; };
    assert.match(tapped(onScreen(slots[2].box)), /Job b3[\s\S]*done/);
    assert.equal(h.city.debug.selected.kind, 'job');
    h.city.focusJob('b2'); h.tick(16, 60);
    const box = onScreen(slots[1].box);
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.w <= h.view.width && box.y + box.h <= h.view.height, 'its card is in view');
    assert.match(h.card.innerHTML, /much too long/);
    h.session.background = []; h.interval();
    assert.ok(h.card.hidden, 'a job that nobody remembers has no card');
  }
});

test('background jobs: the card has room for what the page reads about one; the same tap again closes it', () => {
  const mounted = [], h = harness({ islands: true, w: 1500, h: 940, mountJob: (host, sid, j) => mounted.push([sid, j.id]) }), sid = 'world-brimstone';
  h.session = mkSession(sid, [], { background: [job('b1', { last: 'ready', said: 990_000 }), job('b2', { n: 6, of: 24 })] });
  h.tick(80, 20); h.city.onKey({ key: '0' }); h.tick(16, 40);
  const tap = (word) => { written(h); const t = texts.find((x) => x.s === word); h.tap(t.x + 4, t.y - 1); return h.card; };
  assert.match(tap('⚙ Job b1 ').innerHTML, /Job b1[\s\S]*"sub st">running<[\s\S]*job-more/);
  assert.doesNotMatch(h.card.innerHTML, /job-out/, 'its output is shown below');
  assert.match(tap('⚙ Job b2 ').innerHTML, /6\/24[\s\S]*job-bar/);
  tap('⚙ Job b2 ');
  assert.ok(h.card.hidden && h.city.debug.selected === null);
});

test('a herald board gets bigger or smaller at its lower right corner, by mouse and finger; remembered, and its title puts it back', () => {
  const saved = {}, ls = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => saved[k] ?? null, setItem: (k, v) => { saved[k] = v; } };
  try {
    const session = mkSession('s1', [agent('a1', 1)], { startedAt: 1, country: { name: 'Aurora', key: 'k1' } });
    const start = () => { const h = harness({ w: 1500, h: 940 }); h.session = session; h.tick(16, 30); h.city.onKey({ key: '0' }); h.tick(16, 600); return h; };
    const h = start(), b = () => h.board('s1'), cam = () => Object.values(h.city.debug.cam).map(Math.round).join();
    const drag = (dx, dy, pointerType = 'mouse') => {
      const g = b().grip, ev = (type, x, y) => h.view.fire(type, { type, pointerId: 1, pointerType, clientX: g.x + g.w / 2 + x, clientY: g.y + g.h / 2 + y });
      ev('pointerdown', 0, 0); ev('pointermove', dx / 2, dy / 2); h.tick(); ev('pointermove', dx, dy); h.tick(); ev('pointerup', dx, dy); h.tick();
    };
    const was = b(), view = cam();
    drag(200, 150);
    const big = b();
    assert.ok(big.w > was.w && big.h > was.h * 1.2, `${was.w} x ${was.h} → ${big.w} x ${big.h}`);
    assert.ok(Math.abs(big.x - was.x) <= 2 && Math.abs(big.y - was.y) <= 2, 'its upper left corner stays');
    assert.equal(cam(), view, 'the map holds still');
    assert.equal(h.city.debug.flySid, null);
    const size = JSON.parse(saved['agentlab.boardSize']).k1;
    assert.ok(size > 1.2 && JSON.parse(saved['agentlab.boardAt']).k1);
    const again = start().board('s1');
    assert.ok(Math.abs(again.w - big.w) < 2 && Math.abs(again.h - big.h) < 2, 'the same after a reload');
    drag(-2000, -2000, 'touch');
    assert.equal(JSON.parse(saved['agentlab.boardSize']).k1, 0.7, 'not smaller than one can read');
    assert.ok(b().w < was.w);
    drag(9000, 9000);
    assert.equal(JSON.parse(saved['agentlab.boardSize']).k1, 3);
    const t = b();
    h.view.fire('dblclick', { clientX: t.x + 40, clientY: t.y + 6 }); h.tick();
    assert.deepEqual([saved['agentlab.boardSize'], saved['agentlab.boardAt'], Math.round(b().w)], ['{}', '{}', Math.round(was.w)]);
  } finally { globalThis.localStorage = ls; }
});

test('village: the river is drawn without kinks and still runs under every bridge', () => {
  const bend = (pts) => Math.max(...pts.slice(1, -1).map((p, i) => { const a = pts[i], b = pts[i + 2]; return Math.abs(Math.atan2(Math.sin(Math.atan2(b.y - p.y, b.x - p.x) - Math.atan2(p.y - a.y, p.x - a.x)), Math.cos(Math.atan2(b.y - p.y, b.x - p.x) - Math.atan2(p.y - a.y, p.x - a.x)))); }));
  for (let i = 0; i < 40; i++) {
    const city = buildCity([], { seed: 'river' + i }), flow = riverFlow(city), pts = city.river.pts;
    assert.deepEqual([flow[0], flow.at(-1)], [pts[0], pts.at(-1)], 'it starts and ends where it did');
    assert.ok(bend(flow) <= bend(pts) + 1e-9, `river ${i} is no more crooked than its plan`);
    for (const b of city.bridges) assert.ok(Math.min(...flow.map((p) => Math.hypot(p.x - b.x, p.y - b.y))) < 10, `river ${i} runs under its bridge`);
    assert.equal(riverFlow(city), flow, 'worked out once');
  }
});

test('village: noon is the plain picture, sunset is warm, night is blue but readable, asleep is darker still', () => {
  assert.deepEqual(lightOf(0), [1, 1, 1]);
  const [r, g, b] = lightOf(0.5), night = lightOf(1), asleep = lightOf(0.2, true);
  assert.ok(r > g && g > b, 'sunset: red before blue');
  assert.ok(night[2] > night[0] && Math.min(...night) > 0.35);
  night.forEach((v, i) => { assert.ok(asleep[i] < v); assert.ok(lightOf(0.75)[i] <= [r, g, b][i] && lightOf(0.75)[i] >= v, 'no jump on the way'); });
});

test('city view: the info card does not rebuild its buttons while only the running time changes', () => {
  const h = harness();
  h.session = mkSession('s1', [agent('a1', 1)]);
  h.tick(16, 30);
  h.city.focusAgent('a1');
  const sets = h.card.innerHTMLSets;
  assert.ok(!h.card.hidden && h.card.innerHTML.includes('data-act="follow"'));
  const t0 = h.card.timeEl.textContent;
  for (let i = 0; i < 5; i++) { h.advance(1000); h.interval(); }
  assert.equal(h.card.innerHTMLSets, sets, 'no innerHTML rebuild for the clock');
  assert.notEqual(h.card.timeEl.textContent, t0, 'the time text still ticks');
  // a pointer held on the card: even a real change waits until the click has landed
  h.card.fire('pointerdown', {});
  h.session.agents.a1.station = 'microscope';
  h.interval();
  assert.equal(h.card.innerHTMLSets, sets, 'not rebuilt under the finger');
});

test('city view: a short tap selects, a drag pans without selecting', () => {
  const h = harness();
  h.session = mkSession('s1', [agent('a1', 1)]);
  h.tick(16, 120);
  const { x: sx, y: sy } = h.screenOf('s1/a1');
  const ev = (type, x, y) => h.view.fire(type, { type, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y });
  ev('pointerdown', sx, sy); ev('pointermove', sx + 2, sy + 1); ev('pointerup', sx + 2, sy + 1);
  assert.deepEqual(h.city.debug.selected, { kind: 'agent', id: 's1/a1' }, 'tap selects the agent');
  ev('pointerdown', sx, sy); ev('pointermove', sx + 40, sy); ev('pointerup', sx + 40, sy);
  assert.equal(h.city.debug.mode, 'manual', 'a drag takes the camera');
  assert.deepEqual(h.city.debug.selected, { kind: 'agent', id: 's1/a1' }, 'and does not change the selection');
});

test('city view: the auto camera keeps a small team out from under the herald board', () => {
  for (const [w, hh] of [[1280, 720], [800, 450]]) {
    const h = harness({ w, h: hh });
    // one agent at the Observatory (top-left district), one in the Library, the head at work
    h.session = mkSession('s1', [agent('r1', 1, { station: 'antenna' }), agent('r2', 2, { station: 'microscope' })]);
    h.tick(16, 600); // walks there, the camera settles
    const { actors } = h.city.debug, b = h.board('s1');
    assert.ok(b && b.open, 'the herald board was drawn');
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= w && b.y + b.h <= hh, `all of it in the picture (${b.x},${b.y} ${b.w}×${b.h}) at ${w}×${hh}`);
    for (const a of actors.values()) {
      const top = h.screenOf(a.key, -31 - (a.head ? 6 : 0)).y; // name tag
      assert.ok(top - 8 >= b.y + b.h, `${a.key} name tag (y ${top.toFixed(0)}) is below the board (bottom ${(b.y + b.h).toFixed(0)}) at ${w}×${hh}`);
    }
  }
});

test('city view: a new member does not re-route agents whose house stayed put', () => {
  const h = harness();
  const list = Array.from({ length: 20 }, (_, i) => agent('w' + i, i, { phase: 'Build', batch: 'wf1' }));
  h.session = mkSession('s1', list);
  h.tick(16, 900); // everyone is home
  const { actors } = h.city.debug;
  const before = new Map([...actors.values()].map((a) => [a.key, a.routedAt]));
  // one more arrives in the same street: earlier houses do not move
  h.session = mkSession('s1', [...list, agent('w20', 20, { phase: 'Build', batch: 'wf1', startedAt: 1_000_000 + 30_000 })]);
  h.tick(16, 2);
  const rerouted = [...before].filter(([k, t]) => actors.get(k) && actors.get(k).routedAt !== t).map(([k]) => k);
  assert.deepEqual(rerouted, [], 'nobody re-routed');
  assert.ok(h.city.debug.city.houses.w20);
});

test('city view: a touch long-press shows the tooltip and does not select; a pinch zooms', () => {
  const h = harness();
  h.session = mkSession('s1', [agent('a1', 1, { label: 'impl:A1' })]);
  h.tick(16, 120);
  const { x: sx, y: sy } = h.screenOf('s1/a1');
  const timers = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => { timers.push(fn); return 0; };
  try {
    const ev = (type, x, y, id = 1) => h.view.fire(type, { type, pointerId: id, pointerType: 'touch', clientX: x, clientY: y });
    ev('pointerdown', sx, sy);
    assert.equal(timers.length, 1, 'a touch starts the long-press timer');
    timers.shift()(); // held long enough
    assert.equal(h.tips.length, 1, 'tooltip shown');
    assert.match(h.tips[0].text, /impl:A1/);
    ev('pointerup', sx, sy);
    assert.equal(h.city.debug.selected, null, 'the finger lifting after a long-press is not a tap');
    // a plain tap still selects
    h.tap(sx, sy);
    assert.deepEqual(h.city.debug.selected, { kind: 'agent', id: 's1/a1' });
    // pinch out: two fingers spreading apart zoom in
    const w0 = h.city.debug.cam.w;
    ev('pointerdown', 300, 300, 1); ev('pointerdown', 400, 300, 2);
    ev('pointermove', 250, 300, 1); ev('pointermove', 450, 300, 2);
    ev('pointerup', 250, 300, 1); ev('pointerup', 450, 300, 2);
    assert.ok(h.city.debug.cam.w < w0, `pinch zoomed in (${w0.toFixed(0)} → ${h.city.debug.cam.w.toFixed(0)})`);
    assert.equal(h.tips.length, 1, 'no tooltip from the pinch');
  } finally { globalThis.setTimeout = realSetTimeout; }
});

test('city view: step() keeps the crowd walking without drawing (btop covers the canvas)', () => {
  const h = harness();
  h.session = mkSession('s1', [agent('a1', 1)]);
  h.city.setActive(false);
  for (let i = 0; i < 60; i++) { h.advance(16); h.city.step(0.016); }
  assert.ok(h.city.debug.actors.get('s1/a1'), 'the agent arrived while hidden');
  assert.equal(h.card.hidden, true);
  assert.equal(h.bar.hidden, true, 'toolbar hidden while btop is on');
  h.city.setActive(true);
  assert.equal(h.bar.hidden, false);
});

test('city view: a portrait phone stage (taller than wide) is filled, not letterboxed to 16:9', () => {
  const h = harness({ w: 376 * 3, h: 641 * 3 });
  h.session = mkSession('s1', [agent('a1', 1), agent('a2', 2, { station: 'microscope' })]);
  h.tick(16, 300);
  const autoW = h.city.debug.cam.w;
  h.city.onKey({ key: '0' }); // overview: the whole city width fits, the view is as tall as the canvas
  const { cam, city } = h.city.debug;
  assert.ok(cam.w >= city.land.w * 0.99, 'the whole island width in view');
  assert.ok(autoW < cam.w * 0.9, `the auto camera comes closer than the overview in portrait (${autoW.toFixed(0)} vs ${cam.w.toFixed(0)})`);
  // a tap still lands on the agent it is drawn at (world ↔ screen use the canvas' own shape)
  h.city.focusAgent('a1'); h.tick(16, 200);
  const { x: sx, y: sy } = h.screenOf('s1/a1');
  assert.ok(sy > 0 && sy < h.view.height, `followed agent is on screen (y ${sy.toFixed(0)} of ${h.view.height})`);
  h.city.onKey({ key: 'Escape' });
  h.tap(sx, sy);
  assert.deepEqual(h.city.debug.selected, { kind: 'agent', id: 's1/a1' });
});

// ------------------------------------------------------------ the world of countries

test('world: 3 sessions are 3 countries, packed apart, each with its own crowd and name banner', () => {
  const h = harness();
  h.sessions = [
    mkSession('s1', [agent('a1', 1)], { startedAt: 1, country: { name: 'Aurora', key: 'k1' } }),
    mkSession('s2', [agent('b1', 1), agent('b2', 2)], { startedAt: 2, country: { name: 'Brimstone', key: 'k2' } }),
    mkSession('s3', [agent('c1', 1)], { startedAt: 3, country: { name: 'Cinder', key: 'k3' } }),
  ];
  h.tick(16, 30);
  const { world, countries, actors } = h.city.debug;
  assert.equal(world.countries.length, 3);
  assert.equal(countries.size, 3);
  for (const id of ['s1/a1', 's2/b1', 's2/b2', 's3/c1', 's1/main', 's2/main', 's3/main']) assert.ok(actors.get(id), id);
  const [a, b] = world.countries;
  assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, 'countries do not overlap');
  // overview: every country on screen, each named
  h.city.onKey({ key: '0' });
  texts.length = 0;
  h.tick(16, 1);
  for (const n of ['Aurora', 'Brimstone', 'Cinder']) assert.ok(texts.some((t) => t.s.startsWith(n)), `${n} banner`);
  // tapping a banner flies there: the auto camera frames that country and the panel follows
  const bn = h.city.debug.banners.find((x) => x.sid === 's2');
  const ev = (type) => h.view.fire(type, { type, pointerId: 1, pointerType: 'mouse', clientX: bn.x + 4, clientY: bn.y + 4 });
  ev('pointerdown'); ev('pointerup');
  assert.equal(h.city.debug.flySid, 's2');
  assert.equal(h.city.focusSid, 's2');
  h.tick(16, 200);
  const cam = h.city.debug.cam, c2 = h.city.debug.world.bySid.s2;
  const cx = cam.x + cam.w / 2;
  assert.ok(cx > c2.x && cx < c2.x + c2.w, 'the camera flew to the tapped country');
});

test('world: an agent working in another repo walks to that repo district (home repo = the core)', () => {
  const h = harness();
  const repos = { home1: { name: 'app', branch: 'main', kind: 'repo', at: 1 }, lib2: { name: 'lib', branch: 'feat/x', kind: 'submodule', at: 2 } };
  h.session = mkSession('s1', [agent('a1', 1, { station: 'computer', repo: 'lib2' }), agent('a2', 2, { station: 'computer', repo: 'home1' })], { repos, homeRepo: 'home1' });
  h.tick(16, 30);
  const { countries } = h.city.debug;
  const K = countries.get('s1');
  assert.equal(K.city.repoBlocks.length, 1, 'one district: the non-home repo');
  const rb = K.city.repoBlocks[0];
  assert.equal(rb.label, 'lib · feat/x');
  const a1 = K.actors.get('s1/a1'), a2 = K.actors.get('s1/a2');
  assert.ok(a1.destKey.startsWith('repo:lib2'), `a1 goes to its repo district (${a1.destKey})`);
  assert.equal(a1.dest.district, rb.id);
  assert.ok(a2.destKey.startsWith('forge'), `a2 (home repo) goes to the forge (${a2.destKey})`);
  h.tick(16, 900);
  assert.equal(a1.path.length, 0, 'arrived');
  assert.ok(a1.x >= rb.x && a1.x <= rb.x + rb.w && a1.y >= rb.y + rb.h - 40, 'standing at the repo district');
  // the district is labelled on screen
  h.city.focusAgent('a1', 's1'); h.tick(16, 120);
  texts.length = 0; h.tick(16, 1);
  assert.ok(texts.some((t) => t.s.startsWith('lib · feat')), 'repo district sign drawn');
});

test('world: a link becomes a messenger (airship across the sea, a runner inside one country); at most MSG_MAX fly', () => {
  const h = harness();
  h.sessions = [mkSession('s1', [agent('a1', 1)], { startedAt: 1 }), mkSession('s2', [], { startedAt: 2 })];
  h.tick(16, 20);
  h.state.links = [{ k: 'x1', from: { sid: 's1', aid: 'a1' }, to: { sid: 's2', aid: 'main' }, kind: 'xsession', at: h.clock }];
  h.tick(16, 2);
  const ms = h.city.debug.messengers;
  assert.equal(ms.length, 1);
  assert.equal(ms[0].cross, true);
  const { bySid } = h.city.debug.world;
  assert.ok(ms[0].pts.some((p) => Math.abs(p.x - bySid.s1.harbour.x) < 1e-6 && Math.abs(p.y - bySid.s1.harbour.y) < 1e-6), 'via the sender harbour');
  assert.ok(ms[0].pts.some((p) => Math.abs(p.x - bySid.s2.harbour.x) < 1e-6), 'and the target harbour');
  const top = Math.min(...ms[0].pts.map((p) => p.y));
  assert.ok(top < Math.min(bySid.s1.harbour.y, bySid.s2.harbour.y) - 30, 'the flight arcs up over the sea');
  // same session: a walk
  h.state.links.push({ k: 'x2', from: { sid: 's1', aid: 'a1' }, to: { sid: 's1', aid: 'main' }, kind: 'send', at: h.clock });
  h.tick(16, 1);
  assert.equal(h.city.debug.messengers.find((m) => m.k === 'x2').cross, false);
  // a burst: only the newest MSG_MAX fly
  for (let i = 0; i < 20; i++) h.state.links.push({ k: 'b' + i, from: { sid: 's1', aid: 'main' }, to: { sid: 's2', aid: 'main' }, kind: 'send', at: h.clock + i });
  h.tick(16, 1);
  assert.ok(h.city.debug.messengers.length <= MSG_MAX);
  assert.ok(h.city.debug.messengers.some((m) => m.k === 'b19'), 'the newest is in flight');
  // links older than the freshness window on first sight get no messenger
  const h2 = harness();
  h2.sessions = [mkSession('s1', [], { startedAt: 1 }), mkSession('s2', [], { startedAt: 2 })];
  h2.state.links = [{ k: 'old', from: { sid: 's1', aid: 'main' }, to: { sid: 's2', aid: 'main' }, kind: 'send', at: h2.clock - 60_000 }];
  h2.tick(16, 5);
  assert.equal(h2.city.debug.messengers.length, 0);
});

test('world: a sleeping country rests (no paths, idle at home) and says Zzz', () => {
  const h = harness();
  const asleep = mkSession('z1', [agent('a1', 1, { status: 'idle', station: 'microscope' }), agent('a2', 2, { status: 'done' })], { lastAt: 1 });
  asleep.agents.main.status = 'idle';
  h.session = asleep;
  h.tick(16, 60);
  const K = h.city.debug.countries.get('z1');
  assert.equal(K.sleeping, true);
  assert.ok(K.actors.size >= 2, 'the head and the idle agent are shown');
  assert.ok(!K.actors.has('z1/a2'), 'done agents are not');
  for (const a of K.actors.values()) assert.equal(a.path.length, 0, `${a.key} has no path`);
  const a1 = K.actors.get('z1/a1');
  assert.deepEqual({ x: a1.x, y: a1.y }, K.city.houses.a1.door, 'at home');
  texts.length = 0; h.tick(16, 1);
  assert.ok(texts.some((t) => /^z$/i.test(t.s)), 'Zzz over the citadel');
  // waking up: work resumes and the crowd walks again
  asleep.ended = false; asleep.lastAt = h.clock; asleep.agents.a1.status = 'working';
  h.tick(16, 30);
  assert.equal(K.sleeping, false);
  assert.ok(K.actors.get('z1/a1').path.length > 0 || K.actors.get('z1/a1').destKey.startsWith('library'), 'walks to work');
});

test('world: tapping a landmark control calls env.onAct (uplink = btop, board = guide, obelisk = panel); the flag pole still flies', () => {
  const h = harness();
  h.session = mkSession('s1', [agent('a1', 1)]);
  h.tick(16, 60);
  const K = h.city.debug.countries.get('s1');
  h.city.onKey({ key: '0' }); // overview: the plaza is on screen
  h.tick(16, 1);
  const tapAt = (m, type = 'mouse') => {
    const { cam } = h.city.debug;
    const k = h.view.width / cam.w;
    const p = h.city.debug.worldOf('s1', { x: m.x + m.w / 2, y: m.y + m.h / 2 });
    const ev = (t) => h.view.fire(t, { type: t, pointerId: 1, pointerType: type, clientX: (p.x - cam.x) * k, clientY: (p.y - cam.y) * k });
    ev('pointerdown'); ev('pointerup');
  };
  const lm = (id) => K.city.landmarks.find((m) => m.id === id);
  tapAt(lm('uplink'));
  assert.deepEqual(h.acts, ['btop'], 'uplink mast → btop (the Datacenter view)');
  assert.equal(h.city.debug.selected, null, 'a control acts, it does not select');
  assert.ok(h.card.hidden, 'and opens no card');
  tapAt(lm('board'), 'touch'); tapAt(lm('obelisk'));
  assert.deepEqual(h.acts, ['btop', 'guide', 'panel']);
  tapAt(lm('flag'));
  assert.equal(h.city.debug.selected && h.city.debug.selected.kind, 'landmark', 'the flag pole is a landmark (fly + repo list)');
  assert.ok(h.card.innerHTML.includes('data-act="fly"'));
  assert.equal(h.acts.length, 3);
});

test('world: the holo-compass (top left, 44 px buttons) fires the same acts from any camera position', () => {
  const h = harness();
  h.session = mkSession('s1', [agent('a1', 1)]);
  h.tick(16, 60);
  const tap = (x, y, type = 'touch') => { const ev = (t) => h.view.fire(t, { type: t, pointerId: 1, pointerType: type, clientX: x, clientY: y }); ev('pointerdown'); ev('pointerup'); };
  // zoomed right in on the agent: no landmark on screen
  h.city.focusAgent('a1'); h.tick(16, 200);
  for (let i = 0; i < 4; i++) h.city.onKey({ key: '+' });
  h.tick(16, 2);
  // button centres: 8 + 22, then every 44 + 4 px
  tap(30, 30); tap(78, 30, 'mouse'); tap(126, 30);
  assert.deepEqual(h.acts, ['btop', 'guide', 'panel']);
  // the corners of the 44 px targets still count, just outside does not
  tap(9, 51); tap(8 + 44 + 2, 30);
  assert.deepEqual(h.acts, ['btop', 'guide', 'panel', 'btop'], 'the 4 px gap between buttons is not a button');
  // the herald board stands on the map: it left the view with the corner of its island
  assert.deepEqual(h.city.debug.banners, []);
  // mouse hover: pointer cursor + tooltip; leaving hides it. Long-press (touch) = the same tooltip
  h.view.fire('pointermove', { type: 'pointermove', pointerId: 9, pointerType: 'mouse', clientX: 30, clientY: 30 });
  assert.equal(h.view.style.cursor, 'pointer');
  assert.match(h.tips.at(-1).text, /Datacenter/);
  const hides = h.hides;
  h.view.fire('pointermove', { type: 'pointermove', pointerId: 9, pointerType: 'mouse', clientX: 600, clientY: 600 });
  assert.equal(h.hides, hides + 1, 'tooltip hidden off the control');
  const timers = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => { timers.push(fn); return 0; };
  try {
    h.view.fire('pointerdown', { type: 'pointerdown', pointerId: 1, pointerType: 'touch', clientX: 126, clientY: 30 });
    timers.shift()();
    assert.match(h.tips.at(-1).text, /panel/i);
    h.view.fire('pointerup', { type: 'pointerup', pointerId: 1, pointerType: 'touch', clientX: 126, clientY: 30 });
    assert.equal(h.acts.length, 4, 'a long-press shows the tooltip and does not act');
  } finally { globalThis.setTimeout = realSetTimeout; }
});

test('world: tapping an agent opens its card and calls env.openThoughts(sid, aid); the card has a Thoughts button', () => {
  const h = harness();
  h.session = mkSession('s7', [agent('a1', 1)]);
  h.tick(16, 120);
  const { x: sx, y: sy } = h.screenOf('s7/a1');
  h.tap(sx, sy);
  assert.deepEqual(h.city.debug.selected, { kind: 'agent', id: 's7/a1' });
  assert.deepEqual(h.thoughts, [['s7', 'a1']]);
  assert.ok(h.card.innerHTML.includes('data-act="thoughts"'));
  h.card.fire('click', { target: { closest: () => ({ dataset: { act: 'thoughts' } }) } });
  assert.deepEqual(h.thoughts, [['s7', 'a1'], ['s7', 'a1']]);
  // the head too (aid 'main'); a drag is not a tap
  const hd = h.screenOf('s7/main');
  const ev2 = (type, x) => h.view.fire(type, { type, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: hd.y });
  ev2('pointerdown', hd.x); ev2('pointerup', hd.x);
  assert.deepEqual(h.thoughts.at(-1), ['s7', 'main']);
  ev2('pointerdown', hd.x); ev2('pointermove', hd.x + 60); ev2('pointerup', hd.x + 60);
  assert.equal(h.thoughts.length, 3);
});

test('world: touch hit slop keeps a small agent tappable when zoomed out (max(0, 22/scale − half the box))', () => {
  const h = harness({ w: 800, h: 450 });
  h.session = mkSession('s1', [agent('a1', 1)]);
  h.tick(16, 120);
  h.city.onKey({ key: '0' });
  for (let i = 0; i < 3; i++) h.city.onKey({ key: '-' });
  h.tick(16, 2);
  const { cam } = h.city.debug;
  const k = h.view.width / cam.w;
  assert.ok(k < 1.6, `zoomed out (scale ${k.toFixed(2)})`);
  const p = h.city.debug.toScreen('s1/a1');
  // 16 px right of the feet: outside the 14-px-wide sprite box (7 world px half-width) at this scale
  const x = p.x + Math.max(7 * k + 4, 16), y = p.y - 10 * k;
  assert.ok(x - p.x > 7 * k + 2, 'the point is off the sprite');
  for (const type of ['pointerdown', 'pointerup']) h.view.fire(type, { type, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y });
  assert.ok(!h.city.debug.selected || h.city.debug.selected.kind !== 'agent', 'a mouse needs the sprite');
  h.tap(x, y);
  assert.deepEqual(h.city.debug.selected, { kind: 'agent', id: 's1/a1' }, 'a finger gets the slop');
});

// ---------------------------------------------------------------- perf + polish (12 countries)

const twelve = (n = 12, per = 6) => Array.from({ length: n }, (_, i) => mkSession(`c${String(i).padStart(2, '0')}`, Array.from({ length: per }, (_, j) => agent(`c${i}a${j}`, j)), { startedAt: 1 + i }));

test('world perf: off-screen countries sync + step at 4 Hz, the one in view every frame', () => {
  const h = harness();
  h.sessions = twelve();
  h.tick(16, 5);
  const { countries } = h.city.debug;
  assert.equal(countries.size, 12);
  // close in on the first country (manual camera)
  const K0 = countries.get('c00');
  h.city.view = { x: K0.wc.x, y: K0.wc.y, w: 300, mode: 'manual' };
  h.tick(16, 1);
  for (const K of countries.values()) K.steps = 0;
  h.tick(16, 63); // ~1 s
  assert.ok(K0.steps >= 60, `in view: every frame (${K0.steps})`);
  const off = [...countries.values()].filter((K) => K.sid !== 'c00' && !(h.city.debug.cam && K.wc.x < h.city.debug.cam.x + 400 && K.wc.x + K.wc.w > h.city.debug.cam.x - 100 && K.wc.y < h.city.debug.cam.y + 300 && K.wc.y + K.wc.h > h.city.debug.cam.y - 100));
  assert.ok(off.length >= 8, `most countries are off screen (${off.length})`);
  for (const K of off) assert.ok(K.steps >= 3 && K.steps <= 5, `${K.sid} off screen: ~4 steps per second (${K.steps})`);
  // off-screen crowds still get somewhere: the gathered time is stepped at once
  const K5 = countries.get('c05');
  h.tick(16, 600);
  assert.ok([...K5.actors.values()].filter((a) => !a.head).every((a) => !a.path.length), 'off-screen walkers arrive');
});

test('world perf: one static canvas per country, ≤ 2048 px a side, rebuilt only on a signature change', () => {
  const h = harness();
  h.sessions = twelve();
  h.tick(16, 30);
  h.city.onKey({ key: '0' }); // overview: every country in view
  h.tick(16, 30);
  const { countries } = h.city.debug;
  for (const K of countries.values()) {
    assert.ok(K.staticLayer, `${K.sid} has a static layer`);
    assert.ok(K.staticLayer.width <= 2048 && K.staticLayer.height <= 2048, `${K.sid} capped`);
    assert.equal(K.layerBuilds, 1, `${K.sid} built once over 60 frames`);
  }
  // a new street in one country rebuilds only that country's layer
  const s3 = h.state.sessions.c03;
  for (let j = 0; j < 12; j++) s3.agents[`c3x${j}`] = agent(`c3x${j}`, 100 + j, { phase: 'Build', batch: 'wf_x', agentType: 'workflow-subagent' });
  h.tick(16, 30);
  assert.equal(countries.get('c03').layerBuilds, 2, 'c03 rebuilt');
  for (const K of countries.values()) if (K.sid !== 'c03') assert.equal(K.layerBuilds, 1, `${K.sid} untouched`);
});

test('world: pictures that the graphics card lost are painted again, once', () => {
  for (const islands of [true, false]) {
    const h = harness({ islands });
    h.session = mkSession('world-brimstone', Array.from({ length: 30 }, (_, i) => agent('a' + i, i)));
    h.tick(80, 30);
    const K = h.city.debug.countries.get('world-brimstone'), before = K.layerBuilds, layer = K.staticLayer;
    assert.equal(!!K.node, islands);
    h.tick(80, 5);
    assert.equal(K.layerBuilds, before, 'kept while nothing happens');
    h.view.fire('contextrestored', {});
    h.tick(80, 5);
    assert.equal(K.layerBuilds, before + 1);
    assert.notEqual(K.staticLayer, layer);
  }
});

test('world perf: sleeping countries do no pathing; messengers stay capped with 12 countries', () => {
  const h = harness();
  const list = twelve();
  for (const s of list.slice(6)) { s.lastAt = 1; for (const a of Object.values(s.agents)) a.status = a.kind === 'head' ? 'idle' : 'idle'; }
  h.sessions = list;
  h.tick(16, 120);
  const { countries } = h.city.debug;
  const asleep = [...countries.values()].filter((K) => K.sleeping);
  assert.equal(asleep.length, 6);
  for (const K of asleep) for (const a of K.actors.values()) assert.equal(a.path.length, 0, `${a.key} has no path`);
  h.state.links = [];
  for (let i = 0; i < 40; i++) h.state.links.push({ k: 'm' + i, from: { sid: `c0${i % 6}`, aid: 'main' }, to: { sid: `c${String(6 + (i % 6)).padStart(2, '0')}`, aid: 'main' }, kind: 'xsession', at: h.clock + i });
  h.tick(16, 3);
  assert.ok(h.city.debug.messengers.length <= MSG_MAX && h.city.debug.messengers.length > 0, `capped (${h.city.debug.messengers.length})`);
});

test('world: touch hit slop keeps agents tappable at the 12-country overview (phone)', () => {
  const h = harness({ w: 390, h: 500 });
  h.sessions = twelve(12, 2);
  h.tick(16, 200);
  h.city.onKey({ key: '0' });
  h.tick(16, 60);
  const { cam } = h.city.debug;
  const k = h.view.width / cam.w;
  assert.ok(k < 0.3, `far out (scale ${k.toFixed(3)})`);
  const key = 'c04/c4a1';
  const p = h.city.debug.toScreen(key);
  assert.ok(p, 'the agent is on the map');
  // a finger 15 px off the (sub-pixel) sprite still picks an agent; a mouse does not
  const x = p.x + 15, y = p.y - 2;
  for (const type of ['pointerdown', 'pointerup']) h.view.fire(type, { type, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y });
  assert.ok(!h.city.debug.selected || h.city.debug.selected.kind !== 'agent', 'a mouse needs the sprite');
  h.tap(x, y);
  assert.equal(h.city.debug.selected && h.city.debug.selected.kind, 'agent', 'a finger gets the slop');
  assert.ok(h.city.debug.selected.id.startsWith('c04/'), 'an agent of the tapped country');
  // tapped in the overview: the camera frames that country (the thought sheet shrinks the stage)
  assert.equal(h.city.debug.flySid, 'c04');
  h.tick(16, 200);
  assert.ok(h.view.width / h.city.debug.cam.w > k * 2, 'zoomed in on the country');
});

test('world overview (12 countries): banners only — no agent tags, quarter signs or chatter; banners never overlap', () => {
  const h = harness({ w: 390 * 3, h: 500 * 3 });
  globalThis.window.devicePixelRatio = 3;
  try {
    const list = twelve(12, 6);
    for (const s of list) { s.country = { name: 'Country ' + s.id, key: 'k' + s.id }; for (const a of Object.values(s.agents)) if (a.kind !== 'head') { a.phase = 'Build'; a.batch = 'wf'; a.label = 'impl:' + a.id; } }
    Object.assign(list[3].agents.c3a1, { status: 'waiting', station: 'waiting', summary: 'needs you' });
    h.sessions = list;
    h.tick(16, 200);
    h.city.onKey({ key: '0' });
    h.tick(16, 60);
    texts.length = 0;
    h.tick(16, 1);
    const drawn = texts.map((t) => t.s);
    assert.ok(!drawn.includes(I18N.en.city.head), 'no head tags far out');
    assert.deepEqual(drawn.filter((x) => x.startsWith('impl:')), ['impl:c3a1'], 'only the waiting agent is tagged');
    assert.ok(!drawn.some((x) => /^WORKFLOW|^BUILD/.test(x)), 'no quarter signs / street plaques');
    assert.ok(drawn.some((x) => x.includes('needs you')), 'a waiting agent still speaks up');
    const bn = h.city.debug.banners;
    assert.equal(bn.length, 12);
    for (let i = 0; i < bn.length; i++) for (let j = i + 1; j < bn.length; j++) {
      const a = bn[i], b = bn[j];
      assert.ok(!(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h), `banners ${a.sid} / ${b.sid} overlap`);
    }
    // the frame buffer is bounded by the canvas, not by the size of the world
    const { buffer, world } = h.city.debug;
    assert.ok(world.w > h.view.width, 'the world is bigger than the canvas');
    assert.ok(buffer.w <= h.view.width + 128 && buffer.h <= h.view.height + 128, `buffer ${buffer.w}x${buffer.h} for a ${h.view.width}x${h.view.height} canvas`);
  } finally { globalThis.window.devicePixelRatio = 1; }
});

test('world: the touch hint wraps instead of being cut, so "hold for a tooltip" is always shown', () => {
  const mm = globalThis.matchMedia;
  globalThis.matchMedia = (q) => ({ matches: /coarse/.test(q) });
  try {
    const h = harness({ w: 390, h: 500 });
    h.sessions = twelve(3, 1);
    texts.length = 0;
    h.tick(16, 2);
    const drawn = texts.map((t) => t.s).join(' | ');
    assert.ok(drawn.includes('hold for a tooltip'), drawn);
    assert.ok(!/buil…/.test(drawn), 'not clipped');
  } finally { globalThis.matchMedia = mm; }
});

test('world: every country has its own herald board (its status line + agents); the chevron folds it, remembered per country', () => {
  const saved = {};
  const ls = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => saved[k] ?? null, setItem: (k, v) => { saved[k] = v; } };
  try {
    const h = harness();
    h.sessions = [
      mkSession('s1', [agent('a1', 1)], { startedAt: 1, country: { name: 'Aurora', key: 'k1' } }),
      mkSession('s2', [agent('b1', 1), agent('b2', 2)], { startedAt: 2, country: { name: 'Brimstone', key: 'k2' } }),
    ];
    h.tick(16, 30);
    h.city.onKey({ key: '0' });
    h.tick(16, 60);
    texts.length = 0;
    h.tick(16, 1);
    const agentsRows = () => texts.filter((t) => t.s === I18N.en.monitor.subs + ': ').length;
    assert.equal(agentsRows(), 2, 'two full boards, one per country (each with a row for its sub-agents)');
    const bn = h.city.debug.banners;
    assert.equal(bn.length, 2);
    for (const b of bn) assert.ok(b.fold && b.fold.w > 0 && b.fold.x + b.fold.w <= b.x + b.w + 1, `${b.sid} has a fold chevron`);
    // the boards keep clear of each other
    const [a, b] = bn;
    assert.ok(!(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h), 'boards do not overlap');
    // fold Brimstone: its board becomes the compact banner, Aurora keeps its full board
    const f = bn.find((x) => x.sid === 's2').fold;
    const ev = (type) => h.view.fire(type, { type, pointerId: 1, pointerType: 'mouse', clientX: f.x + f.w / 2, clientY: f.y + f.h / 2 });
    ev('pointerdown'); ev('pointerup');
    assert.equal(h.city.debug.flySid, null, 'the chevron folds; it does not fly');
    assert.deepEqual(JSON.parse(saved['agentlab.boards']), { k2: 'fold' }, 'remembered by country key');
    texts.length = 0;
    h.tick(16, 1);
    assert.equal(agentsRows(), 1, 'only Aurora shows its full board now');
    // a new world (page reload) keeps the fold
    const h2 = harness();
    h2.sessions = Object.values(h.state.sessions);
    h2.tick(16, 30); h2.city.onKey({ key: '0' }); h2.tick(16, 60);
    texts.length = 0; h2.tick(16, 1);
    assert.equal(agentsRows(), 1);
  } finally { globalThis.localStorage = ls; }
});

test('world: the shared Datacenter island has a ley-line to every country; a tap flies onto its mainboard', () => {
  const h = harness();
  h.sessions = [
    mkSession('s1', [agent('a1', 1)], { startedAt: 1, country: { name: 'Aurora', key: 'k1' } }),
    mkSession('s2', [agent('b1', 1)], { startedAt: 2, country: { name: 'Brimstone', key: 'k2' } }),
    mkSession('s3', [agent('c1', 1)], { startedAt: 3, country: { name: 'Cinder', key: 'k3' } }),
  ];
  h.tick(16, 30);
  h.city.onKey({ key: '0' });
  h.tick(16, 60);
  const { world, links, cam } = h.city.debug;
  assert.ok(world.dc, 'one Datacenter');
  assert.deepEqual(links.map((l) => l.sid).sort(), ['s1', 's2', 's3'], 'a ley-line per country');
  texts.length = 0; h.tick(16, 1);
  assert.ok(texts.some((t) => t.s.startsWith('Datacenter')), 'its name plate');
  const k = h.view.width / cam.w;
  const x = (world.dc.core.x - cam.x) * k, y = (world.dc.core.y - cam.y) * k;
  const ev = (type) => h.view.fire(type, { type, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y });
  ev('pointerdown'); ev('pointerup');
  assert.deepEqual(h.acts, [], 'no popup: the camera flies to the board instead');
  assert.equal(h.city.debug.dcFly, true, 'flying onto the board');
  h.tick(16, 200);
  assert.equal(h.city.debug.boardDetail, true, 'the camera is on the board, close enough for its parts');
  const b = h.city.debug.board;
  for (const l of h.city.debug.links) assert.ok(l.to.x >= b.x && l.to.x <= b.x + b.w && l.to.y >= b.y && l.to.y <= b.y + b.h, `${l.sid}'s ley-line ends on the board`);
});

/** A machine sample like the server streams (numbers only). */
const SAMPLE = { t: 1, platform: 'linux', cpu: { total: 40, cores: [10, 90, 40, 20] }, cores: 4, load: [1, 1, 1], mem: { total: 8e9, used: 4e9, avail: 4e9, swapTotal: 2e9, swapUsed: 1e8 }, net: { rx: 2e5, tx: 1e4 }, disk: { read: 1e6, write: 1e5 }, gpu: [], uptime: 3600, procs: [{ pid: 7, name: 'node', cpu: 50, role: 'agent', test: true, link: { sid: 's1', aid: 'a1' } }], nproc: 100 };

test('world: the Datacenter island IS the mainboard — drawn in the world, level of detail, parts answer taps, headers fly, the PCH opens the process list', async () => {
  const { createHistory, pushSample } = await import('../public/btop.js');
  const hist = createHistory(); pushSample(hist, SAMPLE);
  const h = harness({ board: () => ({ hist, info: { linkOf: () => ({ name: 'Ada', color: '#ffffff' }), title: 'Datacenter — this machine' } }) });
  h.sessions = [
    mkSession('s1', [agent('a1', 1)], { startedAt: 1, country: { name: 'Aurora', key: 'k1' } }),
    mkSession('s2', [agent('b1', 1)], { startedAt: 2, country: { name: 'Brimstone', key: 'k2' } }),
    mkSession('s3', [agent('c1', 1)], { startedAt: 3, country: { name: 'Cinder', key: 'k3' } }),
  ];
  h.tick(16, 30); h.city.onKey({ key: '0' }); h.tick(16, 60);
  // overview: the board is on the map but small: its parts and lights, no small numbers
  assert.equal(h.city.debug.boardDetail, false);
  texts.length = 0; h.tick(16, 1);
  assert.ok(!texts.some((t) => t.s === 'LOAD 1.00 1.00 1.00'), 'far away: no small silkscreen numbers');
  assert.ok(h.city.debug.boardCache.builds >= 1, 'the static layer is a cached bitmap');
  // fly onto the board: every number is there
  h.city.flyToBoard(); h.tick(16, 200);
  assert.equal(h.city.debug.boardDetail, true);
  const builds = h.city.debug.boardCache.builds;
  texts.length = 0; h.tick(16, 5);
  assert.equal(h.city.debug.boardCache.builds, builds, 'the static layer is not rebuilt frame by frame');
  for (const s of ['40%', '4 THREADS', 'LOAD 1.00 1.00 1.00', 'Aurora', 'Brimstone', 'Cinder', '1 CREW PROCS', 'RAM', 'NETWORK', 'LEGEND']) assert.ok(texts.some((t) => t.s === s), `drawn on the island: ${s}`);
  assert.ok(texts.some((t) => /^\S+ \/ \S+ used · \S+ free to use$/.test(t.s)), 'close up: the RAM card rows');
  const { cam, board } = h.city.debug;
  const k = h.view.width / cam.w;
  const at = (r) => ({ x: (board.x + (r.x + r.w / 2) * board.s - cam.x) * k, y: (board.y + (r.y + r.h / 2) * board.s - cam.y) * k });
  const tap = (p) => { for (const type of ['pointerdown', 'pointerup']) h.view.fire(type, { type, pointerId: 1, pointerType: 'mouse', clientX: p.x, clientY: p.y }); };
  // a part names itself with its live numbers
  tap(at(board.L.cpu));
  assert.match(h.tips.at(-1).text, /^CPU · 4 threads · 40%/, 'CPU tooltip from the sample');
  assert.equal(h.city.debug.boardHot, 'cpu');
  // the PCH opens the process list panel; its ✕ closes it
  tap(at(board.L.pch));
  assert.equal(h.city.debug.procsOpen, true);
  texts.length = 0; h.tick(16, 1);
  assert.ok(texts.some((t) => t.s.includes('node')), 'the process list shows the crew process');
  const x = h.city.debug.procsX;
  tap({ x: x.x + x.w / 2, y: x.y + x.h / 2 });
  assert.equal(h.city.debug.procsOpen, false, '✕ closes the panel');
  // the full-view plate asks the app for the full-screen board
  tap(at(board.L.full));
  assert.deepEqual(h.acts, ['fullboard']);
  // the crystal outside of the board has the same tooltip and action as its setting
  const port = board.L.ports[1];
  const boot = at({ x: port.x + port.normal.x * 61, y: port.y + port.normal.y * 61, w: 0, h: 0 });
  h.view.fire('pointermove', { type: 'pointermove', pointerId: 1, pointerType: 'mouse', clientX: boot.x, clientY: boot.y });
  assert.match(h.tips.at(-1).text, /Brimstone/);
  tap(boot);
  assert.equal(h.city.debug.flySid, h.city.debug.world.countries[1].sid, 'header → fly to its country');
  assert.equal(h.city.debug.dcFly, false);
});

const twoCountries = () => [
  mkSession('s1', [agent('a1', 1)], { startedAt: 1, country: { name: 'Aurora', key: 'k1' } }),
  mkSession('s2', [agent('b1', 1)], { startedAt: 2, country: { name: 'Brimstone', key: 'k2' } }),
];
/** Where on the map (world px) the lower left corner of a country's board stands. */
const footOf = (h, sid) => {
  const { cam } = h.city.debug, k = h.view.width / cam.w, b = h.board(sid);
  return { x: cam.x + b.x / k, y: cam.y + (b.y + b.h) / k, px: 1 / k };
};
const sameFoot = (a, b, why) => assert.ok(Math.abs(a.x - b.x) <= a.px + b.px && Math.abs(a.y - b.y) <= a.px + b.px, `${why} (${a.x.toFixed(1)},${a.y.toFixed(1)} → ${b.x.toFixed(1)},${b.y.toFixed(1)})`);
const wheel = (h, x, y, deltaY) => h.view.fire('wheel', { preventDefault() {}, deltaY, deltaMode: 0, clientX: x, clientY: y });

test('world: a herald board stands on the map: the same place at every zoom and pan, out of view with its island', () => {
  const h = harness();
  h.sessions = twoCountries();
  h.tick(16, 30); h.city.onKey({ key: '0' }); h.tick(16, 60);
  const K = h.city.debug.countries.get('s1'), L = K.city.land;
  const foot = footOf(h, 's1');
  assert.ok(Math.abs(foot.y - (K.wc.y + L.y - 8)) <= foot.px, 'its foot is on the north coast');
  assert.ok(foot.x >= K.wc.x + L.x - foot.px && foot.x < K.wc.x + L.x + L.w, 'over its own land');
  const b = h.board('s1');
  for (let i = 0; i < 3; i++) {
    wheel(h, b.x + 5, b.y + b.h + 40, -160); h.tick(16, 40);
    sameFoot(foot, footOf(h, 's1'), `zoom step ${i + 1}`);
  }
  assert.ok(h.board('s1').open, 'close up the full board has room');
  const drag = (dx, dy) => { for (const [type, x, y] of [['pointerdown', 640, 600], ['pointermove', 640 + dx, 600 + dy], ['pointerup', 640 + dx, 600 + dy]]) h.view.fire(type, { type, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y }); h.tick(16, 2); };
  const x0 = h.board('s1').x;
  drag(-30, 0);
  assert.ok(h.board('s1').x < x0 - 20, 'a pan takes it along');
  sameFoot(foot, footOf(h, 's1'), 'pan');
  const near = { ...h.city.debug.cam, mode: 'manual' }, b1 = h.board('s1');
  for (const [side, x, y] of [['south', b1.x + 20, 700], ['east', 1260, b1.y + 60]]) {
    h.city.view = near; h.tick(16, 2);
    assert.ok(h.board('s1'));
    for (let i = 0; i < 4; i++) wheel(h, x, y, -160);
    h.tick(16, 40);
    assert.equal(h.board('s1'), undefined, `close up further ${side} it is out of the picture, not held at the edge`);
  }
});

test('world: an expanded herald board drags (mouse + touch) to any place on the map and stays there, remembered per country, double-click resets', () => {
  const saved = {};
  const ls = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => saved[k] ?? null, setItem: (k, v) => { saved[k] = v; } };
  try {
    const h = harness();
    h.sessions = twoCountries();
    h.tick(16, 30); h.city.onKey({ key: '0' }); h.tick(16, 60);
    // zoom in around Aurora (manual camera: it must stay put while a board is dragged)
    const bz = h.board('s1');
    wheel(h, bz.x + 40, bz.y + bz.h + 60, -200);
    h.tick(16, 2);
    const b0 = h.board('s1');
    assert.ok(b0.open, 'Aurora shows its full board');
    const cam0 = { ...h.city.debug.cam };
    const fire = (type, x, y, pointerType = 'mouse', id = 1) => h.view.fire(type, { type, pointerId: id, pointerType, clientX: x, clientY: y });
    const put = () => JSON.parse(saved['agentlab.boardAt']).k1;
    /** What is remembered is the board's place on the map, from the north-west corner of its island. */
    const isHere = (why) => {
      const { wc, city: { land } } = h.city.debug.countries.get('s1'), f = footOf(h, 's1'), [x, y] = put();
      assert.ok(Math.abs(wc.x + land.x + x - f.x) <= f.px && Math.abs(wc.y + land.y - 8 + y - f.y) <= f.px, `${why}: ${[x, y]} vs ${f.x},${f.y}`);
    };
    const gx = b0.x + 20, gy = b0.y + b0.h - 6; // on the board body, not the chevron
    fire('pointerdown', gx, gy); fire('pointermove', gx + 2, gy + 1); // under the threshold: still a tap candidate
    fire('pointermove', gx + 80, gy + 40); fire('pointerup', gx + 80, gy + 40);
    assert.deepEqual(h.city.debug.cam, cam0, 'dragging a board does not pan the camera');
    assert.equal(h.city.debug.flySid, null, 'a drag is not a tap');
    h.tick(16, 1);
    const b1 = h.board('s1');
    assert.ok(Math.abs(b1.x - (b0.x + 80)) <= 1 && Math.abs(b1.y - (b0.y + 40)) <= 1, `the board moved (${b0.x},${b0.y} → ${b1.x},${b1.y})`);
    isHere('remembered by country key');
    // it stays at that place on the map, whatever the camera does
    const place = footOf(h, 's1');
    fire('pointerdown', 5, h.view.height - 5); fire('pointermove', 60, h.view.height - 5); fire('pointerup', 60, h.view.height - 5);
    assert.notDeepEqual(h.city.debug.cam, cam0, 'a drag on the map still pans');
    h.tick(16, 1);
    assert.ok(h.board('s1').x > b1.x + 40, 'the board went with the map');
    sameFoot(place, footOf(h, 's1'), 'pan');
    wheel(h, 640, 360, 60); h.tick(16, 40);
    sameFoot(place, footOf(h, 's1'), 'zoom');
    // touch drag too
    const b2 = h.board('s1');
    fire('pointerdown', b2.x + 20, b2.y + b2.h - 6, 'touch', 2); fire('pointermove', b2.x + 20, b2.y + b2.h - 26, 'touch', 2); fire('pointerup', b2.x + 20, b2.y + b2.h - 26, 'touch', 2);
    h.tick(16, 1);
    assert.ok(Math.abs(h.board('s1').y - (b2.y - 20)) <= 1, 'a finger drags it as well');
    isHere('and that is remembered');
    // a plain tap on the board still flies there; the chevron still folds
    const b3 = h.board('s1'), kept = put();
    fire('pointerdown', b3.x + 20, b3.y + b3.h - 6); fire('pointerup', b3.x + 20, b3.y + b3.h - 6);
    assert.equal(h.city.debug.flySid, 's1', 'tap = fly there');
    // a new page keeps the place
    const h2 = harness();
    h2.sessions = Object.values(h.state.sessions);
    h2.tick(16, 30);
    assert.deepEqual(h2.city.debug.boardPos.k1, kept, 'a new page loads the remembered place');
    // double-click on its title puts it back
    h.tick(16, 1);
    const b4 = h.board('s1');
    h.view.fire('dblclick', { clientX: b4.x + 30, clientY: b4.y + 5 });
    assert.equal(put(), undefined, 'double-click on the title resets the position');
    // double-tap (touch) resets too
    h.tick(16, 1);
    const b5 = h.board('s1');
    fire('pointerdown', b5.x + 20, b5.y + b5.h - 6); fire('pointermove', b5.x + 60, b5.y + b5.h - 6); fire('pointerup', b5.x + 60, b5.y + b5.h - 6);
    assert.ok(put());
    h.tick(16, 1);
    const b6 = h.board('s1');
    for (let i = 0; i < 2; i++) { fire('pointerdown', b6.x + 30, b6.y + 5, 'touch', 3); fire('pointerup', b6.x + 30, b6.y + 5, 'touch', 3); }
    assert.equal(put(), undefined, 'double-tap on the title resets it');
  } finally { globalThis.localStorage = ls; }
});

test('world: one finger zooms: tap, touch again and slide; a lone tap still counts a moment later', () => {
  const h = harness();
  h.session = mkSession('s1', [agent('a1', 1)]);
  h.tick(16, 120);
  const cam = () => ({ ...h.city.debug.cam });
  const { x, y } = h.screenOf('s1/a1');
  const tap = () => { h.touch('pointerdown', x, y); h.touch('pointerup', x, y); };
  /** The map point under the finger that slides. */
  const under = () => { const c = cam(), k = h.view.width / c.w; return [c.x + (x + 6) / k, c.y + (y - 4) / k]; };
  const still = (a, why) => under().forEach((v, i) => assert.ok(Math.abs(v - a[i]) < 1, `${why}: the touched point stays under the finger`));
  const slide = (dy) => {
    tap(); h.tick(16, 4);
    h.touch('pointerdown', x + 6, y - 4); h.touch('pointermove', x + 6, y - 4 + dy / 2); h.touch('pointermove', x + 6, y - 4 + dy);
  };
  let from = cam(), point = under();
  slide(100);
  assert.ok(Math.abs(cam().w - from.w / 2) < 1, `100 px down = twice as close (${from.w} → ${cam().w})`);
  still(point, 'closer');
  h.touch('pointermove', x + 6, y - 4 + 50);
  assert.ok(cam().w > from.w / 2 + 1, 'and back while the finger is still down');
  h.touch('pointerup', x + 6, y - 4 + 50);
  h.tick(16, 30);
  assert.equal(h.city.debug.selected, null, 'neither touch was a tap on the agent');
  assert.equal(h.city.debug.mode, 'manual', 'the camera stays where it was put');
  h.city.view = { ...from, mode: 'manual' };
  slide(-40);
  h.touch('pointerup', x + 6, y - 44);
  assert.ok(cam().w > from.w + 1, 'up = further away');
  // twice and let go: a step closer
  h.city.view = { ...from, mode: 'manual' };
  tap(); h.tick(16, 4); tap();
  assert.ok(Math.abs(cam().w - from.w / 1.8) < 1, 'a double tap comes closer');
  h.tick(16, 30);
  assert.equal(h.city.debug.selected, null);
  // one tap: nothing at first, then the agent that was there when it was tapped
  h.city.view = { ...from, mode: 'manual' };
  tap(); h.tick(16, 10);
  assert.equal(h.city.debug.selected, null, 'it waits for a second one');
  h.city.view = { ...from, x: from.x + 40, mode: 'manual' };
  h.tick(16, 8);
  assert.deepEqual(h.city.debug.selected, { kind: 'agent', id: 's1/a1' });
  // too late or too far away for a second one: a tap (or a pan) of its own
  h.city.onKey({ key: 'Escape' });
  h.city.view = { ...from, mode: 'manual' };
  h.tap(x, y);
  h.touch('pointerdown', x, y); h.touch('pointermove', x, y + 60);
  assert.equal(cam().w, from.w, 'after the wait a drag pans');
  h.touch('pointerup', x, y + 60);
  h.city.onKey({ key: 'Escape' });
  h.city.view = { ...from, mode: 'manual' };
  tap(); h.tick(16, 2);
  h.touch('pointerdown', x + 90, y);
  assert.deepEqual(h.city.debug.selected, { kind: 'agent', id: 's1/a1' }, 'a touch elsewhere: the first tap counts at once');
  h.touch('pointermove', x + 90, y + 60);
  assert.equal(cam().w, from.w, 'and the second one pans');
  h.touch('pointerup', x + 90, y + 60);
  // a second finger makes it a pinch
  h.city.view = { ...from, mode: 'manual' };
  tap(); h.tick(16, 2);
  h.touch('pointerdown', x, y, 1); h.touch('pointerdown', x + 100, y, 2);
  h.touch('pointermove', x + 200, y, 2);
  assert.ok(Math.abs(cam().w - from.w / 2) < 1, 'two fingers twice as far apart');
  h.touch('pointerup', x + 200, y, 2); h.touch('pointerup', x, y, 1);
  // the world was covered (Datacenter view) before the wait was over: forgotten
  h.city.onKey({ key: 'Escape' });
  h.city.view = { ...from, mode: 'manual' };
  tap(); h.city.setActive(false); h.city.setActive(true); h.tick(16, 30);
  assert.equal(h.city.debug.selected, null);
});

test('world: a tap on a button or a herald board does not wait; sliding keeps following an agent', () => {
  const h = harness();
  h.session = mkSession('s1', [agent('a1', 1)]);
  h.tick(16, 120); h.city.onKey({ key: '0' }); h.tick(16, 60);
  h.touch('pointerdown', 30, 30); h.touch('pointerup', 30, 30);
  assert.deepEqual(h.acts, ['btop'], 'the compass');
  const b = h.board('s1');
  h.touch('pointerdown', b.fold.x + 5, b.fold.y + 5); h.touch('pointerup', b.fold.x + 5, b.fold.y + 5);
  h.tick(16, 1);
  const now = h.board('s1');
  assert.equal(now.open, !b.open, 'the chevron');
  h.touch('pointerdown', now.x + 40, now.y + 6); h.touch('pointerup', now.x + 40, now.y + 6);
  assert.equal(h.city.debug.flySid, 's1', 'the board');
  h.city.focusAgent('a1'); h.tick(16, 200);
  assert.equal(h.city.debug.mode, 'follow');
  const w = h.city.debug.cam.w, y = h.view.height - 60;
  h.touch('pointerdown', 640, y); h.touch('pointerup', 640, y);
  h.touch('pointerdown', 640, y); h.touch('pointermove', 640, y - 50);
  assert.equal(h.city.debug.mode, 'follow');
  assert.ok(h.city.debug.cam.w > w, 'further away, still on the agent');
  h.touch('pointerup', 640, y - 50);
});

test('mainboard (Datacenter view): one header per country, the PCH toggles the lists, a tall board scrolls on a phone', async () => {
  const { drawBtop, createHistory, pushSample } = await import('../public/btop.js');
  globalThis.performance ||= { now: () => 0 };
  const hist = createHistory();
  pushSample(hist, { t: 1, platform: 'linux', cpu: { total: 40, cores: [10, 90, 40, 20] }, cores: 4, load: [1, 1, 1], mem: { total: 8e9, used: 4e9, avail: 4e9, swapTotal: 2e9, swapUsed: 1e8 }, net: { rx: 2e5, tx: 1e4 }, disk: { read: 1e6, write: 1e5 }, gpu: [], uptime: 3600, procs: [{ pid: 1, name: 'node', cpu: 50, role: 'agent', test: true, link: { sid: 's1', aid: 'a1' } }], nproc: 100 });
  const countries = Array.from({ length: 8 }, (_, i) => ({ sid: 's' + i, name: 'Country ' + i, color: '#ff7a45', working: i % 3, idle: 1, waiting: 0, sleeping: i === 7 }));
  const ctx = fakeCtx();
  const info = { dpr: 1, linkOf: () => ({ name: 'Ada', color: '#fff' }), countries, t: 1 };
  texts.length = 0;
  const wide = drawBtop(ctx, { x: 0, y: 0, w: 1600, h: 900 }, hist, info);
  assert.equal(wide.hits.filter((x) => x.id === 'header').length, 8, 'a header per country');
  assert.ok(wide.hits.some((x) => x.id === 'pch'), 'the PCH is tappable');
  assert.equal(wide.side, true, 'a wide screen shows the lists beside the board');
  assert.equal(wide.maxScroll, 0, 'the landscape board fits');
  for (const n of ['Country 0', 'Country 7', 'asleep', '2 working · 1 idle']) assert.ok(texts.some((t) => t.s === n), n);
  assert.ok(texts.some((t) => t.s === '40%'), 'total CPU on the socket');
  assert.ok(texts.some((t) => t.s === '3.7G / 7.5G used · 3.7G free to use'), 'RAM use on the RAM card');
  assert.ok(texts.some((t) => t.s === 'Used') && texts.some((t) => t.s === 'Available'), 'an older server (no parts): used / available rows');
  assert.ok(texts.some((t) => t.s.startsWith('PCIe x16 · no GPU')), 'no GPU: the empty slot');
  // a phone: the tall board fills the width and scrolls; the lists only when asked, over the board
  const phone = drawBtop(ctx, { x: 0, y: 0, w: 390, h: 500 }, hist, { ...info, dpr: 1 });
  assert.equal(phone.lists, false);
  assert.ok(phone.maxScroll > 0, 'the tall board scrolls');
  const scrolled = drawBtop(ctx, { x: 0, y: 0, w: 390, h: 500 }, hist, { ...info, scroll: phone.maxScroll });
  assert.ok(scrolled.hits.filter((x) => x.id === 'header').length > phone.hits.filter((x) => x.id === 'header').length, 'scrolling brings the headers into view');
  const withLists = drawBtop(ctx, { x: 0, y: 0, w: 390, h: 500 }, hist, { ...info, lists: true, scroll: phone.maxScroll });
  assert.equal(withLists.lists, true);
  const ov = withLists.hits.find((x) => x.id === 'lists');
  assert.ok(ov, 'the lists overlay is tappable (hides it)');
  for (const x of withLists.hits) if (x !== ov) assert.ok(x.y + x.h <= ov.y || x.y >= ov.y + ov.h, `${x.id} is not under the overlay`);
});

test('nvtop: the GPU card shows %, VRAM, temperature + a history; tapping it opens nvtop with the GPU processes', async () => {
  const { drawBtop, drawNvtop, createHistory, pushSample } = await import('../public/btop.js');
  globalThis.performance ||= { now: () => 0 };
  const hist = createHistory();
  const gpu = (busy) => ({ name: 'card0', busy, vramUsed: 2e9, vramTotal: 8e9, vendor: 'amd', model: 'AMD Radeon RX 9060 XT', memBusy: 8, gttUsed: 3e8, gttTotal: 2.5e10, sclk: 1955, sclkMax: 2740, mclk: 1258, mclkMax: 1258, enc: 0, dec: 0, encShared: true, temp: 51, tempHot: 54, tempMem: 72, power: 36, powerCap: 175, fan: 0, fanMax: 3600, fanPct: 0,
    procs: [{ pid: 4362, name: 'chromium', vram: 4.4e8, gtt: 2.5e7, gpu: 11.8, media: 0 }, { pid: 1542, name: 'Xwayland', vram: 9.7e7, gtt: null, gpu: null, media: null }] });
  const sample = (busy) => ({ t: 1, platform: 'linux', cpu: { total: 10, cores: [10, 10] }, cores: 2, load: [1, 1, 1], mem: { total: 8e9, used: 4e9, avail: 4e9, swapTotal: 0, swapUsed: 0 }, net: { rx: 0, tx: 0 }, disk: { read: 0, write: 0 }, gpu: [gpu(busy)], uptime: 60, procs: [], nproc: 10 });
  for (const b of [10, 40, 23]) pushSample(hist, sample(b));
  assert.deepEqual(hist.gpus[0].busy, [10, 40, 23], 'per-GPU history');
  assert.equal(hist.gpus[0].vram[2], 25);
  const ctx = fakeCtx();
  const info = { dpr: 1, linkOf: () => null, countries: [], t: 1 };
  texts.length = 0;
  const r = drawBtop(ctx, { x: 0, y: 0, w: 1600, h: 900 }, hist, info);
  assert.ok(r.hits.some((x) => x.id === 'gpu'), 'the GPU card is tappable');
  for (const s of ['23%', 'AMD Radeon RX 9060 XT', 'VRAM 1.9G/7.5G', '51°C · 36W', '▸ NVTOP']) assert.ok(texts.some((t) => t.s === s), s);
  texts.length = 0;
  const open = drawBtop(ctx, { x: 0, y: 0, w: 1600, h: 900 }, hist, { ...info, nvtop: true, nvtopLabel: 'GPU · nvtop' });
  assert.ok(open.hits.some((x) => x.id === 'nvclose') && open.hits.some((x) => x.id === 'nvtop'), 'nvtop has its ✕');
  assert.ok(!open.hits.some((x) => x.id === 'gpu' && x.x >= open.hits.find((y) => y.id === 'nvtop').x), 'nothing tappable under the panel');
  for (const s of ['GPU · nvtop', 'chromium', 'Xwayland', '4362', '11.8', '420M']) assert.ok(texts.some((t) => t.s === s), s);
  assert.ok(texts.some((t) => /TEMP 51°C hot 54°C mem 72°C/.test(t.s)), 'sensors');
  assert.ok(texts.some((t) => /GFX 1955\/2740MHz/.test(t.s) && /ENC\/DEC 0%/.test(t.s)), 'clocks + encode / decode');
  // the in-world panel (phone width) and no GPU
  texts.length = 0;
  drawNvtop(ctx, { x: 0, y: 0, w: 380, h: 420 }, hist, 2);
  assert.ok(texts.some((t) => t.s === 'chromium'));
  const none = createHistory();
  pushSample(none, { ...sample(0), gpu: [] });
  texts.length = 0;
  drawNvtop(ctx, { x: 0, y: 0, w: 600, h: 300 }, none, 1);
  assert.ok(texts.some((t) => t.s.startsWith('no GPU reported')));
});

test('world: one drive per physical disk on the mainboard — model, mount, rates, its own LEDs and tooltip', async () => {
  const { createHistory, pushSample, diskLed } = await import('../public/btop.js');
  const { boardDrives } = await import('../lib/board.mjs');
  const disk = (name, kind, model, mount, read, write, rops = 0, wops = 0) => ({ name, kind, model, mount, size: 1e12, read, write, rops, wops });
  const disks = [disk('nvme0n1', 'nvme', 'PNY CS2241 500GB SSD', '/', 0, 3e5, 0, 40), disk('nvme1n1', 'nvme', 'WDS100T3X0C-00SJG0', '/mnt/media-1TB', 674e6, 0, 5143, 0), disk('sda', 'sata', 'TOSHIBA MQ01ABF0', '', 0, 0)];
  const hist = createHistory(); pushSample(hist, { ...SAMPLE, disk: { read: 674e6, write: 3e5, disks } });
  const h = harness({ board: () => ({ hist, info: { linkOf: () => null, title: 'Datacenter — this machine' } }) });
  h.sessions = [mkSession('s1', [agent('a1', 1)], { startedAt: 1, country: { name: 'Aurora', key: 'k1' } })];
  h.tick(16, 30); h.city.flyToBoard(); h.tick(16, 200);
  texts.length = 0; h.tick(16, 1);
  for (const s of ['WDS100T3X0C-00SJG0', 'TOSHIBA MQ01ABF0', 'R 643M/s 5.1k', 'W 293K/s 40']) assert.ok(texts.some((t) => t.s === s), `drawn on the drive: ${s}`);
  assert.ok(texts.some((t) => t.s.startsWith('nvme1n1 · ') && t.s.includes('/mnt/media')), 'the drive names its mount');
  assert.ok(texts.some((t) => t.s.startsWith('sda · ') && t.s.endsWith('not mounted')), 'an unmounted disk says so');
  const { cam, board } = h.city.debug;
  const slots = boardDrives(board.L, 3);
  assert.equal(slots.length, 3);
  for (let i = 1; i < 3; i++) assert.ok(slots[i].y >= slots[i - 1].y + slots[i - 1].h, 'drives do not overlap');
  const k = h.view.width / cam.w;
  const at = (r) => ({ x: (board.x + (r.x + r.w / 2) * board.s - cam.x) * k, y: (board.y + (r.y + r.h / 2) * board.s - cam.y) * k });
  const tap = (p) => { for (const type of ['pointerdown', 'pointerup']) h.view.fire(type, { type, pointerId: 1, pointerType: 'mouse', clientX: p.x, clientY: p.y }); };
  tap(at(slots[1]));
  assert.equal(h.city.debug.boardHot, 'm2:1');
  assert.match(h.tips.at(-1).text, /^M\.2 NVMe · WDS100T3X0C-00SJG0 \(nvme1n1\) · 931G · \/mnt\/media-1TB · read 643M\/s \(5\.1k IOPS\) · write 0B\/s$/);
  tap(at(slots[2]));
  assert.match(h.tips.at(-1).text, /^SATA · TOSHIBA MQ01ABF0 \(sda\) .* not mounted · read 0B\/s · write 0B\/s$/);
  // LEDs: off when idle, lit more of the time the busier the disk
  const lit = (bps) => { let n = 0; for (let i = 0; i < 1000; i++) n += diskLed(bps, i / 997) ? 1 : 0; return n; };
  assert.equal(lit(0), 0); assert.equal(lit(500), 0, 'under 1 KB/s = off');
  assert.ok(lit(4e3) > 0 && lit(4e3) < lit(5e6) && lit(5e6) < lit(5e8), 'duty follows throughput');
});

test('detailed Datacenter: RAM rows per category, swap devices (zram packing), real memory slots + advisory, top RAM, interfaces, CPU clocks / temp, legend', async () => {
  const { drawBtop, createHistory, pushSample, dimmAdvice, dimmSlotName, boardPartTip } = await import('../public/btop.js');
  const { parseDimms } = await import('../lib/sysparse.mjs');
  const fs = await import('node:fs');
  globalThis.performance ||= { now: () => 0 };
  const dimms = parseDimms(fs.readFileSync(new URL('./fixtures/udev-dmi.txt', import.meta.url), 'utf8'));
  assert.deepEqual(dimms.map(dimmSlotName), ['CH A · DIMM 0', 'CH A · DIMM 1', 'CH B · DIMM 0', 'CH B · DIMM 1']);
  assert.equal(dimmAdvice(dimms), 'running 3600 of 5200 MT/s · uneven 3-stick setup (CH A 2 · CH B 1) · mixed 5200/5600 sticks');
  assert.equal(dimmAdvice(dimms.map((x) => ({ ...x, conf: x.speed }))), null, 'at the rated speed: nothing to say');
  assert.equal(dimmAdvice(null), null);
  const G = 1024 ** 3;
  const d = {
    t: 1, platform: 'linux', cpu: { total: 30, cores: Array.from({ length: 12 }, (_, i) => i * 8) }, cores: 12, load: [1, 2, 3],
    mem: { total: 46.7 * G, used: 18 * G, avail: 28.7 * G, swapTotal: 4 * G, swapUsed: 3.9 * G,
      parts: { apps: 13.5 * G, shared: 3.4 * G, kernel: 0.7 * G, buffers: 0.1 * G, cache: 22.4 * G, free: 6.6 * G, huge: 0, hugeFree: 0 },
      swaps: [{ name: 'zram0', kind: 'zram', size: 4 * G, used: 3.9 * G, prio: 100, zram: { orig: 3.9 * G, compr: 1.8 * G, mem: 1.9 * G, algo: 'zstd' } }] },
    net: { rx: 4700, tx: 1600, ifaces: [{ name: 'eno1', kind: 'eth', up: false, speed: null, signal: null, rx: 0, tx: 0 }, { name: 'wlp11s0', kind: 'wifi', up: true, speed: null, signal: -50, rx: 4700, tx: 1600 }] },
    disk: { read: 0, write: 0, disks: [] }, gpu: [], uptime: 3600, procs: [], nproc: 400,
    cpuHw: { model: 'AMD Ryzen 5 7500F 6-Core Processor', temp: 69.4, freq: Array(12).fill(5034) },
    memTop: [{ pid: 1, name: 'steam', rss: 0.8 * G }, { pid: 2, name: 'clippy-driver', rss: 0.7 * G }],
    dimms,
  };
  const hist = createHistory(); pushSample(hist, d);
  const ctx = fakeCtx();
  for (const box of [{ x: 0, y: 0, w: 1600, h: 900 }, { x: 0, y: 0, w: 390, h: 800 }]) {
    texts.length = 0;
    const r = drawBtop(ctx, box, hist, { dpr: 1, linkOf: () => null, countries: [], t: 1, scroll: 0 });
    let all = texts.map((t) => t.s);
    if (r.maxScroll) for (let sc = 200; sc <= r.maxScroll + 200; sc += 200) { texts.length = 0; drawBtop(ctx, box, hist, { dpr: 1, linkOf: () => null, countries: [], t: 1, scroll: sc }); all = all.concat(texts.map((t) => t.s)); }
    for (const s of ['Apps', 'Shared · tmpfs', 'Kernel', 'Buffers', 'Cache', 'Free', '13.5G  29%', 'zram0 · zstd', 'CH A · DIMM 0', 'CH B · DIMM 0', 'empty socket', '16.0G DDR5',
      'steam', 'NETWORK', 'no link', '-50 dBm', '69°C', 'C0', '5.03 GHz', 'LEGEND'])
      assert.ok(all.includes(s), `${box.w}: ${s}`);
    assert.ok(all.some((s) => s.startsWith('holds 3.9G in 1.9G of RAM')), 'zram: what it holds and what it costs');
    assert.ok(all.some((s) => s.includes('5200→3600 MT/s')), 'rated → configured speed per stick');
    assert.ok(all.some((s) => s.startsWith('⚠ running 3600 of 5200 MT/s')), 'the advisory');
  }
  assert.match(boardPartTip('ram', d), /Shared · tmpfs 3\.4G .*running 3600 of 5200 MT\/s/);
  assert.match(boardPartTip('net', d), /wlp11s0 ▲ 1\.6K\/s ▼ 4\.6K\/s/);
});

test('optical link LED sleeps, holds idle, blinks at work and holds under reduced motion', async () => {
  const { portLight } = await import('../public/btop.js');
  const sequence = (sleeping, working, reduced = false) =>
    new Set([0, 0.1, 0.3, 0.62, 1].map(t => portLight({ sleeping, working }, t, reduced)));
  assert.equal(sequence(true, 2).size, 1);
  assert.equal(sequence(false, 0).size, 1);
  assert.notDeepEqual(sequence(true, 0), sequence(false, 0));
  assert.equal(sequence(false, 2).size, 2);
  assert.equal(sequence(false, 2, true).size, 1);
});

test('map: an island is hidden and brought back, moved by hand while islands are moved, and only then', () => {
  const h = harness({ islands: true, w: 1400, h: 960 });
  h.sessions = ['a', 'b', 'c'].map((id, i) => mkSession(id, [], { startedAt: i, country: { name: id, key: 'k' + id } }));
  h.city.choices.weather = 'clear';
  h.tick(16, 30);
  const { choices, debug } = h.city, on = () => [...debug.countries.keys()], [menu, moveBar] = ['map-menu', 'move-bar'].map((n) => h.view.parentElement.children.find((el) => el.id === n || el.className === n));
  const press = (el, dataset) => el.fire('click', { target: { closest: () => ({ dataset }) } });
  press(menu, { show: 'none' }); assert.deepEqual(on(), ['a', 'b', 'c']);
  choices.hide('b', true); h.tick(300, 5);
  assert.deepEqual(on(), ['a', 'c']);
  assert.ok(h.state.sessions.b, 'its session goes on');
  press(menu, { show: 'b' }); assert.deepEqual(on().sort(), ['a', 'b', 'c']);

  const place = (sid) => { const w = h.city.debug.world, c = w.bySid[sid]; return [c.x - w.dc.core.x, c.y - w.dc.core.y]; };
  const drag = (sid, dx, dy) => {
    const K = h.city.debug.countries.get(sid), L = K.city.land, cam = h.city.debug.cam, k = h.view.width / cam.w, x = (K.wc.x + L.x + L.w / 2 - cam.x) * k, y = (K.wc.y + L.y + L.h - 6 - cam.y) * k;
    const e = (type, x, y) => h.view.fire(type, { type, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y });
    e('pointerdown', x, y); e('pointermove', x + dx / 2, y + dy / 2); h.tick(16, 2); e('pointermove', x + dx, y + dy); h.tick(16, 2); e('pointerup', x + dx, y + dy); h.tick(16, 5);
  };
  h.city.onKey({ key: '0' }); h.tick(16, 5);
  const before = ['a', 'b', 'c'].map(place);
  drag('b', 60, -90);
  assert.deepEqual(['a', 'b', 'c'].map(place), before, 'a drag moves the map');
  press(menu, { do: 'move' }); assert.equal(moveBar.hidden, false);
  drag('b', 0, -300);
  assert.notDeepEqual(place('b'), before[1]);
  assert.deepEqual([place('a'), place('c')], [before[0], before[2]], 'the others stay');
  h.city.onKey({ key: 'Escape' }); assert.equal(moveBar.hidden, true);
  press(menu, { do: 'arrange' });
  assert.deepEqual(['a', 'b', 'c'].map(place), before);
});

test('map: the wild islanders live beside the islands, are disturbed only with a tool in the hand, and can be sent away', () => {
  const h = harness({ islands: true, w: 1400, h: 960 });
  h.sessions = ['a', 'b'].map((id, i) => mkSession(id, [], { startedAt: i, country: { name: id, key: 'k' + id } }));
  h.city.choices.weather = 'clear'; h.city.choices.wild = true; h.city.choices.hide('b', true); h.tick(300, 4);
  const at = (n) => h.view.parentElement.children.find((el) => el.id === n || el.className === n), menu = at('map-menu'), god = at('move-bar god-bar');
  const wild = h.city.debug.wild; assert.ok(wild && wild.people.length >= 8);
  const apart = () => { const w = h.city.debug.world, o = { x: w.dc.core.x - 2560, y: w.dc.core.y - 1664 };
    for (let i = 0; i < wild.tile.length; i++) if (wild.tile[i]) { const p = wild.mid(i); for (const c of w.countries) { const L = c.city.land; assert.ok(!(o.x + p.x > c.x + L.x && o.x + p.x < c.x + L.x + L.w && o.y + p.y > c.y + L.y && o.y + p.y < c.y + L.y + L.h)); } } };
  apart(); h.city.choices.hide('b', false); h.tick(300, 5); assert.equal(h.city.debug.countries.size, 2); apart();
  const tap = () => { const w = h.city.debug.world, cam = h.city.debug.cam, k = h.view.width / cam.w, p = wild.mid(wild.tribes[0].home), x = (w.dc.core.x - 2560 + p.x - cam.x) * k, y = (w.dc.core.y - 1664 + p.y - cam.y) * k;
    for (const type of ['pointerdown', 'pointerup']) h.view.fire(type, { type, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y }); };
  const press = (el, dataset) => el.fire('click', { target: { closest: () => ({ dataset }) } });
  tap(); assert.equal(wild.effects.length, 0);
  press(menu, { do: 'play' }); assert.equal(god.hidden, false);
  press(god, { tool: 'rain' }); tap(); assert.equal(wild.effects.at(-1)?.kind, 'rain');
  press(god, { tool: '' }); assert.equal(god.hidden, true);
  menu.fire('change', { target: { dataset: { pick: 'wild' }, value: 'off' } }); assert.equal(h.city.debug.wild, null);
});

test('an island that an agent opened is tied to the one of that agent; not when that one is off the map', () => {
  const h = harness({ islands: true, w: 2560, h: 1440 });
  const show = (by) => { h.sessions = ['a', 'b', 'c'].map((id, i) => mkSession(id, [agent('x', 1)], { startedAt: i, country: { name: id, key: 'k' + id, ...(by[id] ? { by: by[id] } : {}) } })); h.tick(1000, 5); return h.city.debug.tethers.map((l) => [l.from, l.to]); };
  assert.deepEqual(show({}), []);
  assert.deepEqual(show({ b: 'a', c: 'gone' }), [['a', 'b']]);
  assert.deepEqual(show({ b: 'a', c: 'b' }), [['a', 'b'], ['b', 'c']]);
});

test('two islands of one folder: the board of one moves, grows and folds without the other', () => {
  const saved = {}, before = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => saved[k] ?? null, setItem: (k, v) => { saved[k] = String(v); }, removeItem: (k) => { delete saved[k]; } };
  try {
    const h = harness({ w: 2560, h: 1440 }), mk = (ids) => ids.map((id, i) => mkSession(id, [agent('x', 1)], { startedAt: i, country: { name: id, key: 'k' } }));
    h.sessions = mk(['a', 'b']); h.tick(16, 30); h.city.onKey({ key: '0' }); h.tick(16, 60);
    const drag = (sid, dx, dy) => { const b = h.board(sid), x = b.x + 20, y = b.y + b.h - 6, fire = (type, cx, cy) => h.view.fire(type, { type, pointerId: 1, pointerType: 'mouse', clientX: cx, clientY: cy }); fire('pointerdown', x, y); fire('pointermove', x + dx, y + dy); fire('pointerup', x + dx, y + dy); h.tick(16, 2); };
    const at = () => ['a', 'b'].map((s) => { const { x, y } = h.board(s); return [Math.round(x), Math.round(y)]; });
    const was = at(); drag('a', 60, 90); const then = at();
    assert.deepEqual(then[1], was[1], 'the other stays'); assert.ok(Math.abs(then[0][0] - was[0][0] - 60) <= 1 && Math.abs(then[0][1] - was[0][1] - 90) <= 1);
    assert.deepEqual(Object.keys(JSON.parse(saved['agentlab.boardAt'])), ['a']);
  } finally { globalThis.localStorage = before; }
});

test('a folded board is dragged like an open one, by mouse and finger; a tap on its chevron still opens it', () => {
  const saved = { 'agentlab.boards': JSON.stringify({ k: 'fold' }) }, before = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => saved[k] ?? null, setItem: (k, v) => { saved[k] = String(v); }, removeItem: (k) => { delete saved[k]; } };
  try {
    const h = harness({ w: 2560, h: 1440 });
    h.sessions = ['a', 'b'].map((id, i) => mkSession(id, [agent('x', 1)], { startedAt: i, country: { name: id, key: id === 'a' ? 'k' : 'other' } })); h.tick(16, 30); h.city.onKey({ key: '0' }); h.tick(16, 60);
    const fire = (type, x, y, pointerType) => h.view.fire(type, { type, pointerId: 1, pointerType, clientX: x, clientY: y });
    const cam = { ...h.city.debug.cam };
    for (const [type, on] of [['mouse', (b) => [b.x + 20, b.y + 8]], ['touch', (b) => [b.x + 20, b.y + b.h - 5]], ['mouse', (b) => [b.fold.x + 5, b.fold.y + 5]]]) {
      const b = h.board('a'), [x, y] = on(b); assert.equal(b.open, false);
      fire('pointerdown', x, y, type); fire('pointermove', x + 70, y + 40, type); fire('pointerup', x + 70, y + 40, type); h.tick(16, 2);
      const n = h.board('a'); assert.equal(n.open, false, 'a drag does not open it');
      assert.ok(Math.abs(n.x - b.x - 70) <= 1 && Math.abs(n.y - b.y - 40) <= 1, `${type}: ${[b.x, b.y]} → ${[n.x, n.y]}`);
    }
    assert.deepEqual(h.city.debug.cam, cam, 'the map stays'); assert.ok(JSON.parse(saved['agentlab.boardAt']).k);
    const foot = (b) => b.y + b.h, b = h.board('a'), was = [b.x, foot(b)];
    fire('pointerdown', b.fold.x + 5, b.fold.y + 5, 'mouse'); fire('pointerup', b.fold.x + 5, b.fold.y + 5, 'mouse'); h.tick(16, 2);
    const open = h.board('a'); assert.ok(open.open); assert.ok(Math.abs(open.x - was[0]) <= 1 && Math.abs(foot(open) - was[1]) <= 1, 'open, in the same place');
    h.view.fire('dblclick', { clientX: open.x + 30, clientY: open.y + 5 }); assert.equal(JSON.parse(saved['agentlab.boardAt']).k, undefined);
  } finally { globalThis.localStorage = before; }
});
