// What the viewer chose for the map (public/choices.js) and the weather (public/weather.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// the browser loads '/lib/x.mjs' from the server root: map it to the repo's lib/
const LIB = new URL('../lib/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) { return s.startsWith('/lib/') ? next(${JSON.stringify(LIB)} + s.slice(5), c) : next(s, c); }`));

const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
const { createChoices } = await import('../public/choices.js');
const { weatherAt, kinds, modes, newMix, blend, flash, drawWeather, nearness, CYCLE_MS, RANDOM_MS } = await import('../public/weather.js');

test('choices are there again after a reload, and wrong ones are dropped', () => {
  const a = createChoices(true);
  a.hide('s1', true); a.keep('k', { sid: 's2', name: 'app' }); a.put('s2', 'k', { x: 10.4, y: -5 }); a.setAll('red'); a.setSkin('s2', 'k', 'camo'); a.weather = 'snow'; a.save();
  const b = createChoices(true);
  assert.deepEqual([[...b.hidden], b.kept.get('k').name, b.skin, b.skinOf('next', 'k'), b.skinOf('x', 'x'), b.weather, b.placed], [['s1'], 'app', 'red', 'camo', 'red', 'snow', true]);
  assert.deepEqual(b.placer([{ sid: 's2', key: 'k' }])('s2', 'k'), { x: 10, y: -5 });
  b.unplace(); assert.equal(createChoices(true).placed, false);
  store['agentlab.map'] = JSON.stringify({ hidden: 3, kept: [['k', {}]], places: [['a', ['x', 1]]], skin: 'toString', weather: 'hail' });
  const c = createChoices(true);
  assert.deepEqual([c.hidden.size, c.kept.size, c.placed, c.skin, c.weather], [0, 0, false, '', 'random']);
  const off = createChoices(false); off.hide('z', true);
  assert.equal(off.weather, 'clear'); assert.doesNotMatch(store['agentlab.map'], /"z"/);
});

test('a place belongs to a folder, but two sessions of one folder do not share it', () => {
  const a = createChoices(true);
  a.put('old', 'k', { x: 1, y: 2 });
  const find = a.placer([{ sid: 'new', key: 'k' }, { sid: 'other', key: 'k' }]);
  assert.deepEqual([find('new', 'k'), find('other', 'k')], [{ x: 1, y: 2 }, undefined]);
  const both = a.placer([{ sid: 'new', key: 'k' }, { sid: 'old', key: 'k' }]);
  assert.deepEqual([both('new', 'k'), both('old', 'k')], [undefined, { x: 1, y: 2 }], 'the one that was put there has it, whoever asks first');
});

test('a skin belongs to one island: another one of the same folder keeps its own', () => {
  const a = createChoices(true); a.setAll('');
  a.setSkin('a', 'f', 'red'); assert.equal(a.skinOf('b', 'f'), 'red', 'the next session there');
  a.setSkin('b', 'f', 'blue', ['a']);
  assert.deepEqual([a.skinOf('a', 'f'), a.skinOf('b', 'f'), a.ownSkin('c', 'f')], ['red', 'blue', '']);
  a.setSkin('b', 'f', '', ['a']);
  assert.deepEqual([a.skinOf('a', 'f'), a.skinOf('b', 'f')], ['red', '']);
});

test('a favourite that the server forgot sleeps on the map until its folder is open again', () => {
  const a = createChoices(true), none = { sessions: {}, links: [] };
  assert.equal(a.complete(none), none);
  a.keep('k', { sid: 's', name: 'app' });
  const s = a.complete(none).sessions.s;
  assert.deepEqual([s.ended, s.country, s.agents.main.status], [true, { name: 'app', key: 'k' }, 'idle']);
  assert.equal(a.complete(none).sessions.s, s, 'the same one every time');
  const open = { sessions: { n: { id: 'n', hasActivity: true, country: { name: 'app', key: 'k' } } }, links: [] };
  assert.equal(a.complete(open), open);
});

test('weather: picked, one after another or by chance, the same in every window', () => {
  for (const k of kinds) assert.equal(weatherAt(k, 123), k);
  assert.deepEqual(kinds.map((_, i) => weatherAt('cycle', i * CYCLE_MS + 5)), [...kinds]);
  const seen = new Set(Array.from({ length: 200 }, (_, i) => weatherAt('random', i * RANDOM_MS)));
  assert.equal(seen.size, kinds.length); assert.ok(modes.includes('random'));
  const mix = newMix(); blend(mix, 'rain', 0, true); blend(mix, 'snow', 1);
  assert.deepEqual([mix.rain, mix.snow], [0.75, 0.25]);
  for (let i = 0; i < 9; i++) blend(mix, 'snow', 1);
  assert.deepEqual([mix.rain, mix.snow], [0, 1]);
});

test('weather: lightning is rare, and still weather draws the same picture at any time', () => {
  let on = 0, flashes = 0;
  for (let t = 0; t < 110; t += 0.05) { const lit = flash(t).light > 0; if (lit && !on) flashes++; on = lit; }
  assert.ok(flashes <= 10 && flashes > 5, String(flashes));
  globalThis.document = { createElement: () => ({ getContext: () => ({ createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} }) }) };
  const paint = (t, still) => { const log = []; const g = new Proxy({}, { get: (o, k) => o[k] ?? ((...a) => { log.push([k, ...a.filter((x) => typeof x === 'number')]); }), set: (o, k, v) => { o[k] = v; return true; } });
    for (const k of kinds) { const mix = newMix(); mix[k] = 1; drawWeather(g, mix, { w: 640, h: 360, x: 5, y: 9, scale: 1, dot: 1 }, t, still); } return log; };
  assert.deepEqual(paint(1, true), paint(77, true));
  assert.notDeepEqual(paint(1, false), paint(2, false));
  assert.ok(paint(1, false).flat().every((v) => typeof v !== 'number' || Number.isFinite(v)));
});

test('clouds: over the whole map they are there, close to an island only their shadows', () => {
  const at = [4000, 2600, 2100, 1600, 400].map((w) => nearness(w, 5000));
  assert.deepEqual([at[0], at[1], at[3], at[4]], [0, 0, 1, 1]); assert.ok(at[2] > 0 && at[2] < 1);
  assert.deepEqual([nearness(1500, 1500), nearness(500, 1500)], [0, 1], 'a small map as well');
  let n = 0; const order = (near) => { n = 0; const o = {}; const g = new Proxy(o, { get: (_, k) => o[k] ?? (() => { if (k === 'drawImage') n++; }) }); drawWeather(g, { ...newMix(), clouds: 1 }, { w: 1200, h: 800, x: 0, y: 0, scale: 1, dot: 1, near }, 1, false); return n; };
  assert.ok(order(0) > 0); assert.equal(order(1), order(0) / 2, 'the shadows stay, the clouds are gone');
});
