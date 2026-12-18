import test from 'node:test';
import assert from 'node:assert/strict';
import { groupAgents, PHASE_COLORS } from '../lib/groups.mjs';
import { phaseRows } from '../lib/statusline.mjs';

const ses = (list) => {
  const agents = { main: { id: 'main', kind: 'head', startedAt: 0, status: 'working' } };
  for (const a of list) agents[a.id] = { kind: 'researcher', agentType: '', phase: '', batch: '', status: 'working', ...a };
  return { agents };
};

test('groupAgents: one group per workflow batch + phase', () => {
  const s = ses([
    { id: 'i1', startedAt: 100, phase: 'Implement', batch: 'wf_a' },
    { id: 'i2', startedAt: 200, phase: 'Implement', batch: 'wf_a' },
    { id: 'r1', startedAt: 9000, phase: 'Review', batch: 'wf_a' },
    { id: 'i3', startedAt: 9500, phase: 'Implement', batch: 'wf_b' },
  ]);
  const g = groupAgents(s);
  assert.deepEqual(g.map((x) => [x.key, x.label, x.members]), [['wf_a/Implement', 'Implement', ['i1', 'i2']], ['wf_a/Review', 'Review', ['r1']], ['wf_b/Implement', 'Implement', ['i3']]]);
  assert.ok(g.every((x) => PHASE_COLORS.includes(x.color)));
  assert.equal(g[0].color, g[2].color, 'same phase name, same colour');
  const four = groupAgents(ses(['Implement', 'Review', 'Fix', 'Verify'].map((phase, i) => ({ id: 'p' + i, startedAt: i, phase, batch: 'wf' }))));
  assert.equal(new Set(four.map((x) => x.color)).size, 4, 'different phases get different colours');
});

test('groupAgents: parallel spawns within 3 s cluster; mixed types → no label; < 3 → no group', () => {
  const s = ses([
    { id: 'a', startedAt: 0, agentType: 'Explore' }, { id: 'b', startedAt: 2900, agentType: 'Explore' }, { id: 'c', startedAt: 5800, agentType: 'Explore' },
    { id: 'd', startedAt: 9000, agentType: 'Explore' }, { id: 'e', startedAt: 9100, agentType: 'general-purpose' },
    { id: 'f', startedAt: 20000, agentType: 'Plan' }, { id: 'g', startedAt: 21000, agentType: 'general-purpose' }, { id: 'h', startedAt: 22000, agentType: 'Explore' },
  ]);
  const g = groupAgents(s);
  assert.deepEqual(g.map((x) => [x.label, x.members]), [['Explore', ['a', 'b', 'c']], ['', ['f', 'g', 'h']]]);
  assert.deepEqual(groupAgents(ses([{ id: 'a', startedAt: 0 }, { id: 'b', startedAt: 3001 }, { id: 'c', startedAt: 6002 }])), [], 'gaps over 3 s do not cluster');
  assert.deepEqual(groupAgents(ses([{ id: 'a', startedAt: 0 }, { id: 'b', startedAt: 10 }])), []);
});

test('phaseRows: counts per labelled group and the max-4 cut-off', () => {
  const list = [];
  ['Implement', 'Review', 'Fix', 'Verify', 'Ship'].forEach((phase, p) => {
    for (let i = 0; i < 4; i++) list.push({ id: `${p}-${i}`, startedAt: p * 1000 + i, phase, batch: 'wf', status: i === 0 ? 'done' : i === 1 ? 'waiting' : i === 2 ? 'idle' : 'working' });
  });
  const s = ses(list);
  const g = groupAgents(s);
  const rows = phaseRows(g, s);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], { label: 'Implement', color: g[0].color, done: 1, total: 4, working: 2, waiting: 1 });
  assert.equal(phaseRows(g, s, 10).length, 5);
  assert.deepEqual(phaseRows([{ key: 'c:x', label: '', color: '#fff', members: ['0-0'] }], s), [], 'unlabelled groups have no row');
});
