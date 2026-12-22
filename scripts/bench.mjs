#!/usr/bin/env node
// Benchmark: the Node server and the Rust port side by side on the real clock (Linux: reads /proc).
//
//   node scripts/bench.mjs                 both workloads, 20 s each
//   node scripts/bench.mjs --secs 30       longer windows
//   node scripts/bench.mjs --only swarm    one workload (swarm | world | agents60 | repos60 | burst60)
//
// Workloads (each server gets its own fresh process and 3 SSE clients, like 3 open tabs):
//   swarm     --demo=swarm, idle otherwise: steady-state RSS and CPU% of the demo loop + sys sampler
//   agents60  hook mode, 60 sub-agents in 3 sessions; a driver posts one tool_start / tool_end per
//             agent round-robin at ~100 posts/s. Event latency = POST /hook sent → its SSE frame
//             received by a client (p50 / p95 / p99 / max), plus RSS / CPU% under that load.
//   world     --demo=world (three sessions, repos, cross-session links), idle otherwise, as swarm
//   repos60   as agents60, every tool_start also carries hook `paths` (repo detection on each post)
//   burst60   as agents60, but 8 posters with no pause: maximum hook throughput and latency under it
// RSS: VmRSS (peak = VmHWM) from /proc/<pid>/status; CPU%: utime+stime delta over the window,
// percent of one core. Ports 6870 (Node) / 6871 (Rust); only the processes started here are stopped.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUST_BIN = path.join(ROOT, 'rust', 'target', 'release', process.platform === 'win32' ? 'agent-lab.exe' : 'agent-lab');
const PORT = { node: 6870, rust: 6871 };
const args = process.argv.slice(2);
const SECS = Number(args[args.indexOf('--secs') + 1]) > 0 && args.includes('--secs') ? Number(args[args.indexOf('--secs') + 1]) : 20;
const ONLY = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const CLK = 100; // USER_HZ on Linux
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (process.platform !== 'linux') { console.error('bench.mjs reads /proc: Linux only'); process.exit(2); }
if (!fs.existsSync(RUST_BIN)) { console.error(`no Rust binary at ${RUST_BIN} (npm run rs:build)`); process.exit(2); }

const children = new Set();
const killAll = () => { for (const c of children) { try { c.kill('SIGTERM'); } catch { /* gone */ } } };
process.on('exit', killAll);
process.on('SIGINT', () => { killAll(); process.exit(130); });

function request(port, { method = 'GET', p = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Host: `localhost:${port}`, ...headers }, agent: keepAlive }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}
const keepAlive = new http.Agent({ keepAlive: true, maxSockets: 8 });

async function start(kind, projects, extra) {
  const common = ['--port', String(PORT[kind]), '--projects-root', projects, '--quiet', ...extra];
  const env = { ...process.env, AGENT_LAB_PORT: '' };
  const child = kind === 'rust'
    ? spawn(RUST_BIN, ['--root', ROOT, '--no-agents', ...common], { env, stdio: ['ignore', 'ignore', 'pipe'] })
    : spawn(process.execPath, [path.join(ROOT, 'server.mjs'), ...common], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  children.add(child);
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  child.on('exit', () => children.delete(child));
  for (let t0 = Date.now(); ;) {
    try { if ((await request(PORT[kind], { p: '/api/state' })).status === 200) break; } catch { /* not yet */ }
    if (Date.now() - t0 > 10000) throw new Error(`${kind} did not start: ${err.slice(0, 300)}`);
    await sleep(50);
  }
  return child;
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode) return;
  const done = new Promise((r) => child.once('exit', r));
  child.kill('SIGTERM');
  const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 3000);
  await done;
  clearTimeout(t);
}

function procSample(pid) {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const ticks = Number(f[11]) + Number(f[12]); // utime + stime
  const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
  const kb = (k) => Number((new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(status) || [])[1] || 0);
  return { t: performance.now(), ticks, rss: kb('VmRSS'), hwm: kb('VmHWM'), threads: kb('Threads') };
}

/** SSE client: calls onFrame(event, data string, receive time) per frame. */
function sse(port, onFrame) {
  const req = http.request({ host: '127.0.0.1', port, path: '/stream', headers: { Host: `localhost:${port}`, Accept: 'text/event-stream' }, agent: false });
  let buf = '';
  req.on('response', (res) => {
    res.setEncoding('utf8');
    res.on('data', (d) => {
      const now = performance.now();
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        let event = 'message', data = '';
        for (const l of block.split('\n')) {
          if (l.startsWith('event: ')) event = l.slice(7);
          else if (l.startsWith('data: ')) data = l.slice(6);
        }
        onFrame(event, data, now);
      }
    });
  });
  req.on('error', () => {});
  req.end();
  return req;
}

const pct = (xs, p) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] : NaN);

async function measure(child, secs, during) {
  await sleep(1000); // warm-up
  const a = procSample(child.pid);
  let peak = a.rss;
  const iv = setInterval(() => { try { peak = Math.max(peak, procSample(child.pid).rss); } catch { /* */ } }, 250);
  const extra = await during(secs);
  clearInterval(iv);
  const b = procSample(child.pid);
  return { rssMiB: b.rss / 1024, peakMiB: Math.max(peak, b.rss) / 1024, hwmMiB: b.hwm / 1024, cpu: ((b.ticks - a.ticks) / CLK) / ((b.t - a.t) / 1000) * 100, threads: b.threads, ...extra };
}

