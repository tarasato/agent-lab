#!/usr/bin/env node
// L1 parity corpus (owner: core). Imports the real lib/*.mjs and server.mjs (the spec) and writes
// parity/corpus/<fn>.json = [{ fn, input, output }]. rust/tests/corpus.rs replays every case
// against the Rust port (`cargo test --features parity`) and compares JSON text exactly.
//
// Input conventions (what corpus.rs expects):
// - most fns: `input` = the argument list, e.g. redact: [value], short: [value, max],
//   summarize: [tool, toolInput], talkInfo: [tool, toolInput, fromAid]
// - sanitizeEvent: { ev, now }            (Date.now() is pinned to `now` while it runs)
// - normalizeHook: { p, now, meta }        meta = { agentId: {description, agentType, toolUseId, phase, batch} | null }
//                                          or null (no readMeta); output ts = now
// - applyEvent:    { events, now, every }  output = snapshot(state) after every `every`-th event
//                                          (and after the last one); every = 1 for the test sequences
// - parseJsonl:    { text, sid, aid, now }
// - tokenRate:     [records, { main, cut }] output = { tps, at } | null
// - pushRefused:   [text]                  output = boolean
// - progressOf:    [text]                  output = { n, of } | { pct } | null
// - lastLine:      [text]                  output = string
// - outputEnd:     [text]                  output = string
// - scriptsIn:     [command, cwd, home]    output = paths
// - jobEvents:     { ses, jobs, now }      output = events
// - classifyProcs: [procs]                 output = [[pid, tag], ...] (Map entries)
// - linkShells:    { shells, agents, sidRoot: [[sid, pid]], sticky: [[pid, {sid, aid, at}]], before, after }
//                  output = { links: [[pid, {sid, aid}]], sticky: [[pid, {sid, aid, at}]] (after the call) }
// - pickProcs:     [rows, { top, max, minAgentCpu }]
// - parseGpu:      [name, { busy, vramUsed, vramTotal, memBusy, gttUsed, gttTotal, vcn, sclk, mclk, uevent, model, hwmon: { file: text } }]
// - parseUevent / parseDpm / parseFdinfo: [text] · pciName: [text, vendor, device]
// - gpuProcRows:   [clients, now, max] · nvidiaGpus: [smiCsv, appsCsv, max]
// - assetVersions: { root: '' }            '' = the repo root
// - demoSchedule:  { scenario, round, t0 } output = [[offsetMs, events], ...]; plus demoRoundMs: [scenario]
// - dateParse:     { s, tz }               tz = CORPUS_TZ (local-time cases need it)
// - jsNumber:      [text]                  x = Number(text); output = String(x)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redact, short, looksSecret } from '../lib/redact.mjs';
import {
  ROCKET_TRIGGERS, TEST_TRIGGERS, STATIONS, segments, bashStation, stationFor, promptSource, talkInfo,
  commandHead, summarize, lineDelta, statuslineFields, sanitizeEvent, normalizeHook, pushRefused,
} from '../lib/mapping.mjs';
import { createState, applyEvent, snapshot } from '../lib/state.mjs';
import {
  parseProcStat, cpuPercents, parseMeminfo, parseLoadavg, parseNetDev, parseDiskstats, parseDiskList, parseMemParts, parseSwaps, parseDimms, diskKind, diskOfDev, diskMount, diskRates, rate, parsePidStat,
  procName, looksLikeTest, isClaudeProc, classifyProcs, cmdMatches, linkShells, pickProcs, parseGpu,
  parseUevent, parseDpm, pciName, parseFdinfo, gpuProcRows, nvidiaGpus,
} from '../lib/sysparse.mjs';
import { parseJsonl } from '../lib/transcript.mjs';
import { rateOf } from '../lib/tokrate.mjs';
import { jobEvents, lastLine, outputEnd, progressOf, scriptsIn } from '../lib/bgtasks.mjs';
import { assetVersions } from '../server.mjs';
import { schedule, roundMs } from './demo-schedule.mjs';

// Local-time results (Date.parse without a zone, transcript timestamps) depend on TZ: the corpus is
// always generated in CORPUS_TZ and rust/tests/corpus.rs sets the same TZ before it replays it.
const CORPUS_TZ = 'America/New_York';
if (process.env.TZ !== CORPUS_TZ) {
  const r = (await import('node:child_process')).spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, TZ: CORPUS_TZ } });
  process.exit(r.status ?? 1);
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT = path.join(HERE, 'corpus');
const NOW = 1_797_674_400_000; // 2026-12-19T10:00:00Z: every pinned clock reads this

// ---------------------------------------------------------------------------------------------
// seeded PRNG (mulberry32) so the corpus is the same on every run

function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n) => Math.floor(next() * n);
  const pick = (xs) => xs[int(xs.length)];
  const chance = (p) => next() < p;
  return { next, int, pick, chance };
}

const withNow = (now, f) => {
  const saved = Date.now;
  Date.now = () => now;
  try { return f(); } finally { Date.now = saved; }
};
// Lone UTF-16 surrogates (from slicing a string in the middle of an emoji) cannot live in a Rust
// String: the port never splits a pair (it stops before it, see js::utf16_prefix). The corpus drops
// them from every string, which is exactly what the port produces; such cases carry `lone: true`.
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
let loneHit = false;
const clone = (x) => (x === undefined ? null : JSON.parse(JSON.stringify(x), (k, v) => {
  if (typeof v === 'string' && LONE.test(v)) { loneHit = true; LONE.lastIndex = 0; return v.replace(LONE, ''); }
  LONE.lastIndex = 0;
  return v;
}));

const corpus = new Map();
function add(fn, input, output) {
  if (!corpus.has(fn)) corpus.set(fn, []);
  loneHit = false;
  const c = { fn, input: clone(input), output: clone(output) };
  if (loneHit) c.lone = true;
  corpus.get(fn).push(c);
}

// ---------------------------------------------------------------------------------------------
// fuzz material

const R = (c, n) => c.repeat(n);
const SECRETS = [
  'sk-' + R('A', 30), 'sk-ant-api03-' + R('b', 40), 'sk-abc', 'sk-abcdef',
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl', 'eyJabcd', 'eyJab',
  'sb_secret_' + R('x', 24), 'sbp_' + R('1', 40), 'sba_abcdef', 'sb_12345',
  'ghp_' + R('Z', 36), 'gho_' + R('a', 10), 'github_pat_' + R('9', 30),
  'AKIA' + R('Q', 16), 'AKIA' + R('Q', 11), 'AIza' + R('k', 35), 'xoxb-' + R('1', 20), 'xoxp-12345',
  '123456789:' + R('A', 35), '12345:' + R('A', 35), R('a1', 16), R('F', 32), R('0', 31),
  R('Ab+/', 10), R('Ab+/', 10) + '==', R('x', 39), R('-_', 25),
  'password=hunter2', 'API_KEY: abc123', 'db.password = "p a s s"', "secret='quoted value'", 'my-token:Bearer abc',
  'auth=Basic dXNlcjpwYXNz', 'PRIVATE_KEY=xyz;next', 'access-key = Token abc&x=1', 'pwd:', 'credential , x',
  'Authorization: Bearer abcdef123456', 'bearer ABCDEFG', 'Token 12345', 'Basic   zzzzzzzz==',
  'https://user:pa55@host.example.com/x', 'postgres://admin:s3cr3t@db:5432/app', 'git+ssh://u:p@h', 'http://:p@h',
  '-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----', '-----BEGIN PRIVATE KEY-----\nunterminated',
  'paſsword=x', 'to\u212Aen=abc', 'TOKEN=\u00a0x', 'apikey\u3000=\u3000v', 'secret\ufeff=v', 'pass\u0085word=v',
];
const WORDS = ['ok', 'run', 'the', 'npm', 'test', 'git', 'push', 'deploy', 'café', 'naïve', 'ﬁle', 'ไทย', 'สวัสดี', '日本語', '😀', '👩‍💻', 'e\u0301', 'İstanbul', 'ß', 'Ⅻ', '٣٤', 'x_y', 'a.b-c', 'ſ', '\u212A', 'K', 's', 'ǅ', '"q"', "'s'", '&', ';', ',', '=', ':', '@', '/', '\\'];
const SPACES = [' ', '  ', '\t', '\n', '\r\n', '\u00a0', '\ufeff', '\u2028', '\u2029', '\u3000', '\u0085', '\u180e', '\u200b', '\u2003', '\v', '\f', ''];

function fuzzString(r) {
  const parts = [];
  const n = 1 + r.int(8);
  for (let i = 0; i < n; i++) {
    const k = r.next();
    if (k < 0.3) parts.push(r.pick(SECRETS));
    else if (k < 0.75) parts.push(r.pick(WORDS));
    else if (k < 0.85) parts.push(String(r.int(1e9)));
    else parts.push(Array.from({ length: 1 + r.int(50) }, () => String.fromCharCode(33 + r.int(94))).join(''));
    parts.push(r.pick(SPACES));
  }
  return parts.join('');
}

const HEADS = ['git push', 'git -C repo push origin', 'git status', 'git pull', 'gh pr merge 12 --squash', 'gh pr view 1', 'gh release create v1', 'npm publish', 'pnpm publish', 'npm test', 'npm run build', 'yarn lint', 'bun test', 'pnpm exec vitest', 'npx vitest run', 'npx supabase functions deploy fn', 'supabase db push', 'vercel', 'vercel --prod', 'netlify deploy --prod', 'flyctl deploy', 'wrangler publish', 'npx wrangler deploy', 'docker push img', 'docker build .', 'docker compose build', 'kubectl apply -f x', 'helm upgrade x', 'terraform apply', 'mytool deploy', 'echo deploy', 'cat deploy.md', 'grep deploy x', 'bash deploy.sh', 'sh ./scripts/deploy-prod.sh', 'node scripts/deploy.mjs', 'python3 -m pytest -q', 'python -m unittest', 'pytest', 'jest', 'tsc --noEmit', 'eslint .', 'playwright test', 'node --test test/', 'cargo test', 'cargo build --release', 'go test ./...', 'deno test', './gradlew build', 'gradlew', 'make', 'make -j8', 'maker', 'ls -la', 'cd app', 'export FOO=1', 'FOO=bar npm test', 'source .env', '. ./x', 'sleep 1', 'true', '"C:\\Program Files\\nodejs\\node.exe" x', "'my tool' run", 'C:\\tools\\git.exe push', '/usr/bin/git push', 'firebase deploy', 'GIT PUSH', 'Git Push', 'git pushx', 'flutter test', 'dotnet build', 'mvn test', 'swift build', 'uv run x', 'pip install x', 'kubectl get pods', 'deploy', 'my.tool-x deploy now', 'my-tool deploy'];
const SEPS = [' && ', ' || ', '; ', ' | ', '\n', ' &&', ' ;', ' ( ', '(('];

function fuzzCommand(r) {
  const n = 1 + r.int(3);
  const segs = [];
  for (let i = 0; i < n; i++) segs.push((r.chance(0.2) ? '(' : '') + r.pick(HEADS) + (r.chance(0.3) ? ' ' + r.pick(WORDS) : ''));
  let s = segs[0];
  for (let i = 1; i < n; i++) s += r.pick(SEPS) + segs[i];
  if (r.chance(0.1)) s = r.pick(SPACES) + s + r.pick(SPACES);
  if (r.chance(0.05)) s = s.toUpperCase();
  return s;
}

// ---------------------------------------------------------------------------------------------
// redact / short / looksSecret

{
  const r = rng(1);
  const fixed = [
    ...SECRETS, ...SECRETS.map((s) => `value ${s} end`), '', ' ', 'plain text', 'curl -H "Authorization: Bearer abcdef123456"',
    'a\u00a0b\ufeffc\u2028d', 'x'.repeat(200), '日本語'.repeat(20), '😀'.repeat(30),
  ];
  const vals = [...fixed, null, 0, -0, 12345, 1e21, true, false, [1, 'sk-' + R('A', 30)], { a: 1 }];
  for (const v of vals) {
    add('redact', [v], redact(v));
    add('looksSecret', [v], looksSecret(v));
    for (const max of [1, 2, 10, 40, 64]) add('short', [v, max], short(v, max));
  }
  for (let i = 0; i < 5000; i++) {
    const s = fuzzString(r);
    add('redact', [s], redact(s));
    if (i % 2 === 0) add('looksSecret', [s], looksSecret(s));
    add('short', [s, 1 + r.int(80)], short(s, 1 + r.int(80)));
  }
}
// short's max and the add() of the same expression must agree: recompute from the stored input
for (const c of corpus.get('short')) { loneHit = false; c.output = clone(short(c.input[0], c.input[1])); if (loneHit) c.lone = true; }

