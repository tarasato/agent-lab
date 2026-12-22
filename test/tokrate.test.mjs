// Token rate (lib/tokrate.mjs): one definition for the status line and Agent Lab, from transcript
// records to the herald board; and the mode a claude process started with (lib/startmode.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rateOf, latestRate, RateCache } from '../lib/tokrate.mjs';
import { splitArgs, flagMode, settingsMode, claudeProcIn, claudeProc } from '../lib/startmode.mjs';
import { currentMode, permissionMode } from '../lib/sessmode.mjs';
import { sanitizeEvent, statuslineFields, tokenRate } from '../lib/mapping.mjs';
import { createState, applyEvent } from '../lib/state.mjs';
import { statusLines, rateInfo, agentPerm } from '../lib/statusline.mjs';
import { createParser, readLatestUsage } from '../lib/transcript.mjs';
import { createLabServer } from '../server.mjs';

const T0 = Date.parse('2026-12-19T10:00:00Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();
const user = (s, o) => ({ type: 'user', timestamp: at(s), message: { role: 'user', content: 'x' }, ...o });
const req = (s) => ({ type: 'api-request', timestamp: at(s) });
const reply = (id, s, out, o = {}) => ({ type: 'assistant', timestamp: at(s), message: { id, model: 'claude-x', content: [], stop_reason: 'tool_use', usage: { output_tokens: out } }, ...o });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'alab-rate-'));
const jsonl = (rs) => rs.map((r) => JSON.stringify(r)).join('\n') + '\n';

test('one reply in several records counts once, from the record before it to its last record', () => {
  assert.deepEqual(rateOf([user(0), reply('a', 4, 500), reply('a', 5, 500), reply('a', 10, 500)]), { tps: 50, at: T0 + 10000 });
  // a tool that ran while the reply was still streaming does not split it
  assert.deepEqual(rateOf([user(0), reply('a', 4, 500), user(6), reply('a', 10, 500)]), { tps: 50, at: T0 + 10000 });
});

test('tool and user time never count: the clock starts at the API request, else the last user record', () => {
  assert.equal(rateOf([user(0), req(300), reply('a', 305, 500)]).tps, 100, 'waited 5 min before the request');
  assert.equal(rateOf([user(0), reply('a', 5, 500), user(600), reply('b', 602, 400)]).tps, 200, 'tool ran 10 min');
  assert.equal(rateOf([req(0), reply('a', 5, 500), user(100), reply('b', 104, 400)]).tps, 100, 'an older request is not used');
  assert.equal(rateOf([user(0), req(9), reply('a', 5, 500)]).tps, 100, 'a request record written late is not used');
  assert.equal(rateOf([user(0), reply('a', 5, 500), reply('b', 9, 400)]).tps, 100, 'no record between two replies');
});

test('replies that cannot be timed honestly are skipped and the last good one stays', () => {
  const good = [user(0), reply('a', 5, 500)];
  for (const [why, bad] of Object.entries({
    'few tokens': [user(10), reply('b', 12, 49)],
    'too short': [user(10), reply('b', 10.9, 500)],
    'no time at all': [user(10), reply('b', 10, 500)],
    'clock went back': [user(10), reply('b', 9, 500)],
    'not finished': [user(10), reply('b', 12, 500, { message: { id: 'b', stop_reason: null, usage: { output_tokens: 500 } } })],
    synthetic: [user(10), reply('b', 12, 500, { message: { id: 'b', model: '<synthetic>', stop_reason: 'end_turn', usage: { output_tokens: 500 } } })],
    'api error': [user(10), reply('b', 12, 500, { isApiErrorMessage: true })],
    'no usage': [user(10), reply('b', 12, 0, { message: { id: 'b', stop_reason: 'end_turn' } })],
    'token count is text': [user(10), reply('b', 12, '500')],
    'bad time': [user(10), { ...reply('b', 12, 500), timestamp: 'junk' }],
    sidechain: [user(10, { isSidechain: true }), reply('b', 12, 500, { isSidechain: true })],
    junk: [null, 5, 'x', [], {}],
  })) assert.deepEqual(rateOf([...good, ...bad]), { tps: 100, at: T0 + 5000 }, why);
  assert.equal(rateOf([reply('a', 5, 500)]), null, 'start unknown');
  assert.equal(rateOf([user(10, { isSidechain: true }), reply('b', 12, 500, { isSidechain: true })], { main: false }).tps, 250, 'a sub-agent file is all sidechain');
});

