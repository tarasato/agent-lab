import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseProcStat, cpuPercents, parseMeminfo, parseLoadavg, parseNetDev, parseDiskstats, rate, parsePidStat,
  procName, looksLikeTest, isClaudeProc, classifyProcs, linkShells, cmdMatches, pickProcs, parseGpu, fmtBytes, sparkline,
} from '../lib/sysparse.mjs';
import { createSampler, claudeAncestor } from '../lib/sysmon.mjs';
import { createLabServer, labAgents } from '../server.mjs';
import { createState, applyEvent } from '../lib/state.mjs';

const STAT_A = `cpu  100 0 100 800 0 0 0 0 0 0
cpu0 50 0 50 400 0 0 0 0 0 0
cpu1 50 0 50 400 0 0 0 0 0 0
intr 12345
btime 1700000000
processes 999
`;
const STAT_B = `cpu  250 0 150 900 0 0 0 0 0 0
cpu0 150 0 100 450 0 0 0 0 0 0
cpu1 100 0 50 450 0 0 0 0 0 0
btime 1700000000
`;

test('/proc/stat: per-core busy % and boot time', () => {
  const a = parseProcStat(STAT_A), b = parseProcStat(STAT_B);
  assert.equal(a.btime, 1700000000);
  assert.deepEqual(a.cpus.map((c) => c.id), ['cpu', 'cpu0', 'cpu1']);
  const p = cpuPercents(a.cpus, b.cpus);
  assert.equal(p.total, 66.7); // 200 busy of 300
  assert.deepEqual(p.cores, [75, 50]);
  assert.deepEqual(cpuPercents(null, b.cpus).cores, [0, 0], 'no baseline: zeros, never NaN');
});

test('/proc/meminfo, /proc/loadavg', () => {
  const m = parseMeminfo('MemTotal:       16000000 kB\nMemFree:  1000 kB\nMemAvailable:    4000000 kB\nSwapTotal:  2000000 kB\nSwapFree:   1500000 kB\nActive(anon): 12 kB\n');
  assert.equal(m.total, 16000000 * 1024);
  assert.equal(m.used, 12000000 * 1024);
  assert.equal(m.swapUsed, 500000 * 1024);
  const old = parseMeminfo('MemTotal: 100 kB\nMemFree: 10 kB\nBuffers: 5 kB\nCached: 25 kB\n'); // kernels without MemAvailable
  assert.equal(old.used, 60 * 1024);
  assert.deepEqual(parseLoadavg('0.52 1.10 2.00 3/1920 4242\n'), [0.52, 1.1, 2]);
  assert.equal(parseLoadavg(''), null);
});