// ---------------------------------------------------------------------------------------------
// mapping

{
  const r = rng(2);
  const cmds = [...ROCKET_TRIGGERS.map((t) => t.example), ...TEST_TRIGGERS.map((t) => t.example), ...HEADS, '', '   ', '&&', '((git push))', 'cd x && git push', 'echo hi | git push', 'a;b;c'];
  for (let i = 0; i < 1500; i++) cmds.push(fuzzCommand(r));
  for (const c of cmds) {
    add('segments', [c], segments(c));
    add('bashStation', [c], bashStation(c));
    add('commandHead', [c], commandHead(c));
    add('summarize', ['Bash', { command: c }], summarize('Bash', { command: c }));
  }
  for (const c of [null, 0, 42, true]) {
    add('segments', [c], segments(c));
    add('bashStation', [c], bashStation(c));
    add('commandHead', [c], commandHead(c));
  }

  const TOOLS = ['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'NotebookRead', 'Grep', 'Glob', 'LS', 'LSP', 'Bash', 'PowerShell', 'BashOutput', 'Monitor', 'WebSearch', 'WebFetch', 'Agent', 'Task', 'TodoWrite', 'SendMessage', 'SubagentHandback', 'Skill', 'Workflow', 'mcp__github__search_code', 'mcp__claude_ai_Gmail__send', 'mcp__plugin_telegram_telegram__reply', 'mcp__x', 'mcp__', 'Unknown', '', 'A'.repeat(50)];
  const INPUTS = [
    {}, null, 'str', 42, [1],
    { file_path: '/home/u/app/src/main.ts' }, { file_path: 'C:\\Users\\u\\app\\x.cs' }, { file_path: '/a/b/' }, { notebook_path: '/n/b.ipynb' }, { path: '/x/y' },
    { file_path: '/tmp/' + 'sk-' + R('A', 30) + '.txt' }, { file_path: '' },
    { pattern: 'useAuth\\(' }, { pattern: 'x'.repeat(60) }, { pattern: 'src/**/*.{ts,tsx}' },
    { command: 'npm test' }, { command: 'git push --force' }, { command: 'API_KEY=abc ./deploy.sh' },
    { query: 'oauth pkce flow' }, { query: '' }, { url: 'https://user:pw@example.com:8080/a?b' }, { url: 'not a url' }, { url: 'HTTP://Example.COM' },
    { description: 'Map the API routes', subagent_type: 'Explore' }, { subagent_type: 'general-purpose' }, { description: '日本語の説明'.repeat(5) },
    { skill: 'safe-deploy' }, { to: 'a2', message: 'secret' }, { recipient: 'agent-x' }, { agent_id: 'id1' }, { agentId: 'id2' }, { to: 'sk-' + R('A', 30) },
    { content: 'a\nb\nc' }, { content: '' }, { old_string: 'a\nb', new_string: 'a\nb\nc' }, { edits: [{ old_string: 'a', new_string: 'b\nc' }, null, { new_string: 'x' }] }, { edits: 'nope' },
  ];
  for (const t of TOOLS) {
    for (const inp of INPUTS) {
      add('summarize', [t, inp], summarize(t, inp));
      add('stationFor', [t, inp], stationFor(t, inp));
      add('lineDelta', [t, inp], lineDelta(t, inp));
      for (const from of ['main', 'a1']) add('talkInfo', [t, inp, from], talkInfo(t, inp, from));
    }
  }
  for (const t of [null, 1, true]) add('stationFor', [t, {}], stationFor(t, {}));

  const TG = '<channel source="plugin:telegram:telegram" chat_id="1" message_id="2" user="someone">please do the thing</channel>';
  const watch = (event, name = 'the log') => `<task-notification>\n<task-id>b1</task-id>\n<summary>Monitor event: "${name}"</summary>\n<event>${event}</event>\n</task-notification>`;
  const RAN_OUT = watch('[Monitor expired after 30m with no events delivered. Re-arm it if you still need the watch.]');
  const NOTICES = [RAN_OUT, watch('ERROR: disk full'), watch(TG), watch('[Monitor expired', 'é'.repeat(500)), watch('[Monitor expired', '😀'.repeat(1000)), watch('[Monitor expiredly'), ' ' + RAN_OUT, TG + RAN_OUT, '<task-notification>', '<task-notification'];
  for (const p of [TG, '<channel source="telegram">x</channel>', '<CHANNEL SOURCE="Telegram">', '<channel source="plugin:slack:slack">hi</channel>', '<channel>', '<channelx', 'fix the bug please', '', null, 42, 'x'.repeat(395) + '<channel source="telegram">', 'x'.repeat(401) + '<channel>', '😀'.repeat(199) + '<channel>', '😀'.repeat(200) + '<channel>', ...NOTICES]) add('promptSource', [p], promptSource(p));

  const SL_JSON = {
    session_id: 'sess-1', cwd: '/home/u/work/secret-client/app', workspace: { current_dir: '/home/u/work/secret-client/app' },
    model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, effort: { level: 'high' }, fast_mode: false,
    context_window: { used_percentage: 37.4, total_input_tokens: 70000, total_output_tokens: 4800, context_window_size: 200000 },
    rate_limits: { five_hour: { used_percentage: 42, resets_at: 2000000000 }, seven_day: { used_percentage: 18, resets_at: 2000300000 } },
    cost: { total_cost_usd: 1.234, total_duration_ms: 3900000, total_lines_added: 120, total_lines_removed: 30 },
    transcript_path: '/home/u/.claude/projects/x/sess-1.jsonl', output_style: { name: 'default' },
  };
  const sls = [
    SL_JSON, statuslineFields(SL_JSON), null, 'x', 42, [], {},
    { folder: 'C:\\a\\b\\', model: 'm', fast: true, agent: 'x', vim: 'NORMAL', ctxPct: 0, ctxUsed: 0, ctxSize: 1e21, five: { pct: 1 }, seven: { pct: 'x' }, cost: NaN, durationMs: -0, added: 1.5, removed: '3' },
    { model: { display_name: '' }, effort: { level: 5 }, fast_mode: true, agent: { name: 'reviewer' }, vim: { mode: 'INSERT' }, context_window: { total_input_tokens: 5 }, rate_limits: { five_hour: { used_percentage: '1' }, seven_day: null } },
    { context_window: { total_output_tokens: 7, used_percentage: 99.99 }, ctxUsed: 3, cost: { total_cost_usd: 0 }, cwd: '/' },
    { workspace: { current_dir: '' }, cwd: 'x/y', folder: 'z', model: 'sk-' + R('A', 30), effort: 'high'.repeat(10) },
    // agent_lab (added by statusline-tee): ultracode / permission mode / workflow size
    { ...SL_JSON, agent_lab: { ultracode: true, permission_mode: 'auto', workflow_size: 'unrestricted' } },
    { agent_lab: { ultracode: 'true', permission_mode: 'bypassPermissions', workflow_size: 'x'.repeat(24) } },
    { agent_lab: { ultracode: false, permission_mode: 'a b', workflow_size: 'x'.repeat(25) }, ultra: true, perm: 'plan', wfSize: 'small' },
    { agent_lab: { permission_mode: 5, workflow_size: null }, perm: 'plan', wfSize: 'big-1' },
    { agent_lab: [true], ultra: 1, perm: 'ünï', wfSize: '' },
    { agent_lab: { token_rate: { tps: 88.88, at: 5000, x: 'y' } } }, { agent_lab: { token_rate: { tps: 0.05, at: 5 } }, rate: { tps: 5, at: 5 } },
    { rate: { tps: 100.25, at: 1797674400000 } }, { rate: { tps: '5', at: 5 } }, { rate: { tps: 1e6, at: 5 } }, { rate: { tps: 5, at: -5 } }, { rate: [5] },
    // the Fable weekly limit (agent_lab.fable_week)
    { ...SL_JSON, agent_lab: { fable_week: { used_percentage: 3, resets_at: 2000300000 } } }, { agent_lab: { fable_week: { used_percentage: 3 } } },
    { agent_lab: { fable_week: { used_percentage: '3' } }, fable: { pct: 7, resets: 5 } }, { agent_lab: { fable_week: null }, fable: 0 }, { fable: { pct: 'x' } },
    { agent_lab: 'x', ultra: true, perm: 'acceptEdits', wfSize: 'a_b-c' },
  ];
  for (const d of sls) add('statuslineFields', [d], statuslineFields(d));

  // sanitizeEvent: every event type, every field, junk values
  const sr = rng(3);
  const TYPES = ['session', 'prompt', 'tool_start', 'tool_end', 'wait', 'agent_start', 'agent_stop', 'stop', 'compact', 'session_end', 'usage', 'think', 'statusline', 'bogus', '', null];
  const junk = () => sr.pick([undefined, null, '', 0, 1, -1, 1.5, 1e21, true, false, 'x', fuzzString(sr), [], {}, { a: 1 }, NaN]);
  for (let i = 0; i < 1500; i++) {
    const ev = { type: sr.pick(TYPES) };
    const f = (k, v) => { if (sr.chance(0.5)) ev[k] = v; };
    f('ts', sr.pick([NOW - sr.int(1e6), 0, -5, 1.5, 'x', null, NOW + 0.25]));
    f('sid', sr.pick(['s1', 'sess-' + sr.int(9), '', 'x'.repeat(80), fuzzString(sr), 7, null]));
    f('aid', sr.pick(['main', 'a1', '', fuzzString(sr), 0]));
    f('tool', sr.pick(['Read', 'Bash', 'mcp__x__y', '', 'T'.repeat(100), fuzzString(sr), 5]));
    f('station', sr.pick([...STATIONS, 'nope', '', null, 3]));
    f('summary', sr.pick([undefined, '', 'npm test', fuzzString(sr), null, 0, 'y'.repeat(100)]));
    for (const k of ['label', 'spawnLabel', 'spawnType', 'parentToolUseId', 'agentType', 'phase', 'batch', 'cwd', 'branch', 'toolUseId']) f(k, sr.chance(0.5) ? fuzzString(sr) : junk());
    f('talkTo', sr.pick(['a2', '', 7, null, fuzzString(sr)]));
    f('talkKind', sr.pick(['task', 'report', 'chat', 'other', null]));
    f('ok', sr.pick([true, false, 'true', 1, null]));
    f('source', sr.pick(['telegram', 'terminal', 'channel', 'task', 'watch', 'evil', null]));
    f('model', sr.pick(['claude-opus-5-5', 'claude-opus-4-7[1m]', 'm o d e l', 'bad/model', '', 'x'.repeat(61), 'x'.repeat(60), 'ไทย', 5]));
    f('lines', sr.pick([{ add: 3, del: 1 }, { add: -1, del: 2.5 }, { add: 2e6, del: 'x' }, {}, null, 'x', { add: NaN, del: 1e21 }]));
    f('sl', sr.pick([SL_JSON, { folder: 'x' }, null, 'x', {}]));
    f('tokens', sr.pick([{ ctx: 100, out: 5, outDelta: 2 }, { ctx: -1, out: 1.5, outDelta: 'x' }, {}, null, { ctx: 1e21 }, { outDelta: 0.5 }]));
    f('agent', sr.pick(['codex', 'hermes', 'Bad', '', 'x'.repeat(25), 'a_b-9', 5, null]));
    add('sanitizeEvent', { ev, now: NOW }, withNow(NOW, () => sanitizeEvent(ev)));
  }
  for (const runState of ['running', 'done', 'failed', 'stopped', 'private payload']) {
    const ev = { type: 'workflow', ts: 1, sid: 's', aid: 'main', batch: 'wf_1', phase: 'Review', label: 'Release', runState };
    add('sanitizeEvent', { ev, now: NOW }, sanitizeEvent(ev));
  }
  for (const rate of [{ tps: 88.88, at: 5000 }, { tps: 0, at: 5 }, { tps: 12.35, at: 5.5, z: 1 }, 'x', null, { tps: 5 }]) { const ev = { type: 'usage', ts: 1, sid: 's', aid: 'a1', perm: 'plan', rate }; add('sanitizeEvent', { ev, now: NOW }, withNow(NOW, () => sanitizeEvent(ev))); }
  for (const ev of [null, 'x', 1, [], { type: 'session', ts: NaN }, { type: 'session', ts: Infinity }]) add('sanitizeEvent', { ev, now: NOW }, withNow(NOW, () => sanitizeEvent(ev)));

  // normalizeHook: every hook event, with and without the meta reader
  const SID = '0b7c1d2e-1111-4222-8333-444455556666';
  const base = { session_id: SID, transcript_path: `/home/u/.claude/projects/-home-u-demo/${SID}.jsonl`, cwd: '/home/u/demo', permission_mode: 'default' };
  const payloads = [
    { ...base, hook_event_name: 'SessionStart', source: 'resume' }, { ...base, hook_event_name: 'SessionStart' },
    { ...base, hook_event_name: 'UserPromptSubmit', prompt: TG }, { ...base, hook_event_name: 'UserPromptSubmit', prompt: 'password=x' }, { ...base, hook_event_name: 'UserPromptSubmit', prompt: RAN_OUT },
    { ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_A', tool_input: { description: 'Map the routes', prompt: 'secret', subagent_type: 'Explore' } },
    { ...base, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: '/a/b.ts', old_string: 'x', new_string: 'y\nz' } },
    { ...base, hook_event_name: 'PreToolUse', tool_name: 'SendMessage', tool_input: { to: 'a2', message: 'password=hunter2 do X' } },
    { ...base, hook_event_name: 'PreToolUse', agent_id: 'a11', tool_name: 'SubagentHandback', tool_input: { message: 'r' } },
    { ...base, hook_event_name: 'PreToolUse', agent_id: 'a11', agent_type: 'general-purpose', tool_name: 'Bash', tool_use_id: 'toolu_xa11', tool_input: { command: 'python -m pytest -q' } },
    { ...base, hook_event_name: 'PreToolUse', agent_id: 'b22', tool_name: 'Bash', tool_use_id: 'toolu_xb22', tool_input: { command: 'python -m pytest -q' } },
    { ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: { exit_code: 1 }, tool_use_id: 't1' },
    ...[{ stdout: "error: failed to push some refs to 'x'", stderr: '' }, { stdout: 5, stderr: ' ! [rejected] a -> a' }, { stdout: 'Everything up-to-date' }, { stdout: '', backgroundTaskId: 'b1' },
      { stdout: ' ! [rejected] a -> a', backgroundTaskId: 'b1' }, { backgroundTaskId: '' }, { interrupted: true, backgroundTaskId: 'b1' }].flatMap((tool_response) =>
      ['git push 2>&1 | tail -1', 'npm test'].map((command) => ({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command }, tool_response, tool_use_id: 't2' }))),
    { ...base, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'x' }, tool_response: { is_error: true } },
    { ...base, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'x' }, tool_response: { isError: true } },
    { ...base, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'x' }, tool_response: { success: false } },
    { ...base, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'x' }, tool_response: { interrupted: true } },
    { ...base, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'x' }, tool_response: { exit_code: 0 } },
    { ...base, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'x' }, tool_response: 'text' },
    { ...base, hook_event_name: 'PostToolUse', tool_name: 'Workflow', tool_use_id: 'toolu_W', tool_input: { script: 'x' }, tool_response: { runId: 'wf_100797c5-2b6', workflowName: 'records-last-mends' } },
    { ...base, hook_event_name: 'PostToolUse', agent_id: 'w1', tool_name: 'Workflow', tool_response: { runId: 'wf_' + '9'.repeat(40), workflowName: 'token=abc123 ' + 'n'.repeat(60) } },
    { ...base, hook_event_name: 'PostToolUse', tool_name: 'Workflow', tool_response: { runId: 'wf_1' } },
    { ...base, hook_event_name: 'PostToolUseFailure', tool_name: 'mcp__docs__fetch', tool_input: { url: 'https://x' } },
    { ...base, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm -rf x' } }, { ...base, hook_event_name: 'PermissionRequest' },
    { ...base, hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'x' },
    { ...base, hook_event_name: 'Notification', message: 'Claude is Waiting for your input' },
    { ...base, hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash token=abc' },
    { ...base, hook_event_name: 'SubagentStart', agent_id: 'x2', agent_type: 'Explore' }, { ...base, hook_event_name: 'SubagentStart', agent_id: 'w1' }, { ...base, hook_event_name: 'SubagentStart' },
    { ...base, hook_event_name: 'SubagentStop', agent_id: 'x2' }, { ...base, hook_event_name: 'Stop' }, { ...base, hook_event_name: 'StopFailure' }, { ...base, hook_event_name: 'PreCompact', trigger: 'auto' },
    { ...base, hook_event_name: 'SessionEnd', reason: 'logout' }, { ...base, hook_event_name: 'Weird' }, { hook_event_name: 'Stop' }, { hook_event_name: 'Stop', cwd: 'C:\\x\\y\\' },
    null, 'x', 5,
  ];
  const metas = [
    null,
    {},
    { a11: { description: 'Run python tests', agentType: 'general-purpose' }, b22: { toolUseId: 'toolu_B' }, x2: { description: 'Second job' }, w1: { description: 'impl:A2', agentType: 'workflow-subagent', phase: 'Implement', batch: 'wf_run1' } },
    { a11: { description: 'x'.repeat(80), phase: 'P'.repeat(40) }, x2: null, b22: { phase: 'Fix' , batch: 'wf_9' } },
  ];
  for (const p of payloads) {
    for (const meta of metas) {
      const readMeta = meta ? (id) => (meta[id] === undefined ? null : meta[id]) : undefined;
      add('normalizeHook', { p, now: NOW, meta }, withNow(NOW, () => normalizeHook(p, { now: NOW, readMeta })));
    }
  }
}

