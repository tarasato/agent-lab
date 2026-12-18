#!/usr/bin/env node
// L2 parity harness (owner: core): runs the same scenarios against the Node reference server and
// the Rust port on virtual time, and diffs what a browser would see.
//
//   node scripts/parity.mjs            Node vs Rust (rust/target/release/agent-lab, build it first)
//   node scripts/parity.mjs --self     Node vs Node (self-check of the harness)
//   node scripts/parity.mjs --only 2,5 a subset of the scenarios
//   PARITY_DUMP=dir                    also write every recording to dir/<scenario>-<i>-<kind>.json
//   AGENT_LAB_PARITY_PORT=6870 node scripts/parity.mjs --hook-checks
//                                      the hook checks of test/server.test.mjs against an already
//                                      running server on that port (e.g. the Rust one)
//
// Both servers get the same tmp --projects-root, fixture --proc-root / --sys-root and the same
// virtual start ($AGENT_LAB_TEST_EPOCH); time moves only through `advance <ms>` lines on stdin
// (parity/fake-clock.mjs for Node, --test-clock for Rust). Per scenario the harness collects every
// SSE frame (heartbeats dropped), the HTTP results of each step and GET /api/state after each step,
// normalising only `boot`. Frames are compared as an ordered list of (event, parsed data);
// /api/state with record keys sorted, plus an exact key-order check of sessions, agents, spawns
// and tools. The first diff of each scenario is printed; exit 1 on any diff.
// Both servers run each step in lockstep; a step's `fs` change to the shared fixture (journal
// results, new workflow runs, growing transcripts) is applied once, before either server runs it.
// Scenarios 12-13 use a fixture with a main transcript, plain sub-agents and workflow runs
// (journal.jsonl + workflows/<run>.json), in hook mode (backfill / sync / sweep) and in --tail mode.
// Not covered here: the hook client itself (hooks/agent-lab-hook.mjs is shared JS and stamps events
// with the real clock; --hook-checks runs it against one server instead).
// Ports: 6860-6899 only (never 6767). Only the processes started here are stopped.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUST_BIN = path.join(ROOT, 'rust', 'target', 'release', process.platform === 'win32' ? 'agent-lab.exe' : 'agent-lab');
const HOOK = path.join(ROOT, 'hooks', 'agent-lab-hook.mjs');
const PORTS = [6860, 6899];
const SETTLE_MS = Number(process.env.PARITY_SETTLE_MS) || 80; // real time for SSE frames to arrive

// ---------------------------------------------------------------------------------------------
// fixtures

const STAT_A = 'cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 50 0 50 400 0 0 0 0 0 0\ncpu1 50 0 50 400 0 0 0 0 0 0\nbtime 1700000000\n';

/** /proc + /sys fixture (shape of test/sysmon.test.mjs): Claude Code 100 with a hook shell 150 and a Bash shell 200. */
function fakeProc(root) {
  const proc = path.join(root, 'proc'), sys = path.join(root, 'sys');
  fs.mkdirSync(path.join(proc, 'net'), { recursive: true });
  fs.writeFileSync(path.join(proc, 'stat'), STAT_A);
  fs.writeFileSync(path.join(proc, 'meminfo'), 'MemTotal: 1000 kB\nMemAvailable: 400 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n');
  fs.writeFileSync(path.join(proc, 'loadavg'), '1.00 0.50 0.25 1/100 9\n');
  fs.writeFileSync(path.join(proc, 'uptime'), '1000.00 0.50\n');
  fs.writeFileSync(path.join(proc, 'net', 'dev'), 'h\nh\neth0: 100 0 0 0 0 0 0 0 200 0 0 0 0 0 0 0\n');
  fs.writeFileSync(path.join(proc, 'diskstats'), '8 0 sda 0 0 10 0 0 0 20 0 0 0 0\n');
  const procs = [
    { pid: 100, ppid: 1, comm: 'claude', start: 10 },
    { pid: 150, ppid: 100, comm: 'sh', start: 9000 },
    { pid: 200, ppid: 100, comm: 'bash', cmdline: 'bash\0-c\0npm test', start: 10000 },
    { pid: 201, ppid: 200, comm: 'npm test', start: 10001 },
    { pid: 500, ppid: 1, comm: 'chromium', start: 50 },
  ];
  for (const p of procs) {
    fs.mkdirSync(path.join(proc, String(p.pid)), { recursive: true });
    fs.writeFileSync(path.join(proc, String(p.pid), 'stat'), `${p.pid} (${p.comm}) S ${p.ppid} 1 1 0 -1 0 0 0 0 0 7 3 0 0 20 0 1 0 ${p.start} 0 0`);
    fs.writeFileSync(path.join(proc, String(p.pid), 'cmdline'), p.cmdline || p.comm);
  }
  fs.mkdirSync(path.join(sys, 'class', 'drm', 'card0', 'device'), { recursive: true });
  fs.writeFileSync(path.join(sys, 'class', 'drm', 'card0', 'device', 'gpu_busy_percent'), '42\n');
  return { proc, sys };
}

const L = (o) => JSON.stringify(o);
const SID_T = '7f6e5d4c-aaaa-4bbb-8ccc-000011112222';

