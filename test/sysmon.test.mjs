import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseProcStat, cpuPercents, parseMeminfo, parseLoadavg, parseNetDev, parseDiskstats, rate, parsePidStat,
  procName, looksLikeTest, isClaudeProc, classifyProcs, linkShells, cmdMatches, pickProcs, parseGpu, parseUevent, parseDpm, pciName, parseFdinfo, gpuProcRows, nvidiaGpus, fmtBytes, sparkline,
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

const GPU_NULLS = { vendor: null, model: null, memBusy: null, gttUsed: null, gttTotal: null, sclk: null, sclkMax: null, mclk: null, mclkMax: null, enc: null, dec: null, encShared: false, temp: null, tempHot: null, tempMem: null, power: null, powerCap: null, fan: null, fanMax: null, fanPct: null, procs: [] };

test('GPU sysfs values: AMD busy / VRAM, missing files handled', () => {
  assert.deepEqual(parseGpu('card0', { busy: '7\n', vramUsed: '1024\n', vramTotal: '8192\n' }), { name: 'card0', busy: 7, vramUsed: 1024, vramTotal: 8192, ...GPU_NULLS });
  assert.deepEqual(parseGpu('card1', { busy: null, vramUsed: null, vramTotal: '4096' }), { name: 'card1', busy: null, vramUsed: null, vramTotal: 4096, ...GPU_NULLS });
  assert.equal(parseGpu('card2', {}), null, 'no amdgpu files (Intel / NVIDIA proprietary): no GPU row');
});

test('nvtop: AMD card with hwmon sensors, clocks, VCN and the pci.ids name', () => {
  const g = parseGpu('card0', {
    busy: '22\n', vramUsed: '1858142208\n', vramTotal: '8539602944\n', memBusy: '8\n', gttUsed: '316735488\n', gttTotal: '25066635264\n', vcn: '3\n',
    sclk: '0: 500Mhz \n1: 1955Mhz *\n2: 2740Mhz \n', mclk: '0: 96Mhz \n5: 1258Mhz *\n', uevent: 'DRIVER=amdgpu\nPCI_ID=1002:7590\n', model: 'AMD Radeon RX 9060 XT',
    hwmon: { temp1_input: '50000\n', temp1_label: 'edge\n', temp2_input: '53000\n', temp2_label: 'junction\n', temp3_input: '72000\n', temp3_label: 'mem\n', power1_average: '45000000\n', power1_cap: '175000000\n', fan1_input: '1200\n', fan1_max: '3600\n', pwm1: '128\n', freq1_input: '1951000000\n', freq1_label: 'sclk\n' },
  });
  assert.deepEqual({ ...g, procs: undefined }, {
    name: 'card0', busy: 22, vramUsed: 1858142208, vramTotal: 8539602944, vendor: 'amd', model: 'AMD Radeon RX 9060 XT', memBusy: 8, gttUsed: 316735488, gttTotal: 25066635264,
    sclk: 1951, sclkMax: 2740, mclk: 1258, mclkMax: 1258, enc: 3, dec: 3, encShared: true, temp: 50, tempHot: 53, tempMem: 72, power: 45, powerCap: 175, fan: 1200, fanMax: 3600, fanPct: 50, procs: undefined,
  });
  assert.deepEqual(parseUevent('DRIVER=amdgpu\nPCI_ID=1002:7590\nPCI_SLOT_NAME=0000:03:00.0\n'), { driver: 'amdgpu', slot: '0000:03:00.0', vendor: '1002', device: '7590' });
  assert.deepEqual(parseDpm('0: 500Mhz \n1: 1955Mhz *\n2: 2740Mhz \n'), { cur: 1955, max: 2740 });
  assert.equal(parseDpm('nothing'), null);
  const ids = '1002  Advanced Micro Devices, Inc. [AMD/ATI]\n\t7590  Navi 44 [Radeon RX 9050 / 9060 XT]\n\t1234  Plain\n10de  NVIDIA Corporation\n';
  assert.equal(pciName(ids, '1002', '7590'), 'AMD Radeon RX 9050 / 9060 XT');
  assert.equal(pciName(ids, '1002', '1234'), 'AMD Plain');
  assert.equal(pciName(ids, '10de', '7590'), null);
});