// ---------------------------------------------------------------------------------------------
// applyEvent

function applySeq(name, events, now = NOW, every = 1) {
  const s = createState();
  const snaps = [];
  withNow(now, () => {
    events.forEach((e, i) => {
      applyEvent(s, e);
      if ((i + 1) % every === 0 || i === events.length - 1) snaps.push(snapshot(s));
    });
  });
  add('applyEvent', { name, events, now, every }, snaps);
}

{
  const run = (evs) => evs.map((e) => ({ sid: 's1', aid: 'main', ts: 1000, ...e }));
  // test/state.test.mjs
  applySeq('state:head', run([
    { type: 'session' }, { type: 'prompt', ts: 1100 }, { type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'a.md', ts: 1200 },
    { type: 'tool_end', tool: 'Read', station: 'microscope', ok: true, ts: 1300 }, { type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'b.md', ts: 1400 },
    { type: 'stop', ts: 1500 },
  ]));
  applySeq('state:subagent', run([
    { type: 'tool_start', tool: 'Agent', station: 'summon', summary: 'Write tests', spawnLabel: 'Write tests' },
    { type: 'agent_start', aid: 'a1', agentType: 'general-purpose' },
    { type: 'tool_start', aid: 'a1', tool: 'Bash', station: 'centrifuge', summary: 'npm test' },
    { type: 'tool_end', aid: 'a1', tool: 'Bash', station: 'centrifuge', ok: false, ts: 2000 },
    { type: 'agent_stop', aid: 'a1', ts: 3000 },
  ]));
  applySeq('state:rate+perm', run([
    { type: 'tool_start', aid: 'a1', tool: 'Read', station: 'microscope', perm: 'bypassPermissions' }, { type: 'prompt', perm: 'default' },
    { type: 'tool_start', aid: 'a1', tool: 'Read', station: 'microscope', perm: 'acceptEdits', parentToolUseId: 'p1' },
    { type: 'usage', aid: 'a1', rate: { tps: 80.5, at: 900 } }, { type: 'usage', aid: 'a1', rate: { tps: 70, at: 800 } }, { type: 'usage', aid: 'a1', rate: { tps: 90, at: 900 } },
    { type: 'usage', aid: 'a2', rate: { tps: 100, at: 950 } }, { type: 'tool_start', aid: 'a2', tool: 'Read', station: 'microscope' }, { type: 'usage', perm: 'plan' }, { type: 'usage', rate: { tps: 60.1, at: 990 }, tokens: { ctx: 5 } },
  ]));
  applySeq('state:wait', run([
    { type: 'wait', summary: 'Permission' }, { type: 'tool_end', ok: true, station: 'flask', ts: 1100 }, { type: 'compact', ts: 1200 },
    { type: 'usage', tokens: { ctx: 5000, outDelta: 10 } }, { type: 'usage', tokens: { ctx: 6000, outDelta: 15 } },
  ]));
  applySeq('state:workflows', run([
    { type: 'workflow', batch: 'wf_A', phase: 'Verify', label: 'Release', runState: 'running' },
    { type: 'agent_start', aid: 'j', batch: 'wf_A' },
    { type: 'agent_stop', aid: 'j', ok: false },
    { type: 'agent_start', aid: 'j', batch: 'wf_A', ts: 2000 },
    { type: 'agent_stop', aid: 'j', ok: false, ts: 3000 },
    { type: 'workflow', batch: 'wf_A', runState: 'failed', ts: 3001 },
    { type: 'agent_start', aid: 'k', batch: 'wf_B', ts: 700000 },
    { type: 'agent_start', aid: 'm', agentType: 'workflow-subagent', ts: 700001 },
    { type: 'agent_stop', aid: 'm', ok: false, ts: 700002 },
    { type: 'session_end', ts: 700100 },
  ]));
  applySeq('state:empty', run([{ type: 'session' }, { type: 'usage', tokens: { ctx: 0 } }, { type: 'stop' }, { type: 'session_end' }]));
  applySeq('state:worked', run([{ type: 'session' }, { type: 'think' }, { type: 'stop' }, { type: 'session_end' }]));
  applySeq('state:end', [...run([{ type: 'agent_start', aid: 'a1' }, { type: 'session_end', ts: 1500 }]), { sid: 's2', aid: 'main', type: 'session', ts: 9000 }]);
  applySeq('state:agent', [{ ts: NOW, sid: 'cx', aid: 'main', type: 'session', agent: 'codex', cwd: 'app' }, { ts: NOW + 1, sid: 'cx', aid: 'main', type: 'think', agent: 'codex' }, { ts: NOW + 2, sid: 'zz', aid: 'main', type: 'session_gone' }]);
  applySeq('state:gone', [{ ts: NOW, sid: 'cx', aid: 'main', type: 'session', agent: 'codex' }, { ts: NOW + 1, sid: 's2', aid: 'main', type: 'session' }, { ts: NOW + 2, sid: 'cx', aid: 'main', type: 'session_gone', agent: 'codex' }]);
  const big = [];
  for (let i = 0; i < 60; i++) big.push({ sid: 's1', aid: `w${i}`, type: 'agent_start', ts: 1000 + i, label: `impl:${i}`, phase: 'Implement', batch: 'wf_1' });
  big.push({ sid: 's1', aid: 'w0', type: 'tool_start', tool: 'Read', station: 'microscope', phase: 'Other', ts: 2000 });
  applySeq('state:big', big, NOW, 5);
  applySeq('state:toolAt', run([
    { type: 'tool_start', aid: 'a1', tool: 'Bash', station: 'centrifuge', summary: 'npm test', ts: 1000 },
    { type: 'tool_end', aid: 'a1', tool: 'Bash', station: 'centrifuge', ok: true, ts: 5000 },
    { type: 'tool_start', aid: 'a1', tool: 'Bash', station: 'centrifuge', summary: 'npm test', ts: 9000 },
  ]));
  // test/names.test.mjs (through normalizeHook + sanitizeEvent, as the test does)
  const SID = '0b7c1d2e-1111-4222-8333-444455556666';
  const base = { session_id: SID, transcript_path: `/home/u/.claude/projects/-home-u-demo/${SID}.jsonl`, cwd: '/home/u/demo', permission_mode: 'default' };
  const preAgent = (id, description, type) => ({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: id, tool_input: { description, prompt: 'secret instructions', subagent_type: type } });
  const subTool = (agentId) => ({ ...base, hook_event_name: 'PreToolUse', agent_id: agentId, tool_name: 'Bash', tool_use_id: 'toolu_x' + agentId, tool_input: { command: 'python -m pytest -q' } });
  const viaHook = (pairs) => withNow(NOW, () => pairs.flatMap(([p, readMeta]) => normalizeHook(p, { now: NOW, readMeta }).map((e) => sanitizeEvent(e))));
  applySeq('names:meta', viaHook([[subTool('a11'), (id) => (id === 'a11' ? { description: 'Run python tests', agentType: 'general-purpose' } : null)]]));
  applySeq('names:toolUseId', viaHook([[preAgent('toolu_A', 'Map the routes', 'Explore')], [preAgent('toolu_B', 'Write the tests', 'general-purpose')], [subTool('b22'), () => ({ toolUseId: 'toolu_B' })], [subTool('a11'), () => ({ toolUseId: 'toolu_A' })]]));
  applySeq('names:queue', viaHook([[preAgent('toolu_1', 'First job', 'Explore')], [preAgent('toolu_2', 'Second job', 'Explore')], [{ ...base, hook_event_name: 'SubagentStart', agent_id: 'x2', agent_type: 'Explore' }, () => ({ description: 'Second job' })], [{ ...base, hook_event_name: 'SubagentStart', agent_id: 'x1', agent_type: 'Explore' }, () => null]]));
  applySeq('names:unique', [
    { sid: 's', aid: 'p1', ts: 1, type: 'tool_start', tool: 'Bash', station: 'flask' }, { sid: 's', aid: 'p2', ts: 2, type: 'tool_start', tool: 'Bash', station: 'flask' },
    { sid: 's', aid: 'q1', ts: 3, type: 'agent_start', label: 'Review code' }, { sid: 's', aid: 'q2', ts: 4, type: 'agent_start', label: 'Review code' },
    { sid: 's', aid: 'p1', ts: 10, type: 'tool_start', tool: 'Bash', station: 'flask' },
  ]);
  // test/legend-talk.test.mjs
  applySeq('talk:resolve', [
    { sid: 's', aid: 'a1f00d', type: 'agent_start', label: 'Write tests', ts: 1 },
    { sid: 's', aid: 'main', type: 'tool_start', tool: 'SendMessage', station: 'talk', talkTo: 'f00d', talkKind: 'task', ts: 2 },
    { sid: 's', aid: 'main', type: 'tool_start', tool: 'SendMessage', station: 'talk', talkTo: 'Write tests', talkKind: 'task', ts: 3 },
    { sid: 's', aid: 'a1f00d', type: 'tool_start', tool: 'SubagentHandback', station: 'talk', talkTo: 'main', talkKind: 'report', ts: 4 },
    { sid: 's', aid: 'main', type: 'tool_start', tool: 'SendMessage', station: 'talk', talkTo: 'nobody', talkKind: 'chat', ts: 5 },
  ]);
  const [tube] = withNow(NOW, () => normalizeHook({ hook_event_name: 'PostToolUseFailure', session_id: 's', tool_name: 'mcp__docs__fetch', tool_input: { url: 'https://x' } }, { now: NOW }));
  applySeq('talk:tube', [{ sid: 's', aid: 'main', ...withNow(NOW, () => sanitizeEvent(tube)), ts: 5 }]);
  // test/mail-statusline.test.mjs
  const SL = statuslineFields({ cwd: '/home/u/work/secret-client/app', model: { display_name: 'Opus 5.5' }, effort: { level: 'high' }, context_window: { used_percentage: 37.4, total_input_tokens: 70000, total_output_tokens: 4800, context_window_size: 200000 }, rate_limits: { five_hour: { used_percentage: 42, resets_at: 2000000000 }, seven_day: { used_percentage: 18, resets_at: 2000300000 } }, cost: { total_cost_usd: 1.234, total_duration_ms: 3900000, total_lines_added: 120, total_lines_removed: 30 } });
  applySeq('mail:prompt', [{ sid: 's', aid: 'main', type: 'prompt', source: 'telegram', ts: 10 }, { sid: 's', aid: 'main', type: 'prompt', ts: 11 }]);
  // a watch that runs out: alone, during an order, with an order or a result on top, and seen by no idle agent
  applySeq('mail:watch', ['watch', 'Monitor', 'stop', 'watch', 'Bash', 'Monitor', 'telegram', 'stop', 'terminal', 'watch', 'Monitor', 'task', 'stop', 'watch', 'watch', 'Monitor', 'watch', 'task', 'Monitor', 'stop', 'Monitor', 'watch', 'stop']
    .map((x, i) => ({ sid: 's', aid: 'main', ts: 10 + i, ...(x === 'stop' ? { type: x } : /^[A-Z]/.test(x) ? { type: 'tool_start', tool: x, station: 'flask' } : { type: 'prompt', source: x }) })));
  applySeq('mail:statusline', [
    { sid: 'x', aid: 'main', type: 'usage', ts: 1, tokens: { ctx: 50000 }, model: 'claude-opus-5-5', branch: 'main' },
    { sid: 'x', aid: 'main', type: 'statusline', ts: 1000, sl: SL },
    { sid: 'y', aid: 'main', type: 'session', ts: 1, cwd: 'demo-app' },
    { sid: 'y', aid: 'main', type: 'usage', ts: 1, tokens: { ctx: 100000 }, model: 'claude-sonnet-4-5', branch: 'feat/x' },
    { sid: 'y', aid: 'main', type: 'tool_start', ts: 1, tool: 'Edit', station: 'computer', lines: { add: 5, del: 2 } },
    { sid: 'y', aid: 'main', type: 'statusline', ts: 2 },
  ]);
  const now = 1_000_000;
  applySeq('mail:counts', [
    { sid: 'z', aid: 'main', type: 'tool_start', tool: 'Read', station: 'microscope', ts: now }, { sid: 'z', aid: 'a1', type: 'agent_start', ts: now },
    { sid: 'z', aid: 'a2', type: 'agent_start', ts: now - 200000 }, { sid: 'z', aid: 'a3', type: 'agent_start', ts: now }, { sid: 'z', aid: 'a3', type: 'agent_stop', ts: now },
    { sid: 'z', aid: 'main', type: 'stop', ts: now },
  ]);
  // reducer edges: ts 0 → Date.now(), undefined sid / aid, late events after done, unknown types
  applySeq('edge:misc', [
    { type: 'session', ts: 0, sid: 'e' }, { type: 'tool_start', sid: 'e', aid: 'x', ts: 5, tool: 'Read' }, { type: 'agent_stop', sid: 'e', aid: 'x', ts: 6 },
    { type: 'tool_start', sid: 'e', aid: 'x', ts: 7, tool: 'Read' }, { type: 'wait', sid: 'e', aid: 'x', ts: 8 }, { type: 'think', sid: 'e', aid: 'x', ts: 9 },
    { type: 'nope', sid: 'e', ts: 10 }, { type: 'tool_end', sid: 'e', ts: 11, ok: false }, { type: 'tool_end', sid: 'e', ts: 12, ok: false, station: 'flask' },
    { type: 'agent_start', sid: 'e', aid: '7', ts: 13 }, { type: 'agent_start', sid: 'e', aid: '3', ts: 14 }, { type: '', sid: 'e', ts: 15 },
    { type: 'usage', sid: 'e', aid: 'q', ts: 16, tokens: { ctx: 1, out: 2, outDelta: 3 } }, { type: 'statusline', sid: '10', ts: 17, sl: { folder: 'f' } }, { type: 'session', sid: '2', ts: 18 },
  ]);
  // done agents pruned after DONE_KEEP_MS, AGENTS_MAX overflow, spawn map overflow, pending label cap
  const pr = [];
  for (let i = 0; i < 130; i++) pr.push({ sid: 'p', aid: `g${i}`, type: 'agent_start', ts: 1000 + i * 10 });
  for (let i = 0; i < 5; i++) pr.push({ sid: 'p', aid: `g${i}`, type: 'agent_stop', ts: 3000 });
  pr.push({ sid: 'p', aid: 'late', type: 'agent_start', ts: 3000 + 11 * 60 * 1000 });
  for (let i = 0; i < 310; i++) pr.push({ sid: 'p', aid: 'main', type: 'tool_start', tool: 'Agent', station: 'summon', spawnLabel: `job ${i % 70}`, spawnType: i % 2 ? 'Explore' : undefined, toolUseId: `tu${i}`, ts: 1e6 + i });
  pr.push({ sid: 'p', aid: 'kid', type: 'tool_start', parentToolUseId: 'tu309', ts: 2e6 });
  pr.push({ sid: 'p', aid: 'kid2', type: 'agent_start', parentToolUseId: 'tu5', ts: 2e6 + 1 });
  applySeq('edge:prune', pr, NOW, 50);

  // demo / swarm streams (round 1 and 2), sanitized as the server does
  for (const sc of ['default', 'swarm']) {
    for (const round of [1, 2]) {
      const evs = withNow(NOW, () => schedule(sc, round, NOW).flatMap(([, e]) => e).map((e) => sanitizeEvent(e)).filter(Boolean));
      applySeq(`demo:${sc}:${round}`, evs, NOW, 20);
    }
  }
  // seeded random streams
  const r = rng(4);
  const T = ['session', 'prompt', 'tool_start', 'tool_end', 'wait', 'agent_start', 'agent_stop', 'stop', 'compact', 'session_end', 'usage', 'think', 'statusline'];
  for (let k = 0; k < 40; k++) {
    const evs = [];
    let ts = NOW - 3_600_000;
    const sids = ['r1', 'r2', '0', '12', 'r3'].slice(0, 1 + r.int(5));
    const aids = ['main', 'main', 'a1', 'a2', 'b3', '5', 'agent-x'];
    const n = 20 + r.int(60);
    for (let i = 0; i < n; i++) {
      ts += r.pick([0, 1, 7, 250, 1000, 60_000, 700_000]);
      const tool = r.pick(['Read', 'Bash', 'Agent', 'SendMessage', 'SubagentHandback', 'mcp__a__b', 'Edit', 'Monitor', undefined]);
      const raw = {
        ts, sid: r.pick(sids), aid: r.pick(aids), type: r.pick(T), tool, station: tool ? stationFor(tool, { command: r.pick(HEADS) }) : undefined,
        summary: r.chance(0.5) ? r.pick(['npm test', '', 'a.md', fuzzString(r)]) : undefined,
        label: r.chance(0.2) ? r.pick(['Write tests', 'Review', 'a1']) : undefined,
        spawnLabel: tool === 'Agent' && r.chance(0.8) ? r.pick(['Write tests', 'Review', 'Map']) : undefined,
        spawnType: r.chance(0.3) ? 'Explore' : undefined, toolUseId: r.chance(0.5) ? 'tu' + r.int(20) : undefined,
        parentToolUseId: r.chance(0.2) ? 'tu' + r.int(20) : undefined,
        talkTo: r.chance(0.3) ? r.pick(['a1', 'main', '1', 'Review', '']) : undefined, talkKind: r.chance(0.3) ? r.pick(['task', 'report', 'chat']) : undefined,
        agentType: r.chance(0.2) ? 'general-purpose' : undefined, phase: r.chance(0.1) ? 'Implement' : undefined, batch: r.chance(0.1) ? 'wf_1' : undefined,
        cwd: r.chance(0.1) ? 'app' : undefined, ok: r.chance(0.6) ? r.chance(0.7) : undefined, source: r.chance(0.5) ? r.pick(['telegram', 'channel', 'task', 'watch']) : undefined,
        model: r.chance(0.2) ? 'claude-opus-5-5' : undefined, branch: r.chance(0.2) ? 'main' : undefined,
        lines: r.chance(0.2) ? { add: r.int(50), del: r.int(50) } : undefined, sl: r.chance(0.2) ? { folder: 'f', ctxPct: r.next() * 100 } : undefined,
        tokens: r.chance(0.3) ? { ctx: r.int(200000), outDelta: r.int(500) } : undefined,
      };
      const ev = withNow(NOW, () => sanitizeEvent(raw));
      if (ev) evs.push(ev);
    }
    applySeq(`random:${k}`, evs, NOW, 1 + r.int(3));
  }
}

