import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_KINDS, UNKNOWN_COLOR, agentIdentity, foreignAgent, headName } from '../lib/agents.mjs';
import { sanitizeEvent } from '../lib/mapping.mjs';
import { createState, applyEvent } from '../lib/state.mjs';
import { ctxInfo, statusLines } from '../lib/statusline.mjs';

const NOW = 1_800_000_000_000;
const run = (...evs) => evs.reduce((st, e) => applyEvent(st, sanitizeEvent({ ts: NOW, aid: 'main', ...e })), createState());

test('every agent kind has a name and a colour of its own', () => {
  const all = Object.values(AGENT_KINDS);
  assert.ok(all.length >= 20);
  assert.equal(new Set(all.map((a) => a.color)).size, all.length);
  for (const a of all) { assert.match(a.kind, /^[a-z][a-z0-9_-]*$/); assert.ok(a.name); assert.match(a.color, /^#[0-9a-f]{6}$/); }
});

test('an unknown kind gets a neutral identity named after itself', () => {
  assert.deepEqual(agentIdentity('brand-new'), { kind: 'brand-new', name: 'Brand new', color: UNKNOWN_COLOR });
  assert.equal(agentIdentity('constructor').color, UNKNOWN_COLOR);
});

test('Claude Code keeps its own look: no kind, or claude seen by Herdr only', () => {
  assert.equal(foreignAgent({}), null);
  assert.equal(foreignAgent({ agent: 'claude' }), null);
  assert.equal(headName(undefined, 'Archmage'), 'Archmage');
  assert.equal(headName({ agent: 'codex' }, 'Archmage'), 'Codex');
});

test('the kind travels with the events; a malformed one is dropped', () => {
  const st = run({ sid: 'a', type: 'session', agent: 'codex' }, { sid: 'b', type: 'session' }, { sid: 'c', type: 'session', agent: '<b>' });
  assert.equal(st.sessions.a.agent, 'codex');
  assert.ok(!('agent' in st.sessions.b) && !('agent' in st.sessions.c));
  applyEvent(st, sanitizeEvent({ sid: 'a', type: 'session_gone' }));
  assert.deepEqual(Object.keys(st.sessions), ['b', 'c']);
});

test('the herald board names the agent; its context size is never guessed from Claude models', () => {
  const st = run({ sid: 'a', type: 'session', agent: 'codex', cwd: 'app' }, { sid: 'a', type: 'usage', model: 'gpt-x', tokens: { ctx: 50000 } });
  const s = st.sessions.a;
  assert.equal(ctxInfo(s, s.agents.main, NOW).pct, undefined);
  assert.deepEqual(statusLines(s, s.agents.main, NOW).lines[1].map(([t]) => t).join(''), 'Codex · gpt-x');
  assert.equal(ctxInfo({ ...s, agent: undefined }, s.agents.main, NOW).pct, 25);
});
