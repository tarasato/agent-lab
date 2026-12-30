import test from 'node:test';
import assert from 'node:assert/strict';
import { changedFrom, drawsOf, pickTake, readSettings, soundEvents, soundFor, soundQueue, soundRow } from '../public/sounds.js';
import { I18N } from '../public/i18n.js';
import { normalizeHook, sanitizeEvent } from '../lib/mapping.mjs';
import { createState, applyEvent } from '../lib/state.mjs';

const phrase = (...files) => ({ phrase: 'Test tone', files });

test('the menu has the same texts in every language', () => {
  for (const lang of Object.values(I18N)) assert.deepEqual(Object.keys(lang.sound).sort(), Object.keys(I18N.en.sound).sort());
});

test('pick a phrase first, then a take, excluding the previous file across phrases', () => {
  const groups = [phrase('a.wav'), phrase('b.wav', 'c.wav', 'a.wav')];
  const draws = [0.49, 0, 0.5, 0.4];
  assert.equal(pickTake(groups, undefined, () => draws.shift()), 'a.wav');
  assert.equal(pickTake(groups, undefined, () => draws.shift()), 'c.wav');
  assert.equal(pickTake(groups, 'a.wav', () => 0.999), 'c.wav');
  let previous = 'a.wav';
  for (let i = 0; i < 10; ++i) {
    const next = pickTake(groups, previous, () => 0);
    assert.notEqual(next, previous);
    previous = next;
  }
  assert.equal(pickTake([phrase('a.wav'), phrase('a.wav')], 'a.wav'), 'a.wav');
});

test('quota crosses once per limit and reset, across sessions and reconnects', () => {
  const events = soundEvents();
  const sample = (limit, pct, resets, fields) => events.event({
    sid: 'b', type: 'statusline', ts: 201, sl: { [limit]: { pct, resets } }, ...fields,
  });
  events.reset(100, { a: { id: 'a', sl: { five: { pct: 99, resets: 10 }, seven: { pct: 95, resets: 10 } } } });
  assert.equal(sample('five', 100, 10, { ts: 100 }), null);
  assert.equal(sample('five', 100, 10, { silent: true }), null);
  assert.equal(sample('five', 100, 10), 'quota');
  assert.equal(sample('five', 95, 10, { sid: 'a' }), null);
  assert.equal(sample('five', 100, 10), null);
  assert.equal(sample('seven', 101, 10), 'week');
  events.reset(200, { a: { id: 'a', sl: { five: { pct: 95, resets: 10 } } } });
  assert.equal(sample('five', 100, 10), null);
  assert.equal(sample('five', 42, 20), null);
  assert.equal(sample('five', 100, 10), null);
  assert.equal(sample('five', 100, 20), 'quota');
});

test('already full on snapshot or first reading is silent, both simultaneous limits latch', () => {
  const events = soundEvents();
  events.reset(100, { a: { id: 'a', sl: { five: { pct: 100, resets: 10 } } } });
  const send = (pct, resets) => events.event({ type: 'statusline', ts: 110, sl: { five: { pct, resets }, seven: { pct, resets } } });
  assert.equal(send(100, 10), null);
  assert.equal(send(99, 10), null);
  assert.equal(send(100, 10), null);
  assert.equal(send(99, 20), null);
  assert.equal(send(100, 20), 'week', 'the longer one');
  assert.equal(send(100, 20), null);
});

