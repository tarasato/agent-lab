// Ultracode / permission mode / workflow size: read from the session's files (lib/sessmode.mjs),
// added to the posted status line JSON by statusline-tee (`agent_lab`), kept by statuslineFields and
// shown on the herald board, the country banner and the citadel (ambience.reactor.ultra).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ultracodeOn, permissionMode, workflowSize, sessionModes, claudeStartMs, fableWeek, usageFile, ULTRA_MARK } from '../lib/sessmode.mjs';
import { statuslineFields } from '../lib/mapping.mjs';
import { statusLines, sessionMode, permColor } from '../lib/statusline.mjs';
import { ambience } from '../lib/ambience.mjs';
import { createLabServer } from '../server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// the exact record Claude Code writes for /effort → Ultracode (seen in a real transcript)
const ON = '{"type":"user","message":{"role":"user","content":"<local-command-stdout>Ultracode on (this session only): dynamic workflows on every task. Effort stays medium.</local-command-stdout>"},"permissionMode":"auto"}\n';
const OFF = '{"type":"user","message":{"role":"user","content":"<local-command-stdout>Ultracode off</local-command-stdout>"},"permissionMode":"plan"}\n';
const PLAIN = '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"talking about \\"<local-command-stdout>Ultracode on\\" is not turning it on"}]}}\n';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'lab-ultra-')); }

test('sessmode: the last /effort notice decides ultracode; quoted text does not count', () => {
  const d = tmp();
  const t = path.join(d, 's.jsonl'), cache = path.join(d, 'cache', 'm.json');
  fs.writeFileSync(t, PLAIN);
  assert.equal(ultracodeOn(t, cache), false);
  fs.appendFileSync(t, ON + PLAIN);
  assert.equal(ultracodeOn(t, cache), true, 'appended notice found from the cached position');
  assert.equal(JSON.parse(fs.readFileSync(cache, 'utf8'))[t].pos, fs.statSync(t).size);
  assert.equal(ultracodeOn(t, cache), true, 'unchanged file: cached answer');
  fs.appendFileSync(t, OFF);
  assert.equal(ultracodeOn(t, cache), false, 'off after on');
  assert.equal(ultracodeOn(t, null), false, 'no cache: full scan agrees');
  fs.writeFileSync(t, ON); // shrunk (rewritten): rescan from the start
  assert.equal(ultracodeOn(t, cache), true);
  assert.equal(ultracodeOn(path.join(d, 'missing.jsonl'), cache), false);
  fs.rmSync(d, { recursive: true, force: true });
});

test('sessmode: "this session only" - an on notice older than the running claude process is stale', () => {
  const d = tmp();
  const t = path.join(d, 's.jsonl'), cache = path.join(d, 'm.json');
  const at = (iso) => ON.replace('"permissionMode"', `"timestamp":"${iso}","permissionMode"`);
  const started = Date.parse('2026-12-21T15:07:33Z');
  fs.writeFileSync(t, at('2026-12-18T10:00:00.000Z'));
  assert.equal(ultracodeOn(t, cache, { since: started }), false, 'turned on before claude restarted');
  assert.equal(ultracodeOn(t, cache, { since: started }), false, 'cached answer agrees');
  assert.equal(ultracodeOn(t, cache, { since: null }), true, 'start time unknown: the notice counts');
  fs.appendFileSync(t, at('2026-12-21T15:20:00.000Z'));
  assert.equal(ultracodeOn(t, cache, { since: started }), true, 'turned on again in this process');
  fs.writeFileSync(cache, JSON.stringify({ [t]: { pos: fs.statSync(t).size, ultra: true } }));
  assert.equal(ultracodeOn(t, cache, { since: Date.parse('2026-12-22T00:00:00Z') }), false, 'old cache without ts: rescanned once');
  fs.writeFileSync(cache, JSON.stringify({ [t]: { pos: 10, ultra: true } }));
  assert.equal(ultracodeOn(t, cache, { since: Date.parse('2026-12-22T00:00:00Z') }), false, 'old cache without ts, file grown since: still rescanned from the start');
  assert.ok(Number.isFinite(JSON.parse(fs.readFileSync(cache, 'utf8'))[t].at));
  fs.rmSync(d, { recursive: true, force: true });
});