test('latestRate reads only the tail, never times a reply cut by it, and looks further back when needed', () => {
  const f = path.join(tmp(), 't.jsonl');
  const pad = { type: 'attachment', timestamp: at(0), x: 'y'.repeat(4000) };
  fs.writeFileSync(f, jsonl([user(0), reply('a', 5, 500), pad]));
  assert.equal(latestRate(f).tps, 100);
  // the first tail starts inside reply b (its own request is cut off)
  fs.writeFileSync(f, jsonl([user(0), req(1), reply('a', 5, 400), user(6), req(6), reply('b', 7, 900), pad, user(14), reply('b', 15, 900)]));
  assert.equal(latestRate(f, { tails: [1000] }), null);
  assert.equal(latestRate(f, { tails: [1000, 100000] }).tps, 100);
  assert.equal(latestRate(f + 'x'), null);
  const c = new RateCache();
  assert.equal(c.fresh(f).tps, 100);
  assert.equal(c.fresh(f), null, 'unchanged file');
  fs.appendFileSync(f, jsonl([user(20)]));
  assert.equal(c.fresh(f), null, 'same reply');
  fs.appendFileSync(f, jsonl([req(20), reply('c', 24, 400)]) + '{"type":"assist');
  assert.deepEqual(c.fresh(f), { tps: 100, at: T0 + 24000 });
});

test('rate: sanitised, kept per agent, newest wins, dim when old, gone when stale', () => {
  for (const x of [null, 5, {}, { tps: Infinity, at: 1 }, { tps: 0, at: 1 }, { tps: -1, at: 1 }, { tps: 1e6, at: 1 }, { tps: 5, at: NaN }, { tps: '5', at: 1 }]) assert.equal(tokenRate(x), undefined);
  assert.deepEqual(statuslineFields({ agent_lab: { token_rate: { tps: 88.88, at: 5, text: 'x' } } }), { rate: { tps: 88.9, at: 5 } });
  const st = createState();
  const send = (e) => applyEvent(st, sanitizeEvent({ sid: 'S', type: 'usage', ...e }));
  send({ ts: T0, aid: 'main', rate: { tps: 80, at: T0 } });
  send({ ts: T0, aid: 'a1', rate: { tps: 120, at: T0 } });
  send({ ts: T0, aid: 'a1', rate: { tps: 1, at: T0 - 1 } });
  const s = st.sessions.S;
  assert.deepEqual([s.agents.main.rate, s.agents.a1.rate], [{ tps: 80, at: T0 }, { tps: 120, at: T0 }]);
  const cell = (now) => statusLines(s, s.agents.main, now).lines[4].find(([t]) => /tok\/s/.test(t));
  assert.deepEqual(cell(T0 + 1000), ['80 tok/s', '#7dff9a']);
  assert.deepEqual(cell(T0 + 61000), ['80 tok/s', '#3f8f57']);
  assert.equal(cell(T0 + 601000), undefined);
  s.sl = { at: T0, rate: { tps: 95.4, at: T0 + 500 } };
  assert.equal(cell(T0 + 1000)[0], '95 tok/s', 'the newer one');
  assert.equal(rateInfo(T0, null, undefined), null);
});

