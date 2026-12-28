import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promptSource, normalizeHook, sanitizeEvent, lineDelta, statuslineFields } from '../lib/mapping.mjs';
import { parseJsonl } from '../lib/transcript.mjs';
import { createState, applyEvent } from '../lib/state.mjs';
import { countryStatus, statusLines, prettyModel } from '../lib/statusline.mjs';
import { createLabServer } from '../server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TG = '<channel source="plugin:telegram:telegram" chat_id="1" message_id="2" user="someone">please do the thing</channel>';

test('prompt source: Telegram channel vs terminal, content never kept', () => {
  assert.equal(promptSource(TG), 'telegram');
  assert.equal(promptSource('<channel source="plugin:slack:slack">hi</channel>'), 'channel');
  assert.equal(promptSource('fix the bug please'), 'terminal');
  const [ev] = normalizeHook({ hook_event_name: 'UserPromptSubmit', session_id: 's', prompt: TG });
  assert.deepEqual([ev.type, ev.source, ev.summary], ['prompt', 'telegram', '']);
  assert.ok(!JSON.stringify(sanitizeEvent(ev)).includes('please do the thing'));
  const evs = parseJsonl(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: TG }] } }), { sid: 's', aid: 'main' });
  assert.deepEqual([evs[0].type, evs[0].source], ['prompt', 'telegram']);
  assert.equal(sanitizeEvent({ type: 'prompt', sid: 's', source: 'evil' }).source, undefined);
});

test('a prompt drops mail into the tube (reducer)', () => {
  const s = createState();
  applyEvent(s, { sid: 's', aid: 'main', type: 'prompt', source: 'telegram', ts: 10 });
  assert.deepEqual(s.sessions.s.mail, { at: 10, source: 'telegram' });
});

test('a notice of background work is no letter: nobody wrote it', () => {
  const notice = (id, rest) => `<task-notification>\n<task-id>${id}</task-id>\n${rest}\n</task-notification>`;
  const watch = (event, name = 'new lines in the log') => notice('b1', `<summary>Monitor event: "${name}"</summary>\n<event>${event}</event>`);
  const ranOut = '[Monitor expired after 30m with no events delivered. Re-arm it if you still need the watch.]';
  assert.equal(promptSource(watch(ranOut)), 'watch');
  assert.equal(promptSource(watch(ranOut, 'x'.repeat(500))), 'watch');
  assert.equal(promptSource(watch('ERROR: disk full')), 'task');
  assert.equal(promptSource(watch(TG)), 'task', 'a quoted message is not a message');
  assert.equal(promptSource(notice('a1', '<status>completed</status>\n<summary>Agent "Write tests" finished</summary>')), 'task');
  assert.equal(promptSource(TG.replace('please', watch(ranOut))), 'telegram', 'nor is a quoted notice a notice');
  assert.equal(promptSource('what is a <task-notification>?'), 'terminal');
  const s = createState();
  const prompt = (source, ts) => applyEvent(s, sanitizeEvent({ sid: 's', aid: 'main', type: 'prompt', source, ts }));
  prompt('telegram', 10); prompt('task', 20); prompt('watch', 30);
  assert.deepEqual(s.sessions.s.mail, { at: 10, source: 'telegram' });
  assert.equal(s.sessions.s.agents.main.status, 'working');
});

test('line deltas for edits (numbers only)', () => {
  assert.deepEqual(lineDelta('Edit', { old_string: 'a\nb', new_string: 'a\nb\nc' }), { add: 3, del: 2 });
  assert.deepEqual(lineDelta('Write', { content: 'x\ny' }), { add: 2, del: 0 });
  assert.deepEqual(lineDelta('MultiEdit', { edits: [{ old_string: 'a', new_string: 'b\nc' }] }), { add: 2, del: 1 });
  assert.equal(lineDelta('Read', {}), null);
  const [ev] = normalizeHook({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'Edit', tool_input: { file_path: '/a/b.ts', old_string: 'x', new_string: 'y\nz' } });
  assert.deepEqual(sanitizeEvent(ev).lines, { add: 2, del: 1 });
});

