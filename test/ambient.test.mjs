// The sounds of the map: what is heard at a place, and the audio graphs of the ambient sound and of the tool calls
// (on a stand-in for the Web Audio API that records what is connected, started and stopped).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { beds, createAmbience, hear } from '../public/ambient.js';
import { createCalls } from '../public/calls.js';
import { machines, RATE } from '../public/machines.js';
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
  assert.deepEqual(heard(at({ kind: 'node', night: 1 })), [], 'a computer node is quiet until something works there');
  assert.deepEqual(heard(at({ kind: 'rack' })), ['rack']);
  assert.equal(at({ kind: 'city' }).gain.town, 1);
  assert.ok(Math.abs(at({ kind: 'rack', busy: 0.7 }).busy.rack - 0.7) < 1e-9);
});

test('hear: a place is heard from its side, louder the more of the screen it takes', () => {
  const left = { sid: 'l', kind: 'rack', x: 0, y: 300, w: 300, h: 300, busy: 1 }, right = { sid: 'r', kind: 'city', x: 1000, y: 100, w: 600, h: 600 };
  const mix = hear(view, [left, right]);
  assert.ok(mix.pan.rack < -0.4 && mix.pan.town > 0.3, JSON.stringify(mix.pan));
  assert.ok(mix.gain.town > mix.gain.rack && mix.gain.rack > 0);
  assert.ok(mix.gain.sea > 0.3 && mix.gain.sea < 1);
  assert.deepEqual([mix.at.l.pan, mix.at.r.pan], [mix.pan.rack, mix.pan.town]);
  // only what is on the screen counts: most of this one is past its edge
  assert.deepEqual(hear(view, [{ ...left, x: -2700, w: 3000 }]), hear(view, [left]));
  // two of a kind blend, the bigger one counts more
  const both = hear(view, [left, { ...right, kind: 'rack', busy: 0 }]);
  assert.ok(both.pan.rack > 0 && both.pan.rack < mix.pan.town);
  assert.ok(both.busy.rack > 0 && both.busy.rack < 0.5);
});

test('hear: the place the camera went to leads, its neighbours step back', () => {
  const tall = { sid: 'a', kind: 'rack', x: 100, y: 0, w: 400, h: 900 }, next = { sid: 'b', kind: 'city', x: 700, y: 200, w: 600, h: 500 };
  const free = hear(view, [tall, next]), led = hear(view, [{ ...tall, lead: true }, { ...next, lead: false }]);
  assert.ok(led.gain.rack > free.gain.rack && led.gain.town < free.gain.town);
  assert.ok(led.gain.rack > 2 * led.gain.town && led.gain.rack > led.gain.sea, JSON.stringify(led.gain));
  assert.ok(led.at.a.gain > 1.5 * led.at.b.gain);
  assert.ok(led.gain.sea < free.gain.sea);
  // from so close that it fills the screen it cannot get any louder
  const close = { ...tall, x: 0, w: 1600 };
  assert.deepEqual(hear(view, [{ ...close, lead: true }]).gain, hear(view, [close]).gain);
});

test('hear: the sea falls silent the closer the camera comes to a computer node', () => {
  const sea = (kind, w, h) => hear(view, [{ sid: 'n', kind, x: 100, y: 0, w, h }]).gain.sea;
  assert.ok(sea('node', 300, 200) > 0.8 && sea('node', 300, 200) < sea('city', 300, 200), 'an island among others');
  assert.ok(sea('node', 700, 700) < 0.15 && sea('city', 700, 700) > 0.6);
  assert.equal(sea('node', 900, 700), 0, 'there is still water around it');
  assert.ok(hear(view, [{ sid: 'n', kind: 'node', x: 100, y: 0, w: 500, h: 600, lead: true }]).gain.sea < 0.1, 'the camera went there');
});