test('sub-agent modes: its own hook mode stays on it, the BYPASS chip covers inherited bypass', () => {
  const st = createState();
  const tool = (aid, perm) => applyEvent(st, sanitizeEvent({ ts: 1, sid: 'S', aid, type: 'tool_start', tool: 'Read', station: 'microscope', summary: '', perm }));
  tool('a1', 'bypassPermissions');
  const s = st.sessions.S;
  assert.equal(s.status.perm, 'bypassPermissions', 'first seen through a sub-agent');
  tool('main', 'default'); tool('a1', 'acceptEdits'); tool('a2');
  assert.equal(s.status.perm, 'default', 'a sub-agent does not change the session');
  assert.deepEqual(['main', 'a1', 'a2'].map((a) => agentPerm(s, s.agents[a])), [null, 'acceptEdits', null]);
  tool('main', 'bypassPermissions');
  assert.deepEqual(['main', 'a1', 'a2'].map((a) => agentPerm(s, s.agents[a])), ['bypassPermissions', 'acceptEdits', 'bypassPermissions']);
});

test('start mode: flags, settings order, and the claude process above', () => {
  const args = (l) => flagMode(splitArgs(l));
  assert.equal(args('C:\\bin\\claude.exe --resume --dangerously-skip-permissions'), 'bypassPermissions');
  assert.equal(args('"C:\\my bin\\claude.exe" --permission-mode plan'), 'plan');
  assert.equal(args('claude --permission-mode=acceptEdits'), 'acceptEdits');
  assert.equal(args('claude --allow-dangerously-skip-permissions'), null, 'only allows it');
  assert.equal(args('claude -p "what is --dangerously-skip-permissions ?"'), null, 'inside a prompt');
  assert.equal(args('claude -- --dangerously-skip-permissions'), null);
  assert.equal(args(''), null);
  const d = tmp(), cfg = path.join(d, 'cfg'), w = path.join(d, 'w');
  const put = (f, m) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ permissions: { defaultMode: m } })); };
  assert.equal(settingsMode(w, cfg), null);
  put(path.join(cfg, 'settings.json'), 'bypassPermissions'); assert.equal(settingsMode(w, cfg), 'bypassPermissions');
  put(path.join(w, '.claude', 'settings.json'), 'plan'); assert.equal(settingsMode(w, cfg), 'plan');
  put(path.join(w, '.claude', 'settings.local.json'), 'auto'); assert.equal(settingsMode(w, cfg), 'auto');
  const rows = [{ p: 1, pp: 0, n: 'explorer.exe', t: 1, c: '' }, { p: 2, pp: 1, n: 'claude.exe', t: 77, c: 'claude.exe --dangerously-skip-permissions' }, { p: 3, pp: 2, n: 'bash.exe', t: 80, c: '' }, { p: 4, pp: 3, n: 'node.exe', t: 81, c: '' }];
  assert.deepEqual(claudeProcIn(rows, 4), { pid: 2, at: 77, flag: 'bypassPermissions' });
  assert.equal(claudeProcIn(rows, 1), null);
});

test('current mode: transcript when it is from this process, else the start mode', () => {
  const d = tmp(), t = path.join(d, 't.jsonl');
  const j = { transcript_path: t, cwd: d };
  const proc = { at: Date.now() - 60000, flag: 'bypassPermissions' };
  assert.equal(currentMode(j, null), null, 'nothing known');
  assert.equal(currentMode(j, proc), 'bypassPermissions', 'before the first prompt');
  const said = (ms) => JSON.stringify({ type: 'user', timestamp: new Date(ms).toISOString(), message: { content: 'x' } }) + '\n';
  fs.writeFileSync(t, said(proc.at - 5000) + '{"type":"permission-mode","permissionMode":"plan"}\n' + JSON.stringify({ type: 'attachment', timestamp: new Date().toISOString() }) + '\n');
  assert.equal(currentMode(j, proc), 'bypassPermissions', 'resumed: the last message is older than the process, even if the file is not');
  assert.equal(currentMode(j, null), 'plan', 'process unknown: the transcript counts');
  fs.appendFileSync(t, said(proc.at + 5000));
  assert.equal(currentMode(j, proc), 'plan', 'changed during the session');
  fs.appendFileSync(t, JSON.stringify({ type: 'user', isSidechain: true, permissionMode: 'auto' }) + '\n' + JSON.stringify({ type: 'user', message: { x: { permissionMode: 'auto' } } }) + '\n');
  assert.equal(permissionMode(t), 'plan', 'only main-chain, top-level fields');
  fs.appendFileSync(t, JSON.stringify({ type: 'attachment', x: 'y'.repeat(5000) }) + '\n');
  assert.equal(permissionMode(t, [1000]), null);
  assert.equal(permissionMode(t, [1000, 100000]), 'plan');
});