test('sessmode: claudeStartMs walks up /proc to the claude process', () => {
  const d = tmp();
  const w = (rel, txt) => { fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true }); fs.writeFileSync(path.join(d, rel), txt); };
  w('stat', 'cpu 1 2 3\nbtime 1000\n');
  // pid 30 = sh (parent 20) · 20 = claude (parent 10) · starttime field 22 = 500 ticks → 1005 s
  const stat = (pid, comm, ppid, start) => `${pid} (${comm}) S ${ppid} ${Array(17).fill(0).join(' ')} ${start} 0 0`;
  w('30/stat', stat(30, 'sh', 20, 900)); w('30/cmdline', '/bin/sh\0-c\0x\0');
  w('20/stat', stat(20, 'claude', 10, 500)); w('20/cmdline', 'claude\0--resume\0');
  w('10/stat', stat(10, 'bash', 1, 100)); w('10/cmdline', '/usr/bin/bash\0');
  assert.equal(claudeStartMs(30, d), 1005000);
  assert.equal(claudeStartMs(10, d), null, 'no claude above: unknown');
  assert.equal(claudeStartMs(30, path.join(d, 'missing')), null);
  fs.rmSync(d, { recursive: true, force: true });
});

test('sessmode: a notice split across two read chunks is still found', () => {
  const d = tmp();
  const t = path.join(d, 's.jsonl'), cache = path.join(d, 'm.json');
  fs.writeFileSync(t, 'x'.repeat(100) + '\n');
  assert.equal(ultracodeOn(t, cache), false);
  // the cached position now sits right before the notice; append it in two writes and scan between
  const half = ON.indexOf(ULTRA_MARK.toString()) + 10;
  fs.appendFileSync(t, ON.slice(0, half));
  assert.equal(ultracodeOn(t, cache), false);
  fs.appendFileSync(t, ON.slice(half));
  assert.equal(ultracodeOn(t, cache), true);
  fs.rmSync(d, { recursive: true, force: true });
});

test('sessmode: Claude Code 2.1.352 wordings and records', () => {
  const d = tmp();
  const t = path.join(d, 's.jsonl'), cache = path.join(d, 'm.json');
  const note = (x) => `{"type":"user","message":{"role":"user","content":"<local-command-stdout>${x}</local-command-stdout>"}}\n`;
  const long = 'Set effort level to max (this session only): Maximum capability with deepest reasoning. May use excessive tokens resulting in long response times or overthinking. Use sparingly for the hardest tasks.';
  const steps = [
    [note(`${long} · Ultracode on`), true, 'effort and ultracode changed together'],
    [note('Set effort level to high (saved as your default for new sessions): Comprehensive implementation'), true, 'a plain effort change leaves it on'],
    [note('Cancelled'), true, 'cancelled menu'],
    [note(`${long} · Ultracode off`), false, 'off together with an effort change'],
    ['{"attachment":{"type":"ultra_effort_enter","reminderType":"full"},"type":"attachment"}\n', true, 'enter record'],
    ['{"attachment":{"type":"ultra_effort_exit"},"type":"attachment"}\n', false, 'exit record'],
    [note('Ultracode on (this session only): dynamic workflows on every task. Effort stays medium.'), true, 'the older wording'],
    [note('Set model to `X 1` and saved as your default for new sessions · Ultracode off for this model'), false, 'model without ultracode'],
    [PLAIN.replace('Ultracode on', 'Set effort level to max: x · Ultracode on'), false, 'quoted text does not count'],
    [note('Set effort level to max: it says \\"a · Ultracode on'), false, 'quotes end a notice'],
  ];
  for (const [line, want, why] of steps) {
    fs.appendFileSync(t, line);
    assert.equal(ultracodeOn(t, cache, { since: null }), want, why);
    assert.equal(ultracodeOn(t, null, { since: null }), want, `${why} (full scan)`);
  }
  // an entry cached by the version that missed the new wording is rescanned
  fs.writeFileSync(t, steps[0][0]);
  fs.writeFileSync(cache, JSON.stringify({ [t]: { pos: fs.statSync(t).size, ultra: false, at: null } }));
  assert.equal(ultracodeOn(t, cache, { since: null }), true, 'older cache entry');
  fs.rmSync(d, { recursive: true, force: true });
});

