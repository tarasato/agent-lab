// Regression: researchers showed up as the generic "Researcher" twice in live hook mode
// (sub-agents first seen through tool calls, without a SubagentStart carrying their name).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normalizeHook, sanitizeEvent } from '../lib/mapping.mjs';
import { createState, applyEvent, displayNames } from '../lib/state.mjs';
import { createLabServer } from '../server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SID = '0b7c1d2e-1111-4222-8333-444455556666';

// Realistic hook payloads (shape of Claude Code hook stdin; synthetic values).
const base = { session_id: SID, transcript_path: `/home/u/.claude/projects/-home-u-demo/${SID}.jsonl`, cwd: '/home/u/demo', permission_mode: 'default' };
const preAgent = (id, description, type) => ({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: id, tool_input: { description, prompt: 'secret instructions', subagent_type: type } });
const subTool = (agentId, extra = {}) => ({ ...base, hook_event_name: 'PreToolUse', agent_id: agentId, agent_type: extra.agent_type, tool_name: 'Bash', tool_use_id: 'toolu_x' + agentId, tool_input: { command: 'python -m pytest -q' } });

function apply(state, payload, readMeta) {
  for (const ev of normalizeHook(payload, { readMeta })) applyEvent(state, sanitizeEvent(ev));
}

test('agent first seen via its own tool call takes its name from the meta file', () => {
  const s = createState();
  apply(s, subTool('a11'), (id) => (id === 'a11' ? { description: 'Run python tests', agentType: 'general-purpose' } : null));
  const a = s.sessions[SID].agents.a11;
  assert.equal(a.label, 'Run python tests');
  assert.equal(a.agentType, 'general-purpose');
  assert.equal(a.station, 'centrifuge');
});

test('agent is linked to the Agent tool call by tool_use_id (description + subagent_type)', () => {
  const s = createState();
  apply(s, preAgent('toolu_A', 'Map the routes', 'Explore'));
  apply(s, preAgent('toolu_B', 'Write the tests', 'general-purpose'));
  // B starts first and its meta only knows the parent tool_use_id
  apply(s, subTool('b22'), () => ({ toolUseId: 'toolu_B' }));
  apply(s, subTool('a11'), () => ({ toolUseId: 'toolu_A' }));
  const ags = s.sessions[SID].agents;
  assert.equal(ags.b22.label, 'Write the tests');
  assert.equal(ags.b22.agentType, 'general-purpose');
  assert.equal(ags.a11.label, 'Map the routes');
  assert.equal(ags.a11.agentType, 'Explore');
  assert.deepEqual(s.sessions[SID].pendingLabels, []);
});

test('SubagentStart with meta keeps the spawn queue aligned', () => {
  const s = createState();
  apply(s, preAgent('toolu_1', 'First job', 'Explore'));
  apply(s, preAgent('toolu_2', 'Second job', 'Explore'));
  apply(s, { ...base, hook_event_name: 'SubagentStart', agent_id: 'x2', agent_type: 'Explore' }, () => ({ description: 'Second job' }));
  apply(s, { ...base, hook_event_name: 'SubagentStart', agent_id: 'x1', agent_type: 'Explore' }, () => null);
  const ags = s.sessions[SID].agents;
  assert.equal(ags.x2.label, 'Second job');
  assert.equal(ags.x1.label, 'First job');
});

test('unknown and identical names are made unique and stay stable', () => {
  const s = createState();
  const ev = (aid, ts, extra = {}) => applyEvent(s, { sid: 's', aid, ts, type: 'tool_start', tool: 'Bash', station: 'flask', ...extra });
  ev('p1', 1);
  ev('p2', 2);
  applyEvent(s, { sid: 's', aid: 'q1', ts: 3, type: 'agent_start', label: 'Review code' });
  applyEvent(s, { sid: 's', aid: 'q2', ts: 4, type: 'agent_start', label: 'Review code' });
  let names = displayNames(s.sessions.s, 'Researcher');
  assert.deepEqual(names, { p1: 'Researcher 1', p2: 'Researcher 2', q1: 'Review code', q2: 'Review code #2' });
  ev('p1', 10);
  names = displayNames(s.sessions.s, 'Researcher');
  assert.equal(names.p1, 'Researcher 1', 'numbering does not move when agents act');
  assert.equal(new Set(Object.values(names)).size, 4);
});

test('hook script + server: name from meta file, finished agent is closed by the sweep', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlab-proj-'));
  const proj = path.join(root, '-home-u-demo');
  const sub = path.join(proj, SID, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  const transcript = path.join(proj, `${SID}.jsonl`);
  fs.writeFileSync(transcript, '');
  fs.writeFileSync(path.join(sub, 'agent-c33.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: 'Check the build', toolUseId: 'toolu_C', finished: false }));
  const lab = createLabServer({ port: 0, projectsRoot: root });
  const { port } = await lab.listen();
  const payload = { ...subTool('c33'), transcript_path: transcript };
  await new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'hooks', 'agent-lab-hook.mjs')], { env: { ...process.env, AGENT_LAB_PORT: String(port) } });
    p.on('exit', resolve);
    p.stdin.end(JSON.stringify(payload));
  });
  const a = lab.state.sessions[SID].agents.c33;
  assert.equal(a.label, 'Check the build');
  assert.equal(a.agentType, 'general-purpose');
  assert.equal(lab.sweep(), 0, 'still running');
  fs.writeFileSync(path.join(sub, 'agent-c33.meta.json'), JSON.stringify({ description: 'Check the build', finished: true }));
  assert.equal(lab.sweep(), 1);
  assert.equal(a.status, 'done');
  await lab.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test('stale researchers are closed after the idle limit', async () => {
  const lab = createLabServer({ port: 0, projectsRoot: os.tmpdir(), agentIdleMs: 1000 });
  lab.publish([{ ts: Date.now() - 5000, sid: 's', aid: 'old', type: 'tool_start', tool: 'Read', station: 'microscope' }]);
  assert.equal(lab.sweep(), 1);
  assert.equal(lab.state.sessions.s.agents.old.status, 'done');
  await lab.close();
});