test('/proc/net/dev skips loopback and container bridges; /proc/diskstats counts whole disks only', () => {
  const net = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 9999999    100    0    0    0     0          0         0 9999999     100    0    0    0     0       0          0
enp5s0: 1000     10    0    0    0     0          0         0     2000      20    0    0    0     0       0          0
wlan0:500 5 0 0 0 0 0 0 700 7 0 0 0 0 0 0
docker0: 777 1 0 0 0 0 0 0 777 1 0 0 0 0 0 0
vethab12: 777 1 0 0 0 0 0 0 777 1 0 0 0 0 0 0
`;
  assert.deepEqual(parseNetDev(net), { rx: 1500, tx: 2700 });
  const disk = `   8       0 sda 133 0 100 1325 0 0 10 0 0 965 1325 0 0 0 0 0 0
   8       1 sda1 61 0 100 665 0 0 10 0 0 478 665 0 0 0 0 0 0
 259       0 nvme1n1 57108 16799 1000 18698 148646 49780 2000 559049 0 42059 578449 0 0 0 0 2601 701
 259       2 nvme1n1p1 66 0 1000 9 0 0 2000 0 0 9 9 0 0 0 0 0 0
   7       0 loop0 5 0 999 0 0 0 0 0 0 0 0
`;
  assert.deepEqual(parseDiskstats(disk), { read: 1100 * 512, write: 2010 * 512 });
  assert.equal(rate(1000, 3000, 2000), 1000);
  assert.equal(rate(3000, 1000, 1000), 0, 'counter reset → 0');
});

test('/proc/<pid>/stat: comm with spaces and parentheses', () => {
  const s = parsePidStat('4242 (npm test (x)) S 4200 4242 4200 0 -1 4194304 100 0 0 0 150 50 0 0 20 0 1 0 763940 6414336 568 1844 0');
  assert.deepEqual([s.pid, s.comm, s.state, s.ppid, s.ticks, s.start], [4242, 'npm test (x)', 'S', 4200, 200, 763940]);
  assert.equal(parsePidStat('garbage'), null);
});

test('process names: first word only, thread suffix dropped (no command lines)', () => {
  assert.equal(procName('node-MainThread'), 'node');
  assert.equal(procName('npm test --token=abc'), 'npm');
  assert.equal(procName('  '), '?');
  assert.equal(procName('kworker/u48:9-a'), 'kworkeru48:9-a');
  assert.ok(looksLikeTest('npm test'));
  assert.ok(looksLikeTest('flutter_tester'));
  assert.ok(!looksLikeTest('node'));
  assert.ok(!looksLikeTest('attestd'));
  assert.ok(isClaudeProc('claude'));
  assert.ok(isClaudeProc('node', 'node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js'));
  assert.ok(!isClaudeProc('node', 'node server.mjs'));
});

// claude(100) → bash(200, Bash tool) → npm test(201) → node(202); claude → bash(300) → sleep(301)
// chromium(500) on its own, sshd(600)
const TREE = [
  { pid: 1, ppid: 0, comm: 'systemd' },
  { pid: 90, ppid: 1, comm: 'bash' },
  { pid: 100, ppid: 90, comm: 'claude', claude: true },
  { pid: 200, ppid: 100, comm: 'bash' },
  { pid: 201, ppid: 200, comm: 'npm test' },
  { pid: 202, ppid: 201, comm: 'node-MainThread' },
  { pid: 300, ppid: 100, comm: 'bash' },
  { pid: 301, ppid: 300, comm: 'sleep' },
  { pid: 500, ppid: 1, comm: 'chromium' },
  { pid: 600, ppid: 1, comm: 'sshd' },
];

test('classifyProcs: Claude Code, its tool shells, test runs and dev tools outside', () => {
  const t = classifyProcs(TREE);
  assert.equal(t.get(100).role, 'claude');
  assert.deepEqual(t.get(202), { role: 'agent', root: 100, shell: 200, test: true });
  assert.deepEqual(t.get(200), { role: 'agent', root: 100, shell: 200, test: false });
  assert.deepEqual(t.get(301), { role: 'agent', root: 100, shell: 300, test: false });
  assert.equal(t.get(500).role, 'runner');
  assert.equal(t.get(600).role, '');
  assert.equal(t.get(90).role, '');
});

test('linkShells: each Bash shell goes to the agent whose Bash call started closest, per session', () => {
  const agents = [
    { sid: 'S', aid: 'main', tool: 'Read', station: 'microscope', status: 'working', since: 1000 },
    { sid: 'S', aid: 'impl-a2', tool: 'Bash', station: 'centrifuge', status: 'working', since: 10_000 },
    { sid: 'S', aid: 'rev-b1', tool: 'Bash', station: 'flask', status: 'working', since: 12_500 },
    { sid: 'S', aid: 'gone', tool: 'Bash', station: 'flask', status: 'done', since: 10_100 },
    { sid: 'T', aid: 'other', tool: 'Bash', station: 'flask', status: 'working', since: 10_050 },
  ];
  const sticky = new Map();
  const sidRoot = new Map([['S', 100], ['T', 999]]);
  const l = linkShells([{ shell: 200, root: 100, startMs: 10_040 }, { shell: 300, root: 100, startMs: 12_400 }], agents, { sidRoot, sticky });
  assert.deepEqual(l.get(200), { sid: 'S', aid: 'impl-a2' }, 'not the done agent, not the other Claude Code session');
  assert.deepEqual(l.get(300), { sid: 'S', aid: 'rev-b1' });
  // the agent moves on (background test keeps running): the link sticks while the shell lives
  agents[1].tool = 'Edit'; agents[1].station = 'computer';
  assert.deepEqual(linkShells([{ shell: 200, root: 100, startMs: 10_040 }], agents, { sidRoot, sticky }).get(200), { sid: 'S', aid: 'impl-a2' });
  assert.ok(!sticky.has(300), 'finished shells are forgotten');
  // too far apart in time: no guess
  assert.equal(linkShells([{ shell: 400, root: 100, startMs: 60_000 }], agents, { sidRoot, sticky: new Map() }).size, 0);
  // unknown Claude Code pid for a session (tail mode): timing alone decides
  assert.deepEqual(linkShells([{ shell: 500, root: 7, startMs: 10_060 }], agents, { sticky: new Map() }).get(500), { sid: 'T', aid: 'other' });
});

test('linkShells: parallel agents starting commands in the same moment are told apart by the command head', () => {
  const agents = [
    { sid: 'S', aid: 'impl-a2', tool: 'Bash', station: 'centrifuge', status: 'working', since: 5000, summary: 'npm test' },
    { sid: 'S', aid: 'rev-b1', tool: 'Bash', station: 'flask', status: 'working', since: 5000, summary: 'flutter analyze' },
  ];
  const shells = [
    { shell: 10, root: 1, startMs: 5050, cmd: "/bin/bash -c -l eval 'cd app && flutter analyze 2>&1 | tail -5'" },
    { shell: 11, root: 1, startMs: 5040, cmd: "/bin/bash -c -l eval 'npm test --silent'" },
  ];
  const l = linkShells(shells, agents);
  assert.equal(l.get(10).aid, 'rev-b1');
  assert.equal(l.get(11).aid, 'impl-a2');
  assert.ok(cmdMatches('git push', 'bash -c "git -C x push" ; git push origin'));
  assert.ok(!cmdMatches('npm test', 'bash -c "npm install"'));
  assert.ok(!cmdMatches('node', 'bash -c "nodemon x"'));
  assert.ok(!cmdMatches('', 'anything'));
  assert.ok(cmdMatches('pytest', '/bin/bash -c pytest'));
});

test('linkShells: a background run does not block the agent\'s next commands; parallel calls of one agent', () => {
  const a1 = { sid: 'S', aid: 'impl-a2', tool: 'Bash', station: 'flask', status: 'working', since: 0, summary: 'npm run' };
  const sticky = new Map();
  // the dev server starts in the background
  assert.deepEqual(linkShells([{ shell: 10, root: 1, startMs: 100, cmd: 'bash -c npm run dev' }], [a1], { sticky }).get(10), { sid: 'S', aid: 'impl-a2' });
  // 60 s later the same agent runs the tests: both shells belong to it
  Object.assign(a1, { since: 60_000, summary: 'npm test', station: 'centrifuge' });
  const l = linkShells([{ shell: 10, root: 1, startMs: 100, cmd: 'bash -c npm run dev' }, { shell: 20, root: 1, startMs: 60_100, cmd: 'bash -c npm test' }], [a1], { sticky });
  assert.deepEqual([...l.entries()].sort(), [[10, { sid: 'S', aid: 'impl-a2' }], [20, { sid: 'S', aid: 'impl-a2' }]]);
  // a shell that showed up a sample later for the same tool call still links (sticky of THIS call)
  assert.equal(linkShells([{ shell: 20, root: 1, startMs: 60_100 }, { shell: 21, root: 1, startMs: 60_200 }], [a1], { sticky }).get(21).aid, 'impl-a2');
  // parallel Bash calls in one message (only the last command head is shown)
  const solo = [{ sid: 'S', aid: 'rev-b1', tool: 'Bash', station: 'flask', status: 'working', since: 5000, summary: 'git status' }];
  const p = linkShells([{ shell: 30, root: 1, startMs: 4990, cmd: 'bash -c git log' }, { shell: 31, root: 1, startMs: 5010, cmd: 'bash -c git status' }], solo);
  assert.equal(p.get(30).aid, 'rev-b1');
  assert.equal(p.get(31).aid, 'rev-b1');
  // two agents in the same moment, three shells: the extra one goes only where its command head matches
  const two = [
    { sid: 'S', aid: 'impl-a1', tool: 'Bash', station: 'centrifuge', status: 'working', since: 5000, summary: 'npm test' },
    { sid: 'S', aid: 'impl-a2', tool: 'Bash', station: 'flask', status: 'working', since: 5000, summary: 'flutter analyze' },
  ];
  const t = linkShells([
    { shell: 40, root: 1, startMs: 5010, cmd: 'bash -c npm test' },
    { shell: 41, root: 1, startMs: 5020, cmd: 'bash -c flutter analyze' },
    { shell: 42, root: 1, startMs: 5030, cmd: 'bash -c ls' },
  ], two);
  assert.equal(t.get(40).aid, 'impl-a1');
  assert.equal(t.get(41).aid, 'impl-a2');
  assert.ok(!t.has(42), 'ambiguous between two agents: no guess');
});

test('pickProcs: busiest first, plus busy / linked Claude Code processes, capped', () => {
  const rows = [];
  for (let i = 0; i < 30; i++) rows.push({ pid: 1000 + i, name: 'p' + i, cpu: 50 - i, role: '', test: false, link: null });
  rows.push({ pid: 5, name: 'node', cpu: 0, role: 'agent', test: true, link: { sid: 'S', aid: 'a' } });
  rows.push({ pid: 6, name: 'claude', cpu: 0.1, role: 'claude', test: false, link: null });
  rows.push({ pid: 7, name: 'sleep', cpu: 0, role: 'agent', test: false, link: null });
  const out = pickProcs(rows, { top: 5, max: 8 });
  assert.equal(out.length, 7);
  assert.equal(out[0].pid, 1000);
  assert.ok(out.some((r) => r.pid === 5) && out.some((r) => r.pid === 6));
  assert.ok(!out.some((r) => r.pid === 7), 'idle unlinked helpers stay out');
});

test('GPU sysfs values: AMD busy / VRAM, missing files handled', () => {
  assert.deepEqual(parseGpu('card0', { busy: '7\n', vramUsed: '1024\n', vramTotal: '8192\n' }), { name: 'card0', busy: 7, vramUsed: 1024, vramTotal: 8192 });
  assert.deepEqual(parseGpu('card1', { busy: null, vramUsed: null, vramTotal: '4096' }), { name: 'card1', busy: null, vramUsed: null, vramTotal: 4096 });
  assert.equal(parseGpu('card2', {}), null, 'no amdgpu files (Intel / NVIDIA proprietary): no GPU row');
});

test('formatting helpers', () => {
  assert.equal(fmtBytes(512), '512B');
  assert.equal(fmtBytes(1536), '1.5K');
  assert.equal(fmtBytes(50 * 1024 ** 3), '50.0G');
  assert.equal(fmtBytes(150 * 1024 ** 2), '150M');
  assert.equal(sparkline([0, 0.5, 1], 5), '   ▄█');
});

function fakeProc(dir, { stat, procs }) {
  fs.mkdirSync(path.join(dir, 'net'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'stat'), stat);
  fs.writeFileSync(path.join(dir, 'meminfo'), 'MemTotal: 1000 kB\nMemAvailable: 400 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n');
  fs.writeFileSync(path.join(dir, 'loadavg'), '1.00 0.50 0.25 1/100 9\n');
  fs.writeFileSync(path.join(dir, 'uptime'), '1.00 0.50\n'); // booted 1 s before the sample clock
  fs.writeFileSync(path.join(dir, 'net', 'dev'), 'h\nh\neth0: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n');
  fs.writeFileSync(path.join(dir, 'diskstats'), '8 0 sda 0 0 0 0 0 0 0 0 0 0 0\n');
  for (const p of procs) {
    fs.mkdirSync(path.join(dir, String(p.pid)), { recursive: true });
    fs.writeFileSync(path.join(dir, String(p.pid), 'stat'), `${p.pid} (${p.comm}) S ${p.ppid} 1 1 0 -1 0 0 0 0 0 ${p.ticks} 0 0 0 20 0 1 0 ${p.start} 0 0`);
    fs.writeFileSync(path.join(dir, String(p.pid), 'cmdline'), p.cmdline || p.comm);
  }
}

test('sampler on fixture /proc + /sys: CPU %, link to the agent, GPU, no command lines sent', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-proc-'));
  const proc = path.join(root, 'proc'), sys = path.join(root, 'sys');
  // sample(2000) with uptime 1.00 → boot at 1000 ms; the shell starts 100 s (10000 jiffies) after boot
  const base = [
    { pid: 100, ppid: 1, comm: 'node-MainThread', cmdline: 'node\0/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js\0--secret-flag', ticks: 0, start: 10 },
    { pid: 200, ppid: 100, comm: 'bash', ticks: 0, start: 10000 },
    { pid: 201, ppid: 200, comm: 'npm test', ticks: 0, start: 10001 },
    { pid: 202, ppid: 201, comm: 'node-MainThread', cmdline: 'node\0--test\0SECRET_TOKEN=abc', ticks: 0, start: 10002 },
  ];
  fakeProc(proc, { stat: STAT_A, procs: base });
  fs.mkdirSync(path.join(sys, 'class', 'drm', 'card0', 'device'), { recursive: true });
  fs.writeFileSync(path.join(sys, 'class', 'drm', 'card0', 'device', 'gpu_busy_percent'), '42\n');
  fs.mkdirSync(path.join(sys, 'class', 'drm', 'card1', 'device'), { recursive: true }); // no amdgpu files
  const shellMs = 1000 + 100 * 1000;
  const agents = [{ sid: 'S', aid: 'impl-a2', tool: 'Bash', station: 'centrifuge', status: 'working', since: shellMs + 300 }];
  const s = createSampler({ procRoot: proc, sysRoot: sys, platform: 'linux', getAgents: () => agents, sidRoot: new Map([['S', 100]]) });
  assert.equal(s.sample(1000), null, 'first call = baseline');
  fakeProc(proc, { stat: STAT_B, procs: base.map((p) => (p.pid === 202 ? { ...p, ticks: 80 } : p)) });
  const d = s.sample(2000);
  assert.equal(d.cpu.total, 66.7);
  assert.deepEqual(d.load, [1, 0.5, 0.25]);
  assert.equal(d.mem.used, 600 * 1024);
  assert.deepEqual(d.gpu, [{ name: 'card0', busy: 42, vramUsed: null, vramTotal: null }]);
  const node = d.procs.find((p) => p.pid === 202);
  assert.deepEqual(node, { pid: 202, name: 'node', cpu: 80, role: 'agent', test: true, link: { sid: 'S', aid: 'impl-a2' } });
  assert.deepEqual(d.procs.find((p) => p.pid === 100).link, { sid: 'S', aid: 'main' }, 'Claude Code itself = the Lab Head of its session');
  const json = JSON.stringify(d);
  assert.ok(!/SECRET|secret-flag|--test|cli\.js|npm test/.test(json), 'no command lines or titles leave the server');
  assert.equal(claudeAncestor(202, proc), 100);
  assert.equal(claudeAncestor(999, proc), 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('sampler degrades on other platforms: CPU + memory from the os module only', () => {
  const s = createSampler({ procRoot: '/nonexistent', platform: 'darwin' });
  s.sample(0);
  const d = s.sample(1000);
  assert.equal(d.platform, 'darwin');
  assert.equal(d.cpu.cores.length, os.cpus().length);
  assert.ok(d.mem.total > 0);
  assert.deepEqual([d.procs, d.gpu, d.net, d.disk], [[], [], null, null]);
});

test('server streams `sys` samples only while a browser is connected', async (t) => {
  const lab = createLabServer({ port: 0, lan: false, demo: false, tail: false, projectsRoot: os.tmpdir(), sysEveryMs: 150 });
  const { port } = await lab.listen();
  t.after(() => lab.close());
  const ac = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/stream`, { signal: ac.signal });
  const reader = res.body.getReader();
  let text = '';
  const t0 = Date.now();
  while (!/event: sys\ndata: /.test(text) && Date.now() - t0 < 5000) text += new TextDecoder().decode((await reader.read()).value);
  const m = /event: sys\ndata: (.*)\n/.exec(text);
  assert.ok(m, 'got a sys event');
  const d = JSON.parse(m[1]);
  assert.ok(Array.isArray(d.cpu.cores));
  assert.equal(lab.sysActive(), true);
  ac.abort();
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(lab.sysActive(), false, 'sampling stops with the last browser');
  assert.deepEqual(labAgents({ sessions: { S: { id: 'S', agents: { main: { id: 'main', tool: '', station: 'coffee', status: 'idle', since: 1, summary: '' } } } } }), [{ sid: 'S', aid: 'main', tool: '', station: 'coffee', status: 'idle', since: 1, summary: '' }]);
  // the same command twice in a row: the link uses the latest tool call, not the activity start
  const st = createState();
  applyEvent(st, { ts: 1000, sid: 'S', aid: 'a', type: 'tool_start', tool: 'Bash', station: 'centrifuge', summary: 'npm test' });
  applyEvent(st, { ts: 9000, sid: 'S', aid: 'a', type: 'tool_start', tool: 'Bash', station: 'centrifuge', summary: 'npm test' });
  assert.equal(labAgents(st).find((x) => x.aid === 'a').since, 9000);
});

