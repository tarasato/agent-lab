import test from 'node:test';
import assert from 'node:assert/strict';
import { readSettings, soundFor, soundQueue } from '../public/sounds.js';
import { normalizeHook, sanitizeEvent } from '../lib/mapping.mjs';
import { createState, applyEvent } from '../lib/state.mjs';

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
});
