// The ambient sound: what is heard at a place on the map, and the audio graph that plays it
// (on a stand-in for the Web Audio API that records what is connected, started and stopped).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { beds, createAmbience, hear } from '../public/ambient.js';
import { stationFor } from '../lib/mapping.mjs';

const view = { x: 0, y: 0, w: 1600, h: 900 };
const heard = (mix) => beds.filter((b) => mix.gain[b] > 0);

test('hear: the open sea has waves, more wind from high up, and nothing else', () => {
  const far = [{ sid: 'far', kind: 'city', x: 50000, y: 0, w: 800, h: 800 }];
  const low = hear(view, far), high = hear({ x: 0, y: 0, w: 4800, h: 2700 }, far);
  assert.deepEqual([heard(low), heard(high)], [['sea'], ['sea', 'wind']]);
  assert.equal(low.gain.sea, 1);
  assert.ok(high.gain.wind > 0.1 && high.gain.wind < 0.4);
  assert.deepEqual(low.at, {});
});

test('hear: a place that fills the screen is all there is, a town by its hour', () => {
  const at = (place) => hear(view, [{ sid: 'a', x: -200, y: -200, w: 2000, h: 1300, ...place }]);
  assert.deepEqual(heard(at({ kind: 'city', night: 0 })), ['town']);
  assert.deepEqual(heard(at({ kind: 'city', night: 1 })), ['night']);
  assert.deepEqual(heard(at({ kind: 'city', night: 0.5 })), ['town', 'night']);
  assert.deepEqual(heard(at({ kind: 'node', night: 1 })), ['node']);
  assert.deepEqual(heard(at({ kind: 'rack' })), ['rack']);
  assert.equal(at({ kind: 'city' }).gain.town, 1);
  assert.ok(Math.abs(at({ kind: 'rack', busy: 0.7 }).busy.rack - 0.7) < 1e-9);
});

test('hear: a place is heard from its side, louder the more of the screen it takes', () => {
  const left = { sid: 'l', kind: 'node', x: 0, y: 300, w: 300, h: 300, busy: 1 }, right = { sid: 'r', kind: 'city', x: 1000, y: 100, w: 600, h: 600 };
  const mix = hear(view, [left, right]);
  assert.ok(mix.pan.node < -0.4 && mix.pan.town > 0.3, JSON.stringify(mix.pan));
  assert.ok(mix.gain.town > mix.gain.node && mix.gain.node > 0);
  assert.ok(mix.gain.sea > 0.3 && mix.gain.sea < 1);
  assert.deepEqual([mix.at.l.pan, mix.at.r.pan], [mix.pan.node, mix.pan.town]);
  // only what is on the screen counts: most of this one is past its edge
  assert.deepEqual(hear(view, [{ ...left, x: -2700, w: 3000 }]), hear(view, [left]));
  // two of a kind blend, the bigger one counts more
  const both = hear(view, [left, { ...right, kind: 'node', busy: 0 }]);
  assert.ok(both.pan.node > 0 && both.pan.node < mix.pan.town);
  assert.ok(both.busy.node > 0 && both.busy.node < 0.5);
});

test('hear: the place the camera went to leads, its neighbours step back', () => {
  const tall = { sid: 'a', kind: 'node', x: 100, y: 0, w: 400, h: 900 }, next = { sid: 'b', kind: 'city', x: 700, y: 200, w: 600, h: 500 };
  const free = hear(view, [tall, next]), led = hear(view, [{ ...tall, lead: true }, { ...next, lead: false }]);
  assert.ok(led.gain.node > free.gain.node && led.gain.town < free.gain.town);
  assert.ok(led.gain.node > 2 * led.gain.town && led.gain.node > led.gain.sea, JSON.stringify(led.gain));
  assert.ok(led.at.a.gain > 1.5 * led.at.b.gain);
  assert.ok(led.gain.sea < free.gain.sea);
  // from so close that it fills the screen it cannot get any louder
  const close = { ...tall, x: 0, w: 1600 };
  assert.deepEqual(hear(view, [{ ...close, lead: true }]).gain, hear(view, [close]).gain);
});

