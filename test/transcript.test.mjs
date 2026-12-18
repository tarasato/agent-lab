import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseJsonl, TranscriptTailer, readLatestUsage } from '../lib/transcript.mjs';

// Synthetic transcript lines in the Claude Code JSONL shape (no real data).
const L = (o) => JSON.stringify(o);
const usage = { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 90, output_tokens: 42 };
const MAIN = [
  L({ type: 'user', cwd: '/home/u/demo-app', timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content: 'please fix the bug' } }),
  L({ type: 'assistant', timestamp: '2026-01-01T00:00:01Z', message: { id: 'm1', role: 'assistant', stop_reason: 'tool_use', usage, content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } }),
  L({ type: 'assistant', timestamp: '2026-01-01T00:00:01Z', message: { id: 'm1', role: 'assistant', usage, content: [{ type: 'tool_use', id: 't2', name: 'Agent', input: { description: 'Look around', prompt: 'x' } }] } }),
  L({ type: 'user', timestamp: '2026-01-01T00:00:05Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'boom' }] } }),
  L({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-01-01T00:00:06Z' }),
  L({ type: 'assistant', timestamp: '2026-01-01T00:00:07Z', message: { id: 'm2', role: 'assistant', stop_reason: 'end_turn', usage, content: [{ type: 'text', text: 'done' }] } }),
  'not json',
].join('\n');

test('transcript lines become lab events', () => {
  const evs = parseJsonl(MAIN, { sid: 's', aid: 'main' });
  assert.deepEqual(evs.map((e) => e.type), ['prompt', 'tool_start', 'usage', 'tool_start', 'tool_end', 'compact', 'think', 'usage', 'stop']);
  assert.equal(evs[0].cwd, 'demo-app');
  assert.equal(evs[1].station, 'centrifuge');
  assert.equal(evs[3].spawnLabel, 'Look around');
  assert.deepEqual([evs[4].ok, evs[4].station, evs[4].summary], [false, 'centrifuge', 'npm test']);
  assert.deepEqual(evs[2].tokens, { ctx: 1100, outDelta: 42 });
  assert.equal(evs.filter((e) => e.type === 'usage').length, 2, 'usage de-duplicated per message id');
});

test('sub-agent transcripts: first user message is not a "prompt"', () => {
  const evs = parseJsonl(L({ type: 'user', message: { role: 'user', content: 'task' } }), { sid: 's', aid: 'a1' });
  assert.deepEqual(evs.map((e) => e.type), ['think']);
});

test('tailer reads backlog + live appends + sub-agents (read-only)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlab-'));
  const main = path.join(dir, 'sess1.jsonl');
  fs.writeFileSync(main, MAIN + '\n');
  const sub = path.join(dir, 'sess1', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'agent-abc.meta.json'), JSON.stringify({ description: 'Look around', agentType: 'Explore', finished: false }));
  fs.writeFileSync(path.join(sub, 'agent-abc.jsonl'), L({ type: 'assistant', message: { id: 'x', usage, content: [{ type: 'tool_use', id: 'g', name: 'Grep', input: { pattern: 'x' } }] } }) + '\n');
  const got = [];
  const t = new TranscriptTailer({ projectDir: dir, emit: (e) => got.push(...e), pollMs: 30 });
  t.start();
  assert.ok(got.some((e) => e.type === 'agent_start' && e.aid === 'abc' && e.label === 'Look around'));
  assert.ok(got.some((e) => e.aid === 'abc' && e.type === 'tool_start' && e.station === 'microscope'));
  fs.appendFileSync(main, L({ type: 'assistant', message: { id: 'm3', content: [{ type: 'tool_use', id: 't9', name: 'WebFetch', input: { url: 'https://example.com/a' } }] } }) + '\n');
  fs.writeFileSync(path.join(sub, 'agent-abc.meta.json'), JSON.stringify({ description: 'Look around', finished: true }));
  await new Promise((r) => setTimeout(r, 300));
  t.stop();
  assert.ok(got.some((e) => e.type === 'tool_start' && e.station === 'antenna' && e.summary === 'example.com'));
  assert.ok(got.some((e) => e.type === 'agent_stop' && e.aid === 'abc'));
  assert.deepEqual(readLatestUsage(main), { ctx: 1100 });
  fs.rmSync(dir, { recursive: true, force: true });
});