test('hook ppid → session\'s Claude Code pid → shells link per session; repeated command links via toolAt', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-proc-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const proc = path.join(root, 'proc');
  const cc = (pid) => ({ pid, ppid: 1, comm: 'claude', ticks: 0, start: 10 });
  const procs = [
    cc(100), { pid: 150, ppid: 100, comm: 'sh', ticks: 0, start: 9000 }, // hook of session S runs under sh
    cc(700), { pid: 750, ppid: 700, comm: 'node', ticks: 0, start: 9000 }, // hook of session T
    { pid: 200, ppid: 100, comm: 'bash', cmdline: 'bash\0-c\0npm test', ticks: 0, start: 10000 },
    { pid: 800, ppid: 700, comm: 'bash', cmdline: 'bash\0-c\0npm test', ticks: 0, start: 10000 },
  ];
  fakeProc(proc, { stat: STAT_A, procs });
  const lab = createLabServer({ port: 0, lan: false, demo: false, tail: false, projectsRoot: os.tmpdir(), procRoot: proc, sysRoot: path.join(root, 'sys') });
  const { port } = await lab.listen();
  t.after(() => lab.close());
  const post = (sid, ppid, evs) => fetch(`http://127.0.0.1:${port}/hook`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ppid, events: evs.map((e) => ({ sid, aid: 'main', ...e })) }) });
  const bash = (ts) => ({ type: 'tool_start', tool: 'Bash', station: 'centrifuge', summary: 'npm test', ts });
  // shells start at boot (1000 ms) + 100 s. S ran the same command long before: only toolAt is near.
  await post('S', 150, [bash(30_000), { type: 'tool_end', tool: 'Bash', station: 'centrifuge', ok: true, ts: 40_000 }, bash(101_000)]);
  await post('T', 750, [bash(101_000)]);
  assert.equal(lab.sidRoot.get('S'), 100);
  assert.equal(lab.sidRoot.get('T'), 700);
  assert.equal(lab.state.sessions.S.agents.main.since, 30_000);
  lab.sampler.sample(1000);
  fakeProc(proc, { stat: STAT_B, procs });
  const d = lab.sampler.sample(2000);
  assert.deepEqual(d.procs.find((p) => p.pid === 200).link, { sid: 'S', aid: 'main' });
  assert.deepEqual(d.procs.find((p) => p.pid === 800).link, { sid: 'T', aid: 'main' }, 'not the other Claude Code session');
});