test('only a new live SessionStart sounds, including when repo metadata precedes it', () => {
  const events = soundEvents();
  const start = (sid, source = 'startup', now = 110, fields = {}) => {
    const [hook] = normalizeHook({ hook_event_name: 'SessionStart', session_id: sid, source }, { now });
    return sanitizeEvent({ ...hook, ...fields });
  };
  assert.equal(events.event(start('before')), null);
  events.reset(100, { existing: { id: 'existing' } });
  assert.equal(events.event(start('existing')), null);
  assert.equal(events.event(start('old', 'startup', 100)), null);
  assert.equal(events.event(start('silent', 'startup', 110, { silent: true })), null);
  for (const source of ['resume', 'compact', 'clear']) assert.equal(events.event(start(source, source)), null);
  const state = createState();
  applyEvent(state, { type: 'repo', ts: 110, sid: 'new', aid: 'main', repo: { key: 'r' } });
  assert.equal(events.event(start('new'), state.sessions.new), 'session');
  assert.equal(events.event(start('new')), null);
  events.reset(200);
  assert.equal(events.event(start('late')), null);
  assert.equal(events.event(start('new', 'startup', 210)), null);
  assert.equal(events.event({ type: 'session', aid: 'main', sid: 'fresh', ts: 210 }), 'session');
});

test('only what happens while the page is connected is live: no replays, nothing from before', () => {
  const events = soundEvents();
  const call = (ts, fields) => events.live({ type: 'tool_start', sid: 's', aid: 'main', ts, ...fields });
  assert.equal(call(50), false);
  events.reset(100);
  assert.deepEqual([call(99), call(100), call(101), call(101, { silent: true })], [false, false, true, false]);
  events.reset(200);
  assert.deepEqual([call(150), call(201)], [false, true]);
});

function stream() {
  const state = createState();
  return (type, fields = {}, since = 100) => {
    const ev = sanitizeEvent({ sid: 's', aid: 'main', ts: 101, type, ...fields });
    const kind = soundFor(ev, state.sessions.s, since);
    applyEvent(state, ev);
    return kind;
  };
}

test('a turn makes one sound, ignoring shell failures, idle reminders and session cleanup', () => {
  const send = stream();
  assert.equal(send('session'), null);
  assert.equal(send('stop'), null);
  assert.equal(send('prompt'), null);
  assert.equal(send('tool_end', { tool: 'Bash', ok: false }), null);
  assert.equal(send('stop'), 'main');
  assert.equal(send('stop'), null);
  assert.equal(send('session_end'), null);
});

test('an idle reminder, a timeout and a replay without a usable timestamp are silent', () => {
  const send = stream();
  send('think');
  const [idle] = normalizeHook({ hook_event_name: 'Notification', notification_type: 'idle_prompt', session_id: 's' }, { now: 101 });
  assert.equal(send(idle.type, idle), null);
  send('agent_start', { aid: 'kid' });
  assert.equal(send('agent_stop', { aid: 'kid', silent: true }), null);
  assert.equal(send('tool_end', { tool: 'Agent', ok: false, silent: true }), null);
});

test('sub-agent completion and failed delegations use separate switches', () => {
  const send = stream();
  for (const ok of [true, false]) {
    send('agent_start', { aid: 'kid' });
    assert.equal(send('agent_stop', { aid: 'kid', ok }), ok ? 'sub' : 'failed');
    assert.equal(send('agent_stop', { aid: 'kid', ok }), null);
  }
  assert.equal(send('tool_end', { tool: 'Agent', ok: false }), 'failed');
  assert.equal(send('tool_end', { tool: 'Read', ok: false }), null);
});

test('a new sub-agent sounds once, never for a duplicate, replay or silent start', () => {
  const send = stream();
  assert.equal(send('agent_start', { aid: 'kid' }), 'spawn');
  assert.equal(send('agent_start', { aid: 'kid' }), null);
  assert.equal(send('agent_start', { aid: 'other', silent: true }), null);
  assert.equal(send('agent_start', { aid: 'old', ts: 99 }), null);
});