test('windows: one process query per claude process, a failed one is not repeated at once', { skip: process.platform !== 'win32' }, async () => {
  const cacheFile = path.join(tmp(), 'c.json');
  let n = 0;
  const lookup = async () => { n++; return { pid: process.pid, at: 5, flag: 'plan' }; };
  assert.deepEqual(await claudeProc('S', { cacheFile, lookup }), { pid: process.pid, at: 5, flag: 'plan' });
  assert.deepEqual(await claudeProc('S', { cacheFile, lookup }), { pid: process.pid, at: 5, flag: 'plan' });
  assert.equal(n, 1);
  const none = async () => { n++; return null; };
  assert.equal(await claudeProc('T', { cacheFile, lookup: none, now: 1000 }), null);
  assert.equal(await claudeProc('T', { cacheFile, lookup: none, now: 2000 }), null);
  assert.equal(n, 2);
  await claudeProc('T', { cacheFile, lookup: none, now: 40000 });
  assert.equal(n, 3);
});

test('tail mode: a permission-mode record changes the mode; before the first reply the mode is known', () => {
  const parse = createParser({ sid: 'S', now: () => 1 });
  const pm = (m) => ({ type: 'permission-mode', permissionMode: m });
  assert.deepEqual(parse(pm('plan')), [{ ts: 1, sid: 'S', aid: 'main', type: 'usage', perm: 'plan' }]);
  assert.equal(parse(user(0, { permissionMode: 'auto' }))[0].perm, 'auto');
  assert.deepEqual(parse(pm('auto')), [], 'unchanged');
  assert.deepEqual(parse(pm('bypassPermissions')), [{ ts: T0, sid: 'S', aid: 'main', type: 'usage', perm: 'bypassPermissions' }]);
  const f = path.join(tmp(), 't.jsonl');
  fs.writeFileSync(f, jsonl([pm('bypassPermissions'), user(0)]));
  assert.deepEqual(readLatestUsage(f), { perm: 'bypassPermissions' });
});

test('server sync: rates of the head and of a working sub-agent come from their files', () => {
  const root = tmp(), dir = path.join(root, 'p'), sub = path.join(dir, 'S', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  const now = Date.now(), t = (s) => new Date(now - 20000 + s * 1000).toISOString();
  const move = (rs) => rs.map((r) => ({ ...r, timestamp: t((Date.parse(r.timestamp) - T0) / 1000) }));
  fs.writeFileSync(path.join(dir, 'S.jsonl'), jsonl(move([user(0), reply('a', 5, 500)])));
  fs.writeFileSync(path.join(sub, 'agent-a1.jsonl'), jsonl(move([user(0), reply('b', 5, 600)]).map((r) => ({ ...r, isSidechain: true }))));
  const lab = createLabServer({ projectsRoot: root });
  try {
    lab.backfill();
    const ags = lab.state.sessions.S.agents;
    assert.equal(ags.main.rate.tps, 100);
    assert.equal(ags.a1.rate.tps, 120);
    assert.ok(Math.abs(ags.a1.rate.at - (now - 15000)) < 5);
  } finally { lab.close?.(); }
});
