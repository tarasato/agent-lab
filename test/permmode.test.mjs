// Permission mode: every value Claude Code sends (hook permission_mode, transcript permissionMode,
// status line agent_lab.permission_mode) reaches the herald board and the folded banner.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeHook, sanitizeEvent, permMode } from '../lib/mapping.mjs';
import { createState, applyEvent } from '../lib/state.mjs';
import { sessionMode, permLabel, permColor, statusLines, countryStatus } from '../lib/statusline.mjs';

const CRT = { dim: '#3f8f57', cyan: '#7ff0e0', yellow: '#ffe066', red: '#ff6b6b' }; // web/shared/statusline.mts
import { createParser, readLatestUsage } from '../lib/transcript.mjs';

const MODES = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'dontAsk'];

test('permMode keeps every mode word (unknown ones too) and drops junk', () => {
  for (const m of [...MODES, 'someFutureMode']) assert.equal(permMode(m), m);
  for (const x of ['', 'a b', 'x'.repeat(25), 5, null, undefined, '<b>', '-x']) assert.equal(permMode(x), undefined, String(x));
});

test('permLabel / permColor: a clear label per mode, bypass in the warning colour, unknown shown raw', () => {
  assert.deepEqual(MODES.map(permLabel), ['default', 'accept edits', 'plan', 'auto', 'BYPASS', "don't ask"]);
  assert.equal(permLabel('someFutureMode'), 'someFutureMode');
  assert.equal(permLabel('constructor'), 'constructor', 'no prototype keys');
  assert.equal(permColor('bypassPermissions'), CRT.red);
  assert.equal(permColor('acceptEdits'), CRT.yellow);
  assert.equal(permColor('auto'), CRT.yellow);
  assert.equal(permColor('default'), CRT.dim);
  assert.equal(permColor('plan'), CRT.cyan);
  assert.equal(permColor('someFutureMode'), CRT.cyan);
});

test('hook permission_mode → every event → session status → herald board + banner, for every mode', () => {
  for (const m of [...MODES, 'someFutureMode']) {
    const evs = normalizeHook({ hook_event_name: 'PreToolUse', session_id: 'S', cwd: '/w/app', permission_mode: m, tool_name: 'Bash', tool_input: { command: 'ls' } });
    assert.equal(evs[0].perm, m);
    const ev = sanitizeEvent(evs[0]);
    assert.equal(ev.perm, m, 'survives the HTTP re-check');
    const st = createState();
    applyEvent(st, ev);
    const s = st.sessions.S;
    assert.equal(s.status.perm, m);
    assert.equal(sessionMode(s).perm, m);
    const now = Date.now();
    const line2 = statusLines(s, s.agents.main, now).lines[1];
    assert.ok(line2.some(([t, c]) => t === permLabel(m) && c === permColor(m)), `${m} on the herald board`);
    assert.equal(countryStatus(s, now).perm, m, `${m} on the banner`);
  }
  assert.equal(sanitizeEvent({ type: 'prompt', sid: 'S', aid: 'main', perm: 'a b' }).perm, undefined);
  assert.equal(normalizeHook({ hook_event_name: 'Stop', session_id: 'S' })[0].perm, undefined, 'no mode in the payload: none');
});

test('the status line mode wins over the hook one; a newer hook mode replaces the older one', () => {
  const st = createState();
  applyEvent(st, { ts: 1, sid: 'S', aid: 'main', type: 'prompt', summary: '', perm: 'plan' });
  applyEvent(st, { ts: 2, sid: 'S', aid: 'main', type: 'prompt', summary: '', perm: 'bypassPermissions' });
  assert.equal(sessionMode(st.sessions.S).perm, 'bypassPermissions');
  st.sessions.S.sl = { at: 3, perm: 'acceptEdits' };
  assert.equal(sessionMode(st.sessions.S).perm, 'acceptEdits');
  assert.equal(sessionMode({ sl: null, status: { model: '', branch: '', add: 0, del: 0 } }).perm, null, 'never seen: nothing shown');
});

test('transcripts: the prompt record and readLatestUsage carry permissionMode (tail mode and hook mode)', () => {
  const parse = createParser({ sid: 'S', now: () => 1000 });
  const ev = parse({ type: 'user', timestamp: '2026-12-21T00:00:00Z', permissionMode: 'bypassPermissions', message: { role: 'user', content: 'hi' } }).find((e) => e.type === 'prompt');
  assert.equal(ev.perm, 'bypassPermissions');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-perm-'));
  try {
    const f = path.join(d, 's.jsonl');
    fs.writeFileSync(f, [
      { type: 'user', permissionMode: 'plan', message: { role: 'user', content: 'a' } },
      { type: 'assistant', message: { model: 'claude-x', usage: { input_tokens: 5, output_tokens: 1 } } },
      { type: 'user', permissionMode: 'bypassPermissions', message: { role: 'user', content: 'b' } },
      { type: 'user', isSidechain: true, permissionMode: 'default', message: { role: 'user', content: 'c' } },
    ].map((x) => JSON.stringify(x)).join('\r\n') + '\r\n');
    assert.equal(readLatestUsage(f).perm, 'bypassPermissions', 'the newest main-chain record, CRLF too');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