test('a new sub-agent sounds also when its repository or its usage is told first', () => {
  const state = createState(), events = soundEvents();
  events.reset(100);
  const send = (type, fields = {}) => {
    const ev = sanitizeEvent({ sid: 's', aid: 'kid', ts: 101, type, ...fields });
    const kind = events.event(ev, state.sessions.s);
    applyEvent(state, ev);
    return kind;
  };
  const repo = { repo: { key: 'k', name: 'lab', branch: 'main', kind: 'repo' } };
  assert.deepEqual([send('repo', repo), send('agent_start'), send('repo', repo), send('agent_start')], [null, 'spawn', null, null]);
  assert.deepEqual([send('usage', { aid: 'two', tokens: { ctx: 5 } }), send('agent_start', { aid: 'two' })], [null, 'spawn']);
  assert.deepEqual([send('repo', { ...repo, aid: 'old' }), send('agent_start', { aid: 'old', ts: 99 })], [null, null]);
});

test('a more important alert breaks the quiet period', async () => {
  const heard = [];
  const queue = soundQueue(k => heard.push(k));
  const flush = () => new Promise(resolve => setTimeout(resolve, 220));
  for (const k of ['spawn', 'spawn', 'failed', 'spawn']) { queue.push(k); await flush(); }
  assert.deepEqual(heard, ['spawn', 'failed']);
});

test('every new sub-agent is heard, one close after the other', async () => {
  const heard = [], row = soundRow(e => heard.push(e));
  for (const e of ['a', 'b', 'c']) row.push(e);
  assert.deepEqual(heard, ['a']);
  await new Promise(resolve => setTimeout(resolve, 1200));
  assert.deepEqual(heard, ['a', 'b', 'c']);
  row.push('d'); row.push('e'); row.clear();
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual(heard, ['a', 'b', 'c', 'd']);
});

test('Codex exec and interactive turns carry success or abort through sanitization', () => {
  for (const type of ['session_end', 'stop']) for (const ok of [true, false]) {
    const send = stream();
    send('think', { agent: 'codex' });
    assert.equal(send(type, { agent: 'codex', ok }), ok ? 'main' : 'failed');
    assert.equal(send('session_gone'), null);
  }
});

test('Claude StopFailure is a failed turn, without the error text', () => {
  const send = stream();
  send('prompt');
  const [failure] = normalizeHook({ hook_event_name: 'StopFailure', session_id: 's', error: 'ignored' }, { now: 101 });
  assert.equal(failure.error, undefined);
  assert.equal(send(failure.type, failure), 'failed');
  assert.equal(send('stop'), null);
});

test('setting a watch again after it ran out is no finished work', () => {
  const send = stream();
  const hook = (hook_event_name, fields) => {
    const [ev] = normalizeHook({ hook_event_name, session_id: 's', ...fields }, { now: 101 });
    return send(ev.type, ev);
  };
  const told = prompt => ['UserPromptSubmit', { prompt }], uses = tool_name => ['PreToolUse', { tool_name }];
  const turn = (...steps) => { for (const step of steps) hook(...step); return hook('Stop'); };
  const notice = text => told(`<task-notification>\n<task-id>b1</task-id>\n${text}\n</task-notification>`);
  const saw = event => notice(`<summary>Monitor event: "new lines in the log"</summary>\n<event>${event}</event>`);
  const ranOut = saw('[Monitor expired after 30m with no events delivered. Re-arm it if you still need the watch.]');
  const finished = notice('<status>completed</status>\n<summary>Agent "Write tests" finished</summary>');
  const again = uses('Monitor'), work = uses('Bash'), order = told('fix the bug please');

  assert.equal(turn(ranOut, again), null);
  assert.equal(turn(ranOut, work, again, work), null, 'a look at things on the way');
  assert.equal(turn(ranOut, work), 'main', 'the wait is over');
  assert.equal(turn(ranOut, again, order), 'main', 'an order came in the middle');
  assert.equal(turn(ranOut, again, finished), 'main', 'so did a result');
  assert.equal(turn(order, ranOut, again), 'main', 'the watch ran out during the work');
  assert.equal(turn(saw('ERROR: disk full'), again), 'main', 'the watch saw something');
  assert.equal(turn(order, again), 'main');
  assert.equal(turn(ranOut, again), null);
  assert.equal(turn(work), 'main', 'the next turn counts for itself');
  hook(...ranOut); hook(...again);
  assert.equal(hook('StopFailure'), 'failed');
});