// ---------------------------------------------------------------------------------------------
// sysparse (fixtures from test/sysmon.test.mjs)

{
  const STAT_A = 'cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 50 0 50 400 0 0 0 0 0 0\ncpu1 50 0 50 400 0 0 0 0 0 0\nintr 12345\nbtime 1700000000\nprocesses 999\n';
  const STAT_B = 'cpu  250 0 150 900 0 0 0 0 0 0\ncpu0 150 0 100 450 0 0 0 0 0 0\ncpu1 100 0 50 450 0 0 0 0 0 0\nbtime 1700000000\n';
  for (const t of [STAT_A, STAT_B, '', 'garbage', 'cpu 1 2\ncpu0 x y z\nbtime abc\n', 'cpu  1 1 1 1 1 1 1 1 1 1\ncpu7 5 5 5 5\n']) add('parseProcStat', [t], parseProcStat(t));
  const a = parseProcStat(STAT_A).cpus, b = parseProcStat(STAT_B).cpus;
  add('cpuPercents', [a, b], cpuPercents(a, b));
  add('cpuPercents', [null, b], cpuPercents(null, b));
  add('cpuPercents', [b, a], cpuPercents(b, a));
  add('cpuPercents', [a, a], cpuPercents(a, a));
  add('cpuPercents', [a.slice(0, 2), b], cpuPercents(a.slice(0, 2), b));
  for (const t of ['MemTotal:       16000000 kB\nMemFree:  1000 kB\nMemAvailable:    4000000 kB\nSwapTotal:  2000000 kB\nSwapFree:   1500000 kB\nActive(anon): 12 kB\n', 'MemTotal: 100 kB\nMemFree: 10 kB\nBuffers: 5 kB\nCached: 25 kB\n', '', 'MemTotal: 1000 kB\nMemAvailable: 400 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n', 'MemTotal: 10 kB\nMemAvailable: 20 kB\n']) add('parseMeminfo', [t], parseMeminfo(t));
  const mi = 'MemTotal:       48958272 kB\nMemFree:        11136868 kB\nMemAvailable:   33693116 kB\nBuffers:          120048 kB\nCached:         24861188 kB\nShmem:           3265596 kB\nSReclaimable:    1438868 kB\nSUnreclaim:       537084 kB\nKernelStack:       37404 kB\nPageTables:       136768 kB\nHugePages_Total:       0\nHugePages_Free:        0\nHugepagesize:       2048 kB\n';
  for (const t of [mi, mi.replace('HugePages_Total:       0', 'HugePages_Total:     512').replace('HugePages_Free:        0', 'HugePages_Free:      100'), '', 'MemTotal: 100 kB\nMemFree: 200 kB\n']) add('parseMemParts', [t], parseMemParts(t));
  for (const t of ['Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority\n/dev/zram0                              partition\t4194300\t\t4185280\t\t100\n/swap\\040file file 1024 0 -2\n', '']) add('parseSwaps', [t], parseSwaps(t));
  const dimmTxt = fs.readFileSync(new URL('../test/fixtures/udev-dmi.txt', import.meta.url), 'utf8');
  for (const t of [dimmTxt, '', 'E:MEMORY_DEVICE_0_SIZE=8589934592\nE:MEMORY_DEVICE_0_LOCATOR=ChannelA-DIMM0\n']) add('parseDimms', [t], parseDimms(t));
  for (const t of ['0.52 1.10 2.00 3/1920 4242\n', '', '1.00 0.50 0.25 1/100 9\n', 'x y z', '1 2']) add('parseLoadavg', [t], parseLoadavg(t));
  const net = 'Inter-|   Receive                                                |  Transmit\n face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n    lo: 9999999    100    0    0    0     0          0         0 9999999     100    0    0    0     0       0          0\nenp5s0: 1000     10    0    0    0     0          0         0     2000      20    0    0    0     0       0          0\nwlan0:500 5 0 0 0 0 0 0 700 7 0 0 0 0 0 0\ndocker0: 777 1 0 0 0 0 0 0 777 1 0 0 0 0 0 0\nvethab12: 777 1 0 0 0 0 0 0 777 1 0 0 0 0 0 0\n';
  for (const t of [net, '', 'h\nh\neth0: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n']) add('parseNetDev', [t], parseNetDev(t));
  const disk = '   8       0 sda 133 0 100 1325 0 0 10 0 0 965 1325 0 0 0 0 0 0\n   8       1 sda1 61 0 100 665 0 0 10 0 0 478 665 0 0 0 0 0 0\n 259       0 nvme1n1 57108 16799 1000 18698 148646 49780 2000 559049 0 42059 578449 0 0 0 0 2601 701\n 259       2 nvme1n1p1 66 0 1000 9 0 0 2000 0 0 9 9 0 0 0 0 0 0\n   7       0 loop0 5 0 999 0 0 0 0 0 0 0 0\n';
  for (const t of [disk, '', '8 0 sda 0 0 0 0 0 0 0 0 0 0 0\n']) add('parseDiskstats', [t], parseDiskstats(t));
  // per physical disk: this machine's shape (three NVMe, a SATA HDD, zram swap, partitions, a whole-disk file system)
  const disk2 = ' 8 0 sda 224 0 40736 3884 0 0 0 0 0 3258 3884 0 0 0 0 0 0\n 8 1 sda1 81 0 18072 968 0 0 0 0 0 688 968 0 0 0 0 0 0\n 259 0 nvme1n1 325369 43363 38480154 67209 352127 460157 67332448 620891 0 121101 692256 0 0 0 0 17889 4156\n 259 1 nvme2n1 196 0 10872 17 0 0 0 0 0 17 17 0 0 0 0 0 0\n 259 2 nvme2n1p1 88 0 5832 11 0 0 0 0 0 11 11 0 0 0 0 0 0\n 259 3 nvme0n1 485273 72526 46888038 715588 3077607 280659 188018110 25345648 0 677229 26136426 14367 0 184994576 28400 28995 46788\n 259 9 nvme0n1p6 483640 70881 46851848 715006 3076910 280063 187889168 25344362 0 661076 26087769 14367 0 184994576 28400 0 0\n 253 0 zram0 36541 0 295576 239 1599726 0 13791192 41826 0 53581 42065 0 0 0 0 0 0\n 7 0 loop0 5 0 999 0 0 0 0 0 0 0 0\n 254 0 dm-0 9 0 99 0 9 0 99 0 0 0 0\n 179 0 mmcblk0 1 0 8 0 0 0 0 0 0 0 0\n 179 1 mmcblk0p1 1 0 8 0 0 0 0 0 0 0 0\n';
  for (const t of [disk, disk2, '', 'short line\n', ' 8 0 sda 1 0 2 0 3 0 4 0 0 0 0\n 8 0 sda 9 0 9 0 9 0 9 0 0 0 0\n']) add('parseDiskList', [t], parseDiskList(t));
  for (const n of ['nvme0n1', 'sda', 'hdb', 'vda', 'xvdc', 'mmcblk0', '', 'zram0']) add('diskKind', [n], diskKind(n));
  for (const d of ['/dev/nvme0n1p6', 'nvme1n1', '/dev/sda1', 'sdb', '/dev/mmcblk0p2', 'mmcblk0', '/dev/xvda1', '/dev/vdb3', '/dev/mapper/root', '/dev/dm-0', '/dev/zram0', '/dev/loop3', 'nvme0n1p', '', 'sda1x']) add('diskOfDev', [d], diskOfDev(d));
  const mounts = '/dev/nvme0n1p6 /.snapshots btrfs rw 0 0\n/dev/nvme0n1p6 /home btrfs rw 0 0\n/dev/nvme0n1p6 / btrfs rw 0 0\nproc /proc proc rw 0 0\n/dev/nvme0n1p5 /boot/efi vfat rw 0 0\n/dev/nvme1n1 /mnt/media-1TB ext4 rw 0 0\n/dev/sda1 /run/media/me/My\\040Disk ext4 rw 0 0\n/dev/sda1 /run/media/me/b ext4 rw 0 0\n/dev/mapper/x /srv ext4 rw 0 0\ntmpfs /tmp tmpfs rw 0 0\n/dev/nvme2n1p1 /mnt/b ext4 rw 0 0\n/dev/nvme2n1p2 /mnt/a ext4 rw 0 0\n';
  for (const k of ['nvme0n1', 'nvme1n1', 'nvme2n1', 'sda', 'sdb', 'mmcblk0', '']) add('diskMount', [mounts, k], diskMount(mounts, k));
  add('diskMount', ['', 'sda'], diskMount('', 'sda'));
  const dl = (name, read, write, rio, wio) => ({ name, read, write, rio, wio });
  const DP = [dl('nvme0n1', 1000, 0, 10, 0), dl('nvme1n1', 5000, 7000, 50, 70), dl('sda', 0, 0, 0, 0)];
  const DC = [dl('nvme0n1', 3000, 512, 30, 1), dl('nvme1n1', 4000, 9000, 40, 75), dl('sda', 4096, 0, 1, 0), dl('sdb', 999, 999, 9, 9)];
  for (const args of [[DP, DC, 1000], [DP, DC, 2000], [DP, DC, 0], [DP, DC, 333], [[], DC, 1000], [null, DC, 1000], [DP, [], 1000]]) add('diskRates', args, diskRates(...args));
  for (const args of [[1000, 3000, 2000], [3000, 1000, 1000], [0, 5, 1000], [1, 5, 0], [1, 2.5, 3], [1, 1e15, 7]]) add('rate', args, rate(...args));
  for (const t of ['4242 (npm test (x)) S 4200 4242 4200 0 -1 4194304 100 0 0 0 150 50 0 0 20 0 1 0 763940 6414336 568 1844 0', 'garbage', '', '1 (a) S 0', '100 (node-MainThread) S 1 1 1 0 -1 0 0 0 0 0 7 3 0 0 20 0 1 0 10 0 0', 'x (y) S 1 1 1 0 -1 0 0 0 0 0 1 1 0 0 20 0 1 0 1 0 0']) add('parsePidStat', [t], parsePidStat(t));
  for (const c of ['node-MainThread', 'npm test --token=abc', '  ', 'kworker/u48:9-a', 'claude', 'a'.repeat(30), '', 'Chromium Helper', 'x\ty']) add('procName', [c], procName(c));
  for (const c of ['npm test', 'flutter_tester', 'node', 'attestd', 'pytest', 'jest-worker', 'vitest', 'cargo-test', 'go test', 'TEST', '']) add('looksLikeTest', [c], looksLikeTest(c));
  for (const args of [['claude'], ['node', 'node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js'], ['node', 'node server.mjs'], ['node', 'node C:\\x\\@anthropic-ai\\claude\\cli.js'], ['node', '/usr/bin/claude --resume'], ['node', '/usr/bin/claude.mjs'], ['node', 'claudex'], ['node-MainThread', 'node /x/claude'], ['bash', 'claude']]) add('isClaudeProc', args, isClaudeProc(...args));
  const TREE = [
    { pid: 1, ppid: 0, comm: 'systemd' }, { pid: 90, ppid: 1, comm: 'bash' }, { pid: 100, ppid: 90, comm: 'claude', claude: true },
    { pid: 200, ppid: 100, comm: 'bash' }, { pid: 201, ppid: 200, comm: 'npm test' }, { pid: 202, ppid: 201, comm: 'node-MainThread' },
    { pid: 300, ppid: 100, comm: 'bash' }, { pid: 301, ppid: 300, comm: 'sleep' }, { pid: 500, ppid: 1, comm: 'chromium' }, { pid: 600, ppid: 1, comm: 'sshd' },
  ];
  add('classifyProcs', [TREE], [...classifyProcs(TREE)]);
  add('classifyProcs', [[{ pid: 5, ppid: 5, comm: 'loop' }, { pid: 6, ppid: 7, comm: 'pytest' }, { pid: 7, ppid: 6, comm: 'x' }]], [...classifyProcs([{ pid: 5, ppid: 5, comm: 'loop' }, { pid: 6, ppid: 7, comm: 'pytest' }, { pid: 7, ppid: 6, comm: 'x' }])]);
  for (const args of [['git push', 'bash -c "git -C x push" ; git push origin'], ['npm test', 'bash -c "npm install"'], ['node', 'bash -c "nodemon x"'], ['', 'anything'], ['pytest', '/bin/bash -c pytest'], ['npm test', ''], ['a.b c+d', 'x a.b c+d;'], ['x', '(x)'], ['shell', 'bash -c shell']]) add('cmdMatches', args, cmdMatches(...args));

  const link = (name, shells, agents, o = {}) => {
    const sidRoot = o.sidRoot || [];
    const sticky = new Map(o.sticky || []);
    const opts = { sidRoot: new Map(sidRoot), sticky, ...(o.before !== undefined ? { before: o.before } : {}), ...(o.after !== undefined ? { after: o.after } : {}) };
    const out = linkShells(shells, agents, opts);
    add('linkShells', { name, shells, agents, sidRoot, sticky: o.sticky || [], before: o.before ?? 2000, after: o.after ?? 5000 }, { links: [...out], sticky: [...sticky] });
    return sticky;
  };
  const agents = [
    { sid: 'S', aid: 'main', tool: 'Read', station: 'microscope', status: 'working', since: 1000 },
    { sid: 'S', aid: 'impl-a2', tool: 'Bash', station: 'centrifuge', status: 'working', since: 10_000 },
    { sid: 'S', aid: 'rev-b1', tool: 'Bash', station: 'flask', status: 'working', since: 12_500 },
    { sid: 'S', aid: 'gone', tool: 'Bash', station: 'flask', status: 'done', since: 10_100 },
    { sid: 'T', aid: 'other', tool: 'Bash', station: 'flask', status: 'working', since: 10_050 },
  ];
  const sr = [['S', 100], ['T', 999]];
  let st = link('closest', [{ shell: 200, root: 100, startMs: 10_040 }, { shell: 300, root: 100, startMs: 12_400 }], agents, { sidRoot: sr });
  const moved = agents.map((a) => (a.aid === 'impl-a2' ? { ...a, tool: 'Edit', station: 'computer' } : a));
  link('sticky', [{ shell: 200, root: 100, startMs: 10_040 }], moved, { sidRoot: sr, sticky: [...st] });
  link('too-far', [{ shell: 400, root: 100, startMs: 60_000 }], moved, { sidRoot: sr });
  link('no-root', [{ shell: 500, root: 7, startMs: 10_060 }], moved);
  link('heads', [{ shell: 10, root: 1, startMs: 5050, cmd: "/bin/bash -c -l eval 'cd app && flutter analyze 2>&1 | tail -5'" }, { shell: 11, root: 1, startMs: 5040, cmd: "/bin/bash -c -l eval 'npm test --silent'" }], [
    { sid: 'S', aid: 'impl-a2', tool: 'Bash', station: 'centrifuge', status: 'working', since: 5000, summary: 'npm test' },
    { sid: 'S', aid: 'rev-b1', tool: 'Bash', station: 'flask', status: 'working', since: 5000, summary: 'flutter analyze' },
  ]);
  const a1 = { sid: 'S', aid: 'impl-a2', tool: 'Bash', station: 'flask', status: 'working', since: 0, summary: 'npm run' };
  st = link('bg-1', [{ shell: 10, root: 1, startMs: 100, cmd: 'bash -c npm run dev' }], [a1]);
  const a1b = { ...a1, since: 60_000, summary: 'npm test', station: 'centrifuge' };
  st = link('bg-2', [{ shell: 10, root: 1, startMs: 100, cmd: 'bash -c npm run dev' }, { shell: 20, root: 1, startMs: 60_100, cmd: 'bash -c npm test' }], [a1b], { sticky: [...st] });
  link('bg-3', [{ shell: 20, root: 1, startMs: 60_100 }, { shell: 21, root: 1, startMs: 60_200 }], [a1b], { sticky: [...st] });
  link('parallel', [{ shell: 30, root: 1, startMs: 4990, cmd: 'bash -c git log' }, { shell: 31, root: 1, startMs: 5010, cmd: 'bash -c git status' }], [{ sid: 'S', aid: 'rev-b1', tool: 'Bash', station: 'flask', status: 'working', since: 5000, summary: 'git status' }]);
  link('ambiguous', [{ shell: 40, root: 1, startMs: 5010, cmd: 'bash -c npm test' }, { shell: 41, root: 1, startMs: 5020, cmd: 'bash -c flutter analyze' }, { shell: 42, root: 1, startMs: 5030, cmd: 'bash -c ls' }], [
    { sid: 'S', aid: 'impl-a1', tool: 'Bash', station: 'centrifuge', status: 'working', since: 5000, summary: 'npm test' },
    { sid: 'S', aid: 'impl-a2', tool: 'Bash', station: 'flask', status: 'working', since: 5000, summary: 'flutter analyze' },
  ]);
  link('window', [{ shell: 1, root: 0, startMs: 1000 }], [{ sid: 'S', aid: 'x', tool: 'Bash', station: 'flask', status: 'working', since: 0, summary: '' }], { before: 0, after: 500 });

  const rows = [];
  for (let i = 0; i < 30; i++) rows.push({ pid: 1000 + i, name: 'p' + i, cpu: 50 - i, role: '', test: false, link: null });
  rows.push({ pid: 5, name: 'node', cpu: 0, role: 'agent', test: true, link: { sid: 'S', aid: 'a' } });
  rows.push({ pid: 6, name: 'claude', cpu: 0.1, role: 'claude', test: false, link: null });
  rows.push({ pid: 7, name: 'sleep', cpu: 0, role: 'agent', test: false, link: null });
  rows.push({ pid: 8, name: 'busy', cpu: 0.5, role: 'agent', test: false, link: null });
  for (const o of [{ top: 5, max: 8 }, {}, { top: 0, max: 2 }, { top: 40, max: 40 }, { top: 3, max: 10, minAgentCpu: 0.6 }]) add('pickProcs', [rows, o], pickProcs(rows, o));
  for (const args of [['card0', { busy: '7\n', vramUsed: '1024\n', vramTotal: '8192\n' }], ['card1', { busy: null, vramUsed: null, vramTotal: '4096' }], ['card2', {}], ['card3', { busy: ' ', vramUsed: 'x', vramTotal: '' }], ['card4', { busy: '0', vramUsed: '1e3', vramTotal: null }]]) add('parseGpu', args, parseGpu(...args));
  // nvtop view: AMD sysfs card, hwmon, fdinfo, pci.ids, NVIDIA CSV
  const ue = 'DRIVER=amdgpu\nPCI_CLASS=30000\nPCI_ID=1002:7590\nPCI_SUBSYS_ID=1DA2:D509\nPCI_SLOT_NAME=0000:03:00.0\n';
  for (const t of [ue, '', 'DRIVER=i915\nPCI_ID=8086:A780', '=x\nPCI_ID=:12\nPCI_SLOT_NAME= 0000:0A:00.0 \nDRIVER = xe ', null]) add('parseUevent', [t], parseUevent(t));
  const dpm = '0: 500Mhz \n1: 1955Mhz *\n2: 2740Mhz \n';
  for (const t of [dpm, '0: 96Mhz \n1: 456Mhz \n5: 1258Mhz *\n', '0: 300Mhz\n1: 800MHz', '', 'S: 19Mhz *\n0: 1200Mhz', ' 3:   12mhz   *', null]) add('parseDpm', [t], parseDpm(t));
  const ids = '# comment\n1002  Advanced Micro Devices, Inc. [AMD/ATI]\n\t7590  Navi 44 [Radeon RX 9050 / 9060 XT]\n\t\t1da2 d509  Pulse\n\t73bf  Navi 21 [Radeon RX 6800/6800 XT / 6900 XT]\n\t1234  Plain Name\n\t5678  [ ]\n10de  NVIDIA Corporation\n\t2204  GA102 [GeForce RTX 3090]\n8086  Intel Corporation\n\ta780  Raptor Lake-S GT1 [UHD Graphics 770]\n\tabcd  Intel Arc Thing\nC 00  Unclassified device\n\t7590  not this\n';
  for (const [v, d] of [['1002', '7590'], ['1002', '73BF'], ['1002', '1234'], ['1002', '5678'], ['10de', '2204'], ['8086', 'a780'], ['8086', 'abcd'], ['1002', '2204'], ['zz', '7590'], ['1002', '75901'], ['', ''], ['1da2', 'd509']]) add('pciName', [ids, v, d], pciName(ids, v, d));
  add('pciName', ['', '1002', '7590'], pciName('', '1002', '7590'));
  const fdA = 'pos:\t0\nflags:\t02100002\nmnt_id:\t29\ndrm-driver:\tamdgpu\ndrm-client-id:\t20\ndrm-pdev:\t0000:03:00.0\npasid:\t20\ndrm-total-vram:\t95168 KiB\ndrm-resident-gtt:\t6152 KiB\ndrm-memory-vram:\t95168 KiB\ndrm-memory-gtt: \t6152 KiB\ndrm-memory-cpu: \t0 KiB\ndrm-engine-gfx:\t67098079526 ns\ndrm-engine-compute:\t1000 ns\ndrm-engine-dec:\t500 ns\ndrm-engine-enc:\t25 ns\ndrm-engine-sdma:\t9999 ns\ndrm-engine-capacity-gfx:\t2\n';
  const fdB = 'drm-driver:\ti915\ndrm-client-id:\t7\ndrm-pdev:\t0000:00:02.0\ndrm-total-system0:\t4 MiB\ndrm-resident-vram:\t2 MiB\ndrm-engine-render:\t123 ns\ndrm-engine-video:\t9 ns\ndrm-engine-copy:\t5 ns\ndrm-engine-video-enhance:\t1 ns\n';
  const fdC = 'drm-client-id:\t\ndrm-engine-gfx:\t5 ns\n';
  for (const t of [fdA, fdB, fdC, 'pos: 0\nflags: 1\n', 'drm-client-id: 3\ndrm-total-vram: 1 GiB\ndrm-total-gtt: 12\ndrm-engine-gfx: x ns\ndrm-engine-gfx: 5 ns\n', 'drm-client-id: 4\ndrm-memory-vram: 3 TiB\n:x\n', '', null]) add('parseFdinfo', [t], parseFdinfo(t));
  const cl = (card, pid, name, vram, gtt, gpuNs, mediaNs, prev) => ({ card, pid, name, vram, gtt, gpuNs, mediaNs, prev });
  const clients = [
    cl('card0', 10, 'Xwayland', 97464320, 8396800, 5e9, null, { gpuNs: 4.9e9, mediaNs: null, at: 8000 }),
    cl('card0', 10, 'Xwayland', 1024, null, 3e9, 10, { gpuNs: 3e9, mediaNs: 0, at: 8000 }),
    cl('card0', 22, 'chromium', 441991168, 25182208, 9e9, 0, { gpuNs: 7e9, mediaNs: 0, at: 8000 }),
    cl('card0', 33, 'steam', 149524480, null, 1e9, null, null),
    cl('card0', 44, 'game', 5e9, 1e6, 2e9, null, { gpuNs: 2.5e9, mediaNs: null, at: 8000 }),
    cl('card1', 55, 'blender', 2e9, 0, 1e12, 0, { gpuNs: 0, mediaNs: 0, at: 9999 }),
    cl('card1', 66, 'idle', null, null, null, null, { gpuNs: null, mediaNs: null, at: 8000 }),
    cl('card0', 77, 'same', 100, 0, 1e9, 0, { gpuNs: 1e9, mediaNs: 0, at: 10000 }),
  ];
  for (const [now, max] of [[10000, 16], [10000, 2], [8000, 16], [12345.5, 1]]) add('gpuProcRows', [clients, now, max], gpuProcRows(clients, now, max));
  add('gpuProcRows', [[], 1, 16], gpuProcRows([], 1, 16));
  const smi = '0, NVIDIA GeForce RTX 3090, 37, 12, 2048, 24576, 61, 123.45, 350.00, 30, 1710, 9751, 2100, 9751, 00000000:01:00.0, 3, 0\n1, Tesla T4, [N/A], 0, [N/A], [N/A], 40, [Not Supported], 70.00, [N/A], 300, 5000, 1590, 5001, 00000000:02:00.0\nbad line\n2, X, , , , , , , , , , , , , 00000000:03:00.0\n';
  const apps = '1234, /usr/bin/python3, 1500, 00000000:01:00.0\n99, blender, [N/A], 00000000:01:00.0\n5678, /opt/x/train, 1500, 00000000:01:00.0\n7, ollama, 800, 00000000:02:00.0\nx, y, 1, 00000000:01:00.0\n0, z, 1, 00000000:01:00.0\n1.5, w, 1, 00000000:01:00.0\n';
  for (const [a, b, m] of [[smi, apps, 16], [smi, apps, 1], [smi, '', 16], ['', apps, 16], [null, null, 16]]) add('nvidiaGpus', [a, b, m], nvidiaGpus(a, b, m));
  const hw = { temp1_input: '50000\n', temp1_label: 'edge\n', temp2_input: '53000\n', temp2_label: 'junction\n', temp3_input: '72000\n', temp3_label: 'mem\n', power1_average: '45000000\n', power1_cap: '175000000\n', fan1_input: '0\n', fan1_max: '3600\n', pwm1: '0\n', freq1_input: '1951000000\n', freq1_label: 'sclk\n', freq2_input: '1258000000\n', freq2_label: 'mclk\n' };
  const full = { busy: '22\n', vramUsed: '1858142208\n', vramTotal: '8539602944\n', memBusy: '8\n', gttUsed: '316735488\n', gttTotal: '25066635264\n', vcn: '0\n', sclk: dpm, mclk: '0: 96Mhz \n5: 1258Mhz *\n', uevent: ue, model: 'AMD Radeon RX 9050 / 9060 XT', hwmon: hw };
  for (const args of [
    ['card0', full],
    ['card0', { ...full, hwmon: null, model: '  ' }],
    ['card1', { busy: '5', hwmon: { temp1_input: '41500', power1_input: '12345678', pwm1: '128', pwm1_max: '255', freq1_input: '800000000', freq1_label: 'mclk' }, sclk: dpm, uevent: 'DRIVER=radeon' }],
    ['card2', { vramTotal: '1', hwmon: { temp1_input: '1', temp1_label: 'hotspot', temp2_input: '2', temp2_label: 'Memory', temp3_input: '3', temp3_label: 'junction', pwm1: '50', pwm1_max: '0' } }],
    ['card3', { busy: '1', hwmon: { temp1_input: 'x', temp2_input: '33333', temp2_label: 'other', pwm1: '100', pwm1_max: '200' }, sclk: 'garbage', mclk: '0: 100Mhz\n' }],
  ]) add('parseGpu', args, parseGpu(...args));
}