// Shape of Claude Code's status line stdin JSON (synthetic values).
const SL_JSON = {
  session_id: 'sess-1', cwd: '/home/u/work/secret-client/app',
  workspace: { current_dir: '/home/u/work/secret-client/app' },
  model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, effort: { level: 'high' }, fast_mode: false,
  context_window: { used_percentage: 37.4, total_input_tokens: 70000, total_output_tokens: 4800, context_window_size: 200000 },
  rate_limits: { five_hour: { used_percentage: 42, resets_at: 2000000000 }, seven_day: { used_percentage: 18, resets_at: 2000300000 } },
  cost: { total_cost_usd: 1.234, total_duration_ms: 3900000, total_lines_added: 120, total_lines_removed: 30 },
  transcript_path: '/home/u/.claude/projects/x/sess-1.jsonl', output_style: { name: 'default' },
};

test('statusline JSON is reduced to the shown fields, paths cut to the last folder', () => {
  const f = statuslineFields(SL_JSON);
  assert.deepEqual(f, {
    folder: 'app', model: 'Opus 5.5', effort: 'high', ctxPct: 37.4, ctxUsed: 74800, ctxSize: 200000,
    five: { pct: 42, resets: 2000000000 }, seven: { pct: 18, resets: 2000300000 },
    cost: 1.234, durationMs: 3900000, added: 120, removed: 30,
  });
  assert.ok(!JSON.stringify(f).includes('secret-client'));
  assert.deepEqual(statuslineFields(f), f, 'idempotent');
});

const text = (line) => line.map(([t]) => t).join('');

test('wall monitor: same order/labels as the status line, exact when posted', () => {
  const s = createState();
  applyEvent(s, { sid: 'x', aid: 'main', type: 'usage', ts: 1, tokens: { ctx: 50000 }, model: 'claude-opus-5-5', branch: 'main' });
  applyEvent(s, { sid: 'x', aid: 'main', type: 'statusline', ts: 1000, sl: statuslineFields(SL_JSON) });
  const ses = s.sessions.x;
  const { lines, exact } = statusLines(ses, ses.agents.main, 1000 + 1000);
  assert.ok(exact);
  assert.equal(text(lines[0]), 'app · main');
  assert.equal(text(lines[1]), 'Opus 5.5 (high)');
  assert.match(text(lines[2]), /^ctx ▓{4}░{6} 37% \(75k\/200k\)$/);
  assert.match(text(lines[3]), /^5h 42% ↻ \d\d:\d\d \(.+\) · 7d 18% ↻ \w{3} \d\d \(.+\)$/);
  assert.equal(text(lines[4]), '$1.23 · 1h05m · +120/-30');
});

test('folder and branch are those of one checkout, also after the session walked into another', () => {
  const s = createState();
  applyEvent(s, { sid: 'w', aid: 'main', type: 'usage', ts: 1, tokens: { ctx: 50000 }, model: 'claude-opus-5-5', branch: 'main' });
  applyEvent(s, { sid: 'w', aid: 'main', type: 'statusline', ts: 1000, sl: { ...statuslineFields(SL_JSON), folder: 'plugin' } });
  const ses = s.sessions.w, first = () => text(statusLines(ses, ses.agents.main, 2000).lines[0]);
  assert.equal(first(), 'plugin · main', 'the checkout is not known yet');
  applyEvent(s, { sid: 'w', aid: 'main', type: 'repo', ts: 1500, repo: { key: 'aaaaaaaaaaaa', name: 'plugin', branch: 'feat/x', kind: 'submodule' }, home: true });
  assert.equal(first(), 'plugin · feat/x');
  assert.equal(countryStatus(ses, 2000).branch, 'feat/x');
});