test('nvtop: fdinfo clients → per-process VRAM and GPU % between scans', () => {
  const c = parseFdinfo('drm-driver:\tamdgpu\ndrm-client-id:\t20\ndrm-pdev:\t0000:03:00.0\ndrm-memory-vram:\t95168 KiB\ndrm-memory-gtt: \t6152 KiB\ndrm-engine-gfx:\t2000000000 ns\ndrm-engine-compute:\t0 ns\ndrm-engine-dec:\t500000000 ns\ndrm-engine-sdma:\t9 ns\ndrm-engine-capacity-gfx:\t2\n');
  assert.deepEqual(c, { driver: 'amdgpu', pdev: '0000:03:00.0', client: '20', vram: 95168 * 1024, gtt: 6152 * 1024, gpuNs: 2e9, mediaNs: 5e8 });
  assert.equal(parseFdinfo('pos: 0\nflags: 1\n'), null, 'not a DRM file');
  const rows = gpuProcRows([
    { card: 'card0', pid: 7, name: 'game', vram: 100, gtt: 1, gpuNs: 3e9, mediaNs: 5e8, prev: { gpuNs: 2e9, mediaNs: 5e8, at: 0 } },
    { card: 'card0', pid: 7, name: 'game', vram: 50, gtt: null, gpuNs: 1e9, mediaNs: null, prev: { gpuNs: 0.5e9, mediaNs: null, at: 0 } },
    { card: 'card0', pid: 9, name: 'new', vram: 500, gtt: null, gpuNs: 1e9, mediaNs: null, prev: null },
  ], 2000, 16);
  assert.deepEqual(rows, [
    { card: 'card0', pid: 7, name: 'game', vram: 150, gtt: 1, gpu: 75, media: 0 },
    { card: 'card0', pid: 9, name: 'new', vram: 500, gtt: null, gpu: null, media: null },
  ], '1.5 s of engine time in 2 s = 75 %; a client seen for the first time has no % yet');
});

test('nvtop: NVIDIA from nvidia-smi CSV, compute apps matched by bus id', () => {
  const smi = '0, NVIDIA GeForce RTX 3090, 37, 12, 2048, 24576, 61, 123.45, 350.00, 30, 1710, 9751, 2100, 9751, 00000000:01:00.0, 3, 0\n';
  const [g] = nvidiaGpus(smi, '1234, /usr/bin/python3, 1500, 00000000:01:00.0\n9, x, 1, 00000000:09:00.0\n');
  assert.equal(g.name, 'nvidia0');
  assert.equal(g.model, 'NVIDIA GeForce RTX 3090');
  assert.deepEqual([g.busy, g.vramUsed, g.temp, g.power, g.fanPct, g.sclk, g.enc, g.dec], [37, 2048 * 1048576, 61, 123.5, 30, 1710, 3, 0]);
  assert.deepEqual(g.procs, [{ pid: 1234, name: 'python3', vram: 1500 * 1048576, gtt: null, gpu: null, media: null }]);
  assert.deepEqual(nvidiaGpus('', ''), []);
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
  assert.deepEqual(d.gpu, [{ name: 'card0', busy: 42, vramUsed: null, vramTotal: null, ...GPU_NULLS }]);
  const node = d.procs.find((p) => p.pid === 202);
  assert.deepEqual(node, { pid: 202, name: 'node', cpu: 80, role: 'agent', test: true, link: { sid: 'S', aid: 'impl-a2' } });
  assert.deepEqual(d.procs.find((p) => p.pid === 100).link, { sid: 'S', aid: 'main' }, 'Claude Code itself = the Lab Head of its session');
  const json = JSON.stringify(d);
  assert.ok(!/SECRET|secret-flag|--test|cli\.js|npm test/.test(json), 'no command lines or titles leave the server');
  assert.equal(claudeAncestor(202, proc), 100);
  assert.equal(claudeAncestor(999, proc), 0);
  fs.rmSync(root, { recursive: true, force: true });
});

/** Can this user create symlinks? (Windows: only with Developer Mode or admin rights) */
const CAN_SYMLINK = (() => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-ln-'));
  try { fs.symlinkSync('/dev/null', path.join(d, 'x')); return true; } catch { return false; } finally { fs.rmSync(d, { recursive: true, force: true }); }
})();