// ---------------------------------------------------------------------------------------------
// transcript parser (fixtures from test/transcript.test.mjs, test/legend-talk, test/mail-statusline)

{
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
  const TG = '<channel source="plugin:telegram:telegram" chat_id="1" message_id="2" user="someone">please do the thing</channel>';
  const wfUsage = { input_tokens: 10, output_tokens: 5 };
  const texts = [
    [MAIN, 's', 'main'], [MAIN, 's', 'a1'], [MAIN.replace(/\n/g, '\r\n'), 's', 'main'],
    [L({ type: 'user', message: { role: 'user', content: 'task' } }), 's', 'a1'],
    [L({ type: 'assistant', message: { id: 'm', content: [{ type: 'tool_use', id: 't', name: 'SendMessage', input: { to: 'abc', message: 'x' } }] } }), 's', 'main'],
    [L({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: TG }] } }), 's', 'main'],
    [L({ type: 'assistant', message: { id: 'x', usage, content: [{ type: 'tool_use', id: 'g', name: 'Grep', input: { pattern: 'x' } }] } }), 's', 'abc'],
    [L({ type: 'assistant', message: { id: 'y', usage, content: [{ type: 'tool_use', id: 'e', name: 'Edit', input: { file_path: 'a.ts' } }] } }), 's', 'w1'],
    [L({ type: 'assistant', message: { id: 'm3', content: [{ type: 'tool_use', id: 't9', name: 'WebFetch', input: { url: 'https://example.com/a' } }] } }), 's', 'main'],
    // test/workflow.test.mjs shapes (fixed timestamps)
    [[L({ type: 'assistant', timestamp: '2026-12-19T09:59:00.000Z', message: { id: 'w1', usage: wfUsage, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tw1', name: 'Read', input: { file_path: 'a.ts' } }] } }),
      L({ type: 'assistant', timestamp: '2026-12-19T09:59:30.000Z', message: { id: 'fin', usage: wfUsage, stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } })].join('\n'), 'sess1', 'w1'],
    // timestamps: offset / local / junk / missing (→ now)
    [[
      L({ type: 'user', timestamp: '2026-12-19T10:00:00.123+07:00', message: { content: 'a' } }),
      L({ type: 'user', timestamp: '2026-12-19T10:00:00', message: { content: 'b' } }),
      L({ type: 'user', timestamp: 'yesterday', message: { content: 'c' } }),
      L({ type: 'user', timestamp: '', message: { content: 'd' } }),
      L({ type: 'user', timestamp: true, message: { content: 'e' } }), // (a bare number string is a V8 legacy form: the port says NaN)
      L({ type: 'user', isMeta: true, message: { content: 'meta' } }),
      L({ type: 'user', isSidechain: true, message: { content: 'side' } }),
      L({ type: 'system', subtype: 'turn_duration' }), L({ type: 'system', subtype: 'other' }),
      L({ type: 'assistant', gitBranch: 'feat/x', cwd: 'C:\\w\\app', message: { id: 'u1', model: 'claude-opus-5-5', usage: { output_tokens: 3 }, content: [{ type: 'thinking' }, null, 'x', { type: 'tool_use', id: 'k', name: 'Task', input: { subagent_type: 'Explore' } }] } }),
      L({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'k' }, { type: 'tool_result', tool_use_id: 'unknown', is_error: true }, { type: 'text', text: 'x' }] } }),
      L({ type: 'assistant', message: { id: 'u1', usage: { input_tokens: 5 }, stop_reason: 'end_turn', content: [] } }),
      L({ type: 'assistant', message: 'str' }), L(null), L([1, 2]), '{bad', '',
    ].join('\n'), 'sx', 'main'],
  ];
  // the end of a push: refused behind a pipe, let through, on in the background
  const refused = "error: failed to push some refs to 'x'";
  for (const [content, more] of [[refused], [[{ type: 'text', text: refused }, { type: 'image' }, { type: 'text' }]], ['Everything up-to-date'], ['', { toolUseResult: { backgroundTaskId: 'b1' } }], [refused, { toolUseResult: { backgroundTaskId: 'b1' } }], ['x', { toolUseResult: 'x' }], [null]]) {
    for (const command of ['git push | tail -1', 'ls']) {
      texts.push([[L({ type: 'assistant', message: { id: 'p', content: [{ type: 'tool_use', id: 'p1', name: 'Bash', input: { command } }] } }),
        L({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'p1', content }] }, ...more })].join('\n'), 's', 'main']);
    }
  }
  const fixtures = texts.map(([text, sid, aid]) => ({ text, sid, aid, now: NOW }));
  for (const f of fixtures) add('parseJsonl', f, withNow(NOW, () => parseJsonl(f.text, { sid: f.sid, aid: f.aid, now: () => NOW })));
}