test('history, including delayed events after a new snapshot, is silent', () => {
  const send = stream();
  send('think');
  assert.equal(send('stop', { ts: 99 }), null);
  send('prompt');
  assert.equal(send('stop', { ts: 200, ok: false }, 200), null);
  send('agent_start', { aid: 'r' });
  assert.equal(send('agent_stop', { aid: 'r' }, 200), null);
  assert.equal(send('tool_end', { tool: 'Task', ok: false }, 200), null);
});

test('a burst coalesces, failure wins, reset cancels pending sound', async () => {
  const heard = [];
  const queue = soundQueue(k => heard.push(k));
  const flush = () => new Promise(resolve => setTimeout(resolve, 220));
  queue.push('main');
  queue.clear();
  await flush();
  assert.deepEqual(heard, []);
  for (const k of ['main', 'sub', 'failed', 'main']) queue.push(k);
  await flush();
  queue.push('sub');
  await flush();
  assert.deepEqual(heard, ['failed']);
});

test('the main agent is heard over a sub-agent that finishes with it', async () => {
  const heard = [];
  const queue = soundQueue(k => heard.push(k));
  for (const k of ['sub', 'main', 'sub']) queue.push(k);
  await new Promise(resolve => setTimeout(resolve, 220));
  assert.deepEqual(heard, ['main']);
});

test('batch priority is failed > week > quota > main > sub > session > spawn > rest in either arrival order', async () => {
  const heard = [];
  const order = ['failed', 'week', 'quota', 'main', 'sub', 'session', 'spawn', 'rest'];
  for (let i = 0; i < order.length; ++i) {
    const q = soundQueue(kind => heard.push(kind));
    for (const kind of [...order.slice(i).reverse(), ...order.slice(i)]) q.push(kind);
  }
  await new Promise(resolve => setTimeout(resolve, 220));
  assert.deepEqual(heard, order);
});

test('settings survive unavailable storage and reject malformed preferences', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw Error('denied'); } });
  const defaults = readSettings();
  assert.equal(defaults.muted, false);
  const stored = { getItem: () => '{' };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: stored });
  assert.deepEqual(readSettings(), defaults);
  stored.getItem = () => JSON.stringify({ volume: 500, muted: true, main: 'no', sub: false });
  assert.deepEqual(readSettings(), { ...defaults, volume: 100, muted: true, sub: false });
  stored.getItem = () => JSON.stringify({ muted: false, main: false, failed: false, sub: true, volume: 19 });
  assert.deepEqual(readSettings(), { muted: false, main: false, failed: false, sub: true, volume: 19,
    preset: '', rest: true, quota: true, week: true, session: true, spawn: true, alarm: true, alarmVolume: 65, ambient: false, ambientVolume: 50, calls: false, callsVolume: 50, on: defaults.on, levels: defaults.levels });
  assert.ok(Object.values(defaults.on).every((on) => on === true) && Object.values(defaults.levels).every((level) => level === 100));
  stored.getItem = () => JSON.stringify({ on: { morse: false, sea: 'no' }, levels: { morse: 150, main: 900, bells: -1, town: '80', what: 3 } });
  assert.deepEqual(readSettings(), { ...defaults, on: { ...defaults.on, morse: false }, levels: { ...defaults.levels, morse: 150, main: 200, bells: 0 } });
  stored.getItem = () => JSON.stringify({ preset: 'Studio', quota: false, session: 'no' });
  assert.deepEqual(readSettings(), { ...defaults, preset: 'Studio', quota: false, on: { ...defaults.on, horn5: false } });
  stored.getItem = () => JSON.stringify({ preset: 7 });
  assert.deepEqual(readSettings(), defaults);
  stored.getItem = () => JSON.stringify({ ambient: true, ambientVolume: -3, calls: false, callsVolume: 80 });
  assert.deepEqual(readSettings(), { ...defaults, ambient: true, ambientVolume: 0, callsVolume: 80 });
  stored.getItem = () => JSON.stringify({ ambient: 'yes', ambientVolume: '80', calls: 1, callsVolume: null });
  assert.deepEqual(readSettings(), defaults);
});