test('sampler nvtop: hwmon, pci.ids name and the per-process list from fdinfo (throttled to 2 s)', { skip: !CAN_SYMLINK && 'fd symlinks need Developer Mode on Windows' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-gpu-'));
  const proc = path.join(root, 'proc'), sys = path.join(root, 'sys');
  const base = [{ pid: 300, ppid: 1, comm: 'chromium', ticks: 0, start: 5 }, { pid: 301, ppid: 1, comm: 'bash', ticks: 0, start: 6 }];
  fakeProc(proc, { stat: STAT_A, procs: base });
  const dev = path.join(sys, 'class', 'drm', 'card0', 'device');
  fs.mkdirSync(path.join(dev, 'hwmon', 'hwmon3'), { recursive: true });
  for (const [f, v] of Object.entries({ gpu_busy_percent: '30\n', mem_info_vram_used: '1048576\n', mem_info_vram_total: '8388608\n', uevent: 'DRIVER=amdgpu\nPCI_ID=1002:7590\nPCI_SLOT_NAME=0000:03:00.0\n' })) fs.writeFileSync(path.join(dev, f), v);
  fs.writeFileSync(path.join(dev, 'hwmon', 'hwmon3', 'temp1_input'), '48000\n');
  fs.writeFileSync(path.join(sys, 'pci.ids'), '1002  AMD\n\t7590  Navi 44 [Radeon RX 9060 XT]\n');
  const fdDir = path.join(proc, '300', 'fd'), infoDir = path.join(proc, '300', 'fdinfo');
  fs.mkdirSync(fdDir, { recursive: true }); fs.mkdirSync(infoDir, { recursive: true });
  fs.symlinkSync('/dev/dri/renderD128', path.join(fdDir, '7'));
  fs.symlinkSync('/dev/dri/renderD128', path.join(fdDir, '8')); // a dup of the same client: counted once
  fs.symlinkSync('/tmp/not-a-gpu', path.join(fdDir, '9'));
  const info = (ns) => `drm-driver:\tamdgpu\ndrm-client-id:\t20\ndrm-pdev:\t0000:03:00.0\ndrm-memory-vram:\t1024 KiB\ndrm-engine-gfx:\t${ns} ns\n`;
  for (const fd of ['7', '8']) fs.writeFileSync(path.join(infoDir, fd), info(1e9));
  fs.writeFileSync(path.join(infoDir, '9'), 'pos: 0\n');
  const s = createSampler({ procRoot: proc, sysRoot: sys, platform: 'linux' });
  s.sample(1000);
  let d = s.sample(2000);
  assert.equal(d.gpu[0].model, 'AMD Radeon RX 9060 XT');
  assert.equal(d.gpu[0].temp, 48);
  assert.deepEqual(d.gpu[0].procs, [{ pid: 300, name: 'chromium', vram: 1048576, gtt: null, gpu: null, media: null }]);
  for (const fd of ['7', '8']) fs.writeFileSync(path.join(infoDir, fd), info(1.5e9));
  d = s.sample(3000);
  assert.equal(d.gpu[0].procs[0].gpu, null, 'scanned at most every 2 s');
  d = s.sample(4000);
  assert.equal(d.gpu[0].procs[0].gpu, 25, '0.5 s of gfx time in 2 s');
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

test('/proc/diskstats per physical disk: partitions, zram, loop, dm left out; rates per disk incl. IOPS; mounts per disk', async () => {
  const { parseDiskList, diskRates, diskOfDev, diskMount, diskKind } = await import('../lib/sysparse.mjs');
  const text = ` 8 0 sda 224 0 40736 3884 0 0 0 0 0 3258 3884 0 0 0 0 0 0
 8 1 sda1 81 0 18072 968 0 0 0 0 0 688 968 0 0 0 0 0 0
 259 0 nvme1n1 100 0 2000 0 50 0 4000 0 0 0 0
 259 3 nvme0n1 10 0 20 0 30 0 40 0 0 0 0
 259 9 nvme0n1p6 10 0 20 0 30 0 40 0 0 0 0
 253 0 zram0 36541 0 295576 239 1599726 0 13791192 41826 0 53581 42065 0 0 0 0 0 0
 254 0 dm-0 9 0 99 0 9 0 99 0 0 0 0
 7 0 loop0 5 0 999 0 0 0 0 0 0 0 0
`;
  const a = parseDiskList(text);
  assert.deepEqual(a.map((d) => d.name), ['nvme0n1', 'nvme1n1', 'sda']);
  assert.deepEqual(a[1], { name: 'nvme1n1', read: 2000 * 512, write: 4000 * 512, rio: 100, wio: 50 });
  const b = parseDiskList(text.replace(' 259 0 nvme1n1 100 0 2000 0 50 0 4000', ' 259 0 nvme1n1 300 0 6000 0 50 0 4000').replace('8 0 sda 224 0 40736 3884 0 0 0 0', '8 0 sda 224 0 40736 3884 2 0 16 0'));
  const r = diskRates(a, b, 2000);
  assert.deepEqual(r.find((x) => x.name === 'nvme1n1'), { name: 'nvme1n1', read: 1024000, write: 0, rops: 100, wops: 0 });
  assert.deepEqual(r.find((x) => x.name === 'sda'), { name: 'sda', read: 0, write: 4096, rops: 0, wops: 1 }, 'a first write after 0 counts (rate() would drop it)');
  assert.deepEqual(diskRates(null, b, 1000).map((x) => x.read), [0, 0, 0], 'no previous sample = 0');
  assert.deepEqual(diskRates(b, a, 1000).find((x) => x.name === 'nvme1n1').read, 0, 'counter going back = 0');
  assert.equal(diskOfDev('/dev/nvme0n1p6'), 'nvme0n1'); assert.equal(diskOfDev('/dev/sda1'), 'sda'); assert.equal(diskOfDev('/dev/nvme1n1'), 'nvme1n1');
  assert.equal(diskOfDev('/dev/mmcblk0p2'), 'mmcblk0'); assert.equal(diskOfDev('/dev/zram0'), null); assert.equal(diskOfDev('/dev/mapper/root'), null);
  const mounts = '/dev/nvme0n1p6 /home btrfs rw 0 0\n/dev/nvme0n1p6 / btrfs rw 0 0\n/dev/nvme0n1p5 /boot/efi vfat rw 0 0\n/dev/nvme1n1 /mnt/media-1TB ext4 rw 0 0\n/dev/sda1 /run/media/me/My\\040Disk ext4 rw 0 0\n';
  assert.equal(diskMount(mounts, 'nvme0n1'), '/');
  assert.equal(diskMount(mounts, 'nvme1n1'), '/mnt/media-1TB');
  assert.equal(diskMount(mounts, 'sda'), '/run/media/me/My Disk');
  assert.equal(diskMount(mounts, 'nvme2n1'), '');
  assert.deepEqual(['nvme0n1', 'sda', 'mmcblk0', 'vda'].map(diskKind), ['nvme', 'sata', 'mmc', 'virtio']);
});

test('sampler: one entry per physical disk with model (/sys/block), mount (/proc/mounts), size and rates; totals = their sum', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-disk-'));
  const proc = path.join(root, 'proc'), sys = path.join(root, 'sys');
  fakeProc(proc, { stat: STAT_A, procs: [] });
  const ds = (n1, sda) => ` 259 0 nvme1n1 ${n1} 0 ${n1 * 8} 0 1 0 8 0 0 0 0\n 259 1 nvme1n1p1 ${n1} 0 ${n1 * 8} 0 1 0 8 0 0 0 0\n 8 0 sda 0 0 0 0 ${sda} 0 ${sda * 8} 0 0 0 0\n 253 0 zram0 9 0 999 0 9 0 999 0 0 0 0\n`;
  fs.writeFileSync(path.join(proc, 'diskstats'), ds(10, 0));
  fs.writeFileSync(path.join(proc, 'mounts'), '/dev/nvme1n1p1 /mnt/work ext4 rw 0 0\n');
  fs.mkdirSync(path.join(sys, 'block', 'nvme1n1', 'device'), { recursive: true });
  fs.writeFileSync(path.join(sys, 'block', 'nvme1n1', 'device', 'model'), 'WDS100T3X0C-00SJG0      \n');
  fs.writeFileSync(path.join(sys, 'block', 'nvme1n1', 'size'), '1953525168\n');
  const s = createSampler({ procRoot: proc, sysRoot: sys, platform: 'linux' });
  assert.equal(s.sample(1000), null);
  fakeProc(proc, { stat: STAT_B, procs: [] });
  fs.writeFileSync(path.join(proc, 'diskstats'), ds(1010, 2));
  const d = s.sample(2000);
  assert.deepEqual(d.disk.disks, [
    { name: 'nvme1n1', kind: 'nvme', model: 'WDS100T3X0C-00SJG0', mount: '/mnt/work', size: 1953525168 * 512, read: 1000 * 8 * 512, write: 0, rops: 1000, wops: 0 },
    { name: 'sda', kind: 'sata', model: null, mount: '', size: null, read: 0, write: 2 * 8 * 512, rops: 0, wops: 2 },
  ]);
  assert.equal(d.disk.read, 1000 * 8 * 512, 'the partition is not counted twice, zram not at all');
  assert.equal(d.disk.write, 2 * 8 * 512, 'a disk never written before shows its first write');
});

test('RAM rows: /proc/meminfo parts add up to MemTotal; swaps (zram by name, \\ooo paths); mm_stat; comp_algorithm', async () => {
  const { parseMemParts, parseSwaps, parseMmStat, parseCompAlgo } = await import('../lib/sysparse.mjs');
  const mi = 'MemTotal: 48958272 kB\nMemFree: 11136868 kB\nMemAvailable: 33693116 kB\nBuffers: 120048 kB\nCached: 24861188 kB\nShmem: 3265596 kB\nSReclaimable: 1438868 kB\nSUnreclaim: 537084 kB\nKernelStack: 37404 kB\nPageTables: 136768 kB\nHugePages_Total: 0\nHugePages_Free: 0\nHugepagesize: 2048 kB\n';
  const p = parseMemParts(mi);
  const K = 1024;
  assert.equal(p.shared, 3265596 * K, 'Shmem = tmpfs + shared memory');
  assert.equal(p.cache, (24861188 + 1438868 - 3265596) * K, 'Cached + SReclaimable without Shmem (Cached counts it too)');
  assert.equal(p.kernel, (537084 + 37404 + 136768) * K);
  assert.equal(p.apps + p.shared + p.kernel + p.buffers + p.cache + p.free + p.huge, 48958272 * K, 'the rows add up to the total');
  const h = parseMemParts(mi.replace('HugePages_Total: 0', 'HugePages_Total: 512').replace('HugePages_Free: 0', 'HugePages_Free: 100'));
  assert.deepEqual([h.huge, h.hugeFree], [512 * 2048 * K, 100 * 2048 * K], 'HugePages_* are page counts, not kB');
  assert.equal(parseMemParts(''), null);
  assert.deepEqual(parseSwaps('Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority\n/dev/zram0                              partition\t4194300\t\t4185280\t\t100\n/my\\040swap file 1024 0 -2\n'), [
    { name: 'zram0', kind: 'zram', size: 4194300 * K, used: 4185280 * K, prio: 100 },
    { name: '/my swap', kind: 'file', size: 1024 * K, used: 0, prio: -2 },
  ]);
  assert.deepEqual(parseMmStat('4171395072 1979971718 2010451968        0 2513215488    20593    27128   210703   454646\n'), { orig: 4171395072, compr: 1979971718, mem: 2010451968 });
  assert.equal(parseMmStat(''), null);
  assert.equal(parseCompAlgo('lzo-rle lzo lz4 lz4hc [zstd] deflate 842\n'), 'zstd');
  assert.equal(parseCompAlgo('lz4'), null);
});

test('memory slots from the udev database: populated + empty sockets, speeds, no serial numbers', async () => {
  const { parseDimms } = await import('../lib/sysparse.mjs');
  const text = fs.readFileSync(new URL('./fixtures/udev-dmi.txt', import.meta.url), 'utf8'), d = parseDimms(text);
  assert.equal(d.length, 4, 'one entry per slot, nothing for the array');
  assert.deepEqual(d[0], { locator: 'DIMM 0', bank: 'P0 CHANNEL A', size: 16 * 1024 ** 3, type: 'DDR5', speed: 5200, conf: 3600, maker: 'Team Group Inc', part: 'UD5-5200', rank: 1, volt: null }, 'systemd writes 1.1 V as "1": not told');
  assert.deepEqual(d[2], { locator: 'DIMM 0', bank: 'P0 CHANNEL B', size: null, type: null, speed: null, conf: null, maker: null, part: null, rank: null, volt: null }, 'empty socket');
  assert.equal(d[3].speed, 5600);
  assert.ok(/SERIAL-0000/.test(text) && !/SERIAL|ASSET/.test(JSON.stringify(d)));
  assert.equal(parseDimms('E:MEMORY_DEVICE_0_CONFIGURED_VOLTAGE=1.35')[0].volt, 1.35);
  assert.deepEqual(parseDimms('E:MEMORY_DEVICE_10_LOCATOR=J10\nE:MEMORY_DEVICE_2_LOCATOR=J2\nE:MEMORY_DEVICE_16_LOCATOR=J16').map((x) => x.locator), ['J2', 'J10'], 'in slot order, 16 at most');
  assert.deepEqual(parseDimms('E:ID_VENDOR=x\n'), []);
});

test('CPU model / temperature / clocks, per-interface net, top RAM parsers', async () => {
  const { parseCpuModel, milliC, cpuMhz, parseNetList, netRates, parseWireless, memTopRows, parsePidStat } = await import('../lib/sysparse.mjs');
  assert.equal(parseCpuModel('processor\t: 0\nmodel name\t: AMD Ryzen 5  7500F 6-Core Processor\n'), 'AMD Ryzen 5 7500F 6-Core Processor');
  assert.equal(parseCpuModel(''), null);
  assert.deepEqual([milliC('69375\n'), milliC(''), cpuMhz('5037242\n'), cpuMhz('x')], [69.4, null, 5037, 0]);
  const net = 'h\nh\n    lo: 99 0 0 0 0 0 0 0 99 0\n  eno1: 1000 1 0 0 0 0 0 0 2000 2 0 0 0 0 0 0\nwlp11s0: 500 5 0 0 0 0 0 0 700 7 0 0 0 0 0 0\ndocker0: 1 1 0 0 0 0 0 0 1 1 0 0 0 0 0 0\n';
  const a = parseNetList(net);
  assert.deepEqual(a, [{ name: 'eno1', rx: 1000, tx: 2000 }, { name: 'wlp11s0', rx: 500, tx: 700 }]);
  const b = parseNetList(net.replace('wlp11s0: 500', 'wlp11s0: 2500'));
  assert.deepEqual(netRates(a, b, 2000), [{ name: 'eno1', rx: 0, tx: 0 }, { name: 'wlp11s0', rx: 1000, tx: 0 }]);
  assert.deepEqual(parseWireless('Inter-| sta-|   Quality\n face | tus | link level noise\nwlp11s0: 0000   60.  -50.  -256 0 0\n'), [{ name: 'wlp11s0', signal: -50 }]);
  assert.equal(parsePidStat('4242 (npm test (x)) S 4200 4242 4200 0 -1 4194304 100 0 0 0 150 50 0 0 20 0 1 0 763940 6414336 568 1844 0').rss, 568);
  assert.deepEqual(memTopRows([{ pid: 3, comm: 'a', rss: 10 }, { pid: 1, comm: 'node-MainThread', rss: 10 }, { pid: 2, comm: 'k', rss: 0 }, { pid: 4, comm: 'big', rss: 99 }], 2),
    [{ pid: 4, name: 'big', rss: 99 * 4096 }, { pid: 1, name: 'node', rss: 10 * 4096 }]);
});

test('sampler: RAM parts, swaps with zram numbers, memory slots, CPU temp + clocks, interfaces, top RAM', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-ram-'));
  const proc = path.join(root, 'proc'), sys = path.join(root, 'sys');
  fakeProc(proc, { stat: STAT_A, procs: [{ pid: 7, ppid: 1, comm: 'big', ticks: 0, start: 1 }] });
  fs.writeFileSync(path.join(proc, '7', 'stat'), '7 (big) S 1 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 1 9999 2500 0');
  fs.writeFileSync(path.join(proc, 'meminfo'), 'MemTotal: 1000 kB\nMemFree: 100 kB\nMemAvailable: 400 kB\nShmem: 50 kB\nCached: 300 kB\nSwapTotal: 2048 kB\nSwapFree: 1024 kB\n');
  fs.writeFileSync(path.join(proc, 'swaps'), 'Filename Type Size Used Priority\n/dev/zram0 partition 2048 1024 100\n');
  fs.writeFileSync(path.join(proc, 'cpuinfo'), 'model name\t: Test CPU\n');
  fs.writeFileSync(path.join(proc, 'net', 'dev'), 'h\nh\neth0: 100 0 0 0 0 0 0 0 200 0 0 0 0 0 0 0\n');
  fs.mkdirSync(path.join(sys, 'block', 'zram0'), { recursive: true });
  fs.writeFileSync(path.join(sys, 'block', 'zram0', 'mm_stat'), '1048576 262144 300000 0 0 0 0 0 0\n');
  fs.writeFileSync(path.join(sys, 'block', 'zram0', 'comp_algorithm'), 'lzo [zstd]\n');
  for (const [n, name] of [['hwmon0', 'nvme'], ['hwmon1', 'k10temp']]) { fs.mkdirSync(path.join(sys, 'class', 'hwmon', n), { recursive: true }); fs.writeFileSync(path.join(sys, 'class', 'hwmon', n, 'name'), name + '\n'); fs.writeFileSync(path.join(sys, 'class', 'hwmon', n, 'temp1_input'), n === 'hwmon1' ? '55125\n' : '30000\n'); }
  for (const c of ['cpu0', 'cpu1']) { fs.mkdirSync(path.join(sys, 'devices', 'system', 'cpu', c, 'cpufreq'), { recursive: true }); fs.writeFileSync(path.join(sys, 'devices', 'system', 'cpu', c, 'cpufreq', 'scaling_cur_freq'), c === 'cpu0' ? '4200000\n' : '3000000\n'); }
  fs.mkdirSync(path.join(sys, 'class', 'net', 'eth0', 'device'), { recursive: true });
  fs.writeFileSync(path.join(sys, 'class', 'net', 'eth0', 'operstate'), 'up\n');
  fs.writeFileSync(path.join(sys, 'class', 'net', 'eth0', 'speed'), '1000\n');
  fs.mkdirSync(path.join(root, 'run', 'udev', 'data'), { recursive: true });
  fs.copyFileSync(new URL('./fixtures/udev-dmi.txt', import.meta.url), path.join(root, 'run', 'udev', 'data', '+dmi:id'));
  const s = createSampler({ procRoot: proc, sysRoot: sys, platform: 'linux' });
  assert.equal(s.sample(1000), null);
  fs.writeFileSync(path.join(proc, 'stat'), STAT_B);
  fs.writeFileSync(path.join(proc, 'net', 'dev'), 'h\nh\neth0: 2100 0 0 0 0 0 0 0 200 0 0 0 0 0 0 0\n');
  const d = s.sample(2000);
  assert.deepEqual(Object.keys(d.mem), ['total', 'used', 'avail', 'swapTotal', 'swapUsed', 'parts', 'swaps']);
  assert.equal(d.mem.parts.shared, 50 * 1024);
  assert.deepEqual(d.mem.swaps, [{ name: 'zram0', kind: 'zram', size: 2048 * 1024, used: 1024 * 1024, prio: 100, zram: { orig: 1048576, compr: 262144, mem: 300000, algo: 'zstd' } }]);
  assert.deepEqual(d.net.ifaces, [{ name: 'eth0', kind: 'eth', up: true, speed: 1000, signal: null, rx: 2000, tx: 0 }]);
  assert.deepEqual(d.cpuHw, { model: 'Test CPU', temp: 55.1, freq: [4200, 3000] }, 'k10temp, not the first hwmon');
  assert.deepEqual(d.memTop, [{ pid: 7, name: 'big', rss: 2500 * 4096 }]);
  assert.equal(d.dimms.length, 4);
  assert.deepEqual(d.dimms.map((x) => x.size && x.part), ['UD5-5200', 'UD5-5200', null, 'UD5-5600']);
  assert.deepEqual(Object.keys(d).slice(-3), ['cpuHw', 'memTop', 'dimms']);
});