test('hear: what works at a computer node is heard from the side of its station', () => {
  const place = { sid: 'n', kind: 'node', x: -200, y: -200, w: 2000, h: 1300, work: [{ station: 'microscope', x: 200, calls: 2 }, { station: 'computer', x: 1500, calls: 1 }, { station: 'tube', x: 9000, calls: 1 }] };
  const { work } = hear(view, [place]).at.n;
  assert.deepEqual(work.map(({ station, calls }) => [station, calls]), [['microscope', 2], ['computer', 1], ['tube', 1]]);
  assert.ok(work[0].pan < -0.4 && work[1].pan > 0.5 && work[2].pan <= 0.7, JSON.stringify(work));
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
const start = (create, level) => {
  const ctx = new Context(), out = new Node(ctx, 'out');
  return { ctx, out, layer: create(ctx, out, level), playing: () => ctx.sources.filter((s) => s.reaches(out)) };
};
/** The nodes through which everything reaches `out`. */
const waysOut = (ctx, out) => [...new Set(ctx.sources.flatMap(function up(n) { return [...n.to].flatMap((m) => (m === out ? [n] : m instanceof Node ? up(m) : [])); }))];
const only = (...on) => {
  const each = (f) => Object.fromEntries(beds.map((b) => [b, f(b)]));
  return { gain: each((b) => (on.includes(b) ? 1 : 0)), pan: each(() => 0), busy: each(() => 0), at: { here: { gain: 1, pan: -0.5 } } };
};

test('ambience: only what is heard is connected, a place that was left is dropped after it faded out', () => {
  const { ctx, layer: ambience, playing } = start(createAmbience);
  assert.equal(playing().length, 0);
  ambience.set(only('sea'));
  assert.ok(playing().length && playing().every((s) => s.kind !== 'tone'), 'the sea is noise');
  ctx.currentTime = 10; ambience.set(only('rack'));
  assert.ok(playing().some((s) => s.kind === 'tone' && s.frequency.value === 118), 'the hum of the fans');
  const both = playing().length;
  ctx.currentTime = 12; ambience.set(only('rack'));
  assert.equal(playing().length, both, 'still fading');
  ctx.currentTime = 14; ambience.set(only('rack'));
  assert.ok(playing().length < both);
  ambience.set(only('rack', 'sea'));
  assert.equal(playing().length, both, 'and back again');
});

const calls = [['Read'], ['Edit'], ['Bash', { command: 'ls' }], ['Bash', { command: 'npm test' }], ['Bash', { command: 'git push' }],
  ['WebFetch'], ['mcp__docs__find'], ['TodoWrite'], ['Agent'], ['SendMessage']];
const place = (kind, more) => ({ ...only(), at: { here: { gain: 1, pan: -0.5, kind, ...more } } });

test('calls: in a town every tool has a bell of its own, rung from the side of its session', () => {
  const { ctx, layer } = start(createCalls), pitches = new Set();
  assert.equal(layer.note('computer', 'here'), false, 'nobody is on the screen yet');
  layer.set(place('city'));
  for (const [tool, input] of calls) {
    ctx.currentTime += 1;
    const before = ctx.sources.length;
    assert.equal(layer.note(stationFor(tool, input), 'here'), true, tool);
    const [first] = ctx.sources.slice(before), pan = [...[...first.to][0].to][0];
    pitches.add(first.frequency.value);
    assert.equal([...pan.to].find((n) => n.kind === 'pan').pan.value, -0.5);
  }
  assert.equal(pitches.size, calls.length);
  ctx.currentTime += 1;
  assert.equal(layer.note('computer', 'elsewhere'), false);
  assert.equal(layer.note('nowhere', 'here'), false);
  assert.equal(layer.note(undefined, 'here'), false);
  layer.set(place('node'));
  assert.equal(layer.note('computer', 'here'), false, 'a computer node has no bells');
});

test('calls: the speaker of a computer node beeps once for every flash of a line, an octave lower after a failure', () => {
  const { ctx, out, layer } = start(createCalls), flashes = [[0, 130], [240, 400], [510, 640], [750, 950]];
  const beep = (failed) => {
    if (!layer.beep('here', flashes, failed)) return null;
    const tone = ctx.sources.at(-1), [hit] = tone.to, from = ctx.currentTime;
    const on = hit.gain.plan.filter(([v], i, all) => v && all[i + 1]?.[0] === v).map(([, at]) => at - from), off = hit.gain.plan.filter(([v], i) => !v && i % 4 === 3).map(([, at]) => at - from);
    return { tone, hit, times: on.map((t, i) => [t, off[i]].map((s) => Math.round(s * 1000))) };
  };
  assert.equal(beep(), null, 'nobody is on the screen yet');
  layer.set(place('city'));
  assert.equal(beep(), null, 'towns have bells');
  layer.set(place('node'));
  ctx.currentTime = 5;
  const call = beep();
  assert.deepEqual(call.times, flashes.map(([on, off]) => [on + 2, off]), 'as long as the line is lit');
  ctx.currentTime = 5.05;
  assert.equal(beep(), null, 'two calls at once share the beeps');
  ctx.currentTime = 5.3;
  const next = beep(true);
  assert.equal(next.tone.frequency.value, call.tone.frequency.value / 2);
  assert.ok(call.hit.gain.plan.length === 1 && call.tone.end < 5.33, 'one voice: the line that blinks now takes over');
  call.tone.onended(); next.tone.onended();
  assert.ok(![call, next].some((b) => b.tone.reaches(out)), 'and it cleans up');
  const loud = [1, 2, 3, 4, 5, 6].map(() => { ctx.currentTime += 0.5; return Math.max(...beep().hit.gain.plan.map(([v]) => v)); });
  assert.ok(loud.every((v, i) => !i || v < loud[i - 1]), 'a busy crew beeps softer: ' + loud);
});

test('calls: the Morse key of a computer node; its speaker waits until the message is over, unless a call failed', () => {
  const { ctx, out, layer } = start(createCalls), strokes = [{ on: 0, off: 55, back: false }, { on: 110, off: 275, back: false }];
  assert.equal(layer.morse('here', strokes), false, 'nobody is on the screen yet');
  layer.set(place('city'));
  assert.equal(layer.morse('here', strokes), false, 'towns have bells');
  layer.set(place('node')); ctx.currentTime = 5;
  assert.equal(layer.morse('here', strokes, 1000), true);
  const key = ctx.sources.at(-1);
  assert.ok(key.reaches(out));
  assert.equal(layer.beep('here', [[0, 130]]), false);
  assert.equal(layer.beep('here', [[0, 130]], true), true);
  ctx.currentTime = 6.5;
  assert.equal(layer.beep('here', [[0, 130]]), true);
  key.onended();
  assert.ok(!key.reaches(out));
});

test('calls: at a computer node the machine for that kind of work runs while the call is open', () => {
  const { ctx, out, layer } = start(createCalls), work = (...on) => place('node', { work: on.map(([station, count = 1, pan = 0.2]) => ({ station, calls: count, pan })) });
  const running = () => ctx.sources.filter((s) => s.kind === 'loop' && s.reaches(out) && !s.end), goal = (s) => [...s.to][0].gain.plan.at(-1)[0];
  layer.set(work());
  assert.equal(running().length, 0, 'quiet');
  layer.set(work(['microscope'], ['console']));
  assert.equal(running().length, 1, 'thinking makes no noise');
  const [disk] = running(), before = goal(disk);
  assert.equal([...[...disk.to][0].to][0].pan.value, 0.2);
  ctx.currentTime = 0.25; layer.set(work(['microscope', 3]));
  assert.deepEqual(running(), [disk], 'it goes on');
  assert.ok(goal(disk) > before, 'three at once are louder');
  ctx.currentTime = 30; layer.set(work(['microscope', 3]));
  assert.ok(goal(disk) < before, 'a long job moves into the background');
  layer.set(work(['computer']));
  assert.deepEqual([running().length, running()[0] === disk, goal(disk), disk.end], [1, false, 0, 30.6], 'another kind of work, another machine');
  disk.onended();
  assert.ok(!disk.reaches(out));
  layer.set(only());
  assert.equal(running().length, 0, 'the camera left');
});

test('machines: one for each kind of work, about as loud as the others, a loop that starts with a sound', () => {
  const kinds = new Set(calls.map(([tool, input]) => stationFor(tool, input)));
  let seed = 7;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  for (const [station, make] of Object.entries(machines)) {
    assert.ok(kinds.has(station), station);
    const { wave, starts } = make(random), rms = (from, to) => Math.sqrt(wave.subarray(from, to).reduce((a, v) => a + v * v, 0) / (to - from)), whole = rms(0, wave.length);
    assert.ok(wave.every(Number.isFinite) && wave.length > 8 * RATE, station);
    assert.ok(starts.length > 4 && starts.every((s) => s >= 0 && s * RATE < wave.length), station);
    for (const s of starts) assert.ok(rms(Math.round(s * RATE), Math.round((s + 0.3) * RATE)) > 0.3 * whole, `${station} at ${s}`);
  }
});

test('calls: a burst is thinned out and gets softer, and a note cleans up after itself', () => {
  const { ctx, out, layer } = start(createCalls);
  layer.set(only());
  const loud = [];
  for (let i = 0; i < 40; i++) {
    ctx.currentTime = 5 + i * 0.05;
    if (layer.note('flask', 'here')) loud.push(Math.max(...[...[...ctx.sources.at(-3).to][0].to][0].gain.plan.map(([v]) => v)));
  }
  assert.ok(loud.length >= 10 && loud.length <= 20, `${loud.length} of 40`);
  assert.ok(loud.every((v, i) => !i || v < loud[i - 1]), String(loud));
  const notes = ctx.sources.filter((s) => s.onended);
  assert.equal(notes.length, loud.length);
  assert.ok(notes.every((s) => s.reaches(out)));
  for (const s of notes) s.onended();
  assert.ok(!notes.some((s) => s.reaches(out)));
});

test('the ambient sound and the tool calls are apart: each plays without the other', () => {
  const busy = { ...place('node', { work: [{ station: 'microscope', calls: 1, pan: 0 }] }), ...{ gain: only('sea', 'rack').gain } };
  const ambience = start(createAmbience), calls = start(createCalls);
  ambience.layer.set(busy); calls.layer.set(busy);
  assert.ok(ambience.playing().length > 10);
  assert.equal(calls.playing().length, 1, 'only the machine');
  assert.equal(calls.layer.beep('here', [[0, 100]]), true);
  assert.equal(calls.playing().length, 2);
  for (const { ctx, out } of [ambience, calls]) assert.equal(waysOut(ctx, out).length, 1);
});

test('every sound can be switched off by itself and has a volume of its own', () => {
  const work = place('node', { work: [{ station: 'microscope', calls: 1, pan: 0 }] }), strokes = [{ on: 0, off: 55, back: false }], calls = start(createCalls).layer;
  calls.set(work);
  calls.parts({ morse: 0 });
  assert.equal(calls.morse('here', strokes), false);
  assert.equal(calls.beep('here', [[0, 100]]), true, 'and the speaker does not wait for it');
  calls.parts({ beeps: 0 });
  assert.equal(calls.beep('here', [[0, 100]]), false);
  assert.equal(calls.morse('here', strokes), true);
  const { ctx, layer } = start(createCalls);
  layer.parts({ machines: 0 }); layer.set(work);
  assert.equal(ctx.sources.length, 0, 'the machine does not run');
  layer.parts({ bells: 0 }); layer.set(place('city'));
  assert.equal(layer.note('computer', 'here'), false);
  layer.parts({ bells: 1.5 });
  assert.equal(layer.note('computer', 'here'), true);
  const ambience = start(createAmbience);
  ambience.layer.parts({ sea: 0 }); ambience.layer.set(only('sea', 'wind'));
  assert.equal(ambience.playing().length, 0, 'the wind belongs to the sea');
  ambience.layer.parts({ sea: 1 });
  assert.ok(ambience.playing().length, 'on again at once');
});

test('both step back for an alert, and off means off', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const create of [createAmbience, createCalls]) {
    const { ctx, out, layer, playing } = start(create, 0.5);
    layer.set({ ...only(...beds), at: { here: { gain: 1, pan: 0, kind: 'node', work: [{ station: 'computer', calls: 1, pan: 0 }] } } });
    const all = [...ctx.sources], [last, ...others] = waysOut(ctx, out);
    assert.ok(playing().length);
    assert.equal(others.length, 0, 'one way out');
    ctx.currentTime = 3; layer.duck(2);
    assert.deepEqual(last.gain.plan, [[0.3, 3], [1, 5]]);
    layer.stop();
    assert.ok(all.every((s) => s.end > 3 && s.end <= 4), 'every source ends');
    assert.equal(layer.note?.('flask', 'here') || layer.beep?.('here', [[0, 100]]) || false, false);
    assert.ok(playing().length, 'it fades');
    t.mock.timers.tick(1000);
    assert.equal(playing().length, 0);
  }
});

test('hear: rain, gusts and thunder come with the weather, and drown the birds', () => {
  const town = [{ sid: 'a', kind: 'city', x: -200, y: -200, w: 2000, h: 1300, night: 0 }];
  const none = { clear: 0, clouds: 0, rain: 0, storm: 0, snow: 0, fog: 0 };
  const dry = hear(view, town, { mix: { ...none, clear: 1 } }), wet = hear(view, town, { mix: { ...none, storm: 1 }, flash: 7 });
  assert.deepEqual(heard(dry), ['town']);
  assert.equal(dry.flash, undefined);
  assert.ok(wet.gain.rain === 1 && wet.gain.gale > 0.5 && wet.gain.town < 0.5);
  assert.equal(wet.flash, 7);
});
