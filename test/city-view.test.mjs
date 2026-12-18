// The stateful City renderer (public/city.js) driven in Node with a tiny fake DOM / canvas:
// relayout invalidation, arrivals, the info card, drag-vs-click and what the overlay draws.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { I18N } from '../public/i18n.js';

// the browser loads '/lib/x.mjs' from the server root: map it to the repo's lib/
const LIB = new URL('../lib/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) { return s.startsWith('/lib/') ? next(${JSON.stringify(LIB)} + s.slice(5), c) : next(s, c); }`));

const texts = [];
function fakeCtx() {
  const store = {};
  const p = new Proxy(store, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'measureText') return (s) => ({ width: String(s).length * 6 });
      if (k === 'fillText') return (s, x, y) => texts.push({ s: String(s), x, y });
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
    append(...xs) { el.children.push(...xs); for (const x of xs) x.parentElement = el; },
    addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
    fire(type, e) { for (const fn of handlers[type] || []) fn(e); },
    querySelector(sel) { if (sel === '.time') return html.includes('class="time"') ? el.timeEl : null; return fakeEl('x'); },
    getContext() { return el.ctx ||= fakeCtx(); },
    getBoundingClientRect() { return { left: 0, top: 0, right: el.width, bottom: tag === 'div' ? 30 : el.height, width: el.width, height: el.height }; },
    setPointerCapture() {},
  };
  return el;
}
const winHandlers = {};
globalThis.document = { createElement: (t) => fakeEl(t), activeElement: null };
globalThis.window = { devicePixelRatio: 1, addEventListener: (t, fn) => { (winHandlers[t] ||= []).push(fn); } };
globalThis.matchMedia = () => ({ matches: false });
globalThis.localStorage = { getItem: () => null, setItem() {} };

const { createCity } = await import('../public/city.js');

function harness({ w = 1280, h = 720 } = {}) {
  let clock = 1_000_000;
  let session = null;
  const view = fakeEl('canvas'); view.width = w; view.height = h;
  const wrap = fakeEl('div'); wrap.append(view);
  const intervals = [];
  const tips = [];
  const realSetInterval = globalThis.setInterval;
  globalThis.setInterval = (fn) => { intervals.push(fn); return 0; };
  const city = createCity({
    view, T: I18N.en, labCtx: fakeCtx(), now: () => clock, idleAfter: 60000,
    looks: () => ({ coat: '#336699', skin: '#ffddaa', hair: '#222222', phase: 0, hairStyle: 'short', goggles: null }),
    getSession: () => session, getNames: () => ({}), effectiveStation: (ag) => ag.station || 'console',
    showTip: (text, x, y) => tips.push({ text, x, y }),
  });
  globalThis.setInterval = realSetInterval;
  const [bar, card] = wrap.children.slice(1);
  city.setActive(true);
  return {
    city, view, card, bar, tips,
    set session(s) { session = s; }, get session() { return session; },
    tick(ms = 16, n = 1) { for (let i = 0; i < n; i++) { clock += ms; city.frame(ms / 1000); } },
    advance(ms) { clock += ms; },
    interval() { for (const fn of intervals) fn(); },
  };
}

const agent = (id, i, extra = {}) => ({ id, kind: 'researcher', agentType: '', phase: '', batch: '', label: '', status: 'working', startedAt: 1_000_000 - 60_000 + i, tools: {}, station: 'console', ...extra });
const mkSession = (id, list) => {
  const agents = { main: { id: 'main', kind: 'head', status: 'working', startedAt: 1, station: 'console', tools: {} } };
  for (const a of list) agents[a.id] = a;
  return { id, agents, cwd: '/x', title: '' };
};
const live = (h) => Object.values(h.session.agents).filter((a) => a.kind !== 'head' && a.status !== 'done');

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
  const { cam, actors } = h.city.debug;
  const a = actors.get('s1/a1');
  const k = h.view.width / cam.w;
  const sx = (a.x - cam.x) * k, sy = (a.y - 10 - cam.y) * k;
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
    const { cam, actors, hudBox } = h.city.debug;
    assert.ok(hudBox, 'the herald board was drawn');
    const k = w / cam.w;
    for (const a of actors.values()) {
      const top = (a.y - 31 - cam.y) * k; // name tag
      assert.ok(top - 8 >= hudBox.y + hudBox.h, `${a.key} name tag (y ${top.toFixed(0)}) is below the board (bottom ${(hudBox.y + hudBox.h).toFixed(0)}) at ${w}×${hh}`);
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
  const { cam, actors } = h.city.debug;
  const a = actors.get('s1/a1');
  const k = h.view.width / cam.w;
  const sx = (a.x - cam.x) * k, sy = (a.y - 10 - cam.y) * k;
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
    ev('pointerdown', sx, sy); ev('pointerup', sx, sy);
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
  assert.ok(cam.w >= city.w * 0.99, 'whole width in view');
  assert.ok(autoW < cam.w * 0.9, `the auto camera comes closer than the overview in portrait (${autoW.toFixed(0)} vs ${cam.w.toFixed(0)})`);
  // a tap still lands on the agent it is drawn at (world ↔ screen use the canvas' own shape)
  h.city.focusAgent('a1'); h.tick(16, 200);
  const d = h.city.debug, a = d.actors.get('s1/a1');
  const k = h.view.width / d.cam.w;
  const sx = (a.x - d.cam.x) * k, sy = (a.y - 10 - d.cam.y) * k;
  assert.ok(sy > 0 && sy < h.view.height, `followed agent is on screen (y ${sy.toFixed(0)} of ${h.view.height})`);
  h.city.onKey({ key: 'Escape' });
  const ev = (type) => h.view.fire(type, { type, pointerId: 1, pointerType: 'touch', clientX: sx, clientY: sy });
  ev('pointerdown'); ev('pointerup');
  assert.deepEqual(h.city.debug.selected, { kind: 'agent', id: 's1/a1' });
});
