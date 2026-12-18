import test from 'node:test';
import assert from 'node:assert/strict';
import { createState, applyEvent, latestSession } from '../lib/state.mjs';

const run = (evs) => { const s = createState(); for (const e of evs) applyEvent(s, { sid: 's1', aid: 'main', ts: 1000, ...e }); return s; };

test('lab head activity, tool counts and idle', () => {
  const s = run([
    { type: 'session' },
    { type: 'prompt', ts: 1100 },
    { type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'a.md', ts: 1200 },
    { type: 'tool_end', tool: 'Read', station: 'microscope', ok: true, ts: 1300 },
    { type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'b.md', ts: 1400 },
  ]);
  const h = s.sessions.s1.agents.main;
  assert.equal(h.kind, 'head');
  assert.equal(h.station, 'microscope');
  assert.equal(h.summary, 'b.md');
  assert.equal(h.tools.Read, 2);
  applyEvent(s, { sid: 's1', aid: 'main', type: 'stop', ts: 1500 });
  assert.equal(h.status, 'idle');
  assert.equal(h.station, 'coffee');
});

test('sub-agent gets the description of the Agent call, then leaves', () => {
  const s = run([
    { type: 'tool_start', tool: 'Agent', station: 'summon', summary: 'Write tests', spawnLabel: 'Write tests' },
    { type: 'agent_start', aid: 'a1', agentType: 'general-purpose' },
    { type: 'tool_start', aid: 'a1', tool: 'Bash', station: 'centrifuge', summary: 'npm test' },
    { type: 'tool_end', aid: 'a1', tool: 'Bash', station: 'centrifuge', ok: false, ts: 2000 },
  ]);
  const a = s.sessions.s1.agents.a1;
  assert.equal(a.label, 'Write tests');
  assert.equal(a.kind, 'researcher');
  assert.deepEqual(a.result, { station: 'centrifuge', ok: false, at: 2000 });
  assert.ok(s.feed.some((f) => f.type === 'tool_end' && f.ok === false), 'failures reach the feed');
  applyEvent(s, { sid: 's1', aid: 'a1', type: 'agent_stop', ts: 3000 });
  assert.equal(a.status, 'done');
  assert.equal(a.endedAt, 3000);
});

test('waiting for approval, compaction and usage', () => {
  const s = run([{ type: 'wait', summary: 'Permission' }]);
  const h = s.sessions.s1.agents.main;
  assert.equal(h.status, 'waiting');
  assert.equal(h.station, 'waiting');
  applyEvent(s, { sid: 's1', aid: 'main', type: 'tool_end', ok: true, station: 'flask', ts: 1100 });
  assert.equal(h.status, 'working');
  applyEvent(s, { sid: 's1', aid: 'main', type: 'compact', ts: 1200 });
  assert.equal(h.station, 'recycle');
  applyEvent(s, { sid: 's1', aid: 'main', type: 'usage', tokens: { ctx: 5000, outDelta: 10 } });
  applyEvent(s, { sid: 's1', aid: 'main', type: 'usage', tokens: { ctx: 6000, outDelta: 15 } });
  assert.deepEqual(h.tokens, { ctx: 6000, out: 25 });
});

test('session end closes researchers; latestSession picks the newest', () => {
  const s = run([{ type: 'agent_start', aid: 'a1' }, { type: 'session_end', ts: 1500 }]);
  assert.equal(s.sessions.s1.agents.a1.status, 'done');
  applyEvent(s, { sid: 's2', aid: 'main', type: 'session', ts: 9000 });
  assert.equal(latestSession(s), 's2');
});

test('big teams: 60 concurrent agents are all kept; phase / batch are stored once', () => {
  const s = createState();
  for (let i = 0; i < 60; i++) applyEvent(s, { sid: 's1', aid: `w${i}`, type: 'agent_start', ts: 1000 + i, label: `impl:${i}`, phase: 'Implement', batch: 'wf_1' });
  const ags = Object.values(s.sessions.s1.agents).filter((a) => a.id !== 'main');
  assert.equal(ags.length, 60);
  assert.ok(ags.every((a) => a.status === 'working' && a.phase === 'Implement' && a.batch === 'wf_1'));
  applyEvent(s, { sid: 's1', aid: 'w0', type: 'tool_start', tool: 'Read', station: 'microscope', phase: 'Other', ts: 2000 });
  assert.equal(s.sessions.s1.agents.w0.phase, 'Implement', 'first phase wins');
});

test('toolAt moves on every tool call, since only when the activity changes', () => {
  const s = run([
    { type: 'tool_start', aid: 'a1', tool: 'Bash', station: 'centrifuge', summary: 'npm test', ts: 1000 },
    { type: 'tool_end', aid: 'a1', tool: 'Bash', station: 'centrifuge', ok: true, ts: 5000 },
    { type: 'tool_start', aid: 'a1', tool: 'Bash', station: 'centrifuge', summary: 'npm test', ts: 9000 },
  ]);
  const a = s.sessions.s1.agents.a1;
  assert.equal(a.since, 1000, 'same command again: the activity did not change');
  assert.equal(a.toolAt, 9000, 'but the tool call time did (the process linker needs it)');
});