test('sessmode: permission mode = newest record, workflow size from .claude.json, junk ignored', () => {
  const d = tmp();
  const t = path.join(d, 's.jsonl');
  fs.writeFileSync(t, ON + OFF);
  assert.equal(permissionMode(t), 'plan');
  assert.equal(permissionMode(path.join(d, 'nope.jsonl')), null);
  const cj = path.join(d, '.claude.json');
  fs.writeFileSync(cj, JSON.stringify({ workflowSizeGuideline: 'unrestricted', oauthAccount: { x: 1 } }));
  assert.equal(workflowSize(cj), 'unrestricted');
  fs.writeFileSync(cj, JSON.stringify({ workflowSizeGuideline: 'rm -rf /' }));
  assert.equal(workflowSize(cj), null);
  fs.writeFileSync(t, ON);
  assert.deepEqual(sessionModes({ transcript_path: t }, { cacheFile: null, claudeJson: null }), { ultracode: true, permission_mode: 'auto' });
  assert.equal(sessionModes({ transcript_path: '/etc/passwd' }, { cacheFile: null }), null);
  assert.equal(sessionModes({}, { cacheFile: null }), null);
  fs.rmSync(d, { recursive: true, force: true });
});

test('Fable weekly limit: another profile has a file of its own', () => {
  const name = (dir) => path.basename(usageFile(dir));
  assert.equal(name(undefined), 'usage.json');
  assert.equal(name(path.join(os.homedir(), '.claude')), 'usage.json');
  assert.equal(name('/home/u/.claude-work'), 'usage-56b24f8eed96.json');
  assert.equal(name('/home/u/.claude-work/'), name('/home/u/.claude-work'));
});

test('Fable weekly limit: read from usage.json, kept by statuslineFields, shown after 7d', () => {
  const d = tmp(), f = path.join(d, 'usage.json'), now = 2_000_000_000;
  const put = (at, fable) => fs.writeFileSync(f, JSON.stringify({ at, fable }));
  const read = (seven) => fableWeek(seven, f, now * 1000);
  assert.equal(read(null), null, 'no file');
  put(now - 60, { pct: 3, same_reset: true });
  assert.deepEqual(read({ resets_at: now + 9 }), { used_percentage: 3, resets_at: now + 9 });
  assert.deepEqual(read(undefined), { used_percentage: 3 });
  assert.equal(read({ resets_at: now - 30 }), null, 'read before the reset');
  put(now - 1801, { pct: 3, same_reset: true });
  assert.equal(read(null), null, 'too old');
  put(now - 60, null);
  assert.equal(read(null), null, 'plan without a Fable limit');
  const sl = statuslineFields({ agent_lab: { fable_week: { used_percentage: 3, resets_at: now + 9 } } });
  assert.deepEqual(sl, { fable: { pct: 3, resets: now + 9 } });
  assert.deepEqual(statuslineFields(sl), sl, 'already reduced');
  assert.deepEqual(statuslineFields({ agent_lab: { fable_week: { used_percentage: 'x' } } }), {});
  const ses = (fable) => ({ id: 's', label: 'app', startedAt: 0, lastAt: now * 1000, status: { model: '', branch: '', add: 0, del: 0 }, agents: {}, sl: { at: now * 1000, seven: { pct: 48, resets: now + 9 }, ...(fable ? { fable } : {}) } });
  const l4 = (s) => statusLines(s, null, now * 1000).lines[3].map((x) => x[0]).join('');
  assert.match(l4(ses({ pct: 3, resets: now + 9 })), /7d 48%.* · Fable 3%$/);
  assert.doesNotMatch(l4(ses()), /Fable/);
  assert.doesNotMatch(l4(ses({ pct: 3, resets: now - 9 })), /Fable/, 'its week is over');
  fs.rmSync(d, { recursive: true, force: true });
});

