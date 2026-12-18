import test from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_SCRIPT, swarmScript } from '../lib/demo.mjs';
import { sanitizeEvent } from '../lib/mapping.mjs';

test('classic demo script is unchanged', () => {
  assert.equal(DEMO_SCRIPT.length, 65);
  assert.deepEqual(DEMO_SCRIPT[0], [0, 'main', 'session', { cwd: 'demo-app' }]);
  assert.deepEqual(DEMO_SCRIPT[DEMO_SCRIPT.length - 1], [60, 'main', 'session_end', {}]);
});

test('swarm script: deterministic, time-sorted, phased, peaks at 25+ researchers', () => {
  const s = swarmScript();
  assert.deepEqual(swarmScript(), s, 'deterministic');
  for (let i = 1; i < s.length; i++) assert.ok(s[i][0] >= s[i - 1][0], `sorted at ${i}`);
  const starts = s.filter((e) => e[2] === 'agent_start');
  assert.ok(starts.length >= 25);
  assert.ok(starts.every((e) => e[3].phase && e[3].batch && e[3].label));
  assert.deepEqual([...new Set(starts.map((e) => e[3].phase))], ['Implement', 'Review', 'Fix', 'Verify']);
  let cur = 0, peak = 0;
  for (const [, , type] of s) { if (type === 'agent_start') cur++; if (type === 'agent_stop') cur--; peak = Math.max(peak, cur); }
  assert.ok(peak >= 25 && peak <= 40, `peak ${peak}`);
  assert.equal(cur, 0, 'everyone leaves before the loop restarts');
  const ev = sanitizeEvent({ type: 'agent_start', sid: 'demo', ...starts[0][3], aid: starts[0][1] });
  assert.deepEqual([ev.phase, ev.batch], ['Implement', 'wf_demo1']);
});