// ---------------------------------------------------------------------------------------------
// server helpers, demo, JS primitives

add('assetVersions', { root: '' }, assetVersions(ROOT));

for (const sc of ['default', 'swarm']) {
  add('demoRoundMs', [sc], roundMs(sc));
  for (const round of [1, 2]) add('demoSchedule', { scenario: sc, round, t0: NOW }, schedule(sc, round, NOW));
}

{
  const forms = [
    '2026-12-19', '2026-12', '2026', '2026-12-19T10:00', '2026-12-19T10:00:00', '2026-12-19T10:00:00.1', '2026-12-19T10:00:00.123456',
    '2026-12-19T10:00:00Z', '2026-12-19T10:00:00.5+07:00', '2026-12-19T10:00:00-0130', '2026-12-19t10:00:00z', '2026-02-30', '2026-02-30T00:00:00Z',
    '2026-02-31', '2026-13-01', '2026-12-19T24:00:00Z', '2026-12-19T24:00:01Z', '2026-12-19T23:60:00Z', '+002026-12-19', '-000001-01-01T00:00:00Z',
    '2026-12-19T10:00Z', '2026-12-19T10Z', '2026-12-19T10:00:00.Z', '2026-12-19T10:00:00+07', '20261219', 'junk', '',
    '2026-12-19T10:00:00.000+07:00:00', '2026-12-19T10:00:00+24:00', '2026-12-19T10:00:00+23:59', '2026-12-19Z', '2026-12-19T10:00:00.123Z ',
    '2026-06-15T12:00:00', '1969-12-31T23:59:59.999Z', '2026-12-19 10:00:00Z', '2026-12-19 10:00Z', '2026-12-19T10:00:00.123+0700', '2026-12-19T24:00:00.000Z',
    '2026-12-19T24:00Z', '2026-12-19T24:00:00.001Z', '2026-02-32', '2026-00-10', '2026-12-00', '2026-12-19T1:00:00', '2026-12Z', '2026Z',
    '2026-12-19T10:00:00+07:00Z', '2026-12-19T10:00:00,5Z', '2026-12-19T10:00+07:00', '2026-12-19 10:00', '2026-12-19 10:00:00+07:00',
    '2026-03-08T02:30:00', '2026-11-01T01:30:00', '2026-03-08T03:00:00', '1900-01-01T00:00:00', '2100-07-01T12:00:00.999', '0001-01-01T00:00:00Z', '9999-12-31T23:59:59.999Z',
    '2026-12-19T10:00:00.000000001Z', '2026-12-19T10:00:00.9999Z',
  ];
  // the "legacy" forms V8 also parses (RFC 2822, "Dec 19 2026", leading space, 2026-1-5) are left out: the port returns NaN there.
  forms.push('2026-11-01T00:59:59', '2026-11-01T01:00:00', '2026-11-01T01:59:59.999', '2026-11-01T02:00:00', '2026-03-08T01:59:59', '2026-03-08T02:00:00', '2026-03-08T02:59:59', '2026-04-31T10:00:00', '1970-01-01T00:00:00', '1883-11-18T12:00:00');
  for (const s of forms) add('dateParse', { s, tz: CORPUS_TZ }, Date.parse(s));
}