test('statuslineFields keeps agent_lab ultracode / permission mode / workflow size (validated)', () => {
  const sl = statuslineFields({ model: { display_name: 'Opus 5.5' }, effort: { level: 'medium' }, agent_lab: { ultracode: true, permission_mode: 'auto', workflow_size: 'unrestricted' } });
  assert.deepEqual(sl, { model: 'Opus 5.5', effort: 'medium', ultra: true, perm: 'auto', wfSize: 'unrestricted' });
  assert.deepEqual(statuslineFields(sl), sl, 'idempotent');
  assert.deepEqual(statuslineFields({ agent_lab: { ultracode: 'yes', permission_mode: 'a b', workflow_size: 'x'.repeat(25) } }), {});
  assert.deepEqual(statuslineFields({ agent_lab: { ultracode: false, permission_mode: 5 }, perm: 'plan' }), {}, '?? does not fall back past a non-null value');
});

test('herald board + citadel: ⚡ULTRACODE after the effort, then the permission mode', () => {
  const now = 1_000_000;
  const s = { id: 's', label: 'app', startedAt: 0, lastAt: now, status: { model: '', branch: 'main', add: 0, del: 0 }, agents: { main: { id: 'main', status: 'working', lastAt: now } }, sl: { at: now - 1000, model: 'Opus 5.5', effort: 'medium', ultra: true, perm: 'auto', wfSize: 'unrestricted' } };
  const l2 = statusLines(s, s.agents.main, now).lines[1].map(([t]) => t).join('');
  assert.equal(l2, 'Opus 5.5 (medium) · ⚡ULTRACODE (unrestricted) · auto');
  assert.deepEqual(sessionMode(s), { ultra: true, perm: 'auto', wfSize: 'unrestricted', effort: 'medium' });
  assert.equal(ambience(s, now).reactor.ultra, true);
  const off = { ...s, sl: { at: now - 1000, model: 'Opus 5.5', effort: 'medium' } };
  assert.equal(statusLines(off, off.agents.main, now).lines[1].map(([t]) => t).join(''), 'Opus 5.5 (medium)');
  assert.equal(ambience(off, now).reactor.ultra, false);
  assert.notEqual(permColor('bypassPermissions'), permColor('auto'));
});

test('statusline-tee adds agent_lab from the transcript; the child still gets the original JSON', async (ctx) => {
  const d = tmp();
  const t = path.join(d, 'sess-u.jsonl');
  // written now: run under Claude Code, the tee does not trust a record older than that process
  fs.writeFileSync(t, JSON.stringify({ ...JSON.parse(ON), timestamp: new Date().toISOString() }) + '\n');
  const lab = createLabServer({ port: 0, projectsRoot: ROOT });
  const { port } = await lab.listen();
  ctx.after(() => lab.close()); // also when an assertion fails: an open server keeps the run alive
  const input = JSON.stringify({ session_id: 'sess-u', transcript_path: t, model: { display_name: 'Opus 5.5' } });
  const out = await new Promise((resolve) => {
    const child = [process.execPath, '-e', "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>process.stdout.write(String('agent_lab' in JSON.parse(d))))"];
    const p = spawn(process.execPath, [path.join(ROOT, 'scripts', 'statusline-tee.mjs'), '--', ...child], { env: { ...process.env, AGENT_LAB_PORT: String(port), XDG_CACHE_HOME: path.join(d, 'cache') } });
    let o = '';
    p.stdout.on('data', (x) => { o += x; });
    p.on('exit', (c) => resolve({ c, o }));
    p.stdin.end(input);
  });
  assert.deepEqual(out, { c: 0, o: 'false' });
  const sl = lab.state.sessions['sess-u'].sl;
  assert.equal(sl.ultra, true);
  assert.equal(sl.perm, 'auto');
  fs.rmSync(d, { recursive: true, force: true });
});