test('wall monitor with a stale status line: last limits / cost / effort marked ≈, duration extrapolated', () => {
  const s = createState();
  applyEvent(s, { sid: 'z', aid: 'main', type: 'usage', ts: 1, tokens: { ctx: 50000 }, model: 'claude-opus-5-5', branch: 'main' });
  applyEvent(s, { sid: 'z', aid: 'main', type: 'statusline', ts: 1000, sl: statuslineFields(SL_JSON) });
  const ses = s.sessions.z;
  const { lines, exact } = statusLines(ses, ses.agents.main, 1000 + 10 * 60000);
  assert.equal(exact, false);
  assert.equal(text(lines[1]), 'Opus 5.5 (high)');
  assert.match(text(lines[3]), /^5h ≈42% .* · 7d ≈18% /);
  assert.equal(text(lines[4]), '≈$1.23 · ≈1h15m · +120/-30');
});

test('wall monitor without status line data: derived values (≈) and dashes', () => {
  const s = createState();
  applyEvent(s, { sid: 'y', aid: 'main', type: 'session', ts: 1, cwd: 'demo-app' });
  applyEvent(s, { sid: 'y', aid: 'main', type: 'usage', ts: 1, tokens: { ctx: 100000 }, model: 'claude-sonnet-4-5', branch: 'feat/x' });
  applyEvent(s, { sid: 'y', aid: 'main', type: 'tool_start', ts: 1, tool: 'Edit', station: 'computer', lines: { add: 5, del: 2 } });
  const ses = s.sessions.y;
  const { lines, exact } = statusLines(ses, ses.agents.main, 1 + 5 * 60000);
  assert.equal(exact, false);
  assert.equal(text(lines[0]), 'demo-app · feat/x');
  assert.equal(text(lines[1]), 'Sonnet 4.5');
  assert.match(text(lines[2]), /≈50% \(100k\/200k\)/);
  assert.equal(text(lines[3]), '5h — · 7d —');
  assert.equal(text(lines[4]), '$— · ≈5m · +5/-2');
  assert.equal(prettyModel('claude-opus-4-7[1m]'), 'Opus 4.7 (1M context)');
});

test('statusline-tee passes the status line through and posts the JSON to the lab', async () => {
  const lab = createLabServer({ port: 0, projectsRoot: ROOT });
  const { port } = await lab.listen();
  const out = await new Promise((resolve) => {
    const child = [process.execPath, '-e', "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>process.stdout.write('LINE '+JSON.parse(d).model.display_name))"];
    const p = spawn(process.execPath, [path.join(ROOT, 'scripts', 'statusline-tee.mjs'), '--', ...child], { env: { ...process.env, AGENT_LAB_PORT: String(port), XDG_CACHE_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'alab-cache-')) } });
    let o = '';
    p.stdout.on('data', (d) => { o += d; });
    p.on('exit', (c) => resolve({ c, o }));
    p.stdin.end(JSON.stringify(SL_JSON));
  });
  assert.deepEqual(out, { c: 0, o: 'LINE Opus 5.5' });
  const sl = lab.state.sessions['sess-1'].sl;
  assert.equal(sl.folder, 'app');
  assert.equal(sl.cost, 1.234);
  await lab.close();
});

test('wall monitor agent count: working / idle / total, finished excluded', async () => {
  const { agentCounts } = await import('../lib/statusline.mjs');
  const s = createState();
  const now = 1_000_000;
  applyEvent(s, { sid: 'z', aid: 'main', type: 'tool_start', tool: 'Read', station: 'microscope', ts: now });
  applyEvent(s, { sid: 'z', aid: 'a1', type: 'agent_start', ts: now });
  applyEvent(s, { sid: 'z', aid: 'a2', type: 'agent_start', ts: now - 700_000 });
  applyEvent(s, { sid: 'z', aid: 'a3', type: 'agent_start', ts: now });
  applyEvent(s, { sid: 'z', aid: 'a3', type: 'agent_stop', ts: now });
  assert.deepEqual(agentCounts(s.sessions.z, now), { working: 2, idle: 1, total: 3 });
  // the head waits for its call: at work for as long as that takes; a1 has gone quiet by then
  assert.deepEqual(agentCounts(s.sessions.z, now + 3_600_000), { working: 1, idle: 2, total: 3 });
  applyEvent(s, { sid: 'z', aid: 'main', type: 'stop', ts: now });
  assert.deepEqual(agentCounts(s.sessions.z, now), { working: 1, idle: 2, total: 3 });
});