async function swarm(kind, projects, scenario = 'swarm') {
  const child = await start(kind, projects, [`--demo=${scenario}`]);
  let frames = 0;
  const clients = [0, 1, 2].map(() => sse(PORT[kind], () => { frames++; }));
  try {
    return await measure(child, SECS, async (s) => { const f0 = frames; await sleep(s * 1000); return { frames: (frames - f0) / 3 }; });
  } finally { for (const c of clients) c.destroy(); await stop(child); }
}

async function agents60(kind, projects, { burst = false, paths = false } = {}) {
  const child = await start(kind, projects, ['--agent-idle-ms', String(10 * 60 * 1000)]);
  const port = PORT[kind];
  const pending = new Map(); // summary tag -> send time
  const lat = [];
  const clients = [0, 1, 2].map((k) => sse(port, (event, data, now) => {
    if (k !== 0 || event !== 'ev') return;
    for (const m of data.matchAll(/"summary":"(q\d+)"/g)) {
      const t = pending.get(m[1]);
      if (t !== undefined) { lat.push(now - t); pending.delete(m[1]); }
    }
  }));
  const post = (events, extra = {}) => request(port, { method: 'POST', p: '/hook', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events, ...extra }) });
  // repos60: every post carries hook `paths` (a file of this checkout + the cwd), so each one goes through repo detection
  const files = ['package.json', 'server.mjs', 'lib/state.mjs', 'rust/Cargo.toml'].map((f) => path.join(ROOT, f));
  const sid = (i) => `bench${i % 3}`;
  try {
    // 60 agents in 3 sessions
    for (let i = 0; i < 60; i += 20) {
      await post(Array.from({ length: 20 }, (_, k) => ({ ts: Date.now(), sid: sid(i + k), aid: 'main', type: 'tool_start', tool: 'Agent', station: 'summon', summary: `Task ${i + k}`, spawnLabel: `Task ${i + k}`, toolUseId: `tu${i + k}` })));
      await post(Array.from({ length: 20 }, (_, k) => ({ ts: Date.now(), sid: sid(i + k), aid: `x${i + k}`, type: 'agent_start', parentToolUseId: `tu${i + k}`, phase: 'Bench', batch: `wf_${(i + k) % 4}` })));
    }
    await sleep(300);
    return await measure(child, SECS, async (s) => {
      let n = 0, posts = 0;
      const end = performance.now() + s * 1000;
      const tick = 10; // ms → ~100 posts/s (burst: no pause, 8 posters at once)
      const one = async () => {
        const i = n % 60;
        const tag = `q${n++}`;
        pending.set(tag, performance.now());
        const start = (n & 1) === 1;
        await post([{ ts: Date.now(), sid: sid(i), aid: `x${i}`, type: start ? 'tool_start' : 'tool_end', tool: 'Read', station: 'microscope', summary: tag, ...(start ? {} : { ok: true }) }], paths && start ? { paths: [files[n % files.length], ROOT] } : {});
        posts++;
      };
      if (burst) {
        await Promise.all(Array.from({ length: 8 }, async () => { while (performance.now() < end) await one(); }));
      } else {
        while (performance.now() < end) {
          const t0 = performance.now();
          await one();
          const wait = tick - (performance.now() - t0);
          if (wait > 0) await sleep(wait);
        }
      }
      await sleep(300);
      const xs = lat.slice().sort((x, y) => x - y);
      return { posts, postsPerSec: posts / s, latN: xs.length, lost: pending.size, p50: pct(xs, 50), p95: pct(xs, 95), p99: pct(xs, 99), max: xs[xs.length - 1] };
    });
  } finally { for (const c of clients) c.destroy(); await stop(child); }
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlab-bench-'));
  const projects = path.join(dir, 'projects');
  fs.mkdirSync(projects);
  const out = {};
  try {
    for (const [name, fn] of [['swarm', swarm], ['world', (k, p) => swarm(k, p, 'world')], ['agents60', agents60], ['repos60', (k, p) => agents60(k, p, { paths: true })], ['burst60', (k, p) => agents60(k, p, { burst: true })]]) {
      if (ONLY && ONLY !== name) continue;
      for (const kind of ['node', 'rust']) {
        process.stderr.write(`${name} / ${kind} (${SECS} s)…\n`);
        out[`${name}/${kind}`] = await fn(kind, projects);
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const f = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '-');
  console.log(`\n| workload / server | RSS MiB | peak RSS MiB | CPU % (1 core) | threads | notes |`);
  console.log('|---|---|---|---|---|---|');
  for (const [k, r] of Object.entries(out)) {
    const notes = r.p50 !== undefined
      ? `${f(r.postsPerSec, 0)} posts/s · latency ms p50 ${f(r.p50, 2)} / p95 ${f(r.p95, 2)} / p99 ${f(r.p99, 2)} / max ${f(r.max, 2)} · lost ${r.lost}`
      : `${f(r.frames, 0)} SSE frames per client`;
    console.log(`| ${k} | ${f(r.rssMiB)} | ${f(Math.max(r.peakMiB, r.hwmMiB))} | ${f(r.cpu)} | ${r.threads} | ${notes} |`);
  }
  if (args.includes('--json')) console.log(JSON.stringify(out, null, 1));
  killAll();
}

main().catch((e) => { console.error(e); killAll(); process.exit(1); });
