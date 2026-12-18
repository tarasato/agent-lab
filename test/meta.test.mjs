import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findAgentMeta } from '../lib/meta.mjs';

test('findAgentMeta: workflow meta under subagents/workflows/wf_*, plain path preferred', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlab-meta-'));
  const wf = path.join(dir, 'sess1', 'subagents', 'workflows', 'wf_x');
  fs.mkdirSync(wf, { recursive: true });
  fs.writeFileSync(path.join(wf, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'workflow-subagent', description: 'impl:A2', workflowPhase: 'Implement', inWorkflowRun: true }));
  const m = findAgentMeta(dir, 'sess1', 'a1');
  assert.deepEqual([m.description, m.agentType, m.phase, m.batch, m.finished], ['impl:A2', 'workflow-subagent', 'Implement', 'wf_x', false]);
  // the plain sub-agent path wins when both exist
  fs.writeFileSync(path.join(dir, 'sess1', 'subagents', 'agent-a1.meta.json'), JSON.stringify({ description: 'plain one', agentType: 'Explore', finished: true }));
  const p = findAgentMeta(dir, 'sess1', 'a1');
  assert.deepEqual([p.description, p.phase, p.batch, p.finished], ['plain one', '', '', true]);
  assert.equal(findAgentMeta(dir, 'sess1', 'nope'), null);
  assert.equal(findAgentMeta(dir, 'sess1', '../../etc'), null, 'ids are not paths');
  // long / secret-looking phase names are shortened and redacted
  fs.writeFileSync(path.join(wf, 'agent-a2.meta.json'), JSON.stringify({ description: 'x', workflowPhase: 'token=abcdefghijklmnop very long phase name here' }));
  const q = findAgentMeta(dir, 'sess1', 'a2');
  assert.ok(q.phase.length <= 24 && !q.phase.includes('abcdefghijklmnop'), q.phase);
  fs.rmSync(dir, { recursive: true, force: true });
});