/** A project with one recent transcript (+ a running plain sub-agent) for backfill / hookUsage / sync. */
function fakeProjects(root, withTranscript) {
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects, { recursive: true });
  if (!withTranscript) return { projects, transcript: null };
  const proj = path.join(projects, '-home-u-demo');
  const sub = path.join(proj, SID_T, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  const transcript = path.join(proj, `${SID_T}.jsonl`);
  const usage = { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 90, output_tokens: 42 };
  fs.writeFileSync(transcript, [
    L({ type: 'user', cwd: '/home/u/demo-app', message: { role: 'user', content: 'go' } }),
    L({ type: 'assistant', gitBranch: 'feat/x', cwd: '/home/u/demo-app', message: { id: 'm1', model: 'claude-opus-5-5', usage, content: [{ type: 'tool_use', id: 't1', name: 'Agent', input: { description: 'Look around' } }] } }),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(sub, 'agent-abc.meta.json'), L({ description: 'Look around', agentType: 'Explore', toolUseId: 't1', finished: false }));
  fs.writeFileSync(path.join(sub, 'agent-abc.jsonl'), L({ type: 'assistant', message: { id: 'x', usage, content: [{ type: 'tool_use', id: 'g', name: 'Grep', input: { pattern: 'x' } }] } }) + '\n');
  return { projects, transcript };
}

const SID_W = '0a1b2c3d-wwww-4fff-8eee-000000000001';
const iso = (ms) => new Date(ms).toISOString();

/**
 * A session with a main transcript, plain sub-agents (one running, one finished with an end_turn
 * reply) and two workflow runs: wf_r1 (journal: w1 result, w2 / w3 started; w3's transcript ends
 * with a toolEndsTurn record) and wf_r2 (run file says completed). Record times are before `E`.
 */
function wfProjects(root, E) {
  const projects = path.join(root, 'projects');
  const proj = path.join(projects, '-home-u-wf');
  const ses = path.join(proj, SID_W);
  const sub = path.join(ses, 'subagents');
  const r1 = path.join(sub, 'workflows', 'wf_r1'), r2 = path.join(sub, 'workflows', 'wf_r2');
  for (const d of [r1, r2, path.join(ses, 'workflows')]) fs.mkdirSync(d, { recursive: true });
  const usage = (n) => ({ input_tokens: 5, cache_read_input_tokens: 2000 + n, cache_creation_input_tokens: 10, output_tokens: 20 + n });
  const transcript = path.join(proj, `${SID_W}.jsonl`);
  fs.writeFileSync(transcript, [
    L({ type: 'user', timestamp: iso(E - 60000), cwd: '/home/u/wf-app', message: { role: 'user', content: 'run the review workflow' } }),
    L({ type: 'assistant', timestamp: iso(E - 59000), gitBranch: 'feat/wf', cwd: '/home/u/wf-app', message: { id: 'wm1', model: 'claude-opus-5-5', usage: usage(1), content: [{ type: 'thinking', thinking: 'plan' }, { type: 'tool_use', id: 'tA', name: 'Agent', input: { description: 'Scan the repo', subagent_type: 'Explore' } }] } }),
    L({ type: 'assistant', timestamp: iso(E - 58000), cwd: '/home/u/wf-app', message: { id: 'wm2', model: 'claude-opus-5-5', usage: usage(2), content: [{ type: 'tool_use', id: 'tW', name: 'Workflow', input: { description: 'Review pipeline' } }] } }),
  ].join('\n') + '\n');
  const agent = (dir, aid, meta, lines) => {
    fs.writeFileSync(path.join(dir, `agent-${aid}.meta.json`), L(meta));
    fs.writeFileSync(path.join(dir, `agent-${aid}.jsonl`), lines.map(L).join('\n') + '\n');
  };
  const work = (id, t, tool, input) => ({ type: 'assistant', timestamp: iso(t), message: { id, usage: usage(3), content: [{ type: 'tool_use', id: `${id}-tu`, name: tool, input }] } });
  agent(sub, 'p1', { description: 'Scan the repo', agentType: 'Explore', toolUseId: 'tA' }, [work('p1a', E - 57000, 'Grep', { pattern: 'TODO' })]);
  agent(sub, 'p2', { description: 'Old helper', agentType: 'general-purpose', toolUseId: 'tOld' }, [work('p2a', E - 57500, 'Read', { file_path: '/x/a.ts' }), { type: 'assistant', timestamp: iso(E - 57400), message: { id: 'p2b', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } }]);
  const wmeta = (d, phase) => ({ description: d, agentType: 'workflow-subagent', workflowPhase: phase });
  agent(r1, 'w1', wmeta('Review auth', 'Review'), [work('w1a', E - 50000, 'Read', { file_path: '/src/auth.ts' })]);
  agent(r1, 'w2', wmeta('Review billing', 'Review'), [work('w2a', E - 49000, 'Grep', { pattern: 'charge' })]);
  agent(r1, 'w3', wmeta('Review search', 'Review'), [work('w3a', E - 48000, 'Read', { file_path: '/src/q.ts' }), { type: 'user', timestamp: iso(E - 47000), toolEndsTurn: true, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w3a-tu', content: 'ok' }] } }]);
  agent(r1, 'w7', wmeta('Write the report', 'Report phase with a long name over 24'), [work('w7a', E - 46000, 'Edit', { file_path: '/docs/r.md', old_string: 'a', new_string: 'b\nc' })]);
  fs.writeFileSync(path.join(r1, 'journal.jsonl'), ['w1', 'w2', 'w3', 'w7'].map((a) => L({ type: 'started', agentId: a, label: `label ${a}`, phase: 'Review' })).join('\n') + '\n' + L({ type: 'result', agentId: 'w1' }) + '\n');
  agent(r2, 'w4', wmeta('Build docs', 'Build'), [work('w4a', E - 45000, 'Bash', { command: 'npm run build' })]);
  fs.writeFileSync(path.join(r2, 'journal.jsonl'), L({ type: 'started', agentId: 'w4', label: 'Build docs', phase: 'Build' }) + '\n');
  fs.writeFileSync(path.join(ses, 'workflows', 'wf_r2.json'), L({ status: 'completed' }));
  return { projects, transcript, wf: { proj, ses, sub, r1, usage, work, agent, wmeta } };
}

/** Changes to the workflow fixture while a scenario runs (applied once, before both servers step). */
const wfFs = {
  w2Result: (c) => fs.appendFileSync(path.join(c.wf.r1, 'journal.jsonl'), L({ type: 'result', agentId: 'w2' }) + '\n'),
  p1Ends: (c) => fs.appendFileSync(path.join(c.wf.sub, 'agent-p1.jsonl'), L({ type: 'assistant', timestamp: iso(c.epoch + 1000), message: { id: 'p1z', stop_reason: 'end_turn', content: [{ type: 'text', text: 'found it' }] } }) + '\n'),
  newRun: (c) => {
    const r3 = path.join(c.wf.sub, 'workflows', 'wf_r3');
    fs.mkdirSync(r3, { recursive: true });
    c.wf.agent(r3, 'w5', c.wf.wmeta('Fix lint', 'Fix'), [c.wf.work('w5a', c.epoch + 2000, 'Edit', { file_path: '/src/l.ts', old_string: 'x', new_string: 'y' })]);
    c.wf.agent(r3, 'w6', c.wf.wmeta('Fix types', 'Fix'), [c.wf.work('w6a', c.epoch + 2100, 'Bash', { command: 'npx tsc --noEmit' })]);
    fs.writeFileSync(path.join(r3, 'journal.jsonl'), ['w5', 'w6'].map((a) => L({ type: 'started', agentId: a, label: a, phase: 'Fix' })).join('\n') + '\n');
  },
  w5Works: (c) => fs.appendFileSync(path.join(c.wf.sub, 'workflows', 'wf_r3', 'agent-w5.jsonl'), [
    L({ type: 'user', timestamp: iso(c.epoch + 3000), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w5a-tu', content: 'ok' }] } }),
    L(c.wf.work('w5b', c.epoch + 3100, 'Grep', { pattern: 'any' })),
  ].join('\n') + '\n'),
  mainWorks: (c) => fs.appendFileSync(c.transcript, [
    L({ type: 'user', timestamp: iso(c.epoch + 4000), cwd: '/home/u/wf-app', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tW', content: 'started' }] } }),
    L({ type: 'assistant', timestamp: iso(c.epoch + 4100), gitBranch: 'feat/wf', cwd: '/home/u/wf-app', message: { id: 'wm3', model: 'claude-opus-5-5', usage: c.wf.usage(9), content: [{ type: 'tool_use', id: 'tB', name: 'Bash', input: { command: 'git push --token=secret123 origin' } }] } }),
    L({ type: 'system', timestamp: iso(c.epoch + 4200), subtype: 'compact_boundary' }),
  ].join('\n') + '\n'),
  r3Done: (c) => fs.writeFileSync(path.join(c.wf.ses, 'workflows', 'wf_r3.json'), L({ status: 'Completed' })),
};

// ---------------------------------------------------------------------------------------------
// processes

async function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

const usedPorts = new Set();
async function freePort() {
  for (let p = PORTS[0]; p <= PORTS[1]; p++) {
    if (usedPorts.has(p)) continue;
    if (await portFree(p)) { usedPorts.add(p); return p; }
  }
  throw new Error('no free port in 6860-6899');
}

const children = new Set();
function killAll() {
  for (const c of children) { try { c.kill('SIGTERM'); } catch { /* gone */ } }
}
process.on('exit', killAll);
process.on('SIGINT', () => { killAll(); process.exit(130); });

/** Start one server; resolves once it answers GET /api/state. */
async function startServer(kind, { port, projects, proc, sys, epoch, extra = [] }) {
  const common = ['--port', String(port), '--projects-root', projects, '--proc-root', proc, '--sys-root', sys, ...extra];
  const env = { ...process.env, AGENT_LAB_TEST_EPOCH: String(epoch), AGENT_LAB_PORT: '' };
  const child = kind === 'rust'
    ? spawn(RUST_BIN, ['--test-clock', '--root', ROOT, ...common], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    : spawn(process.execPath, ['--import', path.join(ROOT, 'parity', 'fake-clock.mjs'), path.join(ROOT, 'parity', 'node-server.mjs'), ...common], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  children.add(child);
  const srv = { kind, port, child, out: '', err: '', waiters: [], exited: null };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    srv.out += d;
    let i;
    while ((i = srv.out.indexOf('\n')) >= 0) {
      const line = srv.out.slice(0, i);
      srv.out = srv.out.slice(i + 1);
      const m = /^clock (\S+)$/.exec(line);
      if (m && srv.waiters.length) srv.waiters.shift()(Number(m[1]));
    }
  });
  child.stderr.on('data', (d) => { srv.err += d; });
  child.on('exit', (c, sig) => { srv.exited = sig || c; children.delete(child); for (const w of srv.waiters.splice(0)) w(NaN); });
  const t0 = Date.now();
  for (;;) {
    if (srv.exited !== null) throw new Error(`${kind} server exited (${srv.exited}): ${srv.err.trim().slice(0, 500)}`);
    try { const r = await request(port, { path: '/api/state' }); if (r.status === 200) break; } catch { /* not yet */ }
    if (Date.now() - t0 > 15000) throw new Error(`${kind} server did not come up on ${port}: ${srv.err.trim().slice(0, 500)}`);
    await sleep(50);
  }
  return srv;
}

function advance(srv, ms) {
  return new Promise((resolve) => {
    srv.waiters.push(resolve);
    srv.child.stdin.write(`advance ${ms}\n`);
  });
}

async function stopServer(srv) {
  if (srv.exited !== null) return;
  const done = new Promise((r) => srv.child.once('exit', r));
  srv.child.kill('SIGTERM');
  const t = setTimeout(() => { try { srv.child.kill('SIGKILL'); } catch { /* gone */ } }, 3000);
  await done;
  clearTimeout(t);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------
// HTTP / SSE

/** One request with full control (Host, raw path, body). A closed socket is a result, not an error. */
function request(port, { method = 'GET', path: p = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Connection: 'close', ...headers }, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', () => resolve({ closed: true }));
    });
    req.on('error', (e) => (e.code === 'ECONNREFUSED' ? reject(e) : resolve({ closed: true })));
    if (body !== null) req.write(body);
    req.end();
  });
}

/** What a step records about a response: status, the headers a browser relies on, body text or hash. */
function summarizeResponse(r) {
  if (r.closed) return { closed: true };
  const ct = r.headers['content-type'] || null;
  const text = /json|text|javascript/.test(ct || '') || !ct;
  return {
    status: r.status,
    contentType: ct,
    cacheControl: r.headers['cache-control'] || null,
    body: text && r.body.length < 2048 ? r.body.toString('utf8') : `sha1:${crypto.createHash('sha1').update(r.body).digest('hex')} (${r.body.length} B)`,
  };
}

function openStream(port, frames, tag) {
  const req = http.request({ host: '127.0.0.1', port, path: '/stream', headers: { Host: `localhost:${port}`, Connection: 'keep-alive', Accept: 'text/event-stream' }, agent: false });
  let buf = '';
  const st = { req, headers: null, ended: false };
  req.on('response', (res) => {
    st.headers = { status: res.statusCode, contentType: res.headers['content-type'], cacheControl: res.headers['cache-control'], connection: res.headers.connection, accel: res.headers['x-accel-buffering'] };
    res.setEncoding('utf8');
    res.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        let event = 'message', data = null;
        const lines = block.split('\n');
        if (lines.every((l) => l.startsWith(':'))) continue; // `: hb`
        if (lines.every((l) => l.startsWith('retry:'))) { frames.push({ step: tag.step, event: 'retry', data: lines[0].slice(6).trim() }); continue; }
        for (const l of lines) {
          if (l.startsWith('event: ')) event = l.slice(7);
          else if (l.startsWith('data: ')) data = l.slice(6);
        }
        let parsed;
        try { parsed = JSON.parse(data); } catch { parsed = { unparsable: data }; }
        frames.push({ step: tag.step, event, data: parsed });
      }
    });
    res.on('end', () => { st.ended = true; });
  });
  req.on('error', () => { st.ended = true; });
  req.end();
  return st;
}

// ---------------------------------------------------------------------------------------------
// normalising and diffing

function normBoot(x) {
  if (x && typeof x === 'object' && typeof x.boot === 'string') {
    if (!/^[0-9a-f]{12}$/.test(x.boot)) return { ...x, boot: `<bad boot ${x.boot}>` };
    return { ...x, boot: '<boot>' };
  }
  return x;
}

function sortKeys(x) {
  if (Array.isArray(x)) return x.map(sortKeys);
  if (x && typeof x === 'object') {
    const o = {};
    for (const k of Object.keys(x).sort()) o[k] = sortKeys(x[k]);
    return o;
  }
  return x;
}

/** Exact Object.keys order of the user-keyed records (sessions, agents, spawns, tools) and of each record. */
function keyOrders(hello) {
  const st = hello && hello.state;
  if (!st || !st.sessions) return null;
  const out = { sessions: Object.keys(st.sessions) };
  for (const [sid, s] of Object.entries(st.sessions)) {
    out[`session ${sid} fields`] = Object.keys(s);
    out[`session ${sid} agents`] = Object.keys(s.agents || {});
    out[`session ${sid} spawns`] = Object.keys(s.spawns || {});
    for (const [aid, a] of Object.entries(s.agents || {})) {
      out[`agent ${sid}/${aid} fields`] = Object.keys(a);
      out[`agent ${sid}/${aid} tools`] = Object.keys(a.tools || {});
    }
  }
  out.feedFields = (st.feed || []).map((f) => Object.keys(f).join(','));
  out.hello = Object.keys(hello);
  return out;
}

/** First difference between two JSON-able values: a path and both sides, or null. */
function firstDiff(a, b, p = '$') {
  if (a === b) return null;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object' || Array.isArray(a) !== Array.isArray(b)) {
    if (Number.isNaN(a) && Number.isNaN(b)) return null;
    return { path: p, node: a, rust: b };
  }
  if (Array.isArray(a)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (i >= a.length || i >= b.length) return { path: `${p}[${i}]`, node: i < a.length ? a[i] : '<missing>', rust: i < b.length ? b[i] : '<missing>' };
      const d = firstDiff(a[i], b[i], `${p}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  const ka = Object.keys(a), kb = Object.keys(b);
  for (const k of [...new Set([...ka, ...kb])]) {
    if (!(k in a) || !(k in b)) return { path: `${p}.${k}`, node: k in a ? a[k] : '<missing>', rust: k in b ? b[k] : '<missing>' };
    const d = firstDiff(a[k], b[k], `${p}.${k}`);
    if (d) return d;
  }
  return null;
}

function compare(A, B) {
  // steps: HTTP results + /api/state (sorted keys) + key orders
  for (let i = 0; i < Math.max(A.steps.length, B.steps.length); i++) {
    const sa = A.steps[i], sb = B.steps[i];
    if (!sa || !sb) return { where: `step ${i}`, path: '$', node: sa ? sa.name : '<missing>', rust: sb ? sb.name : '<missing>' };
    let d = firstDiff(sa.results, sb.results);
    if (d) return { where: `step ${i} (${sa.name}) HTTP`, ...d };
    d = firstDiff(sortKeys(sa.state), sortKeys(sb.state));
    if (d) return { where: `step ${i} (${sa.name}) /api/state`, ...d };
    d = firstDiff(keyOrders(sa.state), keyOrders(sb.state));
    if (d) return { where: `step ${i} (${sa.name}) /api/state key order`, ...d };
  }
  const fa = A.frames.map((f) => [f.event, sortKeys(f.data)]), fb = B.frames.map((f) => [f.event, sortKeys(f.data)]);
  const d = firstDiff(fa, fb);
  if (d) {
    const m = /^\$\[(\d+)\]/.exec(d.path);
    const fr = m ? (A.frames[Number(m[1])] || B.frames[Number(m[1])]) : null;
    return { where: `SSE frames${fr ? ` (frame ${m[1]}, step ${fr.step}, ${fr.event})` : ''}`, ...d };
  }
  for (let i = 0; i < Math.min(A.frames.length, B.frames.length); i++) {
    if (A.frames[i].event === 'snapshot') {
      const k = firstDiff(keyOrders(A.frames[i].data), keyOrders(B.frames[i].data));
      if (k) return { where: `SSE snapshot frame ${i} key order`, ...k };
    }
  }
  const h = firstDiff(A.streamHeaders, B.streamHeaders);
  if (h) return { where: 'GET /stream headers', ...h };
  return null;
}

// ---------------------------------------------------------------------------------------------
// scenarios (one fresh pair of servers each)

const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const hook = (events, extra = {}) => ({ path: '/hook', ...json({ events, ...extra }) });
const ev = (epoch, o) => ({ ts: epoch + (o.dt || 0), sid: 'S1', aid: 'main', ...o, dt: undefined });

const SCENARIOS = [
  {
    id: 1, name: 'boot: snapshot, /api/state, heartbeat and sys frames over time',
    steps: (E) => [
      { name: 'idle 1 s', advance: 1000 },
      { name: 'idle 15 s (heartbeat + sweep + sync)', advance: 15000 },
      { name: 'GET /api/state again', http: [{ path: '/api/state' }] },
    ],
  },
  {
    id: 2, name: 'hook posts: one head through a turn (+ ppid → Claude Code pid)',
    steps: (E) => [
      { name: 'session + prompt', http: [hook([ev(E, { type: 'session', cwd: 'demo-app' }), ev(E, { type: 'prompt', source: 'telegram', dt: 100 })], { ppid: 150 })] },
      { name: 'tool_start Read', http: [hook([ev(E, { type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'README.md', dt: 200 })], { ppid: 150 })], advance: 1000 },
      { name: 'tool_end + Bash push with a secret', http: [hook([ev(E, { type: 'tool_end', tool: 'Read', station: 'microscope', ok: true, dt: 1200 }), ev(E, { type: 'tool_start', tool: 'Bash', station: 'rocket', summary: 'git push --token=abcdef123456', dt: 1300, lines: { add: 3.6, del: -1 } })])], advance: 1000 },
      { name: 'wait + failed end + stop', http: [hook([ev(E, { type: 'wait', tool: 'Bash', summary: 'Permission: Bash', dt: 2000 }), ev(E, { type: 'tool_end', tool: 'Bash', station: 'rocket', ok: false, dt: 2100 }), ev(E, { type: 'stop', dt: 2200 })])], advance: 2000 },
      { name: 'usage tokens + compact + session_end', http: [hook([ev(E, { type: 'usage', tokens: { ctx: 1234.6, out: 7, outDelta: 3 }, model: 'claude-opus-5-5', branch: 'main', dt: 3000 }), ev(E, { type: 'compact', summary: 'auto', dt: 3100 }), ev(E, { type: 'session_end', dt: 3200 })])] },
    ],
  },
  {
    id: 3, name: 'sub-agents: spawn labels, talk, handback, stop',
    steps: (E) => [
      { name: 'Agent calls', http: [hook([ev(E, { type: 'tool_start', tool: 'Agent', station: 'summon', summary: 'Map the API', spawnLabel: 'Map the API', spawnType: 'Explore', toolUseId: 'tu1' }), ev(E, { type: 'tool_start', tool: 'Agent', station: 'summon', summary: 'Write tests', spawnLabel: 'Write tests', toolUseId: 'tu2', dt: 10 })])] },
      { name: 'agents start (by parentToolUseId and by queue)', http: [hook([ev(E, { aid: 'a2', type: 'agent_start', parentToolUseId: 'tu2', dt: 20 }), ev(E, { aid: 'a1', type: 'agent_start', agentType: 'Explore', dt: 30 }), ev(E, { aid: '7', type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'x.ts', dt: 40 })])], advance: 500 },
      { name: 'talk', http: [hook([ev(E, { type: 'tool_start', tool: 'SendMessage', station: 'talk', talkTo: 'Write tests', talkKind: 'task', dt: 600 }), ev(E, { aid: 'a2', type: 'tool_start', tool: 'SubagentHandback', station: 'talk', talkTo: 'main', talkKind: 'report', dt: 700 })])] },
      { name: 'agent stop + late event', http: [hook([ev(E, { aid: 'a1', type: 'agent_stop', dt: 800 }), ev(E, { aid: 'a1', type: 'tool_start', tool: 'Read', dt: 900 })])], advance: 10000 },
    ],
  },
  {
    id: 4, name: 'status line posts',
    steps: () => [
      { name: 'full statusline JSON', http: [{ path: '/statusline', ...json({ session_id: 'sess-1', cwd: '/home/u/work/secret-client/app', model: { display_name: 'Opus 5.5' }, effort: { level: 'high' }, context_window: { used_percentage: 37.4, total_input_tokens: 70000, total_output_tokens: 4800, context_window_size: 200000 }, rate_limits: { five_hour: { used_percentage: 42, resets_at: 2000000000 } }, cost: { total_cost_usd: 1.234, total_duration_ms: 3900000, total_lines_added: 120, total_lines_removed: 30 } }) }] },
      { name: 'no session id / not an object / bad JSON', http: [{ path: '/statusline', ...json({ session_id: 5 }) }, { path: '/statusline', ...json([1, 2]) }, { path: '/statusline', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{nope' }], advance: 1000 },
    ],
  },
  {
    id: 5, name: 'hook rejections and limits',
    steps: (E) => [
      { name: 'bad Host', http: [{ path: '/api/state', headers: { Host: 'evil.example:6767' } }, { path: '/hook', ...json({ events: [] }), headers: { 'Content-Type': 'application/json', Host: 'LOCALHOST:1' } }, { path: '/', headers: { Host: '[::1]:80' } }] },
      { name: 'Origin / content-type / method', http: [
        { path: '/hook', method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: '{}' },
        { path: '/hook', method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' },
        { path: '/hook', method: 'POST', headers: { 'Content-Type': 'TEXT/X-APPLICATION/JSON; charset=utf-8' }, body: JSON.stringify({ events: [ev(E, { type: 'stop' })] }) },
        { path: '/hook', method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' },
        { path: '/api/state', method: 'HEAD' },
        { path: '/other', ...json({}) },
      ] },
      { name: 'bad JSON / no events / junk events / more than 20', http: [
        { path: '/hook', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"events": [' },
        { path: '/hook', ...json({ events: 'x' }) },
        hook([null, 5, { type: 'bogus' }, ev(E, { type: 'think' }), { type: 'session', sid: 'x'.repeat(100), ts: 'soon' }]),
        hook(Array.from({ length: 25 }, (_, i) => ev(E, { sid: 'many', type: 'tool_start', tool: 'Read', summary: `f${i}`, dt: i }))),
      ] },
      { name: 'body over 64 KiB (UTF-16 units) closes the socket', http: [
        hook([ev(E, { type: 'prompt', summary: 'x'.repeat(66000) })]),
        hook([ev(E, { sid: 'fits', type: 'prompt', summary: 'y'.repeat(65000) })]),
      ] },
    ],
  },
  {
    id: 6, name: 'static files and the SHARED lib whitelist',
    steps: () => [
      { name: 'pages', http: ['/', '/index.html', '/style.css', '/app.js?v=1', '/i18n.js', '/btop.js', '/lib/state.mjs', '/lib/sysparse.mjs', '/lib/sysmon.mjs', '/lib/demo.mjs', '/server.mjs', '/missing.png', '/%2e%2e/server.mjs', '/a/../index.html', '/../../etc/passwd', '//index.html', '/index.html/', '/lib/', '/lib'].map((p) => ({ path: p })) },
    ],
  },
  {
    id: 7, name: 'more than 12 sessions: the 12 most recent stay',
    steps: (E) => [
      { name: '14 sessions', http: [hook(Array.from({ length: 14 }, (_, i) => ev(E, { sid: `s${(i * 5) % 14}`, type: 'session', dt: 1000 - i * 10 })))] },
      { name: 'an old session comes back', http: [hook([ev(E, { sid: 's13', type: 'prompt', dt: 5000 })])], advance: 1000 },
    ],
  },
  {
    id: 8, name: 'sweep: idle researchers are stopped (agent idle 60 s)', serverArgs: ['--agent-idle-ms', '60000'],
    steps: (E) => [
      { name: 'researcher at work', http: [hook([ev(E, { aid: 'r1', type: 'tool_start', tool: 'Read', station: 'microscope' }), ev(E, { aid: 'r2', type: 'agent_start', dt: 30000 })])] },
      { name: '+55 s', advance: 55000 },
      { name: '+20 s (r1 idle > 60 s)', advance: 20000 },
      { name: '+40 s (r2 idle > 60 s)', advance: 40000 },
    ],
  },
  {
    id: 9, name: 'demo mode (default scenario) across the loop', serverArgs: ['--demo'],
    steps: () => [
      ...Array.from({ length: 14 }, (_, i) => ({ name: `+5 s (${(i + 1) * 5} s)`, advance: 5000 })),
    ],
  },
  {
    id: 10, name: 'transcripts: backfill, hookUsage throttle, sync of on-disk sub-agents', transcript: true,
    steps: (E, ctx) => [
      { name: 'after boot (backfill)', advance: 100 },
      { name: 'hook with transcriptPath', http: [hook([ev(E, { sid: SID_T, type: 'tool_start', tool: 'Read', summary: 'a', dt: 200 })], { transcriptPath: ctx.transcript })] },
      { name: 'again within 4 s (throttled)', http: [hook([ev(E, { sid: SID_T, type: 'tool_end', tool: 'Read', ok: true, dt: 300 })], { transcriptPath: ctx.transcript })], advance: 4000 },
      { name: 'after 4 s', http: [hook([ev(E, { sid: SID_T, type: 'stop', dt: 4500 })], { transcriptPath: ctx.transcript })], advance: 5000 },
      { name: 'outside projects root is ignored', http: [hook([ev(E, { sid: 'outside', type: 'stop', dt: 9000 })], { transcriptPath: '/etc/passwd.jsonl' })], advance: 10000 },
    ],
  },
  {
    id: 11, name: 'workflow agents by hook: phase / batch, spawn queue, talk, stop',
    steps: (E) => [
      { name: 'Workflow + agents start with phase / batch', http: [hook([
        ev(E, { type: 'tool_start', tool: 'Workflow', station: 'summon', summary: 'Review pipeline', toolUseId: 'twf' }),
        ...['wa', 'wb', 'wc'].map((a, i) => ev(E, { aid: a, type: 'agent_start', label: `Review ${a}`, agentType: 'workflow-subagent', phase: 'Review', batch: 'wf_run1', dt: 10 + i })),
        ev(E, { aid: 'wd', type: 'agent_start', label: 'Report', phase: 'Report', batch: 'wf_run1', dt: 20 }),
      ])] },
      { name: 'workflow agents work', http: [hook([
        ev(E, { aid: 'wa', type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'auth.ts', dt: 100 }),
        ev(E, { aid: 'wb', type: 'tool_start', tool: 'Bash', station: 'rocket', summary: 'npm test', dt: 110, phase: 'Other', batch: 'wf_other' }),
        ev(E, { aid: 'wc', type: 'tool_start', tool: 'Edit', station: 'bench', summary: 'q.ts', lines: { add: 4, del: 2 }, dt: 120 }),
        ev(E, { aid: 'we', type: 'tool_start', tool: 'Grep', station: 'microscope', summary: 'x', phase: 'Late', batch: 'wf_run1', dt: 130 }),
      ])], advance: 3000 },
      { name: 'handback + stops', http: [hook([
        ev(E, { aid: 'wa', type: 'tool_start', tool: 'StructuredOutput', station: 'talk', talkTo: 'main', talkKind: 'report', dt: 3100 }),
        ev(E, { aid: 'wa', type: 'agent_stop', dt: 3200 }),
        ev(E, { aid: 'wb', type: 'tool_end', tool: 'Bash', station: 'rocket', ok: false, dt: 3300 }),
        ev(E, { aid: 'wb', type: 'agent_stop', dt: 3400 }),
        ev(E, { type: 'tool_end', tool: 'Workflow', station: 'summon', ok: true, toolUseId: 'twf', dt: 3500 }),
      ])], advance: 12000 },
    ],
  },
  {
    id: 12, name: 'workflow journals in hook mode: backfill, sync starts / stops, run end', fixture: wfProjects,
    steps: (E, ctx) => [
      { name: 'after boot (backfill + sync)', advance: 100 },
      { name: 'sync tick', advance: 5000 },
      { name: 'journal: w2 result', fs: wfFs.w2Result, advance: 5000 },
      { name: 'p1 transcript ends (sweep)', fs: wfFs.p1Ends, advance: 10000 },
      { name: 'new run wf_r3 (sync starts w5, w6)', fs: wfFs.newRun, advance: 5000 },
      { name: 'hook from w5 with transcriptPath', http: [hook([ev(E, { sid: SID_W, aid: 'w5', type: 'tool_start', tool: 'Grep', summary: 'any', phase: 'Fix', batch: 'wf_r3', dt: 16000 })], { transcriptPath: ctx.transcript })], fs: wfFs.w5Works, advance: 5000 },
      { name: 'run wf_r3 ends', fs: wfFs.r3Done, advance: 10000 },
    ],
  },
  {
    id: 13, name: 'tail mode: main + plain + workflow transcripts, journals, run end', fixture: wfProjects, serverArgs: ['--tail', '-home-u-wf'],
    steps: () => [
      { name: 'backlog', advance: 100 },
      { name: 'polls', advance: 2000 },
      { name: 'main transcript grows', fs: wfFs.mainWorks, advance: 2000 },
      { name: 'journal: w2 result', fs: wfFs.w2Result, advance: 2000 },
      { name: 'p1 ends', fs: wfFs.p1Ends, advance: 2000 },
      { name: 'new run wf_r3', fs: wfFs.newRun, advance: 2000 },
      { name: 'w5 works', fs: wfFs.w5Works, advance: 2000 },
      { name: 'run wf_r3 ends', fs: wfFs.r3Done, advance: 5000 },
      { name: 'quiet', advance: 15000 },
    ],
  },
  {
    id: 14, name: 'demo mode (swarm scenario) across the loop', serverArgs: ['--demo=swarm'],
    steps: () => Array.from({ length: 26 }, (_, i) => ({ name: `+5 s (${(i + 1) * 5} s)`, advance: 5000 })),
  },
  {
    id: 15, name: '60 agents in 3 sessions (workflow batches), work and sweep', serverArgs: ['--agent-idle-ms', '30000'],
    steps: (E) => {
      const many = (k, f) => Array.from({ length: k }, (_, i) => f(i));
      const chunks = (evs) => { const out = []; for (let i = 0; i < evs.length; i += 20) out.push(hook(evs.slice(i, i + 20))); return out; };
      const sid = (i) => `big${i % 3}`;
      return [
        { name: 'spawns', http: chunks(many(60, (i) => ev(E, { sid: sid(i), type: 'tool_start', tool: 'Agent', station: 'summon', summary: `Task ${i}`, spawnLabel: `Task ${i}`, toolUseId: `tu${i}`, dt: i }))) },
        { name: '60 agent_start', http: chunks(many(60, (i) => ev(E, { sid: sid(i), aid: `x${i}`, type: 'agent_start', parentToolUseId: `tu${i}`, phase: i % 2 ? 'Odd' : '', batch: i % 2 ? `wf_${i % 4}` : '', dt: 100 + i }))), advance: 1000 },
        { name: 'all work', http: chunks(many(60, (i) => ev(E, { sid: sid(i), aid: `x${i}`, type: 'tool_start', tool: ['Read', 'Bash', 'Edit', 'Grep'][i % 4], station: ['microscope', 'rocket', 'bench', 'microscope'][i % 4], summary: `f${i}`, dt: 1200 + i }))), advance: 5000 },
        { name: 'half stop', http: chunks(many(30, (i) => ev(E, { sid: sid(i), aid: `x${i * 2}`, type: 'agent_stop', dt: 6500 + i }))), advance: 20000 },
        { name: 'sweep the rest', advance: 30000 },
      ];
    },
  },
];

/** Run a scenario on all servers in lockstep: a step's fixture change (`fs`) happens once, before any server runs it. */
async function runAll(servers, scenario, ctx) {
  const recs = servers.map((srv) => {
    const tag = { step: -1 };
    const frames = [];
    return { srv, tag, frames, stream: openStream(srv.port, frames, tag), steps: [], streamHeaders: null };
  });
  await sleep(SETTLE_MS);
  for (const [i, step] of scenario.steps(ctx.epoch, ctx).entries()) {
    if (step.fs) step.fs(ctx);
    await Promise.all(recs.map(async (rec) => {
      const { srv } = rec;
      const host = { Host: `localhost:${srv.port}` };
      rec.tag.step = i;
      const results = [];
      for (const h of step.http || []) {
        const r = await request(srv.port, { ...h, headers: { ...host, ...(h.headers || {}) } });
        results.push({ req: `${h.method || 'GET'} ${h.path}`, ...summarizeResponse(r) });
        if (h.path === '/api/state' && !r.closed && r.status === 200) results[results.length - 1].body = '<state>';
      }
      if (step.advance) {
        const t = await advance(srv, step.advance);
        if (!Number.isFinite(t)) throw new Error(`${srv.kind} server died during the step "${step.name}": ${srv.err.trim().slice(0, 300)}`);
      }
      await sleep(SETTLE_MS);
      const st = await request(srv.port, { path: '/api/state', headers: host });
      let state = null;
      try { state = normBoot(JSON.parse(st.body.toString('utf8'))); } catch { state = { unparsable: String(st.body || '') }; }
      rec.steps.push({ name: step.name, results, state });
    }));
  }
  await sleep(SETTLE_MS);
  return recs.map((rec) => {
    rec.streamHeaders = rec.stream.headers;
    rec.stream.req.destroy();
    for (const f of rec.frames) if (f.event === 'snapshot') f.data = normBoot(f.data);
    return { frames: rec.frames, steps: rec.steps, streamHeaders: rec.streamHeaders };
  });
}

async function runScenario(scenario, kinds) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `agentlab-parity-${scenario.id}-`));
  try {
    const { proc, sys } = fakeProc(dir);
    // virtual start: whole seconds, after the fixture files are written (backfill window is relative)
    const epoch = Math.ceil(Date.now() / 1000) * 1000 + 2000;
    const { projects, transcript, ...more } = scenario.fixture ? scenario.fixture(dir, epoch) : fakeProjects(dir, !!scenario.transcript);
    const ctx = { epoch, transcript, projects, ...more };
    const servers = [];
    try {
      for (const k of kinds) servers.push(await startServer(k, { port: await freePort(), projects, proc, sys, epoch, extra: scenario.serverArgs || [] }));
      ctx.ports = servers.map((s) => s.port);
      const [A, B] = await runAll(servers, scenario, ctx);
      if (process.env.PARITY_DUMP) {
        fs.mkdirSync(process.env.PARITY_DUMP, { recursive: true });
        for (const [i, rec] of [A, B].entries()) fs.writeFileSync(path.join(process.env.PARITY_DUMP, `${scenario.id}-${i}-${kinds[i]}.json`), JSON.stringify(rec, null, 1));
      }
      return { diff: compare(A, B), frames: [A.frames.length, B.frames.length], steps: A.steps.length };
    } finally {
      await Promise.all(servers.map(stopServer));
      for (const s of servers) usedPorts.delete(s.port);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const show = (x) => {
  const s = JSON.stringify(x);
  return s === undefined ? 'undefined' : s.length > 400 ? s.slice(0, 400) + '…' : s;
};

// ---------------------------------------------------------------------------------------------
// hook checks of test/server.test.mjs against a running server (AGENT_LAB_PARITY_PORT)

async function hookChecks(port) {
  const fails = [];
  const check = (ok, msg) => { if (!ok) fails.push(msg); else console.log(`  ok  ${msg}`); };
  const res = await new Promise((resolve) => {
    const p = spawn(process.execPath, [HOOK], { env: { ...process.env, AGENT_LAB_PORT: String(port) } });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('exit', (c) => resolve({ c, out }));
    p.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'sx', cwd: '/w/demo', tool_name: 'Bash', tool_input: { command: 'git push origin main --token=abc' } }));
  });
  check(res.c === 0 && res.out === '', 'hook prints nothing and exits 0');
  await sleep(100);
  const st = JSON.parse((await request(port, { path: '/api/state', headers: { Host: `localhost:${port}` } })).body.toString('utf8'));
  const head = st.state.sessions.sx && st.state.sessions.sx.agents.main;
  check(head && head.station === 'rocket', 'head station = rocket');
  check(head && head.summary === 'git push', 'head summary = git push (no token)');
  const r = await request(port, { method: 'POST', path: '/hook', headers: { Host: `localhost:${port}`, 'Content-Type': 'text/plain', Origin: 'http://evil.example' }, body: '{}' });
  check(r.status === 403, 'browser-style post refused (403)');
  check(!JSON.stringify(st).includes('abc'), 'no secret in the state');
  return fails;
}

// ---------------------------------------------------------------------------------------------

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--hook-checks') || (process.env.AGENT_LAB_PARITY_PORT && !args.includes('--self') && !args.includes('--rust'))) {
    const port = Number(process.env.AGENT_LAB_PARITY_PORT);
    if (!port) { console.error('set AGENT_LAB_PARITY_PORT to the port of a running server'); process.exit(2); }
    console.log(`hook checks against 127.0.0.1:${port}`);
    const fails = await hookChecks(port);
    for (const f of fails) console.log(`  FAIL ${f}`);
    process.exit(fails.length ? 1 : 0);
  }
  const self = args.includes('--self');
  const oi = args.indexOf('--only');
  const only = oi >= 0 ? new Set(String(args[oi + 1] || '').split(',').map(Number)) : null;
  if (!self && !fs.existsSync(RUST_BIN)) {
    console.error(`no Rust binary at ${RUST_BIN} (npm run rs:build), or run --self for Node vs Node`);
    process.exit(2);
  }
  const kinds = ['node', self ? 'node' : 'rust'];
  console.log(`parity: ${kinds.join(' vs ')}`);
  let bad = 0;
  for (const sc of SCENARIOS) {
    if (only && !only.has(sc.id)) continue;
    const t0 = Date.now();
    let r;
    try {
      r = await runScenario(sc, kinds);
    } catch (e) {
      bad++;
      console.log(`FAIL ${sc.id}. ${sc.name}\n     ${e.message}`);
      continue;
    }
    const ms = Date.now() - t0;
    if (!r.diff) {
      console.log(`ok   ${sc.id}. ${sc.name}  (${r.steps} steps, ${r.frames[0]} frames, ${ms} ms)`);
    } else {
      bad++;
      const d = r.diff;
      console.log(`DIFF ${sc.id}. ${sc.name}  (${r.frames.join(' / ')} frames)\n     at ${d.where}: ${d.path}\n     ${kinds[0]}: ${show(d.node)}\n     ${kinds[1]}: ${show(d.rust)}`);
    }
  }
  console.log(bad ? `${bad} scenario(s) differ` : 'all scenarios match');
  killAll();
  process.exit(bad ? 1 : 0);
}

main().catch((e) => { console.error(e); killAll(); process.exit(1); });