test('settings from the time when the tool calls were a part of the ambient sound: what was heard is heard', (t) => {
  t.after(() => { delete globalThis.localStorage; });
  const read = (saved) => {
    globalThis.localStorage = { getItem: () => JSON.stringify(saved) };
    const { ambient, ambientVolume, calls, callsVolume } = readSettings();
    return [ambient, ambientVolume, calls, callsVolume];
  };
  assert.deepEqual(read({ ambient: true, notes: true, ambientVolume: 30 }), [true, 30, true, 30]);
  assert.deepEqual(read({ ambient: true, notes: false, ambientVolume: 30 }), [true, 30, false, 30]);
  assert.deepEqual(read({ ambient: true, ambientVolume: 30 }), [true, 30, true, 30], 'the bells were on at first');
  assert.deepEqual(read({ ambient: false, notes: true, ambientVolume: 30 }), [false, 30, false, 30]);
  assert.deepEqual(read({ volume: 65 }), [false, 50, false, 50]);
  assert.deepEqual(read({ ambient: true, notes: true, ambientVolume: 30, calls: false, callsVolume: 70 }), [true, 30, false, 70]);
});

test('every take of an alert is heard about as often, none twice in a row', () => {
  const takes = ['a.wav', 'b.wav', 'c.wav'], heard = {};
  let previous, seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let i = 0; i < 3000; i++) {
    const take = pickTake(takes.map(take => phrase(take)), previous, random);
    assert.notEqual(take, previous);
    heard[take] = (heard[take] ?? 0) + 1;
    previous = take;
  }
  for (const take of takes) assert.ok(heard[take] > 900, `${take}: ${heard[take]}`);
});

test('another device follows the computer in all that it has not changed', (t) => {
  t.after(() => { delete globalThis.localStorage; });
  const kept = {};
  globalThis.localStorage = { getItem: (k) => kept[k] ?? null };
  const defaults = readSettings();
  const computer = { ...defaults, preset: 'Studio', volume: 30, sub: false, levels: { ...defaults.levels, main: 150 }, muted: true };
  assert.deepEqual(readSettings(computer), { ...computer, muted: false }, 'muting is up to each device');
  assert.deepEqual(readSettings(null), defaults, 'the computer has said nothing yet');

  // What it kept before it followed: only that it is muted.
  kept['agentlab.sounds'] = JSON.stringify({ volume: 99, muted: true });
  assert.deepEqual(readSettings(computer), computer);

  const mine = readSettings(computer);
  mine.levels.sub = 20; mine.on.morse = false; mine.muted = false;
  assert.deepEqual(changedFrom(readSettings(computer, false), mine), { levels: { sub: 20 }, on: { morse: false }, muted: false });
  kept['agentlab.sounds.own'] = JSON.stringify(changedFrom(readSettings(computer, false), mine));
  const later = { ...computer, volume: 80, preset: '' };
  assert.deepEqual(readSettings(later), { ...mine, volume: 80, preset: '' });
});

test('every device draws the same take for an event, once it has heard one', () => {
  const takes = ['a', 'b', 'c', 'd'].map((f) => phrase(f + '.wav')), heard = [undefined, 'a.wav', 'd.wav'].map((last) => {
    const all = [];
    for (let i = 0; i < 60; i++) all.push(last = pickTake(takes, last, drawsOf(`s|main|${1000 + i * 77}`)));
    return all;
  });
  for (const other of heard.slice(1)) assert.deepEqual(other.slice(5), heard[0].slice(5));
  assert.equal(new Set(heard[0]).size, 4);
});