for (const t of ['0', '-0', '1', '-1', '0.1', '0.2', '0.30000000000000004', '1e21', '1e20', '123456789012345680000', '1e-7', '1e-6', '1.5e-7', '-1.5e-7', '0.000001', '5e-324', '1.7976931348623157e308', 'NaN', 'Infinity', '-Infinity', '9007199254740993', '1734567890123.456', '1797674400000', '0.1e-5', '4.35', '100', '1e100', '2e-7', '123.456e10', '0.5', '-1e-7', '1.2345678901234567e-7', '255']) add('jsNumber', [t], String(Number(t)));

// tokenRate: random record streams (requests, user records, replies in several records, junk)
{
  const r = rng(77);
  const t = (ms) => new Date(NOW + ms).toISOString();
  for (let i = 0; i < 400; i++) {
    const recs = []; let ms = 0, id = 0;
    for (let k = 1 + r.int(14); k > 0; k--) {
      ms += r.chance(0.08) ? -r.int(3000) : r.int(r.chance(0.2) ? 90000 : 9000);
      const o = r.chance(0.08) ? { isSidechain: true } : {};
      const kind = r.int(10);
      if (kind < 2) recs.push({ type: 'user', timestamp: t(ms), ...o });
      else if (kind < 4) recs.push({ type: 'api-request', timestamp: t(ms) });
      else if (kind === 4) recs.push(r.pick([null, 5, [], {}, { type: 'user' }, { type: 'user', timestamp: 'x' }, { type: 'attachment', timestamp: t(ms) }, { type: 'assistant', timestamp: t(ms), message: 'x' }, { type: 'assistant', timestamp: t(ms), message: { id: 5 } }]));
      else {
        if (r.chance(0.6)) id++;
        const m = { id: `m${id}`, model: r.chance(0.05) ? '<synthetic>' : 'claude-x', stop_reason: r.chance(0.1) ? null : 'end_turn', usage: r.chance(0.05) ? null : { output_tokens: r.pick([0, 49, 50, 51, 333, 1234, 9999, '500']) } };
        recs.push({ type: 'assistant', timestamp: t(ms), message: m, ...o, ...(r.chance(0.05) ? { isApiErrorMessage: true } : {}) });
      }
    }
    const opts = { main: r.chance(0.7), cut: r.chance(0.3) };
    add('tokenRate', [recs, opts], rateOf(recs, opts));
  }
}