// ------------------------------------------------------------------ the graph
class Param {
  constructor() { this.value = 0; this.plan = []; }
  cancelScheduledValues() { this.plan = []; }
  setValueAtTime(v, at) { this.plan.push([v, at]); }
  linearRampToValueAtTime(v, at) { this.plan.push([v, at]); }
  setTargetAtTime(v, at) { this.plan.push([v, at]); }
}
class Node {
  constructor(ctx, kind, params = []) { this.ctx = ctx; this.kind = kind; this.to = new Set(); for (const p of params) this[p] = new Param(); }
  connect(to) { this.to.add(to); return to; }
  disconnect() { this.to.clear(); }
  start() { this.ctx.sources.push(this); }
  stop(at) { this.end = at; }
  /** Does its sound get to `out`? */
  reaches(out) { return this === out || [...this.to].some((n) => n instanceof Node && n.reaches(out)); }
}
class Context {
  sampleRate = 8000; currentTime = 0; sources = [];
  createGain() { return new Node(this, 'gain', ['gain']); }
  createBiquadFilter() { return new Node(this, 'filter', ['frequency', 'Q', 'gain', 'detune']); }
  createStereoPanner() { return new Node(this, 'pan', ['pan']); }
  createDelay() { return new Node(this, 'delay', ['delayTime']); }
  createConvolver() { return new Node(this, 'hall'); }
  createConstantSource() { return new Node(this, 'constant', ['offset']); }
  createBufferSource() { return new Node(this, 'loop', ['playbackRate']); }
  createOscillator() { return Object.assign(new Node(this, 'tone', ['frequency', 'detune']), { setPeriodicWave() {} }); }
  createPeriodicWave() { return {}; }
  createBuffer(channels, length, rate) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return { duration: length / rate, getChannelData: (c) => data[c] };
  }
}
const start = (level) => {
  const ctx = new Context(), out = new Node(ctx, 'out');
  return { ctx, out, ambience: createAmbience(ctx, out, level), playing: () => ctx.sources.filter((s) => s.reaches(out)) };
};
const only = (...on) => {
  const each = (f) => Object.fromEntries(beds.map((b) => [b, f(b)]));
  return { gain: each((b) => (on.includes(b) ? 1 : 0)), pan: each(() => 0), busy: each(() => 0), at: { here: { gain: 1, pan: -0.5 } } };
};

test('ambience: only what is heard is connected, a place that was left is dropped after it faded out', () => {
  const { ctx, ambience, playing } = start();
  assert.equal(playing().length, 0);
  ambience.set(only('sea'));
  assert.ok(playing().length && playing().every((s) => s.kind !== 'tone'), 'the sea is noise');
  ctx.currentTime = 10; ambience.set(only('node'));
  assert.ok(playing().some((s) => s.kind === 'tone' && s.frequency.value === 110), 'the hum of the node');
  const both = playing().length;
  ctx.currentTime = 12; ambience.set(only('node'));
  assert.equal(playing().length, both, 'still fading');
  ctx.currentTime = 14; ambience.set(only('node'));
  assert.ok(playing().length < both);
  ambience.set(only('node', 'sea'));
  assert.equal(playing().length, both, 'and back again');
});

test('ambience: every tool has a note of its own, played from the side of its session', () => {
  const calls = [['Read'], ['Edit'], ['Bash', { command: 'ls' }], ['Bash', { command: 'npm test' }], ['Bash', { command: 'git push' }],
    ['WebFetch'], ['mcp__docs__find'], ['TodoWrite'], ['Agent'], ['SendMessage']];
  const { ctx, ambience } = start(), pitches = new Set();
  assert.equal(ambience.note('computer', 'here'), false, 'nobody is on the screen yet');
  ambience.set(only('node'));
  for (const [tool, input] of calls) {
    ctx.currentTime += 1;
    const before = ctx.sources.length;
    assert.equal(ambience.note(stationFor(tool, input), 'here'), true, tool);
    const [first] = ctx.sources.slice(before), pan = [...[...first.to][0].to][0];
    pitches.add(first.frequency.value);
    assert.equal([...pan.to].find((n) => n.kind === 'pan').pan.value, -0.5);
  }
  assert.equal(pitches.size, calls.length);
  ctx.currentTime += 1;
  assert.equal(ambience.note('computer', 'elsewhere'), false);
  assert.equal(ambience.note('nowhere', 'here'), false);
  assert.equal(ambience.note(undefined, 'here'), false);
});

test('ambience: a burst of calls is thinned out and gets softer, and a note cleans up after itself', () => {
  const { ctx, out, ambience } = start();
  ambience.set(only());
  const loud = [];
  for (let i = 0; i < 40; i++) {
    ctx.currentTime = 5 + i * 0.05;
    if (ambience.note('flask', 'here')) loud.push(Math.max(...[...[...ctx.sources.at(-3).to][0].to][0].gain.plan.map(([v]) => v)));
  }
  assert.ok(loud.length >= 10 && loud.length <= 20, `${loud.length} of 40`);
  assert.ok(loud.every((v, i) => !i || v < loud[i - 1]), String(loud));
  const notes = ctx.sources.filter((s) => s.onended);
  assert.equal(notes.length, loud.length);
  assert.ok(notes.every((s) => s.reaches(out)));
  for (const s of notes) s.onended();
  assert.ok(!notes.some((s) => s.reaches(out)));
});

test('ambience: it steps back for an alert, and off means off', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { ctx, out, ambience, playing } = start(0.5);
  ambience.set(only(...beds));
  assert.ok(playing().length > 10);
  const last = [...new Set(ctx.sources.flatMap(function up(n) { return [...n.to].flatMap((m) => (m === out ? [n] : m instanceof Node ? up(m) : [])); }))];
  assert.equal(last.length, 1, 'one way out');
  ctx.currentTime = 3; ambience.duck(2);
  assert.deepEqual(last[0].gain.plan, [[0.3, 3], [1, 5]]);
  const all = [...ctx.sources];
  ambience.stop(); ambience.stop();
  assert.ok(all.every((s) => s.end > 3 && s.end <= 4), 'every source ends');
  assert.equal(ambience.note('flask', 'here'), false);
  assert.ok(playing().length, 'it fades');
  t.mock.timers.tick(1000);
  assert.equal(playing().length, 0);
});