test('the alarms: in step with the lights, two sounds of their own, without a click where they start over', async () => {
  const { BLINK_MS, LOOP_S, isAlarm, offBy, placeAt, siren } = await import('../public/siren.js'), rate = 16000;
  assert.deepEqual(['quota', 'week', 'main'].map(isAlarm), [true, true, false]);
  const part = (w, from, to) => w.subarray(from * rate | 0, to * rate | 0), loud = w => Math.hypot(...w) / Math.sqrt(w.length);
  const pitch = w => { let n = 0; for (let i = 1; i < w.length; i++) if (w[i - 1] < 0 && w[i] >= 0) n++; return n; };
  const [five, week] = ['quota', 'week'].map(k => siren(k, rate)), on = BLINK_MS / 1000;
  for (const w of [five, week]) {
    assert.equal(w.length, LOOP_S * rate); assert.ok(w.every(v => Math.abs(v) <= 0.851));
    for (let b = 0; b < LOOP_S; b += 2 * on) assert.ok(loud(part(w, b + 0.05, b + on - 0.05)) > 3 * loud(part(w, b + on + 0.15, b + 2 * on)), 'loud with the light, quiet without');
    assert.ok(Math.abs(w[0] - w.at(-1)) < 0.15);
  }
  assert.ok(pitch(part(five, 0.1, 0.4)) > 1.3 * pitch(part(week, 0.1, 0.4)), 'the week is deeper');
  assert.ok(Math.abs(placeAt(1798645697100) - (1798645697.1 % LOOP_S)) < 1e-3); assert.ok(LOOP_S * 1000 % (2 * BLINK_MS) === 0);
  assert.ok(Math.abs(offBy(0.02, LOOP_S * 5000) - 0.02) < 1e-9 && Math.abs(offBy(LOOP_S - 0.02, 0) + 0.02) < 1e-9);
});

test('the power goes: a long fall that gets deeper and ends in silence', async () => {
  const { FALL_S, powerDown } = await import('../public/siren.js'), rate = 16000, [left, right] = powerDown(rate);
  const part = (from, to) => left.subarray(from * rate, to * rate), loud = w => Math.hypot(...w) / Math.sqrt(w.length);
  const ups = w => { let n = 0; for (let i = 1; i < w.length; i++) if (w[i - 1] < 0 && w[i] >= 0) n++; return n; };
  assert.equal(left.length, FALL_S * rate); assert.ok([left, right].every(w => w.every(v => Math.abs(v) <= 0.91)));
  assert.notDeepEqual(left, right);
  assert.ok(ups(part(0, 0.3)) > 1.5 * ups(part(4, 4.3)), 'the rush of air, then the note');
  assert.ok(loud(part(3, 4)) > 0.1 && loud(part(9, 10)) > 0.03 && loud(part(13.8, 14)) < 0.01, 'it lasts');
});

test('the alarm of a limit has settings of its own, and takes over those from the time when it was a part of the alert', () => {
  const read = saved => { const was = globalThis.localStorage; globalThis.localStorage = { getItem: () => JSON.stringify(saved) }; try { return readSettings(); } finally { globalThis.localStorage = was; } };
  const old = read({ quota: false, week: true, volume: 40 });
  assert.deepEqual([old.alarm, old.alarmVolume, old.on.horn5, old.on.horn7, old.on.boot], [true, 40, false, true, true]);
  const now = read({ quota: false, volume: 40, alarm: true, alarmVolume: 90, on: { fall: false }, levels: { horn7: 150 } });
  assert.deepEqual([now.alarmVolume, now.on.horn5, now.on.fall, now.levels.horn7], [90, true, false, 150]);
});