// pushRefused: what git says of pushes and fetches, in any order
{
  const r = rng(79), name = () => r.pick(['main', 'feat/tides', 'x', 'HEAD', 'tides']), to = () => r.pick(['', '', 'origin/', 'feat/']) + name();
  const line = () => r.pick([
    () => ' ! [' + r.pick(['rejected', 'remote rejected', 'remote failure']) + '] ' + name() + ' -> ' + to(), () => 'error: failed to push some refs to \'x\'',
    () => 'hint: ' + r.pick(['Updates were rejected because', "See the 'Note about fast-forwards' in", 'have locally.', "'git pull' before"]),
    () => 'fatal: ' + r.pick(['Could not read from remote repository.', "unable to access 'x'", 'Authentication failed for', 'The current branch x has no upstream branch.', 'The current branch  has no upstream', 'no rebase in progress']),
    () => r.pick(['   ', ' + ', ' * ', '', '\t', ' - ']) + r.pick(['1a2b3c4..5d6e7f8', '1a2b3c4...5d6e7f8', '1a2b3c..5d6e7f8', '[new branch]', '[new tag]', '[deleted]', '[NEW x]']) + r.pick([' ', '      ', '']) + name() + r.pick([' ', '   ', '']) + '-> ' + to() + r.pick(['', ' (forced update)', '\r']),
    () => 'Everything up-to-date', () => 'To git.example:x', () => 'From git.example:x', () => '', () => 'ไทย -> x',
  ])();
  for (let i = 0; i < 3000; i++) { const text = Array.from({ length: 1 + r.int(6) }, line).join(r.pick(['\n', '\n', '\r\n'])); add('pushRefused', [text], pushRefused(text)); }
}

{
  const bits = ['cd ', 'cd', '/srv/app', 'tools', '~/bin', ' && ', '; ', '\n', ' ', ' | ', 'S=/tmp/x', 'export A="b c"', '$S/run.mjs', '"${S}/draw maps.py"', "'./go.sh'", './../x.TS', 'node ', 'bash ', '--loader=a.mjs', '$NO/y.sh', '*.sh', '{a,b}.js', 'C:\\x\\y.ps1', '$HOME/k.rb', "<<'E'\nz.py\nE", 'NODE_ENV=$S', '"open', 'แผนที่.sh', '$(ls a.sh)', 'x.sh'];
  const lines = ['ready', ' 10%\r 20%', 'done\r', '\x1b[32mok\x1b[0m', '', '  indented\tline', '[killed]', '[exited with code 1]', 'token=hunter2hunter2', '/home/anna/x', 'x'.repeat(450), 'S=/tmp/maps-of-the-harbour/1234/drawn-at-night/x y', 'cd ../a-long-name-1/of-a-folder-2/that-is-a-path-3', 'at tools/of-the-harbour-1/draw-the-maps-2/all.mjs:3', 'key AbCdEfGh1234/AbCdEfGh1234/AbCdEfGh1234/AbCdEf', '-----BEGIN PRIVATE KEY-----', 'MIIEabc', 'a\x07b\x08c', '🗺'.repeat(230)];
  const r = rng(80);
  for (let i = 0; i < 400; i++) {
    const cmd = Array.from({ length: 1 + r.int(12) }, () => r.pick(bits)).join(r.pick(['', ' '])), text = Array.from({ length: r.int(r.pick([4, 12, 90])) }, () => r.pick(lines)).join(r.pick(['\n', '\n', '\r\n']));
    add('scriptsIn', [cmd, '/work', '/home/anna'], scriptsIn(cmd, '/work', '/home/anna')); add('outputEnd', [text], outputEnd(text));
  }
}
// progressOf: random ends of output files. jobEvents + the reducer: lists that go on from round to round
{
  const r = rng(78);
  const num = () => r.pick(['0', '1', '3', '12', '40', '45', '99', '100', '250', '1,200', '12,34', '1000', '7.5', '45.25', '100.0', '1234567890']);
  const sep = () => r.pick(['/', ' / ', ' of ', ' out of ', '/ ', '-', ', ']);
  const word = () => r.pick(['step', 'Epoch', 'tests', 'test', 'files', 'Building', 'progress:', 'Downloading', 'objects:', 'done', 'complete', 'part', 'note', 'passed', 'failed', 'ok', 'Compiling', 'maps', 'ก', '#7']);
  const bar = () => R(r.pick(['=', '#', '█', '░', '━', '.', '-', '>', '▏']), 1 + r.int(9));
  const bit = () => r.pick([
    () => num() + sep() + num(), () => num() + '%', () => num() + ' %', word, bar, () => '[' + bar() + ']', () => '|' + bar() + '|', () => '[' + num() + sep() + num() + ']',
    () => '(' + num() + '/' + num() + ')', () => '[ ' + num() + '%]', () => num() + '% (' + num() + '/' + num() + ')', () => num() + '/' + num() + ' [00:0' + r.int(9) + '<00:09, 3it/s]', () => '[web ' + num() + '/' + num() + ']',
    () => word() + ' ' + num() + sep() + num(), () => word() + ': ' + num() + '%', () => '\x1b[32m', () => '\x1b]0;x\x07', () => ':', () => '#', () => '-> ' + num() + '%', () => R('x', r.pick([5, 380, 420])),
  ])();
  for (let i = 0; i < 4000; i++) {
    let text = '';
    for (let k = 1 + r.int(4); k > 0; k--) {
      const line = Array.from({ length: 1 + r.int(5) }, bit);
      text += line.join(r.pick([' ', ' ', '', '  '])) + r.pick(['\n', '\n', '\r', '\r\n', '\x08\x08', '\n\n', R('.\n', r.pick([1, 19, 20]))]);
    }
    if (r.chance(0.5)) text = text.trimEnd();
    add('progressOf', [text], progressOf(text));
    add('lastLine', [text], lastLine(text));
  }
  // the last line: what stands in front of it, what is masked in it, and lines that say nothing
  const stamp = () => r.pick(['2026-12-27T13:35:11.123Z ', '2026-12-27 13:35:11,5 - ', '[2026/12/27 13:35] ', '(2026-12-27 13:35:11 +07:00) | ', '[13:35:11] ', '[1:35:11 PM]: ', '1:35:11 PM ', '13:35:11 ', '2026-12-27 ', '00:12:30 ', '', '', '']);
  const piece = () => r.pick(['ready', 'ไทย', 'port 3000', '/home/anna/app/x.ts:12', 'C:\\Users\\Bob\\x', '/Users/eve', '/srv/x', 'token=hunter2hunter2', 'API_KEY: abc123', 'https://u:p@h.example/x', 'v=abcDEF123ghiJKL456mnoPQR789', '⠋', '=====', '…', '✓', '٣', 'Ⅳ', '\x1b[1m', '\x1b(B', '\x1b[>4;2m', '\x1b]0;x\x1b\\', '\x1b', '\x07', '\t', '\u00a0', '"', R('y', 130), R('z ', 90)]);
  for (let i = 0; i < 3000; i++) {
    let text = r.pick(['', '', '-----BEGIN RSA PRIVATE KEY-----\nMIIEabc\n']);
    for (let k = r.int(4); k >= 0; k--) text += stamp() + Array.from({ length: r.int(4) }, piece).join(r.pick([' ', ' ', '', ': '])) + r.pick(['\n', '\r', '\r\n', '\x08', '\n\n']);
    if (!r.int(3)) text += r.pick(['\n[exited with code 0]\n', '[exited with code -1]\n', '\n[killed]\n', '[killed]', '[exited with code 1] \n']);
    add('lastLine', [text], lastLine(text));
  }
  for (let i = 0; i < 150; i++) {
    const s = createState(), jobs = [], events = [], M = 60_000;
    let now = NOW;
    const go = (ev) => { const e = sanitizeEvent(ev); events.push(e); applyEvent(s, e); };
    go({ type: r.pick(['prompt', 'session']), ts: now, sid: 's1' }); go({ type: 'agent_start', ts: now, sid: 's1', aid: 'a1', label: 'Check the maps' });
    for (let k = 3 + r.int(9); k > 0; k--) {
      now += r.pick([5000, 5000, 2 * M, 11 * M]);
      for (let j = r.pick([0, 1, 2, 2, 5, r.chance(0.1) ? 70 : 1]); j > 0; j--) jobs.push({ id: 'b' + jobs.length, aid: r.pick(['main', 'main', 'a1', 'gone']), tool: r.pick(['Bash', 'Bash', 'Monitor', 'PowerShell']), label: r.pick(['Draw the maps', 'make', '']), station: r.pick(['flask', 'centrifuge', 'rocket']), at: now - r.int(6) * 1000, endedAt: null, state: 'running' });
      for (const j of jobs) {
        if (j.endedAt !== null) continue;
        if (r.chance(0.4)) { delete j.n; delete j.of; delete j.pct; delete j.last; Object.assign(j, r.pick([{ n: 1 + r.int(8), of: 9 }, { pct: r.int(1000) / 10 }, {}, { last: 'map ' + r.int(99) + ' drawn' }, { last: 'token=hunter2hunter2 ' + R('x ', 80) }, { n: 3, of: 9, pct: 33.3 }]), { said: now - r.int(9000) }); }
        if (r.chance(0.3)) { j.endedAt = Math.max(j.at, now - r.int(5000)); j.state = r.pick(['done', 'done', 'failed', 'stopped']); }
      }
      const ses = s.sessions.s1, known = r.chance(0.1) ? jobs.filter(() => r.chance(0.7)) : jobs, evs = jobEvents(ses, known, now);
      add('jobEvents', { ses, jobs: known, now }, evs);
      for (const ev of evs) { add('sanitizeEvent', { ev, now }, sanitizeEvent(ev)); go(ev); }
      if (r.chance(0.06)) go({ type: r.pick(['session_end', 'stop', 'prompt']), ts: now, sid: 's1' });
      if (!s.sessions.s1) break;
    }
    applySeq('jobs:' + i, events, NOW, 7);
  }
  const bgs = [null, 5, [], {}, { id: '' }, { id: 'a b' }, { id: 5 }, { id: 'b1' }, { id: 'b1', n: 3, of: 2 }, { id: 'b1', n: 0, of: 0 }, { id: 'b1', n: 1.5, of: 3 }, { id: 'b1', n: 2, of: 3, pct: 66.66, said: 5.5, text: 'private' }, { id: 'b1', pct: 101 }, { id: 'b1', pct: '5' }, { id: 'b1', n: 1, of: 2e9, said: -1 }, { id: 'b1', n: 2 }, { id: 'b1', said: NaN }, { id: 'b1', last: '' }, { id: 'b1', last: 5 }, { id: 'b1', last: ' a\n b ' }, { id: 'b1', n: 1, of: 2, last: '-p password=hunter2hunter2 API_KEY=abc ' + R('long ', 40) }];
  for (const bg of bgs) for (const runState of ['running', 'done', 'x', undefined]) { const ev = { type: 'background', ts: 5, sid: 's1', aid: 'main', tool: 'Bash', station: 'flask', label: 'password=hunter2hunter2', runState, bg }; add('sanitizeEvent', { ev, now: NOW }, sanitizeEvent(ev)); }
  applySeq('jobs:alone', [{ type: 'background', ts: 5, sid: 's9', aid: 'main', runState: 'running', bg: { id: 'b1' } }, { type: 'prompt', ts: 6, sid: 's9', aid: 'main' }, { type: 'background', ts: 7, sid: 's9', aid: 'main', runState: 'done', bg: { id: 'b1' } }, { type: 'background', ts: 8, sid: 's9', aid: 'main', runState: 'running' }]);
}
{
  const pm = (m) => JSON.stringify({ type: 'permission-mode', permissionMode: m, sessionId: 's' });
  const text = [pm('plan'), pm('plan'), JSON.stringify({ type: 'user', timestamp: '2026-12-19T10:00:00Z', permissionMode: 'auto', message: { content: 'x' } }), pm('auto'), pm('bypassPermissions'), pm('a b'), JSON.stringify({ type: 'permission-mode' }), pm('auto')].join('\n');
  for (const aid of ['main', 'a1']) add('parseJsonl', { text, sid: 's', aid, now: NOW }, parseJsonl(text, { sid: 's', aid, now: () => NOW }));
}

// ---------------------------------------------------------------------------------------------

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
let total = 0;
for (const [fn, cases] of corpus) {
  fs.writeFileSync(path.join(OUT, `${fn}.json`), JSON.stringify(cases));
  total += cases.length;
}
console.log(`parity corpus: ${total} cases in ${corpus.size} files → ${path.relative(process.cwd(), OUT) || OUT}`);
